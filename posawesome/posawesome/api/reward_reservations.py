"""One site-wide debit owner per customer or card. No time-based takeover."""
import hashlib
import json
import secrets

import frappe

TABLE = "POS Reward Reservation"


def digest(*parts):
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()


def holder(marker):
    from posawesome.posawesome.api.terminal_cutover import _register, require
    register = _register(marker, True)
    require(register and register.state == "Active" and register.device_id)
    warehouse = frappe.get_cached_value("POS Profile", register.pos_profile, "warehouse")
    require(warehouse)
    return digest(register.device_id, register.terminal_user, register.pos_profile, warehouse)


def key(kind, code):
    return digest(kind, code.strip().casefold())


def claim(owner, keys):
    """Unique primary keys arbitrate races. A locking read sees the winning commit."""
    keys = sorted(set(keys))
    if not keys:
        return set()
    query = """SELECT name, holder FROM `tabPOS Reward Reservation`
        WHERE name IN %(keys)s ORDER BY name"""
    params = {"keys": tuple(keys)}
    seen = dict(frappe.db.sql(query, params))
    missing = [(k, owner) for k in keys if k not in seen]
    if missing:
        frappe.db.bulk_insert(TABLE, fields=["name", "holder"], values=missing, ignore_duplicates=True)
    rows = frappe.db.sql(query + " FOR UPDATE", params)
    if len(rows) != len(keys):
        frappe.throw("Reward reservation failed. Refresh the register.")
    # A balance read before a concurrent close must not be used after it.
    # Keep a fresh tombstone on every release, including repeated transfers.
    reclaim = [name for name, value in rows if value.startswith("released-") and seen.get(name) == value]
    if reclaim:
        frappe.db.sql("""UPDATE `tabPOS Reward Reservation` SET holder=%(owner)s
            WHERE name IN %(keys)s""", {"owner": owner, "keys": tuple(reclaim)})
    return set(reclaim) | {name for name, assigned in rows if assigned == owner}


def authorize(marker, kind, code):
    if not isinstance(code, str) or not code.strip():
        frappe.throw("Invalid reward reference.")
    ref = key(kind, code)
    if ref not in claim(holder(marker), [ref]):
        frappe.throw("Balance reserved by another register. Finish that register online first.")


def release(marker):
    # Only the online finish path has stopped the writer and drained its queue.
    # Offline close can already have a successor with unsent redemptions.
    release_owner(holder(marker))


def web_owner(profile, customer, request_id):
    return "web-" + digest(frappe.session.user, profile, customer, request_id)


def release_owner(owner):
    # The update stays locked until invoice commit. A rollback restores the reservation.
    frappe.db.sql("""UPDATE `tabPOS Reward Reservation` SET holder=%(token)s
        WHERE holder=%(owner)s""", {"token": "released-" + secrets.token_hex(16), "owner": owner})


def guard_web(doc, data=None):
    """Serialize browser debits with native preparation, including queued and direct submits."""
    if getattr(frappe.flags, "pos_writer", None):
        return
    data = data or {}
    cards = data.get("gift_card_redemptions") or doc.get("gift_card_redemptions") or []
    refs = {key("gift", row.get("gift_card_code")) for row in cards
            if row.get("gift_card_code")}
    # Gift-only checkout must never release an unused offline loyalty permit.
    request_id = None
    if doc.get("redeem_loyalty_points") or doc.get("loyalty_amount") or doc.get("loyalty_points"):
        refs.add(key("loyalty", doc.get("customer")))
        request_id = doc.get("posa_client_request_id")
    if not refs:
        return
    owner = web_owner(doc.get("pos_profile"), doc.get("customer"), request_id or secrets.token_hex(16))
    if claim(owner, refs) != refs:
        frappe.throw("Rewards reserved on another register or invoice. Remove redemption or sync and release there first.")
    release_owner(owner)
