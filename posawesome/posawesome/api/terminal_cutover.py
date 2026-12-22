"""Serialize device sessions and legacy exclusive transfers on the ERPNext opening."""
from html import escape
import hashlib
import json
import secrets
import re

import frappe


TABLE = "POS Terminal Cutover"
REGISTERS = "POS Device Register"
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


def _context(opening=None):
    if opening:
        from posawesome.posawesome.api.pos_access import get_authenticated_pos_user, get_authorized_pos_profile
        require(isinstance(opening, str))
        shift = frappe.get_doc("POS Opening Shift", opening)
        require(shift.user == get_authenticated_pos_user() and shift.status == "Open"
                and shift.docstatus == 1 and not shift.pos_closing_shift)
        get_authorized_pos_profile(shift.pos_profile, company=shift.company)
        return shift
    from posawesome.posawesome.api.shifts import check_opening_shift

    shift = (check_opening_shift() or {}).get("pos_opening_shift")
    require(shift and shift.user == frappe.session.user and shift.status == "Open" and shift.docstatus == 1)
    return shift


def _summary(shift, row):
    return {"opening": shift.name, "user": shift.user, "profile": shift.pos_profile,
            "state": row.state if row else "Web", "marker": row.marker if row else ""}


@frappe.whitelist(methods=["GET"])
def status(register=None):
    from frappe.sessions import get_csrf_token

    device = _register(register) if register else None
    shift = _context(device.opening if device else None)
    row = _read(shift.name)
    if register:
        if device and device.opening == shift.name and device.terminal_user == shift.user and device.pos_profile == shift.pos_profile:
            result = _summary(shift, row)
            result.update(marker=register, state="Native" if device.state == "Active" else device.state)
            return {**result, "csrf_token": get_csrf_token()}
    return {**_summary(shift, row), "csrf_token": get_csrf_token()}


@frappe.whitelist(methods=["GET"])
def web_owner():
    """Read ownership without refreshing the shift or mutating a disconnected web queue."""
    from posawesome.posawesome.api.shifts import _open_vouchers
    from posawesome.posawesome.api.pos_access import get_authenticated_pos_user

    shifts = _open_vouchers(get_authenticated_pos_user())
    if not shifts:
        return None
    shift = shifts[0]
    row = _read(shift.name)
    if row and row.state == "Native":
        return _summary(shift, row)
    if (not row or row.state == "Web") and _active(shift.name):
        return {**_summary(shift, row), "independent": True}
    return None


def _register(marker, lock=False):
    require(isinstance(marker, str) and re.fullmatch(r"[a-zA-Z0-9-]{32,100}", marker))
    return frappe.db.get_value(REGISTERS, marker,
        ["state", "terminal", "opening", "terminal_user", "pos_profile", "device_id"],
        as_dict=True, for_update=lock)


def _active(opening, lock=False):
    return frappe.db.get_value(REGISTERS, {"opening": opening, "state": "Active"}, "name", for_update=lock)


def _writer(opening, user, profile, terminal, row):
    digest = _device_id(terminal)
    if row and row.state == "Native":
        require(row.terminal_user == user and row.pos_profile == profile
                and secrets.compare_digest(row.terminal, digest))
        return None
    require(not row or row.state == "Web")
    device = frappe.db.get_value(REGISTERS, {"terminal": digest}, ["name", "opening", "terminal_user",
        "pos_profile", "state"], as_dict=True, for_update=True)
    require(device and device.state == "Active" and device.opening == opening
            and device.terminal_user == user and device.pos_profile == profile)
    return device.name


def _change_register(shift, row, action, terminal, marker, report):
    # The opening is already locked. Never use the public register ID as a credential.
    digest = _device_id(terminal)
    device = _register(marker, True)
    if device:
        require(device.opening == shift.name and device.terminal_user == shift.user
                and device.pos_profile == shift.pos_profile and secrets.compare_digest(device.terminal, digest))
    if action == "finish":
        require(device and device.state in ("Active", "Finished"))
        if device.state == "Active":
            if getattr(shift, "posa_register_session", None):
                from posawesome.posawesome.api.device_shifts import close_device_shift
                close_device_shift(shift, marker, report)
            frappe.db.set_value(REGISTERS, marker, "state", "Finished")
        return {**_summary(shift, row), "state": "Web", "marker": marker}
    device_id = report.get("device") if isinstance(report, dict) else None
    require(isinstance(device_id, str) and re.fullmatch(r"[a-zA-Z0-9-]{32,100}", device_id))
    require(terminal not in (device_id, marker))
    if device:
        require(device.state == "Active" and device.device_id == device_id)
    else:
        if row and row.state == "Native":
            # Only the existing exclusive owner can upgrade its live credential.
            require(row.marker == marker and secrets.compare_digest(row.terminal, digest))
            frappe.db.set_value(TABLE, shift.name, {"state": "Web", "terminal": "", "marker": ""})
        else:
            require(not row or row.state == "Web")
        frappe.get_doc({"doctype": REGISTERS, "marker": marker, "device_id": device_id,
                        "opening": shift.name, "terminal_user": shift.user, "pos_profile": shift.pos_profile,
                        "state": "Active", "terminal": digest}).insert(ignore_permissions=True)
    return {**_summary(shift, row), "state": "Native", "marker": marker}


@frappe.whitelist(methods=["POST"])
def retire_register(marker, confirm, reason):
    frappe.only_for("System Manager")
    require(marker == confirm and isinstance(reason, str) and 8 <= len(reason.strip()) <= 250)
    device = _register(marker)
    require(device)
    _read(device.opening, True)
    device = _register(marker, True)
    require(device and device.state == "Active")
    frappe.db.set_value(REGISTERS, marker, {"state": "Retired", "reason": reason.strip()})
    frappe.get_doc("POS Opening Shift", device.opening).add_comment(
        "Info", f"Register {marker} retired by {escape(frappe.session.user)}. {escape(reason.strip())}")
    return {"state": "Retired"}


def transition(previous, action, terminal, report):
    state = previous.get("state") if previous else "Web"
    if action == "start":
        require(state == "Web" and isinstance(report, dict) and report.get("web_closed") is True)
        _device_id(terminal)
        return "Native"
    if action == "recover":
        require(state == "Native" and isinstance(report, dict) and report.get("device_retired") is True)
        return "Web"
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
    shift = _context(opening)
    require(shift.name == opening)
    row = _read(opening, True)
    # The shift could have closed while this request was waiting for the row lock.
    current = frappe.db.get_value("POS Opening Shift", opening, ["docstatus", "status", "user", "pos_profile"],
                                  as_dict=True, for_update=True)
    require(current and current.status == "Open" and current.docstatus == 1
            and current.user == shift.user and current.pos_profile == shift.pos_profile)
    if row:
        require(row.terminal_user == shift.user and row.pos_profile == shift.pos_profile)
    dedicated = getattr(shift, "posa_register_session", None)
    if dedicated:
        require(action in ("register", "finish") and marker == dedicated)
    if action in ("register", "finish"):
        return _change_register(shift, row, action, terminal, marker,
                                json.loads(report) if isinstance(report, str) else report)
    if action in ("freeze", "start", "activate") and _active(opening, True):
        frappe.throw("Independent registers are active. Continue using the web POS without handover.")
    if action == "activate" and row and row.state == "Ready":
        from frappe.utils import now_datetime, time_diff_in_seconds

        modified = frappe.db.get_value(TABLE, opening, "modified")
        require(0 <= time_diff_in_seconds(now_datetime(), modified) <= 900)
    if action not in ("freeze", "start"):
        require(row and marker and row.marker == marker)
    report = json.loads(report) if isinstance(report, str) else report
    if action == "start":
        require(isinstance(marker, str) and 32 <= len(marker) <= 100)
        require(not row or marker != row.marker)
    if action == "recover":
        require(isinstance(report, dict) and report.get("confirm") == opening)
        require(isinstance(report.get("reason"), str) and 8 <= len(report["reason"].strip()) <= 250)
    state = transition(row, action, terminal, report)
    values = {"state": state, "terminal": _device_id(terminal) if state == "Native" else ""}
    if action == "start":
        values.update(marker=marker, preflight=json.dumps({"web_closed": True, "actor": shift.user}))
    if action == "recover":
        values.update(marker=secrets.token_hex(16), preflight=json.dumps({"device_retired": True, "actor": shift.user}))
        frappe.get_doc("POS Opening Shift", opening).add_comment(
            "Info", "Windows terminal retired by " + shift.user + ". Reason: " + escape(report["reason"])
        )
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
        require(not getattr(frappe.flags, "pos_writer", None))
        return
    row = _read(opening, True)
    terminal = getattr(frappe.flags, "pos_writer", None)
    if terminal:
        marker = _writer(opening, frappe.session.user, doc.get("pos_profile"), terminal, row)
        label = marker or "Windows (legacy)"
    else:
        require(not row or row.state == "Web")
        require(not frappe.db.get_value("POS Opening Shift", opening, "posa_register_session", for_update=True))
        # Web labels are informational only. They cannot claim an authenticated native register.
        label = doc.get("posa_device_register")
        label = label if isinstance(label, str) and re.fullmatch(
            r"Web-[a-f0-9-]{36}", label) else "Web"
    if isinstance(doc, dict):
        doc["posa_device_register"] = label
    else:
        doc.posa_device_register = label


def require_web_opening(doc, method=None):
    opening = doc.get("pos_opening_shift") or doc.name
    if opening and frappe.db.exists("DocType", TABLE):
        row = _read(opening, True)
        require(not row or row.state == "Web")
        active = _active(opening, True)
        if active and getattr(frappe.flags, "closing_register", None) != active:
            frappe.throw(f"Finish register {active} after syncing sales and closing its local shift. "
                         "For a lost device, ask a System Manager to review POS Device Register.")
        # Never let a stale closing dialog attach another register's invoices.
        transactions = doc.get("pos_transactions") or []
        for kind, field in (("Sales Invoice", "sales_invoice"), ("POS Invoice", "pos_invoice")):
            names = {r.get(field) for r in transactions if r.get(field)}
            if names:
                matched = frappe.get_all(kind, filters={"name": ["in", list(names)],
                    "posa_pos_opening_shift": opening, "docstatus": 1}, pluck="name", limit_page_length=0)
                require(set(matched) == names)


@frappe.whitelist(methods=["POST"])
def shift_report(opening, terminal, report):
    """Attach a cashier count to the current opening after its invoices have posted."""
    import math
    from posawesome.posawesome.api.offline_cashier import validate_offline_cashier

    shift = _context(opening)
    require(shift.name == opening and isinstance(report, dict))
    assignment = _read(opening, True)
    marker = _writer(opening, shift.user, shift.pos_profile, terminal, assignment)
    key = report.get("id")
    require(isinstance(key, str) and re.fullmatch(r"shift-[a-z0-9-]{10,90}", key))
    cashier = validate_offline_cashier(report.get("openToken"), shift.pos_profile, report.get("opened"))
    require(cashier and cashier == validate_offline_cashier(
        report.get("closeToken"), shift.pos_profile, report.get("closed")))
    require(report["opened"] <= report["closed"])
    documents = report.get("documents")
    require(isinstance(documents, list) and len(documents) == report.get("count"))
    modes = {r.mode_of_payment for r in frappe.get_cached_doc("POS Profile", shift.pos_profile).payments}
    balances = report.get("balances")
    require(isinstance(balances, list) and balances and len(balances) <= len(modes))
    for row in balances:
        require(isinstance(row, dict) and row.get("mode") in modes)
        modes.remove(row["mode"])
        for field in ("opening", "counted", "expected", "difference"):
            require(type(row.get(field)) in (int, float) and math.isfinite(row[field]))
        require(min(row["opening"], row["counted"]) >= 0
                and abs(row["counted"] - row["expected"] - row["difference"]) < 0.000001)
    for doctype, name in documents:
        require(doctype in ("Sales Invoice", "POS Invoice") and isinstance(name, str))
        require(frappe.db.exists(doctype, {"name": name, "docstatus": 1, "posa_pos_opening_shift": opening,
                                           "pos_profile": shift.pos_profile, "posa_cashier": cashier}))
        if marker:
            # Historical exclusive invoices may predate register attribution.
            label = frappe.db.get_value(doctype, name, "posa_device_register")
            require(label in (None, "", "Windows (legacy)", marker))
    # The opening lock serializes retries. Only retain the declared counts, never PIN grants.
    summary = {k: report[k] for k in ("opened", "closed", "count", "balances")}
    summary["cashier"] = cashier
    # Keep retries of pre-upgrade shift reports idempotent.
    old_digest = hashlib.sha256(json.dumps(summary, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    if marker:
        summary["register"] = marker
    text = json.dumps(summary, sort_keys=True, ensure_ascii=False)
    digest = hashlib.sha256(text.encode()).hexdigest()
    prefix = f"Offline cashier count {key} "
    existing = frappe.db.get_value("Comment", {"reference_doctype": "POS Opening Shift",
        "reference_name": opening, "comment_type": "Info", "content": ["like", "%" + prefix + "%"]},
        "content", for_update=True)
    if existing:
        require(prefix + digest in existing or (marker and prefix + old_digest in existing))
    else:
        frappe.get_doc("POS Opening Shift", opening).add_comment("Info", prefix + digest + " " + escape(text))
    return {"id": key, "opening": opening}


@frappe.whitelist(methods=["POST"])
def lookup(opening, terminal, resource, query):
    """Read-only live catalog preview. Checkout always uses a complete scoped snapshot."""
    from posawesome.posawesome.api.pos_access import get_authorized_pos_profile

    shift = _context(opening)
    require(shift.name == opening and resource in ("items", "customers"))
    require(isinstance(query, str) and 1 <= len(query.strip()) <= 140)
    _writer(opening, shift.user, shift.pos_profile, terminal, _read(opening, True))
    profile = get_authorized_pos_profile(shift.pos_profile, company=shift.company)
    if resource == "customers":
        from posawesome.posawesome.api.customers import get_customer_groups

        groups = get_customer_groups(profile)
        filters = {"disabled": 0}
        if profile.get("customer_groups"):
            require(groups)
            filters["customer_group"] = ["in", groups]
        rows = frappe.get_list("Customer", filters=filters,
            or_filters={field: ["like", "%" + query.strip() + "%"]
                        for field in ("name", "customer_name", "mobile_no")},
            fields=["name", "customer_name", "customer_group"], limit_page_length=20)
    else:
        from posawesome.posawesome.api.items import get_items
        from posawesome.posawesome.api.item_processing.stock import get_bulk_stock_availability
        from posawesome.posawesome.api.offline_sync.common import _serialize_profile

        warehouse = profile.get("warehouse")
        require(warehouse)
        items = get_items(_serialize_profile(profile), price_list=profile.get("selling_price_list"),
                          customer=profile.get("customer"), search_value=query.strip(), limit=20) or []
        rows = [{k: r.get(k) for k in ("item_code", "item_name", "stock_uom")}
                for r in items[:20] if r.get("item_code")]
        stock = get_bulk_stock_availability([{"item_code": r["item_code"], "warehouse": warehouse}
                                             for r in rows]) if rows else {}
        for item in rows:
            item["actual_qty"] = stock.get((item["item_code"], warehouse, ""))
    return {"opening": opening, "resource": resource, "rows": rows}
