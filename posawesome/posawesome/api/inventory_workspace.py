"""Permission-scoped stock browsing for the operational workspace."""

import frappe
from frappe import _
from frappe.utils import cint

from posawesome.posawesome.api.pos_access import get_authenticated_pos_user

PAGE_SIZE = 40


def can_browse_inventory(user):
    return all(frappe.has_permission(doctype, "read", user=user) for doctype in ("Warehouse", "Item", "Bin"))


def _company(company):
    user = get_authenticated_pos_user()
    if not can_browse_inventory(user):
        frappe.throw(_("Inventory requires Item, Warehouse and Bin read access."), frappe.PermissionError)
    frappe.get_doc("Company", company).check_permission("read")


def _can_view_report(name):
    report = frappe.get_cached_doc("Report", name)
    return bool(report.is_permitted() and frappe.has_permission(report.ref_doctype, "report"))


@frappe.whitelist()
def get_inventory_context(company):
    _company(company)
    warehouses = frappe.get_list(
        "Warehouse", filters={"company": company, "disabled": 0, "is_group": 0},
        pluck="name", order_by="name asc", limit_page_length=0,
    )
    return {
        "warehouses": warehouses,
        "can_create_item": bool(frappe.has_permission("Item", "create")),
        "can_create_stock_entry": bool(frappe.has_permission("Stock Entry", "create")),
        "can_create_reconciliation": bool(frappe.has_permission("Stock Reconciliation", "create")),
        "can_view_ledger": _can_view_report("Stock Ledger"),
        "can_view_sales_history": _can_view_report("Item-wise Sales Register"),
        "can_view_purchase_history": _can_view_report("Item-wise Purchase Register"),
    }


def _warehouse(company, warehouse):
    _company(company)
    location = frappe.get_doc("Warehouse", warehouse)
    location.check_permission("read")
    if location.company != company or location.disabled or location.is_group:
        frappe.throw(_("Select an enabled warehouse in this company."), frappe.PermissionError)
    return location


@frappe.whitelist()
def list_stock(company, warehouse, search=None, start=0, low_stock_only=0):
    _warehouse(company, warehouse)
    search = (search or "").strip()
    start = max(0, int(start))
    items = frappe.get_list(
        "Item", filters={"disabled": 0, "is_stock_item": 1},
        or_filters=[["Item", field, "like", f"%{search}%"] for field in ("name", "item_name")] if search else None,
        fields=["name", "item_name", "stock_uom", "has_batch_no", "has_serial_no"],
        order_by="name asc", start=start, page_length=PAGE_SIZE + 1,
    )
    page = items[:PAGE_SIZE]
    bins = {
        row.item_code: row for row in frappe.get_list(
            "Bin", filters={"warehouse": warehouse, "item_code": ("in", [row.name for row in page])},
            fields=["item_code", "actual_qty", "projected_qty", "reserved_qty"], limit_page_length=0,
        )
    } if page else {}
    low_stock_only = bool(cint(low_stock_only))
    return {
        "items": [
            {**row, "stock": bins.get(row.name)}
            for row in page
            if not low_stock_only or (row.name in bins and bins[row.name].get("projected_qty") is not None
                                      and bins[row.name].projected_qty <= 0)
        ],
        "next_start": start + PAGE_SIZE if len(items) > PAGE_SIZE else None,
    }


@frappe.whitelist()
def get_item_stock_detail(company, warehouse, item_code):
    _warehouse(company, warehouse)
    item = frappe.get_doc("Item", item_code)
    item.check_permission("read")
    if not item.is_stock_item:
        frappe.throw(_("Select a stock item."))
    item.apply_fieldlevel_read_permissions()
    reorder = [
        {"warehouse": row.warehouse, "level": row.warehouse_reorder_level,
         "quantity": row.warehouse_reorder_qty}
        for row in item.get("reorder_levels") or []
        if row.warehouse == warehouse and row.warehouse_group in (None, "", warehouse)
    ]
    return {
        "reorder": reorder,
        "barcodes": [
            {"barcode": row.barcode, "uom": row.uom} for row in item.get("barcodes") or []
        ],
        "prices": frappe.get_list(
            "Item Price", filters={"item_code": item_code, "customer": ("is", "not set"),
                                   "supplier": ("is", "not set")},
            fields=["name", "price_list", "currency", "price_list_rate", "uom", "valid_from", "valid_upto"],
            order_by="price_list asc, valid_from desc, name asc", page_length=30,
        ) if frappe.has_permission("Item Price", "read") else None,
        "serials": frappe.get_list(
            "Serial No", filters={"item_code": item_code, "warehouse": warehouse, "company": company},
            fields=["name", "batch_no", "status"], order_by="name asc", page_length=30,
        ) if item.has_serial_no and frappe.has_permission("Serial No", "read") else None,
        "batches": _readable_batches(item_code, warehouse) if item.has_batch_no
        and frappe.has_permission("Batch", "read") else None,
    }


def _readable_batches(item_code, warehouse):
    from erpnext.stock.doctype.batch.batch import get_batch_qty

    quantities = {}
    for row in get_batch_qty(item_code=item_code, warehouse=warehouse, for_stock_levels=True):
        name = row.get("batch_no")
        if name:
            quantities[name] = quantities.get(name, 0) + (row.get("qty") or 0)
    if not quantities:
        return []
    rows = frappe.get_list(
        "Batch", filters={"item": item_code, "name": ("in", sorted(quantities))},
        fields=["name", "expiry_date", "disabled"], order_by="expiry_date asc, name asc",
        page_length=30,
    )
    return [{**row, "quantity": quantities[row.name]} for row in rows]
