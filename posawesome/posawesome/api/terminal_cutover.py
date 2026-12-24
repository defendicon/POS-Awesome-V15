"""Serialize device sessions and legacy exclusive transfers on the ERPNext opening."""
from html import escape
from decimal import Decimal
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
    if device and device.terminal_user == frappe.session.user:
        original = frappe.db.get_value("POS Opening Shift", device.opening,
            ["user", "pos_profile", "status", "docstatus", "pos_closing_shift"], as_dict=True)
        if (original and original.user == device.terminal_user and original.pos_profile == device.pos_profile
                and (original.docstatus == 2 or original.status == "Closed" or original.pos_closing_shift)):
            # Never resolve a closed device session against the user's other open till.
            return {"state": "Closed", "opening": device.opening, "marker": register,
                    "profile": original.pos_profile, "user": original.user}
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
    # Recheck after acquiring the opening lock, even if a preflight saw an open shift.
    shift = frappe.db.get_value("POS Opening Shift", opening,
        ["status", "docstatus", "pos_closing_shift", "user", "pos_profile", "posa_register_session"],
        as_dict=True, for_update=True)
    require(shift and shift.status == "Open" and shift.docstatus == 1 and not shift.pos_closing_shift
            and shift.user == user and shift.pos_profile == profile)
    digest = _device_id(terminal)
    if row and row.state == "Native":
        require(not shift.posa_register_session and row.terminal_user == user and row.pos_profile == profile
                and secrets.compare_digest(row.terminal, digest))
        return None
    require(not row or row.state == "Web")
    device = frappe.db.get_value(REGISTERS, {"terminal": digest}, ["name", "opening", "terminal_user",
        "pos_profile", "state"], as_dict=True, for_update=True)
    require(device and device.state == "Active" and device.opening == opening
            and device.terminal_user == user and device.pos_profile == profile)
    require(not shift.posa_register_session or shift.posa_register_session == device.name)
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
                from posawesome.posawesome.api.reward_reservations import release
                release(marker)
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
            references = [r.get(field) for r in transactions if r.get(field)]
            names = set(references)
            require(len(references) == len(names))
            if names:
                matched = frappe.get_all(kind, filters={"name": ["in", list(names)],
                    "posa_pos_opening_shift": opening, "docstatus": 1}, pluck="name", limit_page_length=0)
                require(set(matched) == names)


def _verify_tenders(grouped, balances):
    """Compare captured amounts, including negative refunds, with submitted ERP payments."""
    remaining = {r["mode"]: Decimal(str(r["expected"])) - Decimal(str(r["opening"])) for r in balances}
    for kind, names in grouped.items():
        child = frappe.get_meta(kind).get_field("payments").options
        payments = frappe.get_all(child, filters={"parenttype": kind, "parentfield": "payments",
            "parent": ["in", sorted(names)]}, fields=["mode_of_payment", "amount"], limit_page_length=0)
        for payment in payments:
            amount = Decimal(str(payment.amount or 0))
            if amount:
                require(payment.mode_of_payment in remaining)
                remaining[payment.mode_of_payment] -= amount
    if any(abs(value) >= Decimal("0.000001") for value in remaining.values()):
        frappe.throw("Cashier totals differ from submitted payments. Review the original shift before closing.")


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
    profile = frappe.get_cached_doc("POS Profile", shift.pos_profile)
    modes = {r.mode_of_payment for r in profile.payments}
    if getattr(profile, "posa_use_gift_cards", False):
        modes.add("Gift Card")
    balances = report.get("balances")
    require(isinstance(balances, list) and balances and len(balances) <= len(modes))
    for row in balances:
        require(isinstance(row, dict) and row.get("mode") in modes)
        modes.remove(row["mode"])
        for field in ("opening", "counted", "expected", "difference"):
            require(type(row.get(field)) in (int, float) and math.isfinite(row[field]))
        require(min(row["opening"], row["counted"]) >= 0
                and abs(row["counted"] - row["expected"] - row["difference"]) < 0.000001)
    grouped = {}
    for document in documents:
        require(isinstance(document, list) and len(document) == 2)
        doctype, name = document
        require(doctype in ("Sales Invoice", "POS Invoice") and isinstance(name, str))
        names = grouped.setdefault(doctype, set())
        require(name and name not in names)
        names.add(name)
    for kind, names in grouped.items():
        # Scope the parent rows before reading their payments. Two bulk reads per
        # invoice type avoid querying every receipt separately at shift end.
        parents = frappe.get_all(kind, filters={"name": ["in", sorted(names)], "docstatus": 1,
            "posa_pos_opening_shift": opening, "pos_profile": shift.pos_profile, "posa_cashier": cashier,
            "company": shift.company, "currency": profile.currency},
            fields=["name", "posa_device_register"], limit_page_length=0)
        require({doc.name for doc in parents} == names)
        if marker:
            allowed = (marker,) if shift.posa_register_session else (None, "", "Windows (legacy)", marker)
            require(all(doc.posa_device_register in allowed for doc in parents))
    # The opening lock serializes retries. Only retain the declared counts, never PIN grants.
    summary = {k: report[k] for k in ("opened", "closed", "count", "balances")}
    summary["cashier"] = cashier
    # Keep retries of pre-upgrade shift reports idempotent.
    old_digest = hashlib.sha256(json.dumps(summary, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    if marker:
        summary["register"] = marker
    legacy = json.dumps(summary, sort_keys=True, ensure_ascii=False)
    # Bind retries to the same invoices without writing their names to the comment.
    summary["documents_sha256"] = hashlib.sha256(json.dumps(sorted(documents)).encode()).hexdigest()
    text = json.dumps(summary, sort_keys=True, ensure_ascii=False)
    digest = hashlib.sha256(text.encode()).hexdigest()
    prefix = f"Offline cashier count {key} "
    existing = frappe.db.get_value("Comment", {"reference_doctype": "POS Opening Shift",
        "reference_name": opening, "comment_type": "Info", "content": ["like", "%" + prefix + "%"]},
        "content", for_update=True)
    if existing:
        require(prefix + digest in existing or prefix + old_digest in existing
                or prefix + hashlib.sha256(legacy.encode()).hexdigest() in existing)
    else:
        _verify_tenders(grouped, balances)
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


@frappe.whitelist(methods=["POST"])
def customer_desk(opening, terminal, operation, fields=None):
    """Server-authorized customer actions for the original register only."""
    from posawesome.posawesome.api import customers

    shift = _context(opening)
    marker = _writer(opening, shift.user, shift.pos_profile, terminal, _read(opening, True))
    if operation in ("gift", "loyalty"):
        from posawesome.posawesome.api.reward_reservations import authorize
        require(isinstance(fields, dict))
        result = card_balance(shift.pos_profile, fields) if operation == "gift" else reward_balance(shift.pos_profile, fields)
        authorize(marker, operation, fields.get("code" if operation == "gift" else "customer"))
        return {"opening": opening, "reservation": 1, "marker": marker, **result}
    if operation == "credit":
        require(isinstance(fields, dict) and isinstance(fields.get("customer"), str)
                and 0 < len(fields["customer"]) <= 140)
        customer = fields["customer"]
        summary = customers.get_customer_credit_summary(customer, shift.pos_profile, company=shift.company)
        invoices = []
        if summary["outstanding"] is not None:
            invoices = frappe.get_list("Sales Invoice", filters={"customer": customer, "company": shift.company,
                "docstatus": 1, "posting_date": ["<=", summary["as_of"]], "outstanding_amount": [">", 0]},
                fields=["name", "due_date", "party_account_currency", "outstanding_amount"],
                order_by="due_date asc, name asc", limit_page_length=10)
        return {"opening": opening, "customer": customer, "summary": summary, "invoices": invoices}
    require(operation in ("options", "create") and frappe.has_permission("Customer", "create"))
    profile = frappe.get_cached_doc("POS Profile", shift.pos_profile)
    allowed = customers.get_customer_groups(profile)
    require(not profile.get("customer_groups") or allowed)
    groups = frappe.get_list("Customer Group", filters={"name": ["in", allowed]} if allowed else {},
                             pluck="name", order_by="name", limit_page_length=0)
    territories = frappe.get_list("Territory", pluck="name", order_by="name", limit_page_length=0)
    if operation == "options":
        return {"opening": opening, "groups": groups, "territories": territories}
    require(isinstance(fields, dict))
    for key in ("customer_name", "mobile_no", "customer_group", "territory", "customer_type"):
        require(isinstance(fields.get(key), str) and 0 < len(fields[key].strip()) <= 140)
    require(fields["customer_group"] in groups and fields["territory"] in territories
            and fields["customer_type"] in ("Individual", "Company"))
    request = fields.get("request_id")
    if request:
        require(isinstance(request, str) and re.fullmatch(r"[a-zA-Z0-9-]{32,80}", request))
        receipt = "pos-customer-" + hashlib.sha256(json.dumps(
            [shift.user, shift.pos_profile, request]).encode()).hexdigest()
        previous = frappe.db.get_value("Comment", receipt, ["reference_doctype", "reference_name"], as_dict=True)
        if previous:
            require(previous.reference_doctype == "Customer")
            return {"opening": opening, "name": previous.reference_name, "request_id": request}
    customer = customers.create_customer(customer_name=fields["customer_name"].strip(), company=shift.company,
        pos_profile_doc=shift.pos_profile, mobile_no=fields["mobile_no"].strip(), customer_type=fields["customer_type"],
        customer_group=fields["customer_group"], territory=fields["territory"])
    if request:
        # Same transaction as customer creation. A competing insert rolls back on the unique name.
        frappe.get_doc({"doctype": "Comment", "comment_type": "Info", "reference_doctype": "Customer",
            "reference_name": customer.name, "content": "Created from offline register"}).insert(
                ignore_permissions=True, set_name=receipt)
    return {"opening": opening, "name": customer.name, "request_id": request}


def reward_balance(profile_name, fields):
    from posawesome.posawesome.api import customers
    from erpnext.accounts.doctype.loyalty_program.loyalty_program import get_loyalty_program_details_with_points
    profile = frappe.get_cached_doc("POS Profile", profile_name)
    require(profile.currency == frappe.get_cached_value("Company", profile.company, "default_currency"))
    name = fields.get("customer")
    require(isinstance(name, str) and name and name != profile.customer)
    customer = frappe.get_doc("Customer", name)
    customer.check_permission("read")
    groups = customers.get_customer_groups(profile)
    require(not customer.disabled and customer.loyalty_program and (not groups or customer.customer_group in groups))
    info = get_loyalty_program_details_with_points(name, customer.loyalty_program,
        silent=True, include_expired_entry=False)
    return {"points": info.get("loyalty_points") or 0, "factor": info.get("conversion_factor") or 0,
            "program": customer.loyalty_program, "customer": name, "currency": profile.currency}


def card_balance(profile_name, fields, lock=False):
    from frappe.utils import getdate
    from posawesome.posawesome.api.gift_cards import check_gift_card_balance
    profile = frappe.get_cached_doc("POS Profile", profile_name)
    require(profile.get("posa_use_gift_cards") and profile.get("posa_gift_card_liability_account"))
    code = fields.get("code")
    require(isinstance(code, str) and 0 < len(code.strip()) <= 140)
    code = code.strip().upper()
    if lock:
        require(frappe.db.get_value("POS Gift Card", code, "name", for_update=True))
    card = check_gift_card_balance(code, company=profile.company)
    require(card["status"] == "Active" and card["currency"] == profile.currency
            and (not card["expiry_date"] or getdate(card["expiry_date"]) >= getdate()))
    return {"customer": fields.get("customer"), "balance": card["current_balance"], "currency": card["currency"],
            "expiry": str(card["expiry_date"]) if card["expiry_date"] else None}


def validate_reward(invoice, data):
    from frappe.utils import flt
    require(invoice.get("doctype") == "Sales Invoice" and not invoice.get("is_return") and not data.get("is_credit_sale"))
    customer = invoice.get("customer")
    require(isinstance(customer, str) and customer)
    cards = data.get("gift_card_redemptions")
    if cards:
        require(isinstance(cards, list) and len(cards) == 1 and isinstance(cards[0], dict)
                and not invoice.get("loyalty_amount") and not invoice.get("redeem_loyalty_points"))
        info = card_balance(invoice["pos_profile"], {"code": cards[0].get("gift_card_code")}, lock=True)
        amount = cards[0].get("amount")
        require(type(amount) in (float, int) and 0 < amount <= info["balance"]
                and amount <= invoice["grand_total"] and info["currency"] == invoice.get("currency"))
        return
    frappe.db.get_value("Customer", customer, "name", for_update=True)
    info = reward_balance(invoice["pos_profile"], {"customer": customer})
    points = invoice.get("loyalty_points")
    amount = invoice.get("loyalty_amount")
    precision = int(frappe.db.get_single_value("System Settings", "currency_precision") or 2)
    require(type(points) is int and 0 < points <= info["points"] and invoice.get("redeem_loyalty_points") == 1
            and invoice.get("loyalty_program") == info["program"] and invoice.get("currency") == info["currency"]
            and 0 < amount <= invoice["grand_total"] and flt(points * info["factor"], precision) == amount)


@frappe.whitelist(methods=["POST"])
def register_cash(opening, terminal, token, operation, request_id=None, fields=None, captured=None):
    from datetime import datetime, timezone
    from posawesome.posawesome.api.offline_cashier import validate_offline_cashier
    from posawesome.posawesome.api.cash_movement import service

    shift = _context(opening)
    marker = _writer(opening, shift.user, shift.pos_profile, terminal, _read(opening, True))
    require(marker and marker == shift.posa_register_session)
    cashier = validate_offline_cashier(token, shift.pos_profile, captured or datetime.now(timezone.utc).isoformat())
    require(cashier and frappe.has_permission("POS Cash Movement", "read"))
    config = service.get_cash_movement_context(shift.pos_profile, opening)
    require(config["enable_cash_movement"] and config["currency"] == frappe.get_cached_value(
        "Company", shift.company, "default_currency"))
    mode = config["cash_mode_of_payment"] or "Cash"
    reply = {"opening": opening, "mode": mode, "currency": config["currency"]}
    if operation == "options":
        return {**reply, "expense": config["allow_pos_expense"], "deposit": config["allow_cash_deposit"]
                and bool(config["back_office_cash_account"]), "destination": config["back_office_cash_account"],
                "accounts": config["allowed_expense_accounts"] or [config["default_expense_account"]]}
    require(operation in ("post", "check") and isinstance(request_id, str)
            and re.fullmatch(r"native-[a-zA-Z0-9-]{32,80}", request_id))
    if operation == "post":
        require(frappe.has_permission("POS Cash Movement", "create")
                and frappe.has_permission("POS Cash Movement", "submit"))
        require(isinstance(fields, dict) and fields.get("kind") in ("Expense", "Deposit"))
        expense = fields["kind"] == "Expense"
        if expense:
            require(fields.get("account") and fields["account"] in (
                config["allowed_expense_accounts"] or [config["default_expense_account"]]))
        else:
            require(config["back_office_cash_account"])
        amount = fields.get("amount")
        require(type(amount) in (int, float) and 0 < amount < float("inf"))
        remarks = fields.get("remarks")
        require(isinstance(remarks, str) and 0 < len(remarks.strip()) <= 200)
        posting_date = None
        if captured:
            from zoneinfo import ZoneInfo
            from frappe.utils import get_system_timezone, get_datetime
            when = datetime.fromisoformat(captured.replace("Z", "+00:00")).astimezone(
                ZoneInfo(get_system_timezone())).replace(tzinfo=None)
            require(when >= get_datetime(shift.period_start_date) and fields.get("mode") == mode
                    and fields.get("source") == config["default_source_account"]
                    and (expense or fields.get("destination") == config["back_office_cash_account"]))
            posting_date = when.date().isoformat()
        create = service.create_pos_expense if expense else service.create_cash_deposit
        create({"posting_date": posting_date, "pos_profile": shift.pos_profile, "pos_opening_shift": opening, "client_request_id": request_id,
                "amount": amount, "expense_account": fields.get("account") if expense else None,
                "remarks": remarks, "against_name": cashier})
    row = frappe.db.get_value("POS Cash Movement", {"client_request_id": request_id},
        ["name", "pos_opening_shift", "company", "docstatus", "amount", "movement_type"], as_dict=True, for_update=True)
    require(not row or (row.pos_opening_shift == opening and row.company == shift.company and row.docstatus == 1))
    require(row or operation == "check")
    amounts = frappe.get_all("POS Cash Movement", filters={"pos_opening_shift": opening, "docstatus": 1},
                             pluck="amount", limit_page_length=0)
    return {**reply, "id": request_id, "name": row.name if row else None, "total": sum(amounts)}


def resolve_local_customer(invoice, terminal, fields):
    require(isinstance(fields, dict) and isinstance(fields.get("request_id"), str)
            and invoice.get("customer") == "local-" + fields["request_id"])
    reply = customer_desk(invoice["posa_pos_opening_shift"], terminal, "create", fields)
    doc = frappe.get_doc("Customer", reply["name"])
    doc.check_permission("read")
    require(not doc.disabled and not doc.tax_category and doc.customer_group == fields["customer_group"]
            and doc.territory == fields["territory"] and (not doc.default_price_list
            or doc.default_price_list == invoice.get("selling_price_list")))
    invoice.update(customer=doc.name, customer_name=doc.customer_name)
