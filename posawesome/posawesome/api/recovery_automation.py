"""Opt-in scheduled generation of operational recovery commitments."""

from datetime import timedelta

import frappe
from frappe import _
from frappe.utils import getdate, today

from posawesome.posawesome.api.recovery import ACCOUNT, SCHEDULE, SETTINGS, _authorize, _generate_locked_schedule, _settings

BATCH_SIZE = 20
MAX_LEAD_DAYS = 30
CUSTOMER_ELIGIBILITY_SQL = """
and (coalesce(settings.exclude_internal_customers, 0) = 0
     or coalesce(customer.is_internal_customer, 0) = 0)
and locate(concat(char(10), customer.name, char(10)),
           concat(char(10), coalesce(settings.excluded_customers, ''), char(10))) = 0
and (coalesce(customer.customer_group, '') = ''
     or locate(concat(char(10), customer.customer_group, char(10)),
               concat(char(10), coalesce(settings.excluded_customer_groups, ''), char(10))) = 0)
"""


@frappe.whitelist()
def get_automation_settings(company):
    _authorize(company, manage=True)
    _settings(company)
    enabled, lead, reminder, reminder_lead = frappe.db.get_value(SETTINGS, company, [
        "auto_generate_commitments", "generation_lead_days", "enable_follow_up_reminders", "reminder_lead_days",
    ])
    return {"enabled": bool(enabled), "lead_days": lead or 0,
            "reminders_enabled": bool(reminder), "reminder_lead_days": reminder_lead or 0}


@frappe.whitelist(methods=["POST"])
def configure_automation(company, enabled, lead_days=0, reminders_enabled=None, reminder_lead_days=0):
    _authorize(company, manage=True)
    _settings(company, lock=True)
    try:
        lead = int(str(lead_days))
    except ValueError:
        frappe.throw(_("Enter a whole number of lead days."))
    if str(enabled) not in {"0", "1"} or not 0 <= lead <= MAX_LEAD_DAYS:
        frappe.throw(_("Select a valid automation flag and a lead time from 0 to 30 days."))
    changes = {"auto_generate_commitments": int(enabled), "generation_lead_days": lead}
    if reminders_enabled is not None:
        try:
            reminder_lead = int(str(reminder_lead_days))
        except ValueError:
            frappe.throw(_("Enter a whole number of reminder lead days."))
        if str(reminders_enabled) not in {"0", "1"} or not 0 <= reminder_lead <= MAX_LEAD_DAYS:
            frappe.throw(_("Select a valid reminder flag and a lead time from 0 to 30 days."))
        changes.update({"enable_follow_up_reminders": int(reminders_enabled), "reminder_lead_days": reminder_lead})
    frappe.db.set_value(SETTINGS, company, changes)
    return get_automation_settings(company)


def generate_due_commitments():
    """Frappe scheduler entry point. Account locks synchronize with manual generation."""
    as_of = getdate(today())
    candidates = frappe.db.sql(
        f"""
        select schedule.name, schedule.account
        from `tab{SCHEDULE}` schedule
        inner join `tab{ACCOUNT}` account on account.name = schedule.account
        inner join `tab{SETTINGS}` settings on settings.company = account.company
        inner join `tabCustomer` customer on customer.name = account.customer
        where settings.enabled = 1 and settings.auto_generate_commitments = 1
          and customer.disabled = 0 and schedule.stopped = 0
          {CUSTOMER_ELIGIBILITY_SQL}
          and coalesce(schedule.next_due_date, schedule.starts_on)
              <= date_add(%(as_of)s, interval settings.generation_lead_days day)
          and (schedule.ends_on is null
               or coalesce(schedule.next_due_date, schedule.starts_on) <= schedule.ends_on)
        order by schedule.account, schedule.name
        limit %(limit)s
        """,
        {"as_of": as_of, "limit": BATCH_SIZE}, as_dict=True,
    )
    generated = 0
    for candidate in candidates:
        generated += _generate_candidate(candidate, as_of)
        # Release the locks for this account and company before touching the next account.
        # A failing candidate rolls back through the scheduler's normal error handling.
        frappe.db.commit()
    return generated


def _generate_candidate(candidate, as_of):
    account = frappe.get_doc(ACCOUNT, candidate.account, for_update=True)
    settings = frappe.db.get_value(
        SETTINGS, account.company, ["enabled", "auto_generate_commitments", "generation_lead_days",
                                    "exclude_internal_customers", "excluded_customers", "excluded_customer_groups"],
        as_dict=True, for_update=True,
    )
    if not settings or not settings.enabled or not settings.auto_generate_commitments:
        return 0
    if not _customer_eligible(account.customer, settings):
        return 0
    schedule = frappe.get_doc(SCHEDULE, candidate.name, for_update=True)
    if schedule.account != account.name:
        return 0
    result = _generate_locked_schedule(
        account, schedule, as_of + timedelta(days=settings.generation_lead_days or 0),
    )
    return len(result["commitments"])


def refresh_follow_up_reminders():
    """Mark due follow-ups for the assigned officer's in-app queue."""
    as_of = getdate(today())
    candidates = frappe.db.sql(
        f"""
        select account.name
        from `tab{ACCOUNT}` account
        inner join `tab{SETTINGS}` settings on settings.company = account.company
        inner join `tabCustomer` customer on customer.name = account.customer
        where settings.enabled = 1 and settings.enable_follow_up_reminders = 1
          and customer.disabled = 0 and account.next_follow_up is not null
          {CUSTOMER_ELIGIBILITY_SQL}
          and account.next_follow_up <= date_add(%(as_of)s, interval settings.reminder_lead_days day)
          and (account.reminder_for_date is null or account.reminder_for_date != account.next_follow_up)
        order by account.next_follow_up, account.name
        limit %(limit)s
        """,
        {"as_of": as_of, "limit": BATCH_SIZE}, as_dict=True,
    )
    marked = 0
    for candidate in candidates:
        account = frappe.get_doc(ACCOUNT, candidate.name, for_update=True)
        settings = frappe.db.get_value(
            SETTINGS, account.company, ["enabled", "enable_follow_up_reminders", "reminder_lead_days",
                                        "exclude_internal_customers", "excluded_customers", "excluded_customer_groups"],
            as_dict=True, for_update=True,
        )
        if _mark_follow_up_reminder(account, settings, as_of):
            marked += 1
        frappe.db.commit()
    return marked


def _mark_follow_up_reminder(account, settings, as_of):
    if not settings or not settings.enabled or not settings.enable_follow_up_reminders or not account.next_follow_up:
        return False
    if not _customer_eligible(account.customer, settings):
        return False
    due = getdate(account.next_follow_up)
    if (account.reminder_for_date and getdate(account.reminder_for_date) == due
            or due > as_of + timedelta(days=settings.reminder_lead_days or 0)):
        return False
    frappe.db.set_value(ACCOUNT, account.name, "reminder_for_date", due, update_modified=False)
    return True


def _customer_eligible(customer_name, settings):
    customer = frappe.db.get_value(
        "Customer", customer_name, ["disabled", "is_internal_customer", "customer_group"], as_dict=True,
    )
    return bool(
        customer and not customer.disabled
        and not (settings.exclude_internal_customers and customer.is_internal_customer)
        and customer_name not in (settings.excluded_customers or "").splitlines()
        and customer.customer_group not in (settings.excluded_customer_groups or "").splitlines()
    )
