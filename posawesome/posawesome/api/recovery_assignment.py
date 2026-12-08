"""Manager-controlled recovery assignments and immutable audit events."""

import frappe
from frappe import _

from posawesome.posawesome.api.recovery import SETTINGS, _account, _authorize, _reason, _settings, _validate_officer

ASSIGNMENT = "POSA Recovery Assignment"


@frappe.whitelist(methods=["POST"])
def set_reassignment_enabled(company, enabled):
    _authorize(company, manage=True)
    _settings(company, lock=True)
    if str(enabled) not in {"0", "1"}:
        frappe.throw(_("The reassignment flag must be 0 or 1."))
    frappe.db.set_value(SETTINGS, company, "enable_reassignment", int(enabled))
    return {"enabled": bool(int(enabled))}


@frappe.whitelist()
def get_assignment_history(account, start=0):
    account = _account(account)
    return {
        "officer": account.officer,
        "enabled": bool(frappe.db.get_value(SETTINGS, account.company, "enable_reassignment")),
        "events": frappe.get_all(
            ASSIGNMENT, filters={"account": account.name},
            fields=["name", "previous_officer", "officer", "reason", "owner", "creation"],
            order_by="creation desc, name desc", start=max(0, int(start)), page_length=50,
        ),
    }


@frappe.whitelist(methods=["POST"])
def reassign_account(account, officer, reason, expected_officer):
    account = _account(account, lock=True)
    _authorize(account.company, manage=True)
    if not frappe.db.get_value(SETTINGS, account.company, "enable_reassignment", for_update=True):
        frappe.throw(_("Recovery reassignment is disabled for this company."), frappe.PermissionError)
    reason = _reason(reason)
    if officer == account.officer:
        return {"officer": account.officer, "changed": False}
    if expected_officer != account.officer:
        frappe.throw(_("This assignment changed. Reload it before choosing another officer."))
    _validate_officer(account.company, account.customer, officer)
    frappe.get_doc(
        doctype=ASSIGNMENT, account=account.name, previous_officer=account.officer,
        officer=officer, reason=reason,
    ).insert(ignore_permissions=True)
    account.officer = officer
    account.save(ignore_permissions=True)
    return {"officer": account.officer, "changed": True}
