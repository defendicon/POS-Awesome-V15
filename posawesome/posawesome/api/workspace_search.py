"""Bounded record search using native list permissions."""

from time import perf_counter

import frappe
from frappe import _

from posawesome.posawesome.api.pos_access import get_authenticated_pos_user

SOURCES = (
    ("Customer", "customer", "customer_name", False),
    ("Supplier", "supplier", "supplier_name", False),
    ("Item", "item", "item_name", False),
    ("Sales Invoice", "sales-invoice", "customer_name", True),
    ("Purchase Order", "purchase-order", "supplier_name", True),
    ("Purchase Invoice", "purchase-invoice", "supplier_name", True),
)


@frappe.whitelist()
def search_records(company, query):
    start = perf_counter()
    user = get_authenticated_pos_user()
    frappe.get_doc("Company", company).check_permission("read")
    if not isinstance(query, str) or len(query) > 100:
        frappe.throw(_("Enter a search term of up to 100 characters."))
    query = query.strip()
    if len(query) < 2:
        return {"records": [], "elapsed_ms": 0}
    records = []
    for doctype, route, title_field, company_scoped in SOURCES:
        if not frappe.has_permission(doctype, "read", user=user):
            continue
        rows = frappe.get_list(
            doctype, filters={"company": company} if company_scoped else {"disabled": 0},
            or_filters=[[doctype, field, "like", f"{query}%"] for field in ("name", title_field)],
            fields=["name", f"{title_field} as title"], order_by="name asc", page_length=5,
        )
        records.extend(
            {"name": row.name, "title": row.title, "doctype": doctype, "route": route}
            for row in rows
        )
    return {"records": records, "elapsed_ms": round((perf_counter() - start) * 1000, 1)}
