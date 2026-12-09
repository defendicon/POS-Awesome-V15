"""Recovery collection targets measured against visible posted receipt matches."""

from decimal import Decimal

import frappe
from frappe import _
from frappe.utils import getdate

from posawesome.posawesome.api.pos_access import assert_doctype_read_permission, get_pos_roles
from posawesome.posawesome.api.query_fields import sum_field
from posawesome.posawesome.api.recovery import MANAGER_ROLES, OFFICER_ROLE, _amount, _authorize, _settings
from posawesome.posawesome.api.recovery_allocation import ALLOCATION

TARGET = "POSA Recovery Target"
PAGE_SIZE = 50
RECEIPT_BATCH = 200


def _target_access(company):
    user, manager = _authorize(company)
    _settings(company)
    return user, manager


@frappe.whitelist(methods=["POST"])
def create_target(company, scope, starts_on, ends_on, amount, officer=None, customer=None):
    _authorize(company, manage=True)
    _settings(company)
    if scope not in {"Company", "Officer", "Customer"} or bool(officer) != (scope == "Officer") or (
        bool(customer) != (scope == "Customer")
    ):
        frappe.throw(_("Select a valid recovery target scope."))
    if customer:
        frappe.get_doc("Customer", customer).check_permission("read")
    if officer:
        officer_doc = frappe.get_doc("User", officer)
        officer_doc.check_permission("read")
        if (
            not officer_doc.enabled
            or (officer != "Administrator" and not get_pos_roles(officer) & (MANAGER_ROLES | {OFFICER_ROLE}))
            or not frappe.has_permission("Company", "read", doc=company, user=officer)
        ):
            frappe.throw(_("Select an enabled user who can access this company."))
    if not starts_on or not ends_on:
        frappe.throw(_("Enter both target dates."))
    starts_on, ends_on = getdate(starts_on), getdate(ends_on)
    if not 0 <= (ends_on - starts_on).days <= 366:
        frappe.throw(_("Select a target period of at most 367 calendar days."))
    target = frappe.get_doc(
        doctype=TARGET, company=company, scope=scope, officer=officer, customer=customer,
        starts_on=starts_on, ends_on=ends_on,
        currency=frappe.get_cached_value("Company", company, "default_currency"),
    )
    target.amount = _amount(target, amount)
    target.insert(ignore_permissions=True)
    return {"target": target.name}


@frappe.whitelist()
def list_targets(company, start=0):
    user, manager = _target_access(company)
    filters = {"company": company, "archived": 0}
    if not manager:
        filters.update({"scope": "Officer", "officer": user})
    start = max(0, int(start))
    rows = frappe.get_all(
        TARGET, filters=filters, fields=["name", "scope", "officer", "customer", "starts_on", "ends_on", "amount", "currency"],
        order_by="ends_on desc, name asc", start=start, page_length=PAGE_SIZE + 1,
    )
    page = rows[:PAGE_SIZE]
    customers = [row.customer for row in page if row.customer]
    readable = set(frappe.get_list(
        "Customer", filters={"name": ("in", customers)}, pluck="name", limit_page_length=0,
    )) if customers and frappe.has_permission("Customer", "read") else set()
    return {
        "targets": [row for row in page if not row.customer or row.customer in readable],
        "next_start": start + PAGE_SIZE if len(rows) > PAGE_SIZE else None,
    }


def _target(company, name, *, manage=False):
    user, manager = _authorize(company, manage=manage)
    _settings(company)
    target = frappe.get_doc(TARGET, name, for_update=manage)
    if target.company != company or (not manager and (target.scope != "Officer" or target.officer != user)):
        frappe.throw(_("This target is outside your recovery scope."), frappe.PermissionError)
    if target.customer:
        frappe.get_doc("Customer", target.customer).check_permission("read")
    return target


@frappe.whitelist(methods=["POST"])
def archive_target(company, target):
    target = _target(company, target, manage=True)
    if not target.archived:
        target.archived = 1
        target.save(ignore_permissions=True)
    return {"archived": True}


@frappe.whitelist()
def get_target_performance(company, target, after=None):
    """Return one receipt batch. The client combines batches for the selected target."""
    target = _target(company, target)
    assert_doctype_read_permission("Payment Entry")
    assert_doctype_read_permission("Customer")
    filters = {
        "company": company, "party_type": "Customer", "payment_type": "Receive", "docstatus": 1,
        "posting_date": ("between", [target.starts_on, target.ends_on]),
        "paid_to_account_currency": target.currency,
    }
    if target.customer:
        filters["party"] = target.customer
    if after:
        filters["name"] = (">", after)
    receipts = frappe.get_list(
        "Payment Entry", filters=filters, fields=["name", "party"],
        order_by="name asc", page_length=RECEIPT_BATCH + 1,
    )
    page = receipts[:RECEIPT_BATCH]
    customers = set(frappe.get_list(
        "Customer", filters={"name": ("in", sorted({row.party for row in page if row.party}))},
        pluck="name", limit_page_length=0,
    )) if page else set()
    names = [row.name for row in page if row.party in customers]
    allocation_filters = {"payment_entry": ("in", names), "reversed": 0, "currency": target.currency}
    if target.officer:
        allocation_filters["credited_officer"] = target.officer
    rows = frappe.get_all(
        ALLOCATION, filters=allocation_filters,
        fields=[sum_field("amount", "amount", getattr(frappe, "__version__", ""))],
        limit_page_length=0,
    ) if names else []
    return {
        "matched": Decimal(str(rows[0].amount or 0)) if rows else Decimal(0),
        "target_amount": target.amount,
        "currency": target.currency,
        "next_after": page[-1].name if len(receipts) > RECEIPT_BATCH else None,
    }
