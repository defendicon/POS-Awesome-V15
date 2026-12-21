import json

import frappe

from posawesome.posawesome.api.invoice_processing.creation import (
    repair_invoice_submission,
    submit_invoice,
    trusted_invoice_shift_reassignment,
)
from posawesome.posawesome.api.idempotency import normalize_invoice_request_identity


def _ensure_dict(value):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except Exception:
            return {}
    return dict(value or {})


def _invoice_identity(response):
    return {
        "name": response.get("name"),
        "doctype": response.get("doctype") or "Sales Invoice",
        "docstatus": response.get("docstatus", response.get("status")),
        "status": response.get("status", response.get("docstatus")),
    }


@frappe.whitelist()
def submit_invoice_outbox_entry(client_request_id, invoice, data=None, terminal=None):
    client_request_id = (client_request_id or "").strip()
    if not client_request_id:
        frappe.throw("client_request_id is required")

    invoice_payload = _ensure_dict(invoice)
    if invoice_payload.get("doctype") not in (None, "", "Sales Invoice", "POS Invoice"):
        frappe.throw("Only Sales Invoice and POS Invoice documents can use invoice recovery.")
    data_payload = _ensure_dict(data)
    normalize_invoice_request_identity(
        invoice_payload,
        data_payload,
        client_request_id=client_request_id,
    )

    with trusted_invoice_shift_reassignment(
        invoice_payload,
        data_payload,
        "offline_sync",
    ):
        if terminal:
            from posawesome.posawesome.api.terminal_cutover import check_writer

            frappe.flags.pos_writer = terminal
        try:
            if terminal:
                check_writer(invoice_payload)
            response = submit_invoice(
                json.dumps(invoice_payload),
                json.dumps(data_payload),
                submit_in_background=0,
            )
        finally:
            if terminal:
                frappe.flags.pos_writer = None

    return {
        "acknowledged": int((response or {}).get("docstatus", (response or {}).get("status")) or 0) == 1,
        "client_request_id": client_request_id,
        "invoice": _invoice_identity(response or {}),
        "ledger_state": (response or {}).get("ledger_state"),
        "replayed": bool((response or {}).get("replayed")),
        "idempotent": bool((response or {}).get("idempotent", True)),
    }


@frappe.whitelist()
def reconcile_invoice_outbox_entry(
    client_request_id,
    company,
    pos_profile,
    document_type="Sales Invoice",
):
    repaired = repair_invoice_submission(
        client_request_id=client_request_id,
        company=company,
        pos_profile=pos_profile,
        document_type=document_type,
    )
    return {
        "acknowledged": bool(repaired.get("docstatus") == 1),
        "client_request_id": client_request_id,
        "invoice": _invoice_identity(repaired or {}),
        "ledger_state": repaired.get("ledger_state"),
        "repaired": bool(repaired.get("repaired")),
        "idempotent": True,
    }


@frappe.whitelist()
def repair_invoice_outbox_entry(
    client_request_id,
    company,
    pos_profile,
    document_type="Sales Invoice",
):
    return reconcile_invoice_outbox_entry(
        client_request_id=client_request_id,
        company=company,
        pos_profile=pos_profile,
        document_type=document_type,
    )


@frappe.whitelist(methods=["GET"])
def terminal_invoice_status(client_request_id, company, pos_profile, opening, document_type="Sales Invoice"):
    """Check a cashier request without invoking supervisor ledger repair."""
    from frappe.sessions import get_csrf_token
    from posawesome.posawesome.api.invoice_processing import creation

    request_id = str(client_request_id or "").strip()
    if not request_id or not opening:
        frappe.throw("Invoice identity and opening are required")
    profile = creation._resolve_authorized_invoice_profile({"company": company, "pos_profile": pos_profile})
    expected = "POS Invoice" if str(profile.get("create_pos_invoice_instead_of_sales_invoice")) in ("1", "True") else "Sales Invoice"
    if profile.get("company") != company or profile.get("name") != pos_profile or document_type != expected:
        frappe.throw("Invoice type or profile changed", frappe.PermissionError)
    creation._resolve_current_invoice_opening_shift(profile, opening)
    ledger = creation._get_submission_ledger(request_id, company, pos_profile, expected)
    creation._assert_submission_ledger_scope(ledger, pos_profile, company, expected)
    doc = creation.find_invoice_by_client_request_id(
        request_id, preferred_doctype=expected, pos_profile=pos_profile,
        company=company, permission_type="read",
    )
    if not doc and ledger and ledger.get("invoice_name"):
        doc = creation._get_scoped_invoice_doc(
            expected, ledger.get("invoice_name"), pos_profile, company, "read"
        )
    if doc and (doc.get("doctype") != expected or doc.get("posa_pos_opening_shift") != opening
                or doc.get("posa_client_request_id") not in (None, "", request_id)):
        frappe.throw("Invoice scope changed", frappe.PermissionError)
    return {
        "client_request_id": request_id,
        "user": frappe.session.user,
        "invoice": _invoice_identity(doc) if doc else None,
        "missing": not doc and not ledger,
        "csrf_token": get_csrf_token(),
    }


@frappe.whitelist(methods=["GET"])
def terminal_source(company, pos_profile, opening, kind, name):
    """Read a permitted source document for the current opening without creating a draft."""
    from frappe.utils import cint, flt
    from posawesome.posawesome.api.invoice_processing import creation
    from posawesome.posawesome.api.pos_access import get_authorized_pos_profile

    profile = get_authorized_pos_profile(pos_profile, company)
    creation._resolve_current_invoice_opening_shift(profile, opening)
    if (kind not in ("order", "return", "partial") or not isinstance(name, str) or not name or profile.get("company") != company
            or profile.get("name") != pos_profile or cint(profile.get("create_pos_invoice_instead_of_sales_invoice"))):
        frappe.throw("Invalid source scope", frappe.PermissionError)
    source = frappe.get_doc("Sales Order" if kind == "order" else "Sales Invoice", name)
    source.check_permission("read")
    if (source.docstatus != 1 or source.company != company or source.currency != profile.currency
            or source.get("is_return") or source.get("status") in ("Closed", "On Hold", "Cancelled")):
        frappe.throw("Source document is unavailable", frappe.PermissionError)
    limits = {}
    if kind == "order":
        from posawesome.posawesome.api.invoices import create_sales_invoice_from_order

        flag = profile.get("custom_allow_select_sales_order")
        if not cint(profile.get("posa_allow_sales_order") if flag is None else flag):
            frappe.throw("Sales Order selection disabled", frappe.PermissionError)
        invoice = create_sales_invoice_from_order(name)
        if invoice.get("advances") or flt(source.get("advance_paid")) or flt(invoice.get("discount_amount")):
            frappe.throw("Use web POS for orders with advances or additional discounts")
        items = invoice.get("items") or []
        total = invoice.grand_total
    else:
        from posawesome.posawesome.api.invoice_processing.returns import get_invoice_for_return

        if not cint(profile.get("posa_allow_return")) or source.pos_profile != pos_profile:
            frappe.throw("Sales Return disabled", frappe.PermissionError)
        original = get_invoice_for_return(name, pos_profile)
        items = original["items"]
        total = source.grand_total
        if original["posa_return_expired"] or original["is_fully_returned"]:
            frappe.throw("Original invoice needs review in web POS")
        refundable = flt(original["posa_refundable_amount"])
        if kind == "partial":
            if len({row.item_code for row in source.items}) != len(source.items) or refundable <= 0:
                frappe.throw("Use web POS for this return")
            limits = {"refundable": refundable, "remaining": {row.get("item_code"): flt(row.get("qty")) for row in items}}
            items = source.items
        elif (refundable + 0.000001 < flt(total) or len(items) != len(source.items)
              or any(flt(row.get("qty")) != flt(old.qty) for row, old in zip(items, source.items))):
            frappe.throw("Original invoice needs review in web POS")
    if not items or any(row.get("warehouse") != profile.warehouse for row in items):
        frappe.throw("Source warehouse mismatch", frappe.PermissionError)
    return {
        **limits, "kind": kind, "name": name, "customer": source.customer, "currency": source.currency,
        "total": flt(total), "user": frappe.session.user, "opening": opening,
        "items": [{k: row.get(k) for k in ("item_code", "qty", "uom", "rate", "so_detail")} for row in items],
    }

@frappe.whitelist(methods=["POST"])
def terminal_exchange(terminal, client_request_id, return_invoice, sale_invoice):
    """Serialize a native exchange and recover a lost response through the existing exchange ledger."""
    from posawesome.posawesome.api.exchange import get_item_exchange, submit_item_exchange
    from posawesome.posawesome.api.invoice_processing import creation
    from posawesome.posawesome.api.terminal_cutover import check_writer, _read

    sale = _ensure_dict(sale_invoice)
    credit = _ensure_dict(return_invoice)
    opening = sale.get("posa_pos_opening_shift")
    profile = creation._resolve_authorized_invoice_profile(sale, credit)
    creation._resolve_current_invoice_opening_shift(profile, opening)
    if (not opening or opening != credit.get("posa_pos_opening_shift") or not terminal
            or not client_request_id or sale.get("posa_client_request_id") != client_request_id
            or credit.get("posa_client_request_id") != f"{client_request_id}-return"
            or not sale.get("_posa_offline_cashier_token")
            or sale.get("_posa_offline_cashier_token") != credit.get("_posa_offline_cashier_token")
            or not credit.get("return_against") or credit.get("customer") != sale.get("customer")
            or not sale.get("posa_cashier") or sale.get("posa_cashier") != credit.get("posa_cashier")):
        frappe.throw("Invalid exchange scope", frappe.PermissionError)
    assignment = _read(opening, lock=True)
    if not assignment or assignment.state != "Native":
        frappe.throw("Windows billing required", frappe.PermissionError)
    previous = getattr(frappe.flags, "pos_writer", None)
    frappe.flags.pos_writer = terminal
    try:
        check_writer(sale)
        check_writer(credit)
        result = get_item_exchange(client_request_id, profile.name)
        if not result:
            terminal_source(profile.company, profile.name, opening, "return", credit.get("return_against"))
            result = submit_item_exchange(
                credit, sale, data={}, pos_profile=profile.name, client_request_id=client_request_id
            )
        returned = result.get("return_invoice_doc") or {}
        if (result.get("posa_pos_opening_shift") != opening or result.get("customer") != sale.get("customer")
                or returned.get("posa_pos_opening_shift") != opening
                or result.get("posa_client_request_id") != client_request_id
                or returned.get("posa_client_request_id") != credit.get("posa_client_request_id")
                or returned.get("return_against") != credit.get("return_against")
                or result.get("docstatus") != 1 or returned.get("docstatus") != 1
                or result.get("exchange_status") != "Completed"):
            frappe.throw("Exchange scope or status changed", frappe.PermissionError)
        return {
            "client_request_id": client_request_id,
            "return_invoice": returned.get("name"),
            "replacement_invoice": result.get("name"),
            "reference": result.get("exchange_reference"),
        }
    finally:
        frappe.flags.pos_writer = previous
