"""One official opening per native register session, with ERPNext reconciliation."""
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


def _response(shift, marker):
    from posawesome.posawesome.api.shifts import update_opening_shift_data

    require(shift.posa_register_session == marker)
    data = {"pos_opening_shift": shift, "device_registers": True, "register": marker}
    update_opening_shift_data(data, shift.pos_profile)
    return data


def native_context(user, register=None):
    from frappe.sessions import get_csrf_token
    from posawesome.posawesome.api.shifts import get_opening_dialog_data

    device = _register(register) if register else None
    if device:
        require(device.terminal_user == user)
        if device.state == "Active":
            return _response(_context(device.opening), register)
        require(device.state == "Finished")
    choices = []
    for row in get_opening_dialog_data()["pos_profiles_data"]:
        profile = get_authorized_pos_profile(row.name, company=row.company)
        choices.append({"name": row.name, "company": row.company, "modes": _profile_modes(profile),
                        "currency": frappe.get_cached_value("Company", row.company, "default_currency")})
    return {"profiles": choices, "csrf_token": get_csrf_token(), "finished": register if device else None}


@frappe.whitelist(methods=["POST"])
def open_shift(marker, terminal, device, pos_profile, balances):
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
    data = _create_opening(pos_profile, profile.company, details, marker)
    shift = data["pos_opening_shift"]
    _change_register(shift, None, "register", terminal, marker, {"device": device})
    return {**data, "device_registers": True, "register": marker}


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


def close_device_shift(shift, marker, report):
    from posawesome.posawesome.doctype.pos_closing_shift.closing_processing.creation import normalize_pos_payment_references

    require(marker == shift.posa_register_session and isinstance(report, dict))
    closing, rows = _reconciliation(shift)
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
