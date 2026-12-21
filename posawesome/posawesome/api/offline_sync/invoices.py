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
def terminal_invoice_status(client_request_id, company, pos_profile, opening):
    """Check a cashier request without invoking supervisor ledger repair."""
    from frappe.sessions import get_csrf_token
    from posawesome.posawesome.api.invoice_processing import creation

    request_id = str(client_request_id or "").strip()
    if not request_id or not opening:
        frappe.throw("Invoice identity and opening are required")
    profile = creation._resolve_authorized_invoice_profile({"company": company, "pos_profile": pos_profile})
    if (profile.get("company") != company or profile.get("name") != pos_profile
            or profile.get("create_pos_invoice_instead_of_sales_invoice")):
        frappe.throw("Sales Invoice profile required", frappe.PermissionError)
    creation._resolve_current_invoice_opening_shift(profile, opening)
    ledger = creation._get_submission_ledger(request_id, company, pos_profile, "Sales Invoice")
    creation._assert_submission_ledger_scope(ledger, pos_profile, company, "Sales Invoice")
    doc = creation.find_invoice_by_client_request_id(
        request_id, preferred_doctype="Sales Invoice", pos_profile=pos_profile,
        company=company, permission_type="read",
    )
    if not doc and ledger and ledger.get("invoice_name"):
        doc = creation._get_scoped_invoice_doc(
            "Sales Invoice", ledger.get("invoice_name"), pos_profile, company, "read"
        )
    if doc and (doc.get("doctype") != "Sales Invoice" or doc.get("posa_pos_opening_shift") != opening
                or doc.get("posa_client_request_id") not in (None, "", request_id)):
        frappe.throw("Invoice scope changed", frappe.PermissionError)
    return {
        "client_request_id": request_id,
        "user": frappe.session.user,
        "invoice": _invoice_identity(doc) if doc else None,
        "missing": not doc and not ledger,
        "csrf_token": get_csrf_token(),
    }
