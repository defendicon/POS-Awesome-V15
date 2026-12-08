"""Session-scoped navigation for the POS Awesome workspace home."""

import frappe

from posawesome.posawesome.api.pos_access import get_authenticated_pos_user
from posawesome.posawesome.api.inventory_workspace import can_browse_inventory
from posawesome.posawesome.api.parties_workspace import available_party_types
from posawesome.posawesome.api.purchase_workspace import available_purchase_types


# Every destination is an existing ERPNext list with a Company link field.
DESK_LISTS = (
    ("Sales Invoice", "sales-invoice"),
    ("Payment Entry", "payment-entry"),
    ("Purchase Order", "purchase-order"),
    ("Purchase Receipt", "purchase-receipt"),
    ("Stock Entry", "stock-entry"),
)


QUICK_CREATE = ("Customer", "Supplier", "Item", "Purchase Order", "Stock Entry")


@frappe.whitelist()
def get_workspace_context():
    """Return readable company choices and ERPNext destinations for this session."""
    user = get_authenticated_pos_user()
    if not any(
        frappe.get_cached_doc("Page", name).is_permitted()
        for name in ("posapp", "posa-workspace")
    ):
        frappe.throw(frappe._("You do not have access to POS Awesome."), frappe.PermissionError)

    companies = frappe.get_list("Company", pluck="name", order_by="name asc", limit_page_length=0)
    default_company = frappe.defaults.get_user_default("Company", user=user)
    destinations = [
        {"label": doctype, "path": f"/app/{slug}"}
        for doctype, slug in DESK_LISTS
        if companies and frappe.has_permission(doctype, "read", user=user)
    ]
    return {
        "companies": companies,
        "default_company": default_company if default_company in companies else None,
        "destinations": destinations,
        "inventory_available": bool(companies and can_browse_inventory(user)),
        "party_types": available_party_types(user) if companies else [],
        "purchase_types": available_purchase_types(user) if companies else [],
        "quick_create": [doctype for doctype in QUICK_CREATE
                         if companies and frappe.has_permission(doctype, "create", user=user)],
    }


DRAFT_DOCUMENTS = (
    ("Sales Order", "sales-order"), ("Quotation", "quotation"),
    ("Purchase Order", "purchase-order"), ("Purchase Receipt", "purchase-receipt"),
    ("Purchase Invoice", "purchase-invoice"), ("Stock Entry", "stock-entry"),
    ("Stock Reconciliation", "stock-reconciliation"),
)


@frappe.whitelist()
def list_workspace_drafts(company):
    """Find the session user's saved, readable ERPNext drafts for this company."""
    user = get_authenticated_pos_user()
    frappe.get_doc("Company", company).check_permission("read")
    drafts = []
    for doctype, route in DRAFT_DOCUMENTS:
        if not frappe.has_permission(doctype, "read", user=user):
            continue
        rows = frappe.get_list(
            doctype, filters={"company": company, "docstatus": 0, "owner": user},
            fields=["name", "modified"], order_by="modified desc, name asc", page_length=5,
        )
        drafts.extend({"doctype": doctype, "route": route, "name": row.name, "modified": row.modified} for row in rows)
    return sorted(drafts, key=lambda row: (row["modified"], row["name"]), reverse=True)[:20]
