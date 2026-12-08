"""Company-scoped recovery queue queries for enrolled customers."""

import frappe
from frappe import _
from frappe.utils import getdate, today

from posawesome.posawesome.api.recovery import ACCOUNT, PRIORITIES, _authorize, _settings

SCAN_LENGTH = 100
PAGE_LENGTH = 30
QUEUES = {
    "my-recovery", "due-today", "overdue", "broken-promises",
    "follow-up-due", "scheduled-reminders", "upcoming", "no-commitment", "all-customers",
}


COMMITMENT_STATUSES = {
    "Upcoming", "Due", "Partial", "Completed", "Broken", "Partial Overdue",
    "Rescheduled", "Cancelled", "Disputed", "Review",
}


def _commitment_dates(accounts, as_of, *, due_from=None, due_to=None, status=None):
    return {
        row.account: row for row in frappe.db.sql(
            """
            select account,
                   min(case when is_open then due_date end) as oldest_due_date,
                   min(case when is_open and due_date >= %(as_of)s then due_date end) as next_due_date,
                   max(case when is_open and due_date = %(as_of)s then 1 else 0 end) as due_today,
                   max(case when is_open and due_date > %(as_of)s then 1 else 0 end) as upcoming,
                   max(case when is_open and due_date < %(as_of)s then 1 else 0 end) as overdue,
                   max(case when promise_status = 'Broken' then 1 else 0 end) as broken,
                   max(is_open) as has_open
            from (
                select account, due_date,
                       (state = 'Open' and amount > coalesce(received_amount, 0)) as is_open,
                       case
                         when state != 'Open' then state
                         when coalesce(received_amount, 0) >= amount then 'Completed'
                         when due_date < %(as_of)s and received_amount > 0 then 'Partial Overdue'
                         when due_date < %(as_of)s then 'Broken'
                         when received_amount > 0 then 'Partial'
                         when due_date = %(as_of)s then 'Due'
                         else 'Upcoming'
                       end as promise_status
                from `tabPOSA Recovery Commitment`
                where account in %(accounts)s
                  and (%(due_from)s is null or due_date >= %(due_from)s)
                  and (%(due_to)s is null or due_date <= %(due_to)s)
            ) commitments
            where (%(status)s is null or promise_status = %(status)s)
            group by account
            """,
            {
                "accounts": tuple(accounts), "as_of": as_of,
                "due_from": due_from, "due_to": due_to, "status": status,
            },
            as_dict=True,
        )
    }


def _matches_queue(queue, promises):
    if queue == "due-today":
        return bool(promises and promises.due_today)
    if queue == "overdue":
        return bool(promises and promises.overdue)
    if queue == "broken-promises":
        return bool(promises and promises.broken)
    if queue == "upcoming":
        return bool(promises and promises.upcoming)
    if queue == "no-commitment":
        return not promises or not promises.has_open
    return True


@frappe.whitelist()
def list_accounts(company, queue="all-customers", officer=None, customer_group=None,
                  priority=None, search=None, start=0, due_from=None, due_to=None, status=None):
    """Read one bounded scan window and return a continuation even for sparse matches."""
    user, manager = _authorize(company)
    _settings(company)
    if queue not in QUEUES or (priority and priority not in PRIORITIES):
        frappe.throw(_("Select a valid recovery queue and priority."))
    if not manager and officer and officer != user:
        frappe.throw(_("You may only view your assigned recovery accounts."), frappe.PermissionError)
    if status and status not in COMMITMENT_STATUSES:
        frappe.throw(_("Select a valid commitment status."))
    due_from = getdate(due_from) if due_from else None
    due_to = getdate(due_to) if due_to else None
    if due_from and due_to and due_from > due_to:
        frappe.throw(_("The start date must be on or before the end date."))
    if queue == "no-commitment" and (due_from or due_to or status):
        frappe.throw(_("Commitment filters require a queue that can contain commitments."))
    as_of = getdate(today())
    filters = {"company": company}
    if not manager or queue == "my-recovery":
        filters["officer"] = user
    elif officer:
        filters["officer"] = officer
    if priority:
        filters["priority"] = priority
    if queue == "follow-up-due":
        filters["next_follow_up"] = ("<=", as_of)
    reminders_enabled = bool(frappe.db.get_value("POSA Recovery Settings", company, "enable_follow_up_reminders"))
    if queue == "scheduled-reminders":
        if not reminders_enabled:
            return {"accounts": [], "next_start": None}
        filters["reminder_for_date"] = ("is", "set")
    start = max(0, int(start))
    rows = frappe.get_all(
        ACCOUNT, filters=filters, fields=["name", "customer", "officer", "priority", "next_follow_up", "reminder_for_date"],
        order_by="name asc", start=start, page_length=SCAN_LENGTH + 1,
    )
    window = rows[:SCAN_LENGTH]
    if not window:
        return {"accounts": [], "next_start": None}
    customer_filters = {"name": ("in", [row.customer for row in window]), "disabled": 0}
    if customer_group:
        customer_filters["customer_group"] = customer_group
    search = (search or "").strip()
    or_filters = [
        ["Customer", field, "like", f"%{search}%"] for field in ("name", "customer_name")
    ] if search else None
    customers = {
        row.name: row for row in frappe.get_list(
            "Customer", filters=customer_filters, or_filters=or_filters,
            fields=["name", "customer_name", "customer_group"], limit_page_length=0,
        )
    }
    readable = [row.name for row in window if row.customer in customers]
    promises = _commitment_dates(
        readable, as_of, due_from=due_from, due_to=due_to, status=status or None,
    ) if readable else {}
    results = []
    for scanned, row in enumerate(window, start=1):
        if row.customer not in customers:
            continue
        commitment = promises.get(row.name)
        if ((due_from or due_to or status) and not commitment) or not _matches_queue(queue, commitment):
            continue
        customer = customers[row.customer]
        results.append({
            **row,
            "reminder_for_date": row.get("reminder_for_date") if reminders_enabled else None,
            "customer_name": customer.customer_name,
            "customer_group": customer.customer_group,
            "oldest_due_date": commitment.oldest_due_date if commitment else None,
            "next_due_date": commitment.next_due_date if commitment else None,
        })
        if len(results) == PAGE_LENGTH:
            break
    return {"accounts": results, "next_start": start + scanned if scanned < len(rows) else None}


@frappe.whitelist()
def list_officer_filters(company):
    _, manager = _authorize(company)
    _settings(company)
    return frappe.get_list(
        "User",
        filters={"name": ("in", frappe.get_all(
            ACCOUNT, filters={"company": company}, pluck="officer", distinct=True,
        ))},
        fields=["name", "full_name"], order_by="full_name asc, name asc", limit_page_length=0,
    ) if manager and frappe.has_permission("User", "read") else []
