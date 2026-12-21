import frappe
from frappe.query_builder import DocType
from frappe.query_builder.functions import Max

from posawesome.posawesome.api.item_processing.stock import get_bulk_stock_availability
from posawesome.posawesome.api.offline_sync.common import (
    _build_response,
    _max_timestamp,
    _normalize_timestamp,
    _resolve_profile,
)

SYNC_SCHEMA_VERSION = "2026-04-09"


def _coerce_limit(value, default=200, maximum=2000):
    try:
        resolved = int(value or default)
    except (TypeError, ValueError):
        resolved = default
    return max(1, min(resolved, maximum))


def _resolve_warehouses(profile):
    warehouse = profile.get("warehouse")
    if not warehouse:
        return []
    is_group = 0
    if getattr(frappe, "db", None):
        is_group = frappe.db.get_value("Warehouse", warehouse, "is_group")
    if is_group and getattr(frappe.db, "get_descendants", None):
        return frappe.db.get_descendants("Warehouse", warehouse) or []
    return [warehouse]


def _collect_stock_rows(profile, watermark, start_after, limit, codes=None):
    warehouses = _resolve_warehouses(profile)
    if not warehouses:
        return []

    # Group before limiting so multiple child warehouses consume one slot per item.
    bins = DocType("Bin")
    query = (
        frappe.qb.from_(bins)
        .select(bins.item_code, Max(bins.modified).as_("modified"))
        .where(bins.warehouse.isin(warehouses))
    )
    if codes is not None:
        query = query.where(bins.item_code.isin(codes))
    if watermark:
        query = query.where(bins.modified > watermark)
    if start_after:
        query = query.where(bins.item_code > start_after)

    return query.groupby(bins.item_code).orderby(bins.item_code).limit(limit).run(as_dict=True)


def stock_changes(rows, warehouse):
    stock_rows = [
        {
            "item_code": row.get("item_code"),
            "warehouse": warehouse,
        }
        for row in rows
        if row.get("item_code") and warehouse
    ]
    stock_map = get_bulk_stock_availability(stock_rows)

    changes = []
    for row in rows:
        item_code = row.get("item_code")
        if not item_code or not warehouse:
            continue
        changes.append(
            {
                "key": f"stock::{item_code}",
                "modified": row.get("modified"),
                "data": {
                    "item_code": item_code,
                    "warehouse": warehouse,
                    "actual_qty": stock_map.get((item_code, warehouse, ""), 0.0),
                },
            }
        )

    return changes


@frappe.whitelist()
def sync_stock(
    pos_profile=None,
    watermark=None,
    start_after=None,
    limit=200,
    schema_version=None,
):
    if schema_version and schema_version != SYNC_SCHEMA_VERSION:
        return _build_response(full_resync_required=True)

    profile = _resolve_profile(pos_profile)
    if not profile:
        frappe.throw("pos_profile is required")

    resolved_limit = _coerce_limit(limit)
    fetch_limit = resolved_limit + 1
    warehouse = profile.get("warehouse")
    rows = _collect_stock_rows(profile, watermark, start_after, fetch_limit)
    has_more = len(rows) > resolved_limit
    rows = rows[:resolved_limit]

    changes = stock_changes(rows, warehouse)
    next_watermark = _max_timestamp(
        watermark,
        [row.get("modified") for row in rows],
    )
    return _build_response(
        changes=changes,
        deleted=[],
        next_watermark=next_watermark,
        has_more=has_more,
    )
