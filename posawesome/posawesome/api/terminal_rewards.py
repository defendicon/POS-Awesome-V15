"""Native register rewards. Never return a list of spendable card codes."""
import hashlib

import frappe

from posawesome.posawesome.api.terminal_cutover import _context, require, reward_balance


@frappe.whitelist(methods=["POST"])
def balances(opening, kind, salt, offset=0, terminal=None):
    from posawesome.posawesome.api import reward_reservations as reservations
    from posawesome.posawesome.api.terminal_cutover import _writer, _read
    from frappe.utils import nowdate
    from posawesome.posawesome.api.customers import get_customer_groups

    shift = _context(opening)
    marker = _writer(opening, shift.user, shift.pos_profile, terminal, _read(opening, True))
    require(marker and marker == shift.posa_register_session)
    owner = reservations.holder(marker)
    profile = frappe.get_cached_doc("POS Profile", shift.pos_profile)
    require(kind in ("gift", "loyalty") and isinstance(salt, str) and 16 <= len(salt) <= 100)
    require(type(offset) is int and offset >= 0)
    result = {"reservation": 1, "marker": marker, "opening": opening, "currency": profile.currency, "rows": [], "next": None}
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
        owned = reservations.claim(owner, [reservations.key(kind, r.gift_card_code) for r in rows[:limit]
                                           if not r.expiry_date or str(r.expiry_date) >= nowdate()])
        for row in rows[:limit]:
            if reservations.key(kind, row.gift_card_code) not in owned:
                continue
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
        owned = reservations.claim(owner, [reservations.key(kind, row["key"]) for row in result["rows"]])
        result["rows"] = [r for r in result["rows"] if reservations.key(kind, r["key"]) in owned]
    if len(rows) > limit:
        result["next"] = offset + limit
    return result


def funding_policy(profile):
    if not (profile.get("posa_use_gift_cards") and profile.get("posa_gift_card_liability_account")
            and frappe.has_permission("POS Gift Card", "read")):
        return None
    company = profile.get("company")
    source = profile.get("posa_default_source_account") or frappe.get_cached_value("Company", company, "default_cash_account")
    liability = profile.get("posa_gift_card_liability_account")
    currency = profile.get("currency")
    mode = profile.get("posa_cash_mode_of_payment") or "Cash"
    if (not source or source == liability or currency != frappe.get_cached_value("Company", company, "default_currency")
            or not any(row.get("mode_of_payment") == mode for row in profile.get("payments") or [])):
        return None
    for account in (source, liability):
        if (frappe.get_cached_value("Account", account, "company") != company
                or frappe.get_cached_value("Account", account, "account_currency") != currency):
            return None
    if frappe.get_cached_value("Account", source, "account_type") != "Cash":
        return None
    return dict(source=source, liability=liability, mode=mode, currency=currency)


@frappe.whitelist(methods=["POST"])
def fund(opening, terminal, token, captured, request_id, operation, code, amount, policy, expiry=None):
    import re
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from frappe.utils import get_datetime, get_system_timezone, getdate
    from posawesome.posawesome.api import gift_cards
    from posawesome.posawesome.api.offline_cashier import validate_offline_cashier
    from posawesome.posawesome.api.pos_access import user_can_manage_pos
    from posawesome.posawesome.api.terminal_cutover import _read, _writer

    shift = _context(opening)
    marker = _writer(opening, shift.user, shift.pos_profile, terminal, _read(opening, True))
    require(marker and marker == shift.posa_register_session)
    cashier = validate_offline_cashier(token, shift.pos_profile, captured, require_supervisor=True)
    require(cashier and user_can_manage_pos(cashier))
    profile = frappe.get_cached_doc("POS Profile", shift.pos_profile)
    require(policy and policy == funding_policy(profile))
    when = datetime.fromisoformat(captured.replace("Z", "+00:00")).astimezone(
        ZoneInfo(get_system_timezone())).replace(tzinfo=None)
    require(when >= get_datetime(shift.period_start_date))
    require(operation in ("Issue", "Top Up") and isinstance(request_id, str)
            and re.fullmatch(r"[a-zA-Z0-9-]{32,80}", request_id))
    require(type(amount) in (float, int) and 0 < amount < float("inf") and round(amount, 2) == amount)
    require(isinstance(code, str) and 0 < len(code) <= 140 and code == code.strip().upper())
    from posawesome.posawesome.api.reward_reservations import authorize
    authorize(marker, "gift", code)
    previous = frappe.db.get_value("POS Gift Card Transaction", {"offline_request": request_id},
        ["parent", "transaction_type", "amount", "reference_name", "cashier"], as_dict=True, for_update=True)
    if previous:
        require(previous.parent == code and previous.transaction_type == operation and previous.amount == amount
                and previous.reference_name == opening and previous.cashier == cashier)
    else:
        funding = {"id": request_id, "opening": opening, "when": when}
        if operation == "Issue":
            require(re.fullmatch(r"GC-[A-F0-9]{32}", code) and (not expiry or getdate(expiry) > when.date()))
            gift_cards._issue(profile, shift.company, cashier, amount, code, expiry or None, profile.currency, funding)
        else:
            card = frappe.db.get_value("POS Gift Card", code, ["currency", "expiry_date"], as_dict=True, for_update=True)
            require(card and card.currency == profile.currency and (not card.expiry_date or getdate(card.expiry_date) >= when.date()))
            gift_cards._top_up(profile, shift.company, cashier, code, amount, funding)
    return {"opening": opening, "id": request_id, "amount": amount, "currency": profile.currency}
