"""Bounded, profile-scoped changes for native terminals."""

import hashlib

import frappe

from . import terminal_journal as journal
from .terminal_delta import authorized


@frappe.whitelist(methods=["POST"])
def checkpoint(opening, pos_profile):
    authorized(opening, {"pos_profile": pos_profile})
    if not journal.installed():
        return {"fallback": True}
    return journal.checkpoint_state()


@frappe.whitelist(methods=["POST"])
def changes(opening, pos_profile, epoch, start, end, position):
    from posawesome.posawesome.api.terminal_cutover import require

    profile = authorized(opening, {"pos_profile": pos_profile})
    require(isinstance(position, list) and len(position) == 2 and
            all(type(v) is int and v >= 0 for v in [start, end, *position]) and
            start <= position[0] <= end and end - start <= 256)
    events = journal.window(epoch, start, end, position)
    if events is None or any(row[2] == "reset" for row in events):
        return {"reset": True}
    result = project(profile.as_dict(), events[:100])
    result["next"] = list(events[99][:2]) if len(events) > 100 else None
    return result


def project(profile, events):
    from .stock import _resolve_warehouses

    keys = {k: set() for k in ("items", "stock", "customers", "prices", "rules")}
    reload = set()
    warehouses = set(_resolve_warehouses(profile)) if any(e[2] == "stock" for e in events) else set()
    for _, _, kind, key, related in events:
        if kind == "stock" and related not in warehouses:
            continue
        if kind in ("currencies", "payments"):
            reload.add(kind)
            if kind == "payments":
                reload.add("currencies")
        elif key:
            keys[kind].add(key)
    master = set(keys["items"])
    keys["stock"].update(master)
    keys["items"].update(keys["stock"])
    keys["items"].update(e[4] for e in events if e[2] == "prices" and e[4])
    rows = {k: [] for k in keys}
    if keys["items"]:
        from ..item_processing.search import terminal_items
        from .items import checkout_rows
        from .common import _serialize_profile
        found = terminal_items(_serialize_profile({**profile, "posa_use_server_cache": 0}), sorted(keys["items"]))
        rows["items"] = checkout_rows(found) if found else []
    if keys["customers"]:
        from ..customers import customer_rows, get_customer_groups
        filters = {"disabled": 0, "name": ["in", sorted(keys["customers"])]}
        groups = get_customer_groups(profile)
        if groups:
            filters["customer_group"] = ["in", groups]
        rows["customers"] = customer_rows(filters, len(keys["customers"]))
    if keys["stock"]:
        from .stock import _collect_stock_rows, stock_changes
        bins = _collect_stock_rows(profile, None, None, len(keys["stock"]), sorted(keys["stock"]))
        rows["stock"] = [c["data"] for c in stock_changes(bins, profile.get("warehouse"))]
    if profile.get("posa_display_items_in_stock"):
        master.update(keys["stock"])
    if master or keys["customers"] or keys["prices"]:
        from .item_prices import ITEM_PRICE_FIELDS, _profile_price_lists
        lists, _ = _profile_price_lists(profile)
        # Rehydrate prices previously excluded by the terminal's item/customer filters.
        conditions = {"name": keys["prices"], "item_code": master, "customer": keys["customers"]}
        if lists:
            rows["prices"] = frappe.get_all(
                "Item Price", fields=ITEM_PRICE_FIELDS,
                filters={"price_list": ["in", lists], "selling": 1},
                or_filters={k: ["in", sorted(v)] for k, v in conditions.items() if v},
                limit_page_length=2001,
            )
            if len(rows["prices"]) > 2000:
                return {"reset": True}
    if keys["rules"]:
        from .pricing_rules import _pricing_rule_fields, _serialize_rows
        rules = frappe.get_all(
            "Pricing Rule", fields=_pricing_rule_fields(),
            filters={"name": ["in", sorted(keys["rules"])], "company": profile["company"],
                     "selling": 1, "disable": 0},
        )
        rows["rules"] = [c["data"] for c in _serialize_rows(rules)]
    # A revoked customer or moved rule must disappear without exposing its name.
    removed = {}
    for kind, ids in keys.items():
        field = {"items": "item_code", "stock": "item_code", "rules": "rule_name"}.get(kind, "name")
        missing = ids.difference(r[field] for r in rows[kind])
        removed[kind] = [hashlib.sha256(key.encode()).hexdigest() for key in sorted(missing)]
    return {"rows": rows, "removed": removed, "reload": sorted(reload)}
