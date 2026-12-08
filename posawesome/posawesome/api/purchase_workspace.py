"""Shift-independent purchasing history under native ERPNext permissions."""

import frappe
from frappe import _

from posawesome.posawesome.api.pos_access import get_authenticated_pos_user
from posawesome.posawesome.api.purchase_orders import PURCHASE_FOLLOWUP_BLOCKED_STATUSES

PURCHASE_DOCUMENTS = {
    "Purchase Order": "transaction_date",
    "Purchase Receipt": "posting_date",
    "Purchase Invoice": "posting_date",
}
PAGE_SIZE = 40


def available_purchase_types(user):
    return [doctype for doctype in PURCHASE_DOCUMENTS if frappe.has_permission(doctype, "read", user=user)]


@frappe.whitelist()
def list_purchase_documents(company, doctype, view="all", supplier=None, search=None, start=0):
    user = get_authenticated_pos_user()
    if doctype not in available_purchase_types(user):
        frappe.throw(_("You do not have read access to this purchase document type."), frappe.PermissionError)
    frappe.get_doc("Company", company).check_permission("read")
    if supplier:
        frappe.get_doc("Supplier", supplier).check_permission("read")
    date_field = PURCHASE_DOCUMENTS[doctype]
    filters = {"company": company}
    if supplier:
        filters["supplier"] = supplier
    fields = ["name", "supplier", "supplier_name", "status", "docstatus", "currency", "grand_total",
              f"{date_field} as document_date"]
    if view in {"pending-receipt", "pending-bill"} and doctype == "Purchase Order":
        filters.update({"docstatus": 1, "status": ("not in", sorted(PURCHASE_FOLLOWUP_BLOCKED_STATUSES))})
        filters["per_received" if view == "pending-receipt" else "per_billed"] = ("<", 99.999)
    elif view == "returns" and doctype != "Purchase Order":
        filters["is_return"] = 1
    elif view != "all":
        frappe.throw(_("Select a valid purchase view."))
    if doctype == "Purchase Order":
        fields.extend(["per_received", "per_billed"])
    else:
        fields.extend(["is_return", "return_against"])
    search = (search or "").strip()
    start = max(0, int(start))
    rows = frappe.get_list(
        doctype, filters=filters,
        or_filters=[[doctype, field, "like", f"%{search}%"] for field in ("name", "supplier_name")] if search else None,
        fields=fields, order_by=f"{date_field} desc, name desc", start=start, page_length=PAGE_SIZE + 1,
    )
    return {
        "documents": rows[:PAGE_SIZE], "next_start": start + PAGE_SIZE if len(rows) > PAGE_SIZE else None,
        "can_create": bool(frappe.has_permission(doctype, "create", user=user)),
    }
