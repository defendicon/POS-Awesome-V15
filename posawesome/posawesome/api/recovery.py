"""Shift-independent operations for native POS Awesome recovery."""

import json
from datetime import timedelta
from decimal import Decimal, InvalidOperation
from hashlib import sha256

import frappe
from frappe import _
from frappe.utils import getdate, today

from posawesome.posawesome.api.pos_access import get_authenticated_pos_user, get_pos_roles

from posawesome.posawesome.api.recovery_schedule import INTERVALS, commitment_status, occurrence_date

SETTINGS = "POSA Recovery Settings"
ACCOUNT = "POSA Recovery Account"
FOLLOW_UP = "POSA Recovery Follow Up"
COMMITMENT = "POSA Recovery Commitment"
SCHEDULE = "POSA Recovery Schedule"
OFFICER_ROLE = "POS Awesome Recovery Officer"
MANAGER_ROLES = {"Accounts Manager", "System Manager"}
PRIORITIES = {"Normal", "High", "Urgent"}
OUTCOMES = {
    "Promised": ("purpose", "amount", "due_date"),
    "Reminded": (),
    "No Answer": ("next_follow_up",),
    "Unavailable": ("next_follow_up",),
    "Confirmation Pending": ("next_follow_up",),
    "Dispute": ("remarks",),
    "More Time": ("next_follow_up",),
    "Completed": (),
}


def _authorize(company, *, manage=False):
    user = get_authenticated_pos_user()
    roles = get_pos_roles(user)
    manager = user == "Administrator" or bool(roles & MANAGER_ROLES)
    if not manager and (manage or OFFICER_ROLE not in roles):
        frappe.throw(_("You are not permitted to perform this recovery action."), frappe.PermissionError)
    frappe.get_doc("Company", company).check_permission("read")
    return user, manager


def _settings(company, *, lock=False):
    settings = frappe.db.get_value(
        SETTINGS, company, ["enabled", "exclude_internal_customers", "follow_up_outcomes",
                            "minimum_outstanding", "excluded_customers", "excluded_customer_groups",
                            "match_single_invoice_receipts", "default_priority", "follow_up_interval_days"],
        as_dict=True, for_update=lock
    )
    if not settings or not settings.enabled:
        frappe.throw(_("Recovery is disabled for this company."), frappe.PermissionError)
    return settings


def _account(name, *, lock=False):
    account = frappe.get_doc(ACCOUNT, name, for_update=lock)
    user, manager = _authorize(account.company)
    if not manager and account.officer != user:
        frappe.throw(_("This recovery account is assigned to another officer."), frappe.PermissionError)
    _settings(account.company)
    frappe.get_doc("Customer", account.customer).check_permission("read")
    return account


def _enabled_outcomes(settings):
    return [name for name in settings.follow_up_outcomes.splitlines() if name in OUTCOMES] if settings.follow_up_outcomes else list(OUTCOMES)


@frappe.whitelist()
def get_follow_up_outcomes(company):
    _authorize(company)
    return {name: list(OUTCOMES[name]) for name in _enabled_outcomes(_settings(company))}


@frappe.whitelist()
def get_workflow_defaults(company):
    _, manager = _authorize(company)
    settings = _settings(company)
    interval_days = settings.follow_up_interval_days or 1
    return {
        "default_priority": settings.default_priority or "Normal",
        "follow_up_interval_days": interval_days,
        "suggested_follow_up": getdate(today()) + timedelta(days=interval_days),
        "can_discover_customers": manager,
        "match_single_invoice_receipts": bool(settings.match_single_invoice_receipts),
    }


@frappe.whitelist(methods=["POST"])
def set_company_settings(
    company, enabled, exclude_internal_customers=1, follow_up_outcomes=None,
    minimum_outstanding=None, excluded_customers=None, match_single_invoice_receipts=None,
    excluded_customer_groups=None, default_priority=None, follow_up_interval_days=None,
):
    _authorize(company, manage=True)
    for flag in (enabled, exclude_internal_customers):
        if str(flag) not in {"0", "1"}:
            frappe.throw(_("Recovery settings flags must be 0 or 1."))
    if isinstance(follow_up_outcomes, str):
        try:
            follow_up_outcomes = json.loads(follow_up_outcomes)
        except ValueError:
            frappe.throw(_("Enter the enabled follow-up outcomes as a list."))
    if follow_up_outcomes is not None and (
        not isinstance(follow_up_outcomes, list)
        or any(not isinstance(name, str) or name not in OUTCOMES for name in follow_up_outcomes)
    ):
        frappe.throw(_("Select valid follow-up outcomes."))
    # Share the company lock with migration even when the settings row does not exist yet.
    frappe.get_doc("Company", company, for_update=True)
    if frappe.db.get_value(SETTINGS, company, "name", for_update=True):
        settings = frappe.get_doc(SETTINGS, company, for_update=True)
    else:
        settings = frappe.new_doc(SETTINGS)
        settings.company = company
    settings.enabled = int(enabled)
    settings.exclude_internal_customers = int(exclude_internal_customers)
    if follow_up_outcomes is not None:
        settings.follow_up_outcomes = "\n".join(dict.fromkeys(follow_up_outcomes))
    if minimum_outstanding is not None:
        try:
            minimum = Decimal(str(minimum_outstanding))
        except InvalidOperation:
            frappe.throw(_("Enter a valid minimum outstanding amount."))
        if not minimum.is_finite() or not 0 <= minimum < Decimal("1000000000000"):
            frappe.throw(_("Enter a non-negative minimum outstanding amount within the supported range."))
        settings.minimum_outstanding = float(minimum)
    for field, doctype, exclusions in (
        ("excluded_customers", "Customer", excluded_customers),
        ("excluded_customer_groups", "Customer Group", excluded_customer_groups),
    ):
        if exclusions is None:
            continue
        settings.set(field, _normalize_exclusions(doctype, exclusions))
    if match_single_invoice_receipts is not None:
        if str(match_single_invoice_receipts) not in {"0", "1"}:
            frappe.throw(_("Recovery settings flags must be 0 or 1."))
        settings.match_single_invoice_receipts = int(match_single_invoice_receipts)
    if default_priority is not None:
        if default_priority not in PRIORITIES:
            frappe.throw(_("Select a valid recovery priority."))
        settings.default_priority = default_priority
    if follow_up_interval_days is not None:
        try:
            days = int(str(follow_up_interval_days))
        except ValueError:
            frappe.throw(_("Enter a whole number of days for the follow-up interval."))
        if not 1 <= days <= 366:
            frappe.throw(_("The follow-up interval must be between 1 and 366 days."))
        settings.follow_up_interval_days = days
    settings.save(ignore_permissions=True)
    return {
        "company": company, "enabled": bool(settings.enabled),
        "exclude_internal_customers": bool(settings.exclude_internal_customers),
        "follow_up_outcomes": _enabled_outcomes(settings),
        "minimum_outstanding": settings.minimum_outstanding,
        "excluded_customers": settings.excluded_customers,
        "excluded_customer_groups": settings.excluded_customer_groups,
        "match_single_invoice_receipts": bool(settings.match_single_invoice_receipts),
        "default_priority": settings.default_priority or "Normal",
        "follow_up_interval_days": settings.follow_up_interval_days or 1,
    }


def _validate_officer(company, customer, officer):
    if not frappe.db.get_value("User", officer, "enabled") or (
        officer != "Administrator" and not get_pos_roles(officer) & (MANAGER_ROLES | {OFFICER_ROLE})
    ):
        frappe.throw(_("Select an enabled recovery officer."))
    if not all(
        frappe.has_permission(doctype, "read", doc=name, user=officer)
        for doctype, name in (("Company", company), ("Customer", customer))
    ):
        frappe.throw(_("The officer must have access to this company and customer."), frappe.PermissionError)


def _account_key(company, customer):
    return sha256(json.dumps([company, customer]).encode()).hexdigest()


@frappe.whitelist(methods=["POST"])
def enroll_customer(company, customer, officer=None, priority=None):
    user, manager = _authorize(company)
    # Serialize enrollment under the company settings row and enforce the unique account key.
    settings = _settings(company, lock=True)
    customer_doc = frappe.get_doc("Customer", customer)
    customer_doc.check_permission("read")
    if (
        customer_doc.disabled or (settings.exclude_internal_customers and customer_doc.is_internal_customer)
        or customer in (settings.excluded_customers or "").splitlines()
        or customer_doc.customer_group in (settings.excluded_customer_groups or "").splitlines()
    ):
        frappe.throw(_("This customer is excluded from recovery."))
    officer = officer or user
    if officer != user and not manager:
        frappe.throw(_("Only recovery managers can enroll customers for another officer."), frappe.PermissionError)
    _validate_officer(company, customer, officer)
    priority = priority or settings.default_priority or "Normal"
    if priority not in PRIORITIES:
        frappe.throw(_("Select a valid recovery priority."))
    account_key = _account_key(company, customer)
    existing = frappe.db.get_value(ACCOUNT, {"account_key": account_key}, "name", for_update=True)
    if existing:
        return {"account": _account(existing).name}
    account = frappe.get_doc(
        doctype=ACCOUNT, company=company, customer=customer, officer=officer,
        priority=priority, account_key=account_key,
    ).insert(ignore_permissions=True)
    return {"account": account.name}


def _normalize_exclusions(doctype, exclusions):
    if not isinstance(exclusions, str):
        frappe.throw(_("Enter one exclusion per line."))
    names = list(dict.fromkeys(name.strip() for name in exclusions.splitlines() if name.strip()))
    for name in names:
        frappe.get_doc(doctype, name).check_permission("read")
    return "\n".join(names)


def _follow_up_fields(outcome, remarks, next_follow_up):
    if outcome not in OUTCOMES:
        frappe.throw(_("Select a valid follow-up outcome."))
    required = OUTCOMES[outcome]
    remarks = (remarks or "").strip()
    if next_follow_up and getdate(next_follow_up) < getdate(today()):
        frappe.throw(_("The next follow-up cannot be in the past."))
    if "remarks" in required and not remarks:
        frappe.throw(_("Remarks are required for this outcome."))
    if "next_follow_up" in required and not next_follow_up:
        frappe.throw(_("A next follow-up date is required for this outcome."))
    if outcome == "Completed" and next_follow_up:
        frappe.throw(_("Completed follow-ups cannot schedule another date."))
    return remarks, getdate(next_follow_up) if next_follow_up else None


def _purpose(value):
    value = (value or "").strip()
    if not value or len(value) > 140:
        frappe.throw(_("Enter a commitment purpose of up to 140 characters."))
    return value


def _amount(doc, amount):
    try:
        value = Decimal(str(amount))
    except InvalidOperation:
        frappe.throw(_("Enter a valid commitment amount."))
    if not value.is_finite() or not 0 < value < Decimal("1000000000000"):
        frappe.throw(_("Enter a positive commitment amount within the supported range."))
    if value != round(value, doc.precision("amount")):
        frappe.throw(_("The amount exceeds the supported currency precision."))
    return float(value)


def _future_date(value):
    if not value or getdate(value) < getdate(today()):
        frappe.throw(_("Select a date on or after today."))
    return getdate(value)


def _new_commitment(account, purpose, amount, due_date, *, source=None, sales_invoice=None):
    currency = frappe.get_cached_value("Company", account.company, "default_currency")
    doc = frappe.get_doc(
        doctype=COMMITMENT, account=account.name, purpose=_purpose(purpose),
        currency=source.currency if source else currency, due_date=due_date,
        replaces=source.name if source else None,
        schedule=source.schedule if source else None,
        occurs_on=source.occurs_on if source else None,
        sales_invoice=source.sales_invoice if source else sales_invoice,
    )
    doc.amount = _amount(doc, amount)
    return doc.insert(ignore_permissions=True)


@frappe.whitelist(methods=["POST"])
def create_commitment(account, purpose, amount, due_date, sales_invoice=None):
    account = _account(account, lock=True)
    if sales_invoice:
        invoice = frappe.get_doc("Sales Invoice", sales_invoice)
        invoice.check_permission("read")
        if invoice.company != account.company or invoice.customer != account.customer:
            frappe.throw(_("This invoice is outside the recovery account."), frappe.PermissionError)
        if invoice.docstatus != 1 or invoice.is_return:
            frappe.throw(_("Select a submitted non-return sales invoice."))
    commitment = _new_commitment(account, purpose, amount, _future_date(due_date), sales_invoice=sales_invoice)
    return {"commitment": commitment.name}


@frappe.whitelist(methods=["POST"])
def record_follow_up(
    account, outcome, remarks=None, next_follow_up=None,
    purpose=None, amount=None, due_date=None,
):
    account = _account(account, lock=True)
    if outcome not in _enabled_outcomes(_settings(account.company)):
        frappe.throw(_("This follow-up outcome is disabled for the company."))
    remarks, next_follow_up = _follow_up_fields(outcome, remarks, next_follow_up)
    commitment = None
    if outcome == "Promised":
        commitment = _new_commitment(account, purpose, amount, _future_date(due_date)).name
    elif any(value is not None for value in (purpose, amount, due_date)):
        frappe.throw(_("Promise details require the Promised outcome."))
    event = frappe.get_doc(
        doctype=FOLLOW_UP, account=account.name, outcome=outcome,
        remarks=remarks, next_follow_up=next_follow_up, commitment=commitment,
    ).insert(ignore_permissions=True)
    account.next_follow_up = next_follow_up
    account.reminder_for_date = None
    account.save(ignore_permissions=True)
    return {"follow_up": event.name, "next_follow_up": next_follow_up, "commitment": commitment}


@frappe.whitelist()
def get_account_history(account, start=0):
    account = _account(account)
    return {
        "account": {field: account.get(field) for field in
                    ("name", "company", "customer", "officer", "priority", "next_follow_up")},
        "follow_ups": frappe.get_all(
            FOLLOW_UP, filters={"account": account.name},
            fields=["name", "outcome", "remarks", "next_follow_up", "creation", "owner", "commitment"],
            order_by="creation desc, name desc", start=max(0, int(start)), page_length=50,
        ),
    }


@frappe.whitelist()
def list_commitments(account, start=0):
    account = _account(account)
    rows = frappe.get_all(
        COMMITMENT, filters={"account": account.name},
        fields=["name", "purpose", "currency", "amount", "due_date", "state", "replaces",
                "received_amount", "schedule", "occurs_on", "transition_reason", "reversal_requires_review", "reversal_review_note", "sales_invoice"],
        order_by="due_date asc, name asc", start=max(0, int(start)), page_length=50,
    )
    invoice_names = {row.sales_invoice for row in rows if row.sales_invoice}
    readable_invoices = set()
    if invoice_names and frappe.has_permission("Sales Invoice", "read"):
        readable_invoices = set(frappe.get_list(
            "Sales Invoice", filters={"name": ("in", sorted(invoice_names))},
            pluck="name", limit_page_length=0,
        ))
    as_of = getdate(today())
    for row in rows:
        if row.sales_invoice not in readable_invoices:
            row["sales_invoice"] = None
        row["status"] = commitment_status(
            row.state, getdate(row.due_date), Decimal(str(row.amount)),
            Decimal(str(row.received_amount or 0)), as_of,
        )
    return rows


def _reason(value):
    if not value or not value.strip():
        frappe.throw(_("Enter a reason for this change."))
    return value.strip()


@frappe.whitelist(methods=["POST"])
def revise_commitment(account, commitment, action, reason, due_date=None):
    account = _account(account, lock=True)
    original = frappe.get_doc(COMMITMENT, commitment, for_update=True)
    if original.account != account.name:
        frappe.throw(_("This commitment is outside the recovery account."), frappe.PermissionError)
    reason = _reason(reason)
    received = Decimal(str(original.received_amount or 0))
    remaining = Decimal(str(original.amount)) - received
    if original.state not in {"Open", "Disputed", "Review"} or remaining <= 0:
        frappe.throw(_("Only an unresolved commitment can be revised."))
    replacement = None
    if action == "Reschedule":
        replacement = _new_commitment(
            account, original.purpose, remaining, _future_date(due_date), source=original
        ).name
        state = "Rescheduled"
    else:
        state = {"Cancel": "Cancelled", "Dispute": "Disputed", "Review": "Review", "Reopen": "Open"}.get(action)
        if not state or state == original.state or due_date:
            frappe.throw(_("Select a valid commitment change."))
    original.state = state
    original.transition_reason = reason
    original.save(ignore_permissions=True)
    return {"state": state, "replacement": replacement}


@frappe.whitelist(methods=["POST"])
def create_schedule(account, purpose, amount, starts_on, frequency, ends_on=None, interval_days=None):
    account = _account(account, lock=True)
    starts_on = _future_date(starts_on)
    ends_on = getdate(ends_on) if ends_on else None
    if ends_on and ends_on < starts_on:
        frappe.throw(_("The end date cannot precede the start date."))
    if frequency == "Custom":
        try:
            interval_days = int(str(interval_days))
        except ValueError:
            frappe.throw(_("Enter a whole number of days for the custom interval."))
        if not 1 <= interval_days <= 366:
            frappe.throw(_("The custom interval must be between 1 and 366 days."))
    elif frequency not in {*INTERVALS, "Monthly"} or interval_days is not None:
        frappe.throw(_("Select a valid recurrence frequency."))
    schedule = frappe.get_doc(
        doctype=SCHEDULE, account=account.name, purpose=_purpose(purpose),
        currency=frappe.get_cached_value("Company", account.company, "default_currency"),
        starts_on=starts_on, ends_on=ends_on, frequency=frequency, interval_days=interval_days,
        next_due_date=starts_on,
    )
    schedule.amount = _amount(schedule, amount)
    schedule.insert(ignore_permissions=True)
    return {"schedule": schedule.name}


def _locked_schedule(account, name):
    schedule = frappe.get_doc(SCHEDULE, name, for_update=True)
    if schedule.account != account.name:
        frappe.throw(_("This schedule is outside the recovery account."), frappe.PermissionError)
    return schedule


@frappe.whitelist(methods=["POST"])
def generate_schedule_commitments(account, schedule, through_date=None):
    account = _account(account, lock=True)
    schedule = _locked_schedule(account, schedule)
    through = getdate(through_date or today())
    if through > getdate(today()) + timedelta(days=366):
        frappe.throw(_("Generate commitments at most one year ahead."))
    return _generate_locked_schedule(account, schedule, through)


def _generate_locked_schedule(account, schedule, through):
    if schedule.ends_on:
        through = min(through, getdate(schedule.ends_on))
    if schedule.stopped:
        return {"commitments": [], "has_more": False}
    starts_on = getdate(schedule.starts_on)
    index = schedule.next_index or 0
    due = occurrence_date(starts_on, schedule.frequency, schedule.interval_days, index,
                          interval_months=getattr(schedule, "interval_months", None) or 1)
    names = []
    while due <= through and len(names) < 31:
        doc = frappe.get_doc(
            doctype=COMMITMENT, account=account.name, purpose=schedule.purpose,
            currency=schedule.currency, amount=schedule.amount, due_date=due,
            schedule=schedule.name, occurs_on=due,
        ).insert(ignore_permissions=True)
        names.append(doc.name)
        index += 1
        due = occurrence_date(starts_on, schedule.frequency, schedule.interval_days, index,
                          interval_months=getattr(schedule, "interval_months", None) or 1)
    if names or not schedule.get("next_due_date"):
        schedule.next_index = index
        schedule.next_due_date = due
        schedule.save(ignore_permissions=True)
    return {"commitments": names, "has_more": due <= through}


@frappe.whitelist(methods=["POST"])
def stop_schedule(account, schedule, reason):
    schedule = _locked_schedule(_account(account, lock=True), schedule)
    if not schedule.stopped:
        schedule.stop_reason = _reason(reason)
        schedule.stopped = 1
        schedule.save(ignore_permissions=True)
    return {"stopped": True}


@frappe.whitelist()
def list_schedules(account, start=0):
    account = _account(account)
    return frappe.get_all(
        SCHEDULE, filters={"account": account.name},
        fields=["name", "purpose", "currency", "amount", "starts_on", "ends_on",
                "frequency", "interval_days", "interval_months", "stopped", "stop_reason"],
        order_by="creation desc, name desc", start=max(0, int(start)), page_length=50,
    )


@frappe.whitelist(methods=["POST"])
def acknowledge_revision_reversal(account, commitment, reason):
    account = _account(account, lock=True)
    _authorize(account.company, manage=True)
    commitment = frappe.get_doc(COMMITMENT, commitment, for_update=True)
    if commitment.account != account.name:
        frappe.throw(_("This commitment is outside the recovery account."), frappe.PermissionError)
    if commitment.reversal_requires_review:
        commitment.reversal_review_note = _reason(reason)
        commitment.reversal_requires_review = 0
        commitment.save(ignore_permissions=True)
    return {"reversal_requires_review": False}


@frappe.whitelist()
def get_recovery_context():
    """Expose only enabled recovery companies visible to the signed-in user."""
    user = get_authenticated_pos_user()
    roles = get_pos_roles(user)
    if user != "Administrator" and not roles & (MANAGER_ROLES | {OFFICER_ROLE}):
        return {"companies": [], "default_company": None}
    readable = frappe.get_list("Company", pluck="name", order_by="name asc", limit_page_length=0)
    active = set(frappe.get_all(
        SETTINGS, filters={"enabled": 1, "company": ("in", readable)}, pluck="company",
    )) if readable else set()
    companies = [company for company in readable if company in active]
    default_company = frappe.defaults.get_user_default("Company", user=user)
    return {"companies": companies, "default_company": default_company if default_company in active else None}
