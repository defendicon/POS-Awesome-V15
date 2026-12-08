"""Explicit operational matches against posted ERPNext customer receipts."""

import json
from decimal import Decimal
from hashlib import sha256

import frappe
from frappe import _

from posawesome.posawesome.api.recovery import ACCOUNT, COMMITMENT, _account, _amount, _authorize, _reason, _settings

ALLOCATION = "POSA Recovery Allocation"
MATCH_REVIEW = "POSA Recovery Match Review"
REVIEW_ISSUES = {
    "commitment-capacity": "The receipt exceeds the remaining commitment amount.",
    "commitment-count": "Expected exactly one open commitment linked to the invoice.",
    "allocation-history": "The receipt already has recovery allocation history.",
    "invoice-state": "The invoice must be submitted and not a return.",
    "invoice-reference": "The receipt needs one full sales invoice reference.",
}


def _receipt_capacity(payment, account, currency):
    if payment.company != account.company or payment.party != account.customer:
        frappe.throw(_("This receipt is outside the recovery account."), frappe.PermissionError)
    if payment.docstatus != 1 or payment.payment_type != "Receive" or payment.party_type != "Customer":
        frappe.throw(_("Select a submitted customer receipt."))
    if (
        payment.paid_from_account_currency != currency
        or payment.paid_to_account_currency != currency
        or payment.get("deductions")
        or payment.get("taxes")
        or payment.difference_amount
    ):
        frappe.throw(_("This receipt requires review before matching."))
    receivable = frappe.get_cached_value("Account", payment.paid_from, ["company", "account_type"])
    if not receivable or tuple(receivable) != (account.company, "Receivable"):
        frappe.throw(_("The receipt must use a company receivable account."))
    paid = Decimal(str(payment.paid_amount))
    received = Decimal(str(payment.received_amount))
    if not paid.is_finite() or not received.is_finite() or paid <= 0 or paid != received:
        frappe.throw(_("This receipt requires review before matching."))
    return received


def _allocation_rows(payment, request_key, targets, reason):
    rows = frappe.db.get_values(
        ALLOCATION, {"payment_entry": payment}, ["name", "commitment", "amount", "request_key", "reversed", "reason"],
        as_dict=True, for_update=True,
    )
    existing = [row for row in rows if row.request_key == request_key]
    if existing:
        original = {row.commitment: Decimal(str(row.amount)) for row in existing}
        if original != targets or any(row.reason != reason for row in existing):
            frappe.throw(_("The allocation request identifier was already used for a different match."))
    return existing, sum((Decimal(str(row.amount)) for row in rows if not row.reversed), Decimal(0))


def _targets(account, allocations):
    if isinstance(allocations, str):
        try:
            allocations = json.loads(allocations)
        except ValueError:
            frappe.throw(_("Enter valid allocation rows."))
    if not isinstance(allocations, dict) or not 1 <= len(allocations) <= 50:
        frappe.throw(_("Select between one and 50 distinct commitments."))
    commitments = {}
    for name, amount in sorted(allocations.items()):
        commitment = frappe.get_doc(COMMITMENT, name, for_update=True)
        if commitment.account != account.name:
            frappe.throw(_("This commitment is outside the recovery account."), frappe.PermissionError)
        commitments[name] = (commitment, Decimal(str(_amount(commitment, amount))))
    return commitments


@frappe.whitelist(methods=["POST"])
def allocate_receipt(account, payment_entry, allocations, request_id, reason):
    account_doc = _account(account)
    reason = _reason(reason)
    if (not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 140
            or request_id.strip().startswith("invoice-reference:")):
        frappe.throw(_("Provide a request identifier of up to 140 characters."))
    payment = frappe.get_doc("Payment Entry", payment_entry, for_update=True)
    payment.check_permission("read")
    # Use the same lock order for matching and cancellation: receipt, account, commitments.
    account_doc = _account(account_doc.name, lock=True)
    currency = frappe.get_cached_value("Company", account_doc.company, "default_currency")
    capacity = _receipt_capacity(payment, account_doc, currency)
    return _allocate_locked(account_doc, payment, currency, capacity, allocations, request_id, reason)


def _allocate_locked(account_doc, payment, currency, capacity, allocations, request_id, reason):
    commitments = _targets(account_doc, allocations)
    targets = {name: value for name, (_, value) in commitments.items()}
    request_key = sha256(request_id.strip().encode()).hexdigest()
    existing, allocated = _allocation_rows(payment.name, request_key, targets, reason)
    if existing:
        return {"allocations": sorted(row.name for row in existing), "duplicate": True}
    if sum(targets.values()) > capacity - allocated:
        frappe.throw(_("The allocation exceeds the remaining receipt amount."))
    updates = []
    for commitment, amount in commitments.values():
        received = Decimal(str(commitment.received_amount or 0))
        if (
            commitment.state != "Open" or commitment.currency != currency
            or amount > Decimal(str(commitment.amount)) - received
        ):
            frappe.throw(_("A selected commitment cannot accept the requested amount."))
        updates.append((commitment, amount, received + amount))
    names = []
    for commitment, amount, received in updates:
        row = frappe.get_doc(
            doctype=ALLOCATION, account=account_doc.name, payment_entry=payment.name,
            commitment=commitment.name, currency=currency, amount=float(amount),
            request_key=request_key, reason=reason, credited_officer=account_doc.officer,
        ).insert(ignore_permissions=True)
        names.append(row.name)
        commitment.received_amount = float(received)
        commitment.save(ignore_permissions=True)
    return {"allocations": sorted(names), "duplicate": False}


def _reverse_rows(rows, reason, user):
    # Only active rows contribute to the materialized fulfillment amount.
    from frappe.utils import now_datetime

    reversed_at = now_datetime()
    reversed_names = []
    for row in sorted(rows, key=lambda row: (row.commitment, row.name)):
        commitment = frappe.get_doc(COMMITMENT, row.commitment, for_update=True)
        amount = Decimal(str(commitment.received_amount or 0)) - Decimal(str(row.amount))
        if amount < 0:
            frappe.throw(_("Recovery fulfillment is inconsistent. Reconcile this receipt before reversing it."))
        commitment.received_amount = float(amount)
        if commitment.state == "Rescheduled":
            commitment.reversal_requires_review = 1
        commitment.save(ignore_permissions=True)
        frappe.db.set_value(ALLOCATION, row.name, {
            "reversed": 1, "reversal_reason": reason, "reversed_by": user, "reversed_at": reversed_at,
        })
        reversed_names.append(row.name)
    return reversed_names


@frappe.whitelist(methods=["POST"])
def reverse_allocation(account, payment_entry, allocation, reason):
    account_doc = _account(account)
    reason = _reason(reason)
    payment = frappe.get_doc("Payment Entry", payment_entry, for_update=True)
    payment.check_permission("read")
    account_doc = _account(account_doc.name, lock=True)
    row = frappe.db.get_value(
        ALLOCATION, {"name": allocation, "account": account_doc.name, "payment_entry": payment.name},
        ["name", "commitment", "amount", "reversed"], as_dict=True, for_update=True,
    )
    if not row:
        frappe.throw(_("This allocation is outside the recovery account or receipt."), frappe.PermissionError)
    if row.reversed:
        return {"reversed": [], "duplicate": True}
    return {"reversed": _reverse_rows([row], reason, frappe.session.user), "duplicate": False}


def on_receipt_cancel(payment, method=None):
    # Payment Entry already holds its own write lock. No recovery role or
    # company activation is required to unwind the source receipt's matches.
    if payment.payment_type != "Receive" or payment.party_type != "Customer":
        return
    rows = frappe.db.get_values(
        ALLOCATION, {"payment_entry": payment.name, "reversed": 0},
        ["name", "account", "commitment", "amount"], as_dict=True, for_update=True,
    )
    if not rows:
        return
    for account in sorted({row.account for row in rows}):
        frappe.get_doc(ACCOUNT, account, for_update=True)
    _reverse_rows(rows, "Source Payment Entry cancelled", frappe.session.user)


@frappe.whitelist()
def list_receipts(account, start=0):
    account = _account(account)
    return frappe.get_list(
        "Payment Entry",
        filters={"company": account.company, "party_type": "Customer", "party": account.customer,
                 "payment_type": "Receive", "docstatus": ("in", [1, 2])},
        fields=["name", "posting_date", "mode_of_payment", "received_amount",
                "paid_to_account_currency", "docstatus", "amended_from"],
        order_by="posting_date desc, name desc", start=max(0, int(start)), page_length=50,
    )


@frappe.whitelist()
def list_receipt_allocations(account, payment_entry, start=0):
    account = _account(account)
    payment = frappe.get_doc("Payment Entry", payment_entry)
    payment.check_permission("read")
    if payment.company != account.company or payment.party_type != "Customer" or payment.party != account.customer:
        frappe.throw(_("This receipt is outside the recovery account."), frappe.PermissionError)
    return frappe.get_all(
        ALLOCATION, filters={"account": account.name, "payment_entry": payment.name},
        fields=["name", "commitment", "amount", "currency", "reason", "creation", "owner",
                "reversed", "reversed_at", "reversed_by", "reversal_reason"],
        order_by="creation desc, name desc", start=max(0, int(start)), page_length=50,
    )


@frappe.whitelist(methods=["POST"])
def match_single_invoice_receipt(account, payment_entry):
    """Match only a full, single ERPNext invoice reference to an explicit invoice commitment."""
    account_doc = _account(account)
    payment = frappe.get_doc("Payment Entry", payment_entry, for_update=True)
    payment.check_permission("read")
    account_doc = _account(account_doc.name, lock=True)
    if not _settings(account_doc.company).match_single_invoice_receipts:
        frappe.throw(_("Invoice reference matching is disabled for this company."), frappe.PermissionError)
    currency = frappe.get_cached_value("Company", account_doc.company, "default_currency")
    capacity = _receipt_capacity(payment, account_doc, currency)
    refs = payment.get("references") or []
    if (
        len(refs) != 1 or refs[0].reference_doctype != "Sales Invoice"
        or Decimal(str(refs[0].allocated_amount or 0)) != capacity
    ):
        return _record_review(account_doc, payment, "invoice-reference")
    invoice = frappe.get_doc("Sales Invoice", refs[0].reference_name)
    invoice.check_permission("read")
    if invoice.company != account_doc.company or invoice.customer != account_doc.customer:
        frappe.throw(_("This invoice is outside the recovery account."), frappe.PermissionError)
    if invoice.docstatus != 1 or invoice.is_return:
        return _record_review(account_doc, payment, "invoice-state")

    # One operation per original receipt. A reversal requires deliberate manual review.
    request_id = f"invoice-reference:{payment.name}"
    request_key = sha256(request_id.encode()).hexdigest()
    rows = frappe.db.get_values(
        ALLOCATION, {"payment_entry": payment.name}, ["name", "request_key", "reversed"],
        as_dict=True, for_update=True,
    )
    if rows:
        if all(row.request_key == request_key and not row.reversed for row in rows):
            return {"status": "Matched", "allocations": sorted(row.name for row in rows), "duplicate": True}
        return _record_review(account_doc, payment, "allocation-history")
    candidates = frappe.db.get_values(
        COMMITMENT, {"account": account_doc.name, "sales_invoice": invoice.name,
                     "currency": currency, "state": "Open"},
        ["name", "amount", "received_amount"], as_dict=True, for_update=True,
    )
    open_commitments = [
        row for row in candidates if Decimal(str(row.amount)) > Decimal(str(row.received_amount or 0))
    ]
    if len(open_commitments) != 1:
        return _record_review(account_doc, payment, "commitment-count")
    commitment = open_commitments[0]
    if Decimal(str(commitment.amount)) - Decimal(str(commitment.received_amount or 0)) < capacity:
        return _record_review(account_doc, payment, "commitment-capacity")
    match = _allocate_locked(
        account_doc, payment, currency, capacity, {commitment.name: capacity},
        request_id, "Matched by single ERPNext sales invoice reference",
    )
    return {"status": "Matched", **match}


def _record_review(account, payment, issue):
    # The caller holds the receipt lock, serializing review creation and resolution.
    review = frappe.db.get_value(
        MATCH_REVIEW, {"account": account.name, "payment_entry": payment.name, "status": "Open", "issue": issue},
        "name", for_update=True,
    )
    if not review:
        review = frappe.get_doc(
            doctype=MATCH_REVIEW, account=account.name, payment_entry=payment.name, issue=issue,
        ).insert(ignore_permissions=True).name
    return {"status": "Review", "reason": _(REVIEW_ISSUES[issue]), "review": review}


@frappe.whitelist()
def list_receipt_reviews(account, payment_entry, start=0):
    account = _account(account)
    payment = frappe.get_doc("Payment Entry", payment_entry)
    payment.check_permission("read")
    if payment.company != account.company or payment.party_type != "Customer" or payment.party != account.customer:
        frappe.throw(_("This receipt is outside the recovery account."), frappe.PermissionError)
    rows = frappe.get_all(
        MATCH_REVIEW, filters={"account": account.name, "payment_entry": payment.name},
        fields=["name", "issue", "status", "creation", "resolution_note", "resolved_by", "resolved_at"],
        order_by="creation desc, name desc", start=max(0, int(start)), page_length=50,
    )

    for row in rows:
        row["issue_label"] = _(REVIEW_ISSUES.get(row.issue, row.issue))
    return rows


@frappe.whitelist(methods=["POST"])
def resolve_receipt_review(account, payment_entry, review, resolution, reason):
    from frappe.utils import now_datetime

    account = _account(account)
    user, _manager = _authorize(account.company, manage=True)
    payment = frappe.get_doc("Payment Entry", payment_entry, for_update=True)
    payment.check_permission("read")
    account = _account(account.name, lock=True)
    if payment.company != account.company or payment.party_type != "Customer" or payment.party != account.customer:
        frappe.throw(_("This receipt is outside the recovery account."), frappe.PermissionError)
    case = frappe.get_doc(MATCH_REVIEW, review, for_update=True)
    if case.account != account.name or case.payment_entry != payment.name:
        frappe.throw(_("This review is outside the recovery account or receipt."), frappe.PermissionError)
    if case.status != "Open":
        return {"status": case.status, "duplicate": True}
    reason = _reason(reason)
    if resolution not in {"Allocated", "Dismissed"}:
        frappe.throw(_("Select a valid review resolution."))
    if resolution == "Allocated" and not frappe.db.get_value(
        ALLOCATION, {"account": account.name, "payment_entry": payment.name, "reversed": 0},
        "name", for_update=True,
    ):
        frappe.throw(_("This receipt has no active recovery allocation."))
    case.status = resolution
    case.resolution_note = reason
    case.resolved_by = user
    case.resolved_at = now_datetime()
    case.save(ignore_permissions=True)
    return {"status": case.status, "duplicate": False}
