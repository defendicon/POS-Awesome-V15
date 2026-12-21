"""Serialize writer changes against the opening. Never import a browser queue."""
import hashlib
import json
import secrets

import frappe


TABLE = "POS Terminal Cutover"
ZERO = ("pendingInvoices", "pendingOtherWrites", "savedCarts", "submissionIntents")


def require(ok):
    if not ok:
        frappe.throw("Terminal handover blocked. Check the opening and unresolved work.", frappe.PermissionError)


def _device_id(terminal):
    require(isinstance(terminal, str) and 32 <= len(terminal) <= 100)
    return hashlib.sha256(terminal.encode("utf-8")).hexdigest()


def _read(opening, lock=False):
    if lock:
        require(frappe.db.get_value("POS Opening Shift", opening, "name", for_update=True))
    return frappe.db.get_value(TABLE, opening, ["state", "terminal", "marker", "terminal_user", "pos_profile"],
                               as_dict=True, for_update=lock)


def _context():
    from posawesome.posawesome.api.shifts import check_opening_shift

    shift = (check_opening_shift() or {}).get("pos_opening_shift")
    require(shift and shift.user == frappe.session.user and shift.status == "Open" and shift.docstatus == 1)
    return shift


def _summary(shift, row):
    return {"opening": shift.name, "user": shift.user, "profile": shift.pos_profile,
            "state": row.state if row else "Web", "marker": row.marker if row else ""}


@frappe.whitelist(methods=["GET"])
def status():
    from frappe.sessions import get_csrf_token

    shift = _context()
    return {**_summary(shift, _read(shift.name)), "csrf_token": get_csrf_token()}


def transition(previous, action, terminal, report):
    state = previous.get("state") if previous else "Web"
    if action == "freeze":
        require(state == "Web" and isinstance(report, dict) and report.get("hasCart") is False)
        require(all(type(report.get(k)) is int and report[k] == 0 for k in ZERO))
        return "Ready"
    if action == "cancel":
        require(state == "Ready")
        return "Web"
    require(isinstance(terminal, str) and 32 <= len(terminal) <= 100)
    same = state == "Native" and secrets.compare_digest(previous.get("terminal") or "", _device_id(terminal))
    if action == "activate":
        require(state == "Ready" or same)
        return "Native"
    require(action == "release" and (same or state == "Web"))
    return "Web"


@frappe.whitelist(methods=["POST"])
def change(action, opening, marker="", terminal="", report=None):
    shift = _context()
    require(shift.name == opening)
    row = _read(opening, True)
    # The shift could have closed while this request was waiting for the row lock.
    current = frappe.db.get_value("POS Opening Shift", opening, ["docstatus", "status", "user", "pos_profile"],
                                  as_dict=True, for_update=True)
    require(current and current.status == "Open" and current.docstatus == 1
            and current.user == shift.user and current.pos_profile == shift.pos_profile)
    if row:
        require(row.terminal_user == shift.user and row.pos_profile == shift.pos_profile)
    if action == "activate" and row and row.state == "Ready":
        from frappe.utils import now_datetime, time_diff_in_seconds

        modified = frappe.db.get_value(TABLE, opening, "modified")
        require(0 <= time_diff_in_seconds(now_datetime(), modified) <= 900)
    if action != "freeze":
        require(row and marker and row.marker == marker)
    report = json.loads(report) if isinstance(report, str) else report
    state = transition(row, action, terminal, report)
    values = {"state": state, "terminal": _device_id(terminal) if state == "Native" else ""}
    if action == "freeze":
        clean = {k: report[k] for k in (*ZERO, "hasCart")}
        clean["lastAcknowledged"] = str(report.get("lastAcknowledged") or "")[:140]
        values.update(marker=secrets.token_hex(16), preflight=json.dumps(clean))
    if row:
        frappe.db.set_value(TABLE, opening, values)
    else:
        frappe.get_doc({"doctype": TABLE, "opening": opening, "terminal_user": shift.user,
                        "pos_profile": shift.pos_profile, **values}).insert(ignore_permissions=True)
    return _summary(shift, _read(opening, True))


def check_writer(doc):
    opening = doc.get("posa_pos_opening_shift")
    if not opening or not frappe.db.exists("DocType", TABLE):
        return
    row = _read(opening, True)
    if not row or row.state == "Web":
        return
    require(row.state == "Native" and row.terminal_user == frappe.session.user
            and row.pos_profile == doc.get("pos_profile") and row.terminal
            and secrets.compare_digest(row.terminal, _device_id(getattr(frappe.flags, "pos_writer", "") or "")))


def require_web_opening(doc, method=None):
    opening = doc.get("pos_opening_shift") or doc.name
    if opening and frappe.db.exists("DocType", TABLE):
        row = _read(opening, True)
        require(not row or row.state == "Web")
