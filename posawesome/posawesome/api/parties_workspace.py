"""Operational Customer and Supplier directory with native document permissions."""

import frappe
from frappe import _
from frappe.utils import today

from posawesome.posawesome.api.inventory_workspace import _can_view_report
from posawesome.posawesome.api.pos_access import get_authenticated_pos_user
from posawesome.posawesome.api.recovery_receivables import _balances

PARTIES = {
    "Customer": ("customer_name", "customer_group", "Sales Invoice", "Accounts Receivable"),
    "Supplier": ("supplier_name", "supplier_group", "Purchase Invoice", "Accounts Payable"),
}
PAGE_SIZE = 40


def available_party_types(user):
    return [doctype for doctype in PARTIES if frappe.has_permission(doctype, "read", user=user)]


def _party_scope(company, party_type):
    user = get_authenticated_pos_user()
    if party_type not in available_party_types(user):
        frappe.throw(_("You do not have access to this party type."), frappe.PermissionError)
    frappe.get_doc("Company", company).check_permission("read")
    return PARTIES[party_type]


@frappe.whitelist()
def list_parties(company, party_type, search=None, start=0):
    name_field, group_field, _, _report = _party_scope(company, party_type)
    search = (search or "").strip()
    start = max(0, int(start))
    rows = frappe.get_list(
        party_type, filters={"disabled": 0},
        or_filters=[[party_type, field, "like", f"%{search}%"] for field in ("name", name_field)] if search else None,
        fields=["name", f"{name_field} as display_name", f"{group_field} as party_group"],
        order_by="name asc", start=start, page_length=PAGE_SIZE + 1,
    )
    return {
        "parties": rows[:PAGE_SIZE], "next_start": start + PAGE_SIZE if len(rows) > PAGE_SIZE else None,
        "can_create": bool(frappe.has_permission(party_type, "create")),
    }


@frappe.whitelist()
def get_party_detail(company, party_type, party):
    name_field, group_field, invoice_type, aging_report = _party_scope(company, party_type)
    doc = frappe.get_doc(party_type, party)
    doc.check_permission("read")
    doc.apply_fieldlevel_read_permissions()
    party_field = party_type.lower()
    address = doc.get(f"{party_field}_primary_address")
    if address and not frappe.has_permission("Address", "read", doc=address):
        address = None
    invoice_access = frappe.has_permission(invoice_type, "read")
    balances = None
    if invoice_access and party_type == "Customer":
        balances = _balances(company, [party]).get(party, {})
    elif invoice_access:
        balances = {
            row.party_account_currency: row.outstanding for row in frappe.get_list(
                invoice_type, filters={"company": company, "supplier": party, "docstatus": 1,
                                       "outstanding_amount": (">", 0), "posting_date": ("<=", today())},
                fields=["party_account_currency", "sum(outstanding_amount) as outstanding"],
                group_by="party_account_currency", limit_page_length=0,
            )
        }
    limit = None
    if party_type == "Customer" and "credit_limits" in doc.meta.get_permitted_fieldnames():
        from erpnext.selling.doctype.customer.customer import get_credit_limit

        limit = get_credit_limit(party, company)
    return {
        "name": doc.name, "display_name": doc.get(name_field), "party_group": doc.get(group_field),
        "mobile": doc.get("mobile_no"), "email": doc.get("email_id"), "address": address,
        "balances": balances, "credit_limit": limit,
        "currency": frappe.get_cached_value("Company", company, "default_currency"),
        "can_view_invoices": bool(invoice_access),
        "can_view_payments": bool(frappe.has_permission("Payment Entry", "read")),
        "can_view_statement": _can_view_report("General Ledger"),
        "can_view_aging": _can_view_report(aging_report),
    }
