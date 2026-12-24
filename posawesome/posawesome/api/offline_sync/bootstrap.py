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


def _terminal_promotions(profile, offers):
    """Sync eligible offer rules and lookup digests. Never distribute gift card codes."""
    import hashlib
    import secrets

    rules = {}
    fields = ("name", "title", "apply_on", "item", "brand", "item_group", "offer", "coupon_based",
              "min_qty", "max_qty", "min_amt", "max_amt", "valid_from", "valid_upto", "discount_type",
              "discount_amount", "discount_percentage", "given_qty", "apply_type", "apply_item_code",
              "replace_item", "replace_cheapest_item", "is_recursive", "rate", "apply_recursion_over", "recurse_for", "round_free_qty")
    for offer in offers:
        if not offer.get("promo_source") and offer.get("offer") in ("Grand Total", "Give Product"):
            rules[offer["name"]] = {key: offer.get(key) for key in fields}
    salt = secrets.token_hex(16)
    coupons = {}
    if any(o.get("coupon_based") for o in rules.values()) and frappe.has_permission("POS Coupon", "read"):
        rows = frappe.get_list("POS Coupon", filters={"company": profile.get("company"), "coupon_type": "Promotional",
                               "pos_offer": ["in", list(rules)]}, fields=["coupon_code", "pos_offer", "customer",
                               "valid_from", "valid_upto", "maximum_use", "used", "one_use"], limit_page_length=0)
        for row in rows:
            if not row.coupon_code or (row.maximum_use and (row.used or 0) >= row.maximum_use):
                continue
            key = hashlib.sha256((salt + row.coupon_code.strip().upper()).encode()).hexdigest()
            coupons[key] = {k: row.get(k) for k in ("pos_offer", "customer", "valid_from", "valid_upto",
                                                   "maximum_use", "used", "one_use")}
    return {"rules": list(rules.values()), "coupons": coupons, "salt": salt}


def _offline_cash_policy(profile):
    if not profile.get("posa_enable_cash_movement"):
        return None
    if not all(frappe.has_permission("POS Cash Movement", action) for action in ("read", "create", "submit")):
        return None
    from posawesome.posawesome.api.cash_movement.service import get_cash_movement_context
    config = get_cash_movement_context(profile.get("name"))
    if not config["default_source_account"] or config["currency"] != frappe.get_cached_value(
            "Company", profile.get("company"), "default_currency"):
        return None
    accounts = config["allowed_expense_accounts"] or [config["default_expense_account"]]
    return {"mode": config["cash_mode_of_payment"] or "Cash", "currency": config["currency"],
            "expense": bool(config["allow_pos_expense"] and any(accounts)),
            "deposit": bool(config["allow_cash_deposit"] and config["back_office_cash_account"]),
            "accounts": [account for account in accounts if account],
            "source": config["default_source_account"], "destination": config["back_office_cash_account"],
            "limit": config["cash_movement_max_amount"] or 0}


def _checkout_settings(profile):
    """Only include the authorized profile's template for native cash checkout."""
    from frappe.utils import get_system_timezone

    from posawesome.posawesome.api.item_sale_controls import resolve_sale_floor_policy
    from posawesome.posawesome.api.offers import get_offers
    from frappe.utils import cint

    template = profile.get("taxes_and_charges")
    taxes = []
    if template:
        doc = frappe.get_cached_doc("Sales Taxes and Charges Template", template)
        if doc.company != profile.get("company") or doc.disabled:
            frappe.throw("Invalid POS tax template")
        fields = ("charge_type", "account_head", "description", "rate", "included_in_print_rate", "cost_center")
        taxes = [{key: row.get(key) for key in fields} for row in doc.taxes]
    from posawesome.posawesome.api.invoice_processing.utils import _get_return_validity_settings
    validity, days = _get_return_validity_settings(profile.get("name"))
    funding = None
    if profile.get("posa_use_gift_cards"):
        from posawesome.posawesome.api.terminal_rewards import funding_policy
        funding = funding_policy(profile)
    promotions = _terminal_promotions(profile, get_offers(profile.get("name")))
    return {
        "terminal_version": 14,
        "reward_snapshot": 2,
        "gift_funding": funding,
        "offline_cash": _offline_cash_policy(profile),
        "return_days": days if validity else None,
        "promotions": promotions,
        "offers": [{"name": o["name"], "title": o["title"] or o["name"]}
                   for o in promotions["rules"] if not cint(o["coupon_based"])],
        "change_date": bool(cint(profile.get("posa_allow_change_posting_date"))),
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
