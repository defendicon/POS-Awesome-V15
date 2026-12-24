"""Native register rewards. Never return a list of spendable card codes."""
import hashlib

import frappe

from posawesome.posawesome.api.terminal_cutover import _context, require, reward_balance


@frappe.whitelist(methods=["POST"])
def balances(opening, kind, salt, offset=0):
    from frappe.utils import nowdate
    from posawesome.posawesome.api.customers import get_customer_groups

    shift = _context(opening)
    profile = frappe.get_cached_doc("POS Profile", shift.pos_profile)
    require(kind in ("gift", "loyalty") and isinstance(salt, str) and 16 <= len(salt) <= 100)
    require(type(offset) is int and offset >= 0)
    result = {"opening": opening, "currency": profile.currency, "rows": [], "next": None}
    if profile.currency != frappe.get_cached_value("Company", shift.company, "default_currency"):
        return result
    limit = 100
    if kind == "gift":
        if not (profile.get("posa_use_gift_cards") and profile.get("posa_gift_card_liability_account")
                and frappe.has_permission("POS Gift Card", "read")):
            return result
        rows = frappe.get_list("POS Gift Card", filters={"company": shift.company, "currency": profile.currency,
            "status": "Active"}, fields=["gift_card_code", "current_balance", "expiry_date"],
            order_by="name asc", limit_start=offset, limit_page_length=limit + 1)
        for row in rows[:limit]:
            expiry = str(row.expiry_date) if row.expiry_date else None
            if expiry and expiry < nowdate():
                continue
            key = hashlib.sha256((salt + row.gift_card_code.strip().upper()).encode()).hexdigest()
            result["rows"].append({"key": key, "balance": round(float(row.current_balance or 0), 2),
                                   "expiry": expiry})
    else:
        if not frappe.has_permission("Customer", "read"):
            return result
        filters = {"disabled": 0, "loyalty_program": ["is", "set"]}
        groups = get_customer_groups(profile)
        if profile.get("customer_groups") and not groups:
            return result
        if groups:
            filters["customer_group"] = ["in", groups]
        rows = frappe.get_list("Customer", filters=filters, pluck="name",
            order_by="name asc", limit_start=offset, limit_page_length=limit + 1)
        for customer in rows[:limit]:
            if customer != profile.customer:
                info = reward_balance(shift.pos_profile, {"customer": customer})
                if info["points"] > 0 and info["factor"] > 0:
                    result["rows"].append({"key": customer, **info})
    if len(rows) > limit:
        result["next"] = offset + limit
    return result
