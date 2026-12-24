"""Web checkout may reserve one loyalty redemption before losing connectivity."""
import json

import frappe

from posawesome.posawesome.api import reward_reservations as reservations
from posawesome.posawesome.api.terminal_cutover import _context, require, reward_balance


@frappe.whitelist(methods=["POST"])
def reserve(opening, customer, request_id, operation="reserve"):
    require(isinstance(opening, str) and opening)
    shift = _context(opening)
    require(not shift.posa_register_session and isinstance(request_id, str) and 16 <= len(request_id) <= 140)
    require(isinstance(customer, str) and customer and operation in ("reserve", "release"))
    owner = reservations.web_owner(shift.pos_profile, customer, request_id)
    if operation == "release":
        reservations.release_owner(owner)
        return {"released": True}
    ref = reservations.key("loyalty", customer)
    if ref not in reservations.claim(owner, [ref]):
        frappe.throw("Loyalty points are reserved on another register or invoice.")
    info = reward_balance(shift.pos_profile, {"customer": customer})
    require(info["points"] > 0 and info["factor"] > 0)
    return {**info, "profile": shift.pos_profile, "opening": opening, "request_id": request_id}


@frappe.whitelist(methods=["POST"])
def check(opening, customer, request_id, loyalty=False, cards=None):
    """Reject conflicts before the browser persists a recoverable submission intent."""
    require(isinstance(opening, str) and opening)
    shift = _context(opening)
    require(not shift.posa_register_session and isinstance(request_id, str) and request_id)
    if isinstance(cards, str):
        cards = json.loads(cards)
    require(isinstance(cards, list) and len(cards) <= 100)
    refs = {reservations.key("gift", code) for code in cards if isinstance(code, str) and code.strip()}
    if loyalty in (1, True, "1", "true"):
        require(isinstance(customer, str) and customer)
        refs.add(reservations.key("loyalty", customer))
    owner = reservations.web_owner(shift.pos_profile, customer, request_id)
    for ref in sorted(refs):
        current = frappe.db.get_value(reservations.TABLE, ref, "holder")
        if current and current != owner and not current.startswith("released-"):
            frappe.throw("Balance reserved on another register or invoice. Remove the redemption or release it first.")
    return {"available": True}
