import frappe

from posawesome.posawesome.api.invoice_processing.utils import get_price_list_currency
from posawesome.posawesome.api.offline_sync.common import (
    _build_response,
    _max_timestamp,
    _normalize_timestamp,
)
from posawesome.posawesome.api.pos_access import get_authorized_pos_profile
from posawesome.posawesome.api.utilities import (
    get_pos_profile_tax_inclusive,
    get_selling_price_lists,
)
from posawesome.posawesome.settings.runtime import LAYOUT_FLAGS, checkout_profile

SYNC_SCHEMA_VERSION = "2026-04-09"


def _coerce_limit(value, default=100, maximum=1000):
    try:
        resolved = int(value or default)
    except (TypeError, ValueError):
        resolved = default
    return max(1, min(resolved, maximum))


def _should_include(modified, watermark):
    modified = _normalize_timestamp(modified)
    watermark = _normalize_timestamp(watermark)
    if not watermark:
        return True
    if not modified:
        return True
    return modified > watermark


@frappe.whitelist()
def sync_bootstrap_config(
    pos_profile=None,
    watermark=None,
    limit=100,
    schema_version=None,
    include_checkout=False,
):
    if schema_version and schema_version != SYNC_SCHEMA_VERSION:
        return _build_response(full_resync_required=True)

    profile = get_authorized_pos_profile(pos_profile)
    if not profile:
        frappe.throw("pos_profile is required")

    resolved_limit = _coerce_limit(limit)
    profile_name = profile.get("name")
    profile_modified = _normalize_timestamp(profile.get("modified"))
    selected_price_list = profile.get("selling_price_list")

    price_list_rows = (
        frappe.get_all(
            "Price List",
            filters={"selling": 1},
            fields=["name", "modified"],
            order_by="name asc",
        )
        or []
    )
    price_lists = [row.get("name") for row in price_list_rows if row.get("name")]
    if not price_lists:
        price_lists = [row.get("name") for row in (get_selling_price_lists() or []) if row.get("name")]

    if selected_price_list and selected_price_list not in price_lists:
        price_lists.append(selected_price_list)

    price_list_modified = _max_timestamp(
        [row.get("modified") for row in price_list_rows],
        profile_modified,
    )

    changes = []

    if _should_include(profile_modified, watermark):
        checkout_profile(profile)
        allowed = set(profile.meta.get_permitted_fieldnames(with_virtual_fields=False))
        layout = {key: profile.get(key) for key in sorted(LAYOUT_FLAGS & allowed)}
        changes.append(
            {
                "key": "bootstrap_config",
                "modified": profile_modified,
                "data": {
                    "profile_name": profile_name,
                    "company": profile.get("company"),
                    "tax_inclusive": get_pos_profile_tax_inclusive(profile_name),
                    "profile_modified": profile_modified,
                    "layout": layout,
                    **({"checkout": _checkout_settings(profile)} if include_checkout in (1, "1", True) else {}),
                },
            }
        )

    if _should_include(price_list_modified, watermark):
        changes.append(
            {
                "key": "price_list_meta",
                "modified": price_list_modified,
                "data": {
                    "price_lists": price_lists,
                    "selected_price_list": selected_price_list,
                    "price_list_currency": (
                        get_price_list_currency(selected_price_list) if selected_price_list else None
                    ),
                },
            }
        )

    has_more = len(changes) > resolved_limit
    if has_more:
        changes = changes[:resolved_limit]

    next_watermark = _max_timestamp(profile_modified, price_list_modified)
    return _build_response(
        changes=changes,
        deleted=[],
        next_watermark=next_watermark,
        has_more=has_more,
    )


def _checkout_settings(profile):
    """Only include the authorized profile's template for native cash checkout."""
    from frappe.utils import get_system_timezone

    from posawesome.posawesome.api.item_sale_controls import resolve_sale_floor_policy
    from frappe.utils import cint

    template = profile.get("taxes_and_charges")
    taxes = []
    if template:
        doc = frappe.get_cached_doc("Sales Taxes and Charges Template", template)
        if doc.company != profile.get("company") or doc.disabled:
            frappe.throw("Invalid POS tax template")
        fields = ("charge_type", "account_head", "description", "rate", "included_in_print_rate", "cost_center")
        taxes = [{key: row.get(key) for key in fields} for row in doc.taxes]
    return {
        "terminal_version": 9,
        "printer": profile.get("posa_qz_printer_name") or "",
        "floor": resolve_sale_floor_policy(profile.get("name")),
        "credit": bool(cint(profile.get("posa_allow_credit_sale"))),
        "returns": bool(cint(profile.get("posa_allow_return"))),
        "exchange": bool(cint(profile.get("posa_allow_item_exchange"))),
        "orders": bool(cint(profile.get("custom_allow_select_sales_order")
                            if profile.get("custom_allow_select_sales_order") is not None
                            else profile.get("posa_allow_sales_order"))),
        "partial": bool(cint(profile.get("posa_allow_partial_payment"))),
        "whole_uoms": frappe.get_all("UOM", filters={"must_be_whole_number": 1}, pluck="name"),
        "payment_types": {
            row.name: row.type for row in frappe.get_all(
                "Mode of Payment", fields=["name", "type"],
                filters={"enabled": 1, "name": ["in", [
                    payment.get("mode_of_payment") for payment in profile.get("payments") or []
                ]]},
            )
        },
        "timezone": get_system_timezone(),
        "precision": int(frappe.db.get_single_value("System Settings", "currency_precision") or 2),
        "template": template,
        "taxes": taxes,
    }
