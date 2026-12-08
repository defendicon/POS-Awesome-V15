# Copyright (c) 2025, Youssef Restom and contributors
# For license information, please see license.txt

"""Data source connectors (Sales Order, Delivery Note, BOM) with atomic serial counter."""

import frappe
from frappe import _
from frappe.model.naming import make_autoname
from frappe.utils import flt

from .pos_access import get_authorized_pos_profile


@frappe.whitelist()
def search_label_source_documents(source_type: str, search_term: str, company: str = None, pos_profile: str = None):
    """Search SO/DN/BOM scoped to POS Profile company."""
    company = get_authorized_pos_profile(pos_profile, company=company).company

    search_val = f"%{search_term}%"

    if source_type == "Sales Order":
        docs = frappe.get_list(
            "Sales Order",
            filters={"company": company, "docstatus": 1, "status": ["in", ["To Deliver and Bill", "To Deliver"]]},
            or_filters=[
                ["name", "like", search_val],
                ["customer", "like", search_val],
            ],
            fields=["name", "customer", "transaction_date", "grand_total", "status"],
            limit_page_length=20,
        )
        return [{"type": "Sales Order", **d} for d in docs]

    if source_type == "Delivery Note":
        docs = frappe.get_list(
            "Delivery Note",
            filters={"company": company, "docstatus": 1, "status": ["in", ["Not Delivered", "Partly Delivered"]]},
            or_filters=[
                ["name", "like", search_val],
                ["customer", "like", search_val],
            ],
            fields=["name", "customer", "posting_date", "grand_total", "status"],
            limit_page_length=20,
        )
        return [{"type": "Delivery Note", **d} for d in docs]

    if source_type == "Purchase Receipt":
        docs = frappe.get_list(
            "Purchase Receipt",
            filters={"company": company, "docstatus": 1, "is_return": 0},
            or_filters=[["name", "like", search_val], ["supplier", "like", search_val]],
            fields=["name", "supplier", "posting_date", "status"],
            order_by="posting_date desc, name desc",
            limit_page_length=20,
        )
        return [{"type": source_type, **doc} for doc in docs]

    if source_type == "BOM":
        docs = frappe.get_list(
            "BOM",
            filters={"company": company, "docstatus": 1, "is_active": 1},
            or_filters=[
                ["name", "like", search_val],
                ["item", "like", search_val],
            ],
            fields=["name", "item", "item_name", "quantity", "is_active"],
            limit_page_length=20,
        )
        return [{"type": "BOM", **d} for d in docs]

    return []


def _get_item_barcode(item_code: str) -> str | None:
    """Get primary barcode for item."""
    barcodes = frappe.get_all(
        "Item Barcode",
        filters={"parent": item_code},
        fields=["barcode"],
        order_by="idx",
        limit=1,
    )
    return barcodes[0].barcode if barcodes else None


def _get_label_source(doctype, name, pos_profile):
    profile = get_authorized_pos_profile(pos_profile)
    doc = frappe.get_doc(doctype, name)
    doc.check_permission("read")
    if doc.company != profile.company:
        frappe.throw(_("The document belongs to another company."), frappe.PermissionError)
    return doc


@frappe.whitelist()
def get_purchase_receipt_items(name: str, pos_profile: str = None):
    receipt = _get_label_source("Purchase Receipt", name, pos_profile)
    if receipt.docstatus != 1 or receipt.is_return:
        frappe.throw(_("Select a submitted Purchase Receipt that is not a return."))

    accepted = [row for row in receipt.items if flt(row.qty) > 0]
    if not accepted:
        return []

    item_codes = list({row.item_code for row in accepted})
    items = frappe.get_list(
        "Item",
        filters={"name": ["in", item_codes]},
        fields=["name", "stock_uom"],
        limit_page_length=len(item_codes),
    )
    stock_uoms = {item.name: item.stock_uom for item in items}
    if not stock_uoms:
        return []

    barcodes = {}
    for barcode in frappe.get_all(
        "Item Barcode",
        filters={"parent": ["in", list(stock_uoms)], "parenttype": "Item", "parentfield": "barcodes"},
        fields=["parent", "barcode", "uom"],
        order_by="idx asc",
    ):
        barcodes.setdefault(barcode.parent, []).append(barcode)

    result = []
    for row in accepted:
        if row.item_code not in stock_uoms:
            continue
        candidates = barcodes.get(row.item_code, [])
        barcode = next((entry.barcode for entry in candidates if entry.uom == row.uom and entry.barcode), None)
        if not barcode and row.uom == stock_uoms[row.item_code]:
            barcode = next((entry.barcode for entry in candidates if not entry.uom and entry.barcode), None)
        result.append({
            "item_code": row.item_code,
            "item_name": row.item_name,
            "qty": row.qty,
            "uom": row.uom,
            "barcode": barcode,
            "batch_no": row.get("batch_no"),
            "warehouseLocation": row.warehouse,
            "reference_doctype": "Purchase Receipt",
            "reference_docname": receipt.name,
        })
    return result


@frappe.whitelist()
def get_sales_order_items(name: str, pos_profile: str = None):
    """Get items from a submitted Sales Order for label printing."""
    so = _get_label_source("Sales Order", name, pos_profile)
    if so.docstatus != 1:
        frappe.throw(_("Sales Order must be submitted"))

    items = []
    for item in so.items:
        items.append({
            "item_code": item.item_code,
            "item_name": item.item_name,
            "qty": item.qty,
            "uom": item.uom,
            "barcode": _get_item_barcode(item.item_code),
            "batch_no": None,
            "serial_no": None,
        })
    return items


@frappe.whitelist()
def get_delivery_note_items(name: str, pos_profile: str = None):
    """Get items from a submitted Delivery Note for label printing."""
    dn = _get_label_source("Delivery Note", name, pos_profile)
    if dn.docstatus != 1:
        frappe.throw(_("Delivery Note must be submitted"))

    items = []
    for item in dn.items:
        items.append({
            "item_code": item.item_code,
            "item_name": item.item_name,
            "qty": item.qty,
            "uom": item.uom,
            "barcode": _get_item_barcode(item.item_code),
            "batch_no": getattr(item, "batch_no", None),
            "serial_no": getattr(item, "serial_no", None),
        })
    return items


@frappe.whitelist()
def get_bom_items(bom: str, for_qty: float = 1, pos_profile: str = None):
    """Get BOM items with quantities scaled to production batch size."""
    bom_doc = _get_label_source("BOM", bom, pos_profile)
    if bom_doc.docstatus != 1:
        frappe.throw(_("BOM must be submitted"))

    items = []
    for item in bom_doc.items:
        scaled_qty = item.qty * for_qty / (bom_doc.quantity or 1)
        items.append({
            "item_code": item.item_code,
            "item_name": item.item_name,
            "qty": round(scaled_qty, 3),
            "uom": item.uom,
            "barcode": _get_item_barcode(item.item_code),
            "batch_no": None,
            "serial_no": None,
        })
    return items


@frappe.whitelist()
def get_next_serial_numbers(naming_series: str, count: int = 1):
    """Atomically reserve the next N serial numbers from a Naming Series.

    Uses frappe.model.naming.make_autoname with DB-level locking
    to guarantee uniqueness across all POS terminals and users.

    Args:
        naming_series: ERPNext Naming Series pattern (e.g. "POS-SERIAL-.#####")
        count: Number of serial numbers to reserve (max 1000).

    Returns:
        List of numeric serial numbers.
    """
    if not naming_series:
        frappe.throw(_("Naming Series is required"))

    count = max(1, min(1000, int(count or 1)))

    numbers = []
    for _ in range(count):
        name = make_autoname(naming_series)
        parts = name.split("-")
        num = int(parts[-1]) if parts else 0
        numbers.append(num)

    return numbers
