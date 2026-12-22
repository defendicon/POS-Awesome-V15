"""Compare authorized native catalog pages without changing the web sync contract."""

import hashlib
import json

import frappe


def compact_page(response, known, previous=None):
    # Each reference includes the stable identity and all returned values, not just modified.
    # Missing identities disappear when the client publishes the completed generation.
    known = set(known)
    packed = []
    for change in response["changes"]:
        raw = json.dumps([change["key"], change["data"]], default=str, sort_keys=True,
                         ensure_ascii=False, separators=(",", ":"))
        digest = hashlib.sha256(raw.encode()).hexdigest()
        packed.append({"digest": digest} if digest in known else
                      {"digest": digest, "key": change["key"], "data": change["data"]})
    fingerprint = hashlib.sha256("".join(r["digest"] for r in packed).encode()).hexdigest()
    if previous and previous != fingerprint:
        return {"compare_rows": True}
    return {**response, "changes": [] if previous else packed, "delta_version": 1,
            "page_digest": fingerprint, "unchanged": bool(previous)}


def authorized(opening, params):
    from posawesome.posawesome.api.terminal_cutover import require
    from posawesome.posawesome.api.shifts import _open_vouchers
    from posawesome.posawesome.api.pos_access import get_authenticated_pos_user, get_authorized_pos_profile
    require(isinstance(opening, str) and opening)
    shifts = _open_vouchers(get_authenticated_pos_user(), opening)
    require(shifts)
    shift = shifts[0]
    require(opening == shift.name and isinstance(params, dict))
    profile = get_authorized_pos_profile(shift.pos_profile, company=shift.company)
    require(params.get("pos_profile") == shift.pos_profile)
    return profile


@frappe.whitelist(methods=["POST"])
def page(opening, resource, params, known, previous=None):
    from posawesome.posawesome.api.terminal_cutover import require
    from .items import sync_items
    from .customers import sync_customers
    from .item_prices import sync_item_prices
    from .stock import sync_stock
    from .payment_methods import sync_payment_method_currencies
    from .pricing_rules import sync_pricing_rules
    from .currencies import sync_currency_scope

    profile = authorized(opening, params)
    require(isinstance(known, list) and len(known) <= 600 and
            all(isinstance(key, str) and len(key) == 64 for key in known))
    methods = {"items": sync_items, "customers": sync_customers, "prices": sync_item_prices,
               "stock": sync_stock, "payments": sync_payment_method_currencies,
               "rules": sync_pricing_rules, "currencies": sync_currency_scope}
    require(isinstance(resource, str) and resource in methods)
    args = {"pos_profile": params["pos_profile"], "schema_version": params.get("schema_version")}
    if resource != "payments":
        args["limit"] = 200
        if resource in ("prices", "rules", "currencies"):
            offset = params.get("offset", 0)
            require(type(offset) is int and offset >= 0)
            args["offset"] = offset
        elif params.get("start_after"):
            require(isinstance(params["start_after"], str))
            args["start_after"] = params["start_after"]
    if resource == "items":
        args.update(price_list=profile.get("selling_price_list"), customer=profile.get("customer"),
                    include_checkout=1)
    if resource == "currencies":
        args["currency_pairs"] = params.get("currency_pairs")
    return compact_page(methods[resource](**args), known, previous)
