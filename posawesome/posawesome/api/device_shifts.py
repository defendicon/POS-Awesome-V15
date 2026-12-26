"""One official opening per native register session, with ERPNext reconciliation."""
from datetime import datetime
from zoneinfo import ZoneInfo
import math
import re
import secrets

import frappe

from posawesome.posawesome.api.pos_access import get_authenticated_pos_user, get_authorized_pos_profile
from posawesome.posawesome.api.terminal_cutover import (
    _change_register, _context, _device_id, _read, _register, _writer, require,
)


def _profile_modes(profile):
    return list(dict.fromkeys(p.mode_of_payment for p in profile.payments if p.mode_of_payment))


def _amount(value):
    require(type(value) in (float, int) and math.isfinite(value) and value >= 0)
    return value


def _capture(event, profile):
    from frappe.utils import get_system_timezone
    from posawesome.posawesome.api.offline_cashier import validate_offline_cashier

    require(isinstance(event, dict))
    captured = event.get("at")
    require(validate_offline_cashier(event.get("token"), profile, captured))
    return datetime.fromisoformat(captured.replace("Z", "+00:00")).astimezone(
        ZoneInfo(get_system_timezone())).replace(tzinfo=None)


def _response(shift, marker):
    from posawesome.posawesome.api.shifts import update_opening_shift_data

    require(shift.posa_register_session == marker)
    data = {"offline_shifts": True, "pos_opening_shift": shift, "device_registers": True, "register": marker}
    update_opening_shift_data(data, shift.pos_profile)
    return data


def _recovery_status(user, marker, device):
    # Missing registry data is not evidence that the underlying shift ended.
    # Never silently re-enable a retired writer or create a second live opening.
    shift = frappe.db.get_value("POS Opening Shift", {"posa_register_session": marker},
        ["name", "user", "pos_profile", "status", "docstatus", "pos_closing_shift"], as_dict=True)
    if shift:
        require(shift.user == user)
        if device:
            require(device.opening == shift.name and device.pos_profile == shift.pos_profile)
        if not (shift.docstatus == 2 or (shift.status == "Closed" and shift.pos_closing_shift)):
            return None
    elif device:
        return None
    return {"marker": marker, "user": user, "opening": shift.name if shift else None,
            "state": device.state if device else "Missing"}


def native_context(user, register=None):
    from frappe.sessions import get_csrf_token
    from posawesome.posawesome.api.shifts import get_opening_dialog_data

    device = _register(register) if register else None
    if device:
        require(device.terminal_user == user)
        if device.state == "Active":
            return _response(_context(device.opening), register)
        require(device.state in ("Finished", "Retired"))
    choices = []
    for row in get_opening_dialog_data()["pos_profiles_data"]:
        profile = get_authorized_pos_profile(row.name, company=row.company)
        choices.append({"name": row.name, "company": row.company, "warehouse": profile.warehouse,
                        "modes": _profile_modes(profile),
                        "currency": frappe.get_cached_value("Company", row.company, "default_currency")})
    result = {"profiles": choices, "csrf_token": get_csrf_token(),
              "finished": register if device and device.state == "Finished" else None}
    if register:
        result["recovery"] = _recovery_status(user, register, device)
    return result


@frappe.whitelist(methods=["POST"])
def open_shift(marker, terminal, device, pos_profile, balances, offline=None):
    from posawesome.posawesome.api.shifts import _create_opening

    user = get_authenticated_pos_user()
    require(isinstance(pos_profile, str) and isinstance(balances, dict))
    profile = get_authorized_pos_profile(pos_profile)
    modes = _profile_modes(profile)
    require(modes and set(balances) == set(modes))
    details = [{"mode_of_payment": mode, "amount": _amount(balances[mode])} for mode in modes]
    require(isinstance(device, str) and re.fullmatch(r"[a-zA-Z0-9-]{32,100}", device))
    digest = _device_id(terminal)
    # Serialize concurrent retries before allocating an opening number.
    frappe.db.get_value("User", user, "name", for_update=True)
    previous = _register(marker, True)
    if previous:
        require(previous.state == "Active" and previous.terminal_user == user and previous.device_id == device
                and previous.pos_profile == pos_profile and secrets.compare_digest(previous.terminal, digest))
        return _response(_context(previous.opening), marker)
    if offline is not None:
        started = _capture(offline, pos_profile)
        parent = _register(offline.get("previous"), True)
        require(parent and parent.terminal_user == user and parent.device_id == device
                and parent.pos_profile == pos_profile and parent.state == "Finished")
        data = _create_opening(pos_profile, profile.company, details, marker, started=started)
        require(data["pos_opening_shift"].name == "POSA-OFF-" + marker)
    else:
        data = _create_opening(pos_profile, profile.company, details, marker)
    shift = data["pos_opening_shift"]
    _change_register(shift, None, "register", terminal, marker, {"device": device})
    return {**data, "device_registers": True, "register": marker, "offline_shifts": True}


def _reconciliation(shift):
    from posawesome.posawesome.doctype.pos_closing_shift.closing_processing.creation import build_closing_shift

    # Never submit or discard draft work while previewing or closing a native register.
    for kind in ("Sales Invoice", "POS Invoice"):
        require(not frappe.db.exists(kind, {"posa_pos_opening_shift": shift.name, "docstatus": 0}))
    closing = build_closing_shift(shift.as_dict(), submit_printed=False)["closing_shift"]
    rows = [{"mode": r.mode_of_payment, "currency": r.currency, "expected": r.expected_amount_in_currency}
            for r in closing.payment_reconciliation]
    return closing, rows


@frappe.whitelist(methods=["POST"])
def preview_close(opening, terminal):
    shift = _context(opening)
    marker = _writer(opening, shift.user, shift.pos_profile, terminal, _read(opening, True))
    require(marker and marker == shift.posa_register_session)
    closing, rows = _reconciliation(shift)
    return {"opening": opening, "rows": rows, "invoices": len(closing.pos_transactions)}


@frappe.whitelist(methods=["POST"])
def sync_close(opening, marker, terminal, offline, counted):
    """The host replays only after all sales and local cashier counts are acknowledged."""
    from posawesome.posawesome.api.terminal_cutover import REGISTERS

    require(isinstance(opening, str) and isinstance(counted, list))
    _read(opening, True)
    device = _register(marker, True)
    require(device and device.opening == opening and device.terminal_user == get_authenticated_pos_user()
            and secrets.compare_digest(device.terminal, _device_id(terminal)))
    if device.state == "Finished":
        return {"opening": opening, "marker": marker, "finished": True}
    require(device.state == "Active")
    shift = _context(opening)
    require(shift.posa_register_session == marker and device.pos_profile == shift.pos_profile)
    ended = _capture(offline, shift.pos_profile)
    require(ended >= frappe.utils.get_datetime(shift.period_start_date))
    close_device_shift(shift, marker, {"counted": counted}, ended=ended)
    frappe.db.set_value(REGISTERS, marker, "state", "Finished")
    return {"opening": opening, "marker": marker, "finished": True}


def _offline_counts(rows, counted):
    by_key = {}
    for entry in counted:
        require(isinstance(entry, dict) and isinstance(entry.get("mode"), str)
                and isinstance(entry.get("currency"), str))
        key = (entry["mode"], entry["currency"])
        require(key not in by_key)
        by_key[key] = _amount(entry.get("amount"))
    keys = [(row["mode"], row["currency"]) for row in rows]
    require(len(keys) == len(by_key) and set(keys) == set(by_key))
    return [by_key[key] for key in keys]


def close_device_shift(shift, marker, report, *, ended=None):
    from posawesome.posawesome.doctype.pos_closing_shift.closing_processing.creation import normalize_pos_payment_references

    require(marker == shift.posa_register_session and isinstance(report, dict))
    closing, rows = _reconciliation(shift)
    if ended is not None:
        closing.period_end_date = ended
        closing.posting_date = ended.date()
        counts = _offline_counts(rows, report["counted"])
    else:
        counts = report.get("counts")
        require(isinstance(counts, list) and len(counts) == len(rows) and report.get("rows") == rows
                and report.get("invoices") == len(closing.pos_transactions))
    for row, amount in zip(closing.payment_reconciliation, counts):
        row.closing_amount_in_currency = _amount(amount)
    previous = getattr(frappe.flags, "closing_register", None)
    try:
        frappe.flags.closing_register = marker
        closing.flags.ignore_permissions = True
        normalize_pos_payment_references(closing)
        closing.save()
        closing.submit()
    finally:
        frappe.flags.closing_register = previous
