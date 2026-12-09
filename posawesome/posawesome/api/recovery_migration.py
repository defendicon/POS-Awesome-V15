"""Operator-invoked import from a prepared legacy export. No legacy app import."""

import json
from collections import Counter
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from uuid import uuid4

import frappe
from frappe import _
from frappe.utils import getdate

from posawesome.posawesome.api.recovery import ACCOUNT, COMMITMENT, FOLLOW_UP, OUTCOMES, PRIORITIES, SCHEDULE, SETTINGS, _amount, _validate_officer
from posawesome.posawesome.api.recovery import _account_key, _normalize_exclusions

from posawesome.posawesome.api.recovery_allocation import ALLOCATION, _receipt_capacity
from posawesome.posawesome.api.recovery_schedule import occurrence_date

MIGRATION_RECORD = "POSA Recovery Migration Record"
TYPES = {
    "settings": SETTINGS,
    "accounts": ACCOUNT,
    "schedules": SCHEDULE,
    "commitments": COMMITMENT,
    "allocations": ALLOCATION,
    "follow_ups": FOLLOW_UP,
    "assignments": "POSA Recovery Assignment",
    "targets": "POSA Recovery Target",
    "snapshots": "POSA Recovery Forecast Snapshot",
}
MAX_RECORDS = 500
HISTORICAL_FOLLOW_UP_OUTCOMES = {"Payment Refused", "Other"}
PLAN_FIELDS = ("enabled", "priority", "outcome", "state", "currency", "frequency",
               "interval_days", "interval_months", "next_index", "stopped", "scope", "archived")


def _digest(value):
    try:
        payload = json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, RecursionError):
        frappe.throw(_("Recovery export rows must contain valid JSON values, UTF-8 text, and finite numbers."))
    return sha256(payload).hexdigest()


def _require(condition, message):
    if not condition:
        frappe.throw(message)


def _validate_manifest(manifest):
    _require(isinstance(manifest, dict) and type(manifest.get("version")) is int and manifest["version"] == 1,
             _("Expected a version 1 recovery export."))
    _require(not (manifest.keys() - {"version", "source", "company", *TYPES}), _("The export contains unsupported sections."))
    _require(isinstance(manifest.get("source"), str) and bool(manifest["source"].strip()),
             _("The export needs a stable source identifier."))
    _require(isinstance(manifest.get("company"), str) and bool(manifest["company"].strip()),
             _("Select a target company."))
    all_rows = [manifest.get(kind, []) for kind in TYPES]
    _require(all(isinstance(rows, list) for rows in all_rows), _("Every export section must contain a list."))
    _require(sum(map(len, all_rows)) <= MAX_RECORDS, _("Import at most 500 records per batch."))
    for rows in all_rows:
        _require(all(isinstance(row, dict) and isinstance(row.get("name"), str) and row["name"].strip() for row in rows),
                 _("Every legacy row needs a source name."))
        _require(len({row["name"] for row in rows}) == len(rows), _("The export contains a duplicate source name."))
        for row in rows:
            _require(row.get("company") == manifest["company"], _("A legacy row belongs to a different company."))
            for field in ("recovery_account", "recurring_agreement", "source_followup", "commitment"):
                reference = row.get(field)
                _require(reference is None or reference == "" or
                         (isinstance(reference, str) and reference.strip()),
                         _("Source reference {0} must be a record name.").format(field))
            for field in ("customer", "assigned_user", "purpose_invoice", "reference_invoice",
                          "previous_officer", "new_officer", "credited_officer", "reversed_by",
                          "followup_by", "assigned_by", "allocated_by", "generated_by"):
                reference = row.get(field)
                _require(reference is None or reference == "" or
                         (isinstance(reference, str) and reference.strip()),
                         _("Destination reference {0} must be a record name.").format(field))
    _require(len(manifest.get("settings", [])) <= 1, _("Only one settings row per company can be imported."))
    follow_up_names = {row["name"] for row in manifest.get("follow_ups", [])}
    linked_follow_ups = set()
    for row in manifest.get("commitments", []):
        follow_up = row.get("source_followup")
        if follow_up:
            _require(follow_up in follow_up_names and follow_up not in linked_follow_ups,
                     _("Include a unique source follow-up for promise {0}.").format(row["name"]))
            linked_follow_ups.add(follow_up)
    commitment_names = {row["name"] for row in manifest.get("commitments", [])}
    for row in manifest.get("allocations", []):
        _require(isinstance(row.get("payment_entry"), str) and row["payment_entry"].strip(),
                 _("Map the allocation to an existing Payment Entry."))
        _require(row.get("commitment") in commitment_names,
                 _("Include the source commitment for allocation {0}.").format(row["name"]))


def _read_manifest(manifest):
    if isinstance(manifest, str):
        duplicate_fields = False

        def read_object(pairs):
            nonlocal duplicate_fields
            value = dict(pairs)
            duplicate_fields |= len(value) != len(pairs)
            return value

        try:
            manifest = json.loads(manifest, object_pairs_hook=read_object)
        except (ValueError, RecursionError) as error:
            if hasattr(error, "lineno") and hasattr(error, "colno"):
                frappe.throw(_("Invalid recovery export JSON at line {0}, column {1}.").format(error.lineno, error.colno))
            frappe.throw(_("Invalid recovery export JSON."))
        _require(not duplicate_fields, _("The recovery export JSON contains duplicate fields."))
    _validate_manifest(manifest)
    return manifest


def _target(company, source, kind, name, *, lock=False):
    key = _digest([company, source, kind, name])
    target = frappe.db.get_value(
        MIGRATION_RECORD, {"source_key": key, "company": company},
        ["fingerprint", "target_doctype", "target_name", "source_audit"],
        as_dict=True, for_update=lock,
    )
    return key, target


def _account_row(company, row, *, already_imported=False):
    customer = row.get("customer")
    _require(bool(customer), _("A recovery account must have a customer."))
    customer_doc = frappe.get_doc("Customer", customer)
    customer_doc.check_permission("read")
    officer = row.get("assigned_user")
    if not already_imported:
        _require(bool(officer) and bool(frappe.db.get_value("User", officer, "enabled")),
                 _("Map the recovery account to an enabled officer."))
        _validate_officer(company, customer, officer)
    priority = row.get("priority")
    if priority is None or priority == "":
        priority = "Normal"
    priority = "Urgent" if priority == "Critical" else priority
    _require(isinstance(priority, str) and priority in PRIORITIES, _("Map the recovery account to a supported priority."))
    status = _account_status(row)
    next_follow_up = _optional_date(row.get("next_followup_date"))
    return {
        "company": company, "customer": customer, "officer": officer, "priority": priority,
        "account_key": _account_key(company, customer),
        "next_follow_up": next_follow_up if status == "Active" else None,
    }


def _account_status(row):
    status = row.get("recovery_status")
    if status is None or status == "":
        return "Active"
    _require(isinstance(status, str) and status in {"Active", "On Hold", "Settled", "Excluded"},
             _("Map the legacy recovery account status."))
    return status


def _optional_date(value):
    if value is None or value == "":
        return None
    try:
        parsed = date.fromisoformat(value)
    except (TypeError, ValueError):
        frappe.throw(_("Use YYYY-MM-DD for dates in the recovery export."))
    _require(parsed.isoformat() == value, _("Use YYYY-MM-DD for dates in the recovery export."))
    return parsed


def _settings_row(company, row):
    raw_minimum = row.get("minimum_balance")
    try:
        minimum = Decimal(str(0 if raw_minimum is None or raw_minimum == "" else raw_minimum))
    except InvalidOperation:
        frappe.throw(_("Map the minimum balance to a valid amount."))
    interval = row.get("default_interval")
    if interval is None:
        interval = 1
    exclude_internal = row.get("exclude_internal", 1)
    _require(minimum.is_finite() and 0 <= minimum < Decimal("1000000000000"),
             _("Map the minimum balance to a non-negative supported amount."))
    _require(type(interval) is int and 1 <= interval <= 366, _("Map the follow-up interval to an integer from 1 to 366."))
    _require(str(exclude_internal) in {"0", "1"}, _("Map the internal customer exclusion to 0 or 1."))
    values = {"company": company, "enabled": 0, "exclude_internal_customers": int(exclude_internal),
              "minimum_outstanding": float(minimum), "follow_up_interval_days": interval}
    for field, doctype in (("excluded_customers", "Customer"), ("excluded_customer_groups", "Customer Group")):
        if row.get(field) is not None:
            values[field] = _normalize_exclusions(doctype, row[field])
    return values


def _currency(value):
    _require(isinstance(value, str) and bool(value) and frappe.db.exists("Currency", value),
             _("Map the legacy currency to an existing Currency."))
    return value


def _child_row(company, kind, row, parent, *, already_imported=False, imported_currency=None):
    _require(row.get("customer") == parent["customer"], _("A child record has a different customer from its account."))
    if kind == "follow_ups":
        outcome = row.get("outcome")
        _require(isinstance(outcome, str), _("Map the legacy follow-up outcome to a supported outcome."))
        outcome = {
            "Promise to Pay": "Promised", "No Response": "No Answer", "Call Again Later": "More Time",
            "Payment Dispute": "Dispute", "Payment Received": "Completed",
        }.get(outcome, outcome)
        _require(outcome in OUTCOMES or outcome in HISTORICAL_FOLLOW_UP_OUTCOMES,
                 _("Map the legacy follow-up outcome to a supported outcome."))
        return {"outcome": outcome, "remarks": row.get("remarks"), "next_follow_up": _optional_date(row.get("next_followup_date"))}

    currency = _currency(row.get("commitment_currency") or imported_currency
                         or frappe.get_cached_value("Company", company, "default_currency"))
    state = _commitment_state(row.get("commitment_status"))
    purpose = _commitment_purpose(row)
    due = _optional_date(row.get("promised_date"))
    _require(due, _("A commitment needs a promised date."))
    invoice = row.get("purpose_invoice")
    if invoice:
        doc = frappe.get_doc("Sales Invoice", invoice)
        doc.check_permission("read")
        _require(doc.company == company and doc.customer == parent["customer"]
                 and (already_imported or doc.docstatus == 1),
                 _("The linked invoice is outside the commitment's company or customer."))
    draft = frappe.get_doc(doctype=COMMITMENT, currency=currency)
    return {"purpose": purpose, "currency": currency, "amount": _amount(draft, row.get("promised_amount")),
            "due_date": due, "state": state, "sales_invoice": invoice}


def _commitment_purpose(row):
    purpose = row.get("commitment_title") or row.get("purpose_description")
    _require(isinstance(purpose, str) and 0 < len(purpose.strip()) <= 140, _("Enter a valid commitment purpose."))
    return purpose.strip()


def _commitment_state(state):
    mapped_states = {"Cancelled": "Cancelled", "Disputed": "Disputed", "Superseded": "Rescheduled", "Pending": "Open",
                     "Upcoming": "Open", "Due": "Open", "Due Today": "Open",
                     "Broken": "Open", "Broken Promise": "Open", "Completed": "Open",
                     "Partially Paid": "Open", "Partially Paid - Overdue": "Open"}
    _require(isinstance(state, str) and state in mapped_states, _("Map the legacy commitment status before importing."))
    return mapped_states[state]


def _received_amount(values, raw_amount):
    try:
        received = Decimal(str(0 if raw_amount is None or raw_amount == "" else raw_amount))
    except InvalidOperation:
        frappe.throw(_("The legacy received amount is invalid."))
    _require(received.is_finite() and 0 <= received <= Decimal(str(values["amount"])),
             _("The legacy received amount must be between zero and the commitment amount."))
    if received:
        draft = frappe.get_doc(doctype=COMMITMENT, currency=values["currency"])
        _require(received == round(received, draft.precision("received_amount")),
                 _("The legacy received amount exceeds the destination field precision."))
    return received


def _schedule_row(row, *, account_active=True):
    frequency = row.get("frequency")
    interval = row.get("frequency_interval")
    if interval is None:
        interval = 1
    _require(type(interval) is int and 1 <= interval <= 366, _("Invalid schedule interval."))
    _require(isinstance(frequency, str), _("Map the schedule to a supported recurrence."))
    if frequency in {"Daily", "Weekly"} and interval != 1:
        interval *= 7 if frequency == "Weekly" else 1
        frequency = "Custom"
    _require(frequency in {"Daily", "Weekly", "Monthly", "Custom"}
             and interval <= 366,
             _("Map the schedule to a supported recurrence."))
    _require(not any(row.get(f"allow_{day}") in (False, 0, "0")
                     for day in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"))
             and row.get("holiday_policy") in (None, "", "Ignore", "None", "Skip")
             and not row.get("excluded_holidays"),
             _("Translate calendar exceptions before importing a schedule."))
    start = _optional_date(row.get("start_date"))
    end = _optional_date(row.get("end_date"))
    index = row.get("generated_installments", 0)
    _require(bool(start) and (not end or end >= start) and type(index) is int and 0 <= index <= 36600,
             _("Invalid schedule dates or generation cursor."))
    days = interval if frequency == "Custom" else None
    months = interval if frequency == "Monthly" else 1
    count = row.get("scheduled_installments", 0)
    _require(type(count) is int and 0 <= count <= 36600 and (not count or index <= count),
             _("The generation cursor exceeds the scheduled installment count."))
    previous = _optional_date(row.get("last_generated_due_date"))
    try:
        next_due = occurrence_date(start, frequency, days, index, interval_months=months)
        last_generated = occurrence_date(start, frequency, days, index - 1, interval_months=months) if index else None
        final_due = occurrence_date(start, frequency, days, count - 1, interval_months=months) if count else None
    except (OverflowError, ValueError):
        frappe.throw(_("The schedule cursor exceeds the supported calendar."))
    _require(previous == last_generated,
             _("The schedule cursor does not match the last generated occurrence."))
    _require(not end or not previous or previous <= end,
             _("The last generated occurrence is after the schedule end date."))
    if final_due:
        _require(not end or final_due <= end, _("The last scheduled installment is after the schedule end date."))
        end = final_due
    state = row.get("agreement_status")
    _require(isinstance(state, str) and state in {
        "Active", "Completed", "Cancelled", "Stopped", "Suspended",
        "Pending Approval", "Approved", "Rejected", "Expired",
    },
             _("Map the agreement status to an active or stopped schedule."))
    purpose = row.get("agreement_title")
    currency = _currency(row.get("currency"))
    _require(isinstance(purpose, str) and 0 < len(purpose.strip()) <= 140,
             _("The schedule needs a valid purpose and currency."))
    draft = frappe.get_doc(doctype=SCHEDULE, currency=currency)
    amount = _amount(draft, row.get("installment_amount"))
    stopped = state != "Active" or not account_active
    stop_reason = row.get("status_reason") if stopped else None
    if state == "Rejected" and not stop_reason:
        stop_reason = row.get("decision_reason")
    if not account_active and not stop_reason:
        stop_reason = _("Legacy recovery account was inactive.")
    if not stopped and row.get("agreement_model") == "Fixed Outstanding" and (not count or index < count):
        total = _amount(draft, row.get("agreement_amount"))
        _require(count and Decimal(str(total)) == Decimal(str(amount)) * count,
                 _("Normalize fixed agreements with an adjusted installment before importing."))
    return {"purpose": purpose.strip(), "currency": currency, "amount": amount,
            "starts_on": start, "ends_on": end, "frequency": frequency, "interval_days": days,
            "interval_months": months, "next_index": index, "next_due_date": next_due, "stopped": int(stopped),
            "stop_reason": stop_reason}


def _occurrence(row, schedule):
    index = row.get("installment_number")
    _require(type(index) is int and 1 <= index <= schedule["next_index"],
             _("The commitment is outside the imported schedule cursor."))
    try:
        due = occurrence_date(
            getdate(schedule["starts_on"]), schedule["frequency"], schedule.get("interval_days"), index - 1,
            interval_months=schedule.get("interval_months") or 1,
        )
    except (OverflowError, ValueError):
        frappe.throw(_("The commitment occurrence exceeds the supported schedule calendar."))
    _require(_optional_date(row.get("scheduled_due_date")) == due,
             _("The commitment does not match its schedule occurrence."))
    end = schedule.get("ends_on")
    _require(not end or due <= getdate(end), _("The commitment occurrence is after the schedule end date."))
    return due


def _check_available_occurrence(schedule, due, *, lock):
    existing = frappe.db.get_value(
        COMMITMENT, {"schedule": schedule, "occurs_on": due}, "name", for_update=lock,
    )
    _require(not existing, _("A native commitment already exists for the schedule occurrence."))


def _allocation_row(company, row, commitment, key, apply, *, already_imported=False):
    currency = commitment["values"]["currency"]
    _require(bool(row.get("payment_entry")), _("Map the allocation to an existing Payment Entry."))
    payment = frappe.get_doc("Payment Entry", row["payment_entry"], for_update=apply)
    payment.check_permission("read")
    account = frappe._dict(company=company, customer=commitment["customer"])
    _require(payment.company == company and payment.party == account.customer
             and payment.party_type == "Customer" and payment.payment_type == "Receive",
             _("The allocation receipt is outside the company or customer."))
    if row.get("reference_invoice"):
        invoice = frappe.get_doc("Sales Invoice", row["reference_invoice"])
        invoice.check_permission("read")
        _require(invoice.company == company and invoice.customer == account.customer,
                 _("The allocation invoice is outside the company or customer."))
    status = row.get("allocation_status")
    _require(isinstance(status, str) and status in {"Active", "Reversed"}, _("Map the allocation status."))
    reversed_row = status == "Reversed"
    historical = reversed_row or already_imported
    if historical:
        _require(payment.docstatus in {1, 2} and payment.paid_to_account_currency == currency,
                 _("A historical allocation needs a submitted or cancelled receipt in the commitment currency."))
    capacity = None if historical else _receipt_capacity(payment, account, currency)
    draft = frappe.get_doc(doctype=ALLOCATION, currency=currency)
    amount = _amount(draft, row.get("allocated_amount"))
    reason = _allocation_reason(row)
    values = {"payment_entry": payment.name, "currency": currency, "amount": amount,
              "reason": reason, "request_key": key, "reversed": int(reversed_row)}
    credited_officer = _allocation_credit(row, commitment["officer"])
    if credited_officer:
        values["credited_officer"] = _historical_user(credited_officer)
    if reversed_row:
        reversal_reason = row.get("reversal_reason")
        _require(row.get("reversed_by") and row.get("reversed_on")
                 and isinstance(reversal_reason, str) and reversal_reason.strip(),
                 _("A reversed allocation requires a matching receipt and reversal audit."))
        values.update(reversed_by=_historical_user(row["reversed_by"]), reversed_at=_historical_time(row["reversed_on"]),
                      reversal_reason=reversal_reason.strip())
    return values, capacity


def _allocation_reason(row):
    reason = row.get("allocation_reason") or row.get("remarks")
    _require(isinstance(reason, str) and bool(reason.strip()), _("The allocation requires its audit reason."))
    return reason.strip()


def _allocation_credit(row, assigned_officer):
    return row.get("credited_officer", assigned_officer) or None


def _historical_user(user):
    _require(bool(user) and frappe.db.exists("User", user), _("Map the historical actor to a known user."))
    return user


def _historical_time(timestamp):
    try:
        event_time = datetime.fromisoformat(timestamp)
    except (TypeError, ValueError):
        frappe.throw(_("Use an ISO date and time for the historical event."))
    _require(len(timestamp) >= 19 and event_time.tzinfo is None,
             _("Use a site-local historical event time with seconds and no timezone offset."))
    return event_time


def _history_metadata(kind, row):
    fields = {
        "follow_ups": ("followup_datetime", "followup_by"),
        "assignments": ("assigned_on", "assigned_by"),
        "allocations": ("allocated_on", "allocated_by"),
        "snapshots": ("generated_on", "generated_by"),
        "commitments": ("commitment_datetime", "generated_by"),
    }
    if kind not in fields:
        return {}
    time_field, actor_field = fields[kind]
    metadata = {}
    timestamp = row.get(time_field)
    if timestamp:
        metadata["creation"] = _historical_time(timestamp)
    if row.get(actor_field):
        metadata["owner"] = _historical_user(row[actor_field])
    return metadata


def _target_row(company, row):
    scope = row.get("target_scope")
    officer, customer = row.get("assigned_user"), row.get("customer")
    _require(isinstance(scope, str) and scope in {"Company", "Officer", "Customer"} and bool(officer) == (scope == "Officer")
             and bool(customer) == (scope == "Customer"), _("Map the legacy target scope."))
    if officer:
        _historical_user(officer)
    if customer:
        frappe.get_doc("Customer", customer).check_permission("read")
    start, end = _optional_date(row.get("from_date")), _optional_date(row.get("to_date"))
    _require(start and end and start <= end, _("The target needs a valid date window."))
    status, currency = row.get("target_status"), _currency(row.get("currency"))
    _require(isinstance(status, str) and status in {"Active", "Inactive"} and bool(currency), _("The target needs a supported status and currency."))
    _require(status == "Inactive" or (end - start).days <= 366,
             _("An active target period can span at most 367 calendar days."))
    draft = frappe.get_doc(doctype=TYPES["targets"], currency=currency)
    return {"company": company, "scope": scope, "officer": officer, "customer": customer,
            "starts_on": start, "ends_on": end, "currency": currency,
            "amount": _amount(draft, row.get("target_amount")), "archived": int(status == "Inactive")}


def _snapshot_amount(value):
    try:
        amount = Decimal(str(value))
    except InvalidOperation:
        frappe.throw(_("The snapshot contains an invalid amount."))
    _require(amount.is_finite() and 0 <= amount < Decimal("1000000000000"),
             _("The snapshot contains an unsupported amount."))
    return amount


def _assignment_row(row):
    previous = row.get("previous_officer")
    if previous:
        previous = _historical_user(previous)
    officer = _historical_user(row.get("new_officer"))
    reason = row.get("reason")
    _require(isinstance(reason, str) and bool(reason.strip()), _("Assignment history requires a reason."))
    return {"previous_officer": previous or None, "officer": officer, "reason": reason.strip()}


def _snapshot_row(row, key):
    start, end = _optional_date(row.get("from_date")), _optional_date(row.get("to_date"))
    _require(start and end and 0 <= (end - start).days <= 366, _("The snapshot needs a valid date window."))
    payload = row.get("snapshot_payload")
    _require(isinstance(payload, dict) and isinstance(payload.get("rows"), list)
             and isinstance(payload.get("overdue"), list), _("Normalize the snapshot to account forecast rows."))
    currency = _currency(row.get("currency"))
    totals = {}
    for entry in payload["rows"]:
        _require(isinstance(entry, dict), _("The snapshot contains an invalid row."))
        due = _optional_date(entry.get("date"))
        _require(due and start <= due <= end, _("A snapshot row falls outside its date window."))
        committed, recurring = (_snapshot_amount(entry.get(field)) for field in ("committed", "recurring"))
        prior_committed, prior_recurring = totals.get(due, (Decimal(0), Decimal(0)))
        totals[due] = (prior_committed + committed, prior_recurring + recurring)
    rows = [
        {"date": due.isoformat(), "currency": currency, "committed": float(committed),
         "recurring": float(recurring), "expected_cash_in": float(committed + recurring)}
        for due, (committed, recurring) in sorted(totals.items())
    ]
    overdue_amount = Decimal(0)
    for entry in payload["overdue"]:
        _require(isinstance(entry, dict), _("The snapshot contains an invalid overdue row."))
        overdue_amount += _snapshot_amount(entry.get("amount"))
    overdue = [{"currency": currency, "amount": float(overdue_amount)}] if overdue_amount else []
    return {"as_of_date": start, "through_date": end, "fingerprint": key,
            "forecast_data": json.dumps({"as_of": start.isoformat(), "through": end.isoformat(),
                                         "rows": rows, "overdue": overdue})}


def _audit(row, *, resolved_currency=None):
    fields = ("name", "source_followup", "followup_datetime", "followup_by", "assigned_by",
              "assigned_on", "allocated_by", "allocated_on", "generated_by", "generated_on",
              "commitment_status", "commitment_datetime", "agreement_status", "status_reason",
              "requested_by", "requested_on", "decision_by", "decision_on", "decision_reason",
              "activated_by", "activated_on",
              "reference_invoice", "recovery_status", "next_followup_date", "customer", "remarks")
    audit = {field: row[field] for field in fields if row.get(field)}
    if resolved_currency:
        audit["resolved_currency"] = resolved_currency
    if "agreement_status" in row:
        audit["generated_installments"] = row.get("generated_installments", 0)
    return json.dumps(audit, ensure_ascii=False)


def _reconciliation(commitments, report):
    by_currency = {}
    for commitment in commitments.values():
        values = commitment["values"]
        currency = values["currency"]
        totals = by_currency.setdefault(currency, {
            "promised": Decimal(0), "received": Decimal(0), "active_allocated": Decimal(0),
        })
        totals["promised"] += Decimal(str(values["amount"]))
        totals["received"] += commitment["received"]
        totals["active_allocated"] += commitment["matched"]
    return {
        "counts": dict(sorted(Counter(row["action"] for row in report).items())),
        "currencies": [
            {"currency": currency, **{name: str(value) for name, value in totals.items()}}
            for currency, totals in sorted(by_currency.items())
        ],
    }


def _manifest_fingerprint(manifest, expected_fingerprint):
    manifest_fingerprint = _digest(manifest)
    if expected_fingerprint is not None:
        _require(manifest_fingerprint == expected_fingerprint,
                 _("The recovery export differs from the reviewed manifest."))
    return manifest_fingerprint


def import_legacy_export(manifest, apply=False, *, expected_fingerprint=None):
    """Validate by default. The explicit apply flag writes one atomic batch."""
    frappe.only_for("System Manager")
    manifest = _read_manifest(manifest)
    _require(type(apply) is bool, _("Use a Boolean apply flag."))
    manifest_fingerprint = _manifest_fingerprint(manifest, expected_fingerprint)
    company, source = manifest["company"], manifest["source"]
    frappe.get_doc("Company", company, for_update=apply).check_permission("read")
    _require(not frappe.db.get_value(SETTINGS, company, "enabled", for_update=apply),
             _("Disable native recovery during the import."))
    plan = []
    accounts = {}
    account_keys = set()
    schedules = {}
    occurrences = set()
    commitments = {}
    follow_up_promises = {}
    receipt_additions = {}
    receipt_capacities = {}
    mapped_targets = set()
    for kind, doctype in TYPES.items():
        rows = manifest.get(kind, [])
        if kind == "allocations":
            # Match the order of receipt locks across batches regardless of export row order.
            rows = sorted(rows, key=lambda row: row["payment_entry"])
        for row in rows:
            name = row["name"]
            key, existing = _target(company, source, kind, name, lock=apply)
            fingerprint = _digest(row)
            if existing:
                _require(existing.fingerprint == fingerprint, _("A previously imported source row changed."))
                _require(existing.target_doctype == doctype, _("A migration mapping references an unexpected record type."))
                target = (doctype, existing.target_name)
                _require(target not in mapped_targets, _("Several source rows map to the same native record."))
                _require(existing.target_name and frappe.db.get_value(doctype, existing.target_name, "name", for_update=apply),
                         _("The target of a previously imported source row is missing."))
                if kind in {"settings", "targets"}:
                    target_company = frappe.db.get_value(doctype, existing.target_name, "company", for_update=apply)
                    _require(target_company == company,
                             _("The mapped native record for source row {0} belongs to another company.").format(name))
                mapped_targets.add(target)
            parent = None
            schedule_key = None
            commitment_key = None
            if kind == "settings":
                if not existing:
                    _require(not frappe.db.get_value(SETTINGS, company, "name", for_update=apply),
                             _("Native company settings already exist."))
                values = _settings_row(company, row)
            elif kind == "accounts":
                values = _account_row(company, row, already_imported=bool(existing))
                account_key = values["account_key"]
                _require(account_key not in account_keys, _("Two export accounts refer to the same customer and company."))
                account_keys.add(account_key)
                if existing:
                    account = frappe.get_doc(ACCOUNT, existing.target_name, for_update=apply)
                    _require(account.company == company and account.customer == values["customer"],
                             _("A mapped recovery account belongs to another company or customer."))
                else:
                    _require(not frappe.db.get_value(ACCOUNT, {"account_key": account_key}, "name", for_update=apply),
                             _("A native recovery account already exists."))
                accounts[name] = {"customer": values["customer"], "target": existing.target_name if existing else None,
                                  "active": _account_status(row) == "Active"}
            elif kind == "targets":
                values = _target_row(company, row)
            elif kind == "allocations":
                commitment_key = row.get("commitment")
                commitment = commitments[commitment_key]
                _require(row.get("customer") == commitment["customer"],
                         _("Include the corresponding commitment and customer in the allocation batch."))
                parent = commitment["parent"]
                _require(bool(existing) == bool(commitment["target"]),
                         _("Import a commitment and all its allocations together."))
                values, capacity = _allocation_row(company, row, commitment, key, apply, already_imported=bool(existing))
                amount = Decimal(str(values["amount"]))
                if not values["reversed"]:
                    commitment["matched"] += amount
                    if not existing:
                        receipt = values["payment_entry"]
                        receipt_additions[receipt] = receipt_additions.get(receipt, Decimal(0)) + amount
                        receipt_capacities[receipt] = capacity
            else:
                parent = row.get("recovery_account")
                if parent not in accounts and parent:
                    _previous_key, previous = _target(company, source, "accounts", parent, lock=apply)
                    if previous and previous.target_doctype == ACCOUNT:
                        account = frappe.get_doc(ACCOUNT, previous.target_name, for_update=apply)
                        audit = json.loads(previous.source_audit or "{}")
                        _require(account.company == company and account.customer == audit.get("customer", account.customer),
                                 _("A mapped recovery account belongs to another company or customer."))
                        accounts[parent] = {"customer": account.customer, "target": account.name,
                                            "active": _account_status(audit) == "Active"}
                _require(parent in accounts, _("A child record references an unmapped recovery account."))
                if kind == "schedules":
                    _require(row.get("customer") == accounts[parent]["customer"], _("The schedule customer does not match its account."))
                    values = _schedule_row(row, account_active=accounts[parent]["active"])
                    schedules[name] = {"parent": parent, "values": values, "target": existing.target_name if existing else None}
                elif kind == "assignments":
                    _require(row.get("customer") == accounts[parent]["customer"], _("The assignment customer does not match its account."))
                    values = _assignment_row(row)
                elif kind == "snapshots":
                    _require(row.get("customer") == accounts[parent]["customer"], _("The snapshot customer does not match its account."))
                    values = _snapshot_row(row, key)
                else:
                    values = _child_row(
                        company, kind, row, accounts[parent], already_imported=bool(existing),
                        imported_currency=_mapped_currency(existing) if kind == "commitments" else None,
                    )
                schedule_key = row.get("recurring_agreement") if kind == "commitments" else None
                if schedule_key:
                    schedule = schedules.get(schedule_key)
                    if not schedule:
                        _schedule_mapping_key, mapped = _target(company, source, "schedules", schedule_key, lock=apply)
                        if mapped and mapped.target_doctype == SCHEDULE:
                            doc = frappe.get_doc(SCHEDULE, mapped.target_name, for_update=apply)
                            _require(doc.account == accounts[parent]["target"], _("The schedule belongs to another account."))
                            calendar = doc.as_dict()
                            audit = json.loads(mapped.source_audit or "{}")
                            legacy_cursor = audit.get("generated_installments", calendar["next_index"])
                            schedule = {"parent": parent, "values": {**calendar, "next_index": legacy_cursor},
                                        "target": doc.name}
                            schedules[schedule_key] = schedule
                    _require(schedule and schedule["parent"] == parent, _("The commitment references an unmapped schedule."))
                    due = _occurrence(row, schedule["values"])
                    _require(values["currency"] == schedule["values"]["currency"], _("The commitment currency differs from its schedule."))
                    _require((schedule_key, due) not in occurrences, _("The export repeats a scheduled occurrence."))
                    occurrences.add((schedule_key, due))
                    if not existing and schedule["target"]:
                        _check_available_occurrence(schedule["target"], due, lock=apply)
                    values["occurs_on"] = due
            if kind == "follow_ups" and name in follow_up_promises:
                commitment_key = follow_up_promises[name]
                _require(commitments[commitment_key]["parent"] == parent and values["outcome"] == "Promised",
                         _("The linked promise must belong to the same account and a Promised follow-up."))
                _require(bool(existing) == bool(commitments[commitment_key]["target"]),
                         _("Import the promise and its linked follow-up together."))
            if kind == "commitments":
                follow_up = row.get("source_followup")
                if follow_up:
                    follow_up_promises[follow_up] = name
                received = _received_amount(values, row.get("received_amount"))
                values["received_amount"] = float(received)
                commitments[name] = {"values": values, "parent": parent, "customer": accounts[parent]["customer"],
                                     "target": existing.target_name if existing else None,
                                     "received": received, "matched": Decimal(0), "officer": row.get("assigned_user")}
            if existing and parent:
                target = frappe.get_doc(doctype, existing.target_name, for_update=apply)
                _require(accounts[parent]["target"] and target.account == accounts[parent]["target"],
                         _("A mapped recovery row belongs to a different native account."))
                if kind == "follow_ups" and target.commitment:
                    _require(commitment_key, _("Include the source promise when replaying its linked follow-up."))
                if commitment_key:
                    _require(target.commitment == commitments[commitment_key]["target"],
                             _("A mapped recovery row belongs to a different native commitment."))
                if schedule_key:
                    _require(target.schedule == schedules[schedule_key]["target"],
                             _("A mapped recovery row belongs to a different native schedule."))
            plan.append((kind, name, doctype, key, fingerprint, existing, values, parent, schedule_key,
                         commitment_key, _audit(row, resolved_currency=values["currency"] if kind == "commitments" else None),
                         _history_metadata(kind, row)))
    for name, commitment in commitments.items():
        _require(commitment["matched"] == commitment["received"],
                 _("Active allocations must reconcile to the legacy received amount for source commitment {0}.").format(name))
    for receipt, addition in receipt_additions.items():
        active = frappe.db.get_values(
            ALLOCATION, {"payment_entry": receipt, "reversed": 0}, "amount", for_update=apply,
        )
        used = sum((Decimal(str(row[0])) for row in active), Decimal(0))
        _require(used + addition <= receipt_capacities[receipt],
                 _("The import exceeds the remaining capacity of Payment Entry {0}.").format(receipt))
    report = []
    savepoint = f"posa_recovery_import_{uuid4().hex}" if apply else None
    if savepoint:
        frappe.db.savepoint(savepoint)
    try:
        for kind, name, doctype, key, fingerprint, existing, values, parent, schedule_key, commitment_key, source_audit, history in plan:
            target_name = existing.target_name if existing else None
            if apply and not existing:
                if parent:
                    values = {**values, "account": accounts[parent]["target"]}
                if schedule_key:
                    values = {**values, "schedule": schedules[schedule_key]["target"]}
                    _check_available_occurrence(values["schedule"], values["occurs_on"], lock=True)
                if commitment_key:
                    values = {**values, "commitment": commitments[commitment_key]["target"]}
                doc = frappe.get_doc(doctype=doctype, **values).insert(ignore_permissions=True)
                target_name = doc.name
                if history:
                    # Frappe fills creation and owner on insert. Keep the import operator in modified_by.
                    frappe.db.set_value(doctype, target_name, history, update_modified=False)
                frappe.get_doc(
                    doctype=MIGRATION_RECORD, company=company, source_key=key, fingerprint=fingerprint,
                    target_doctype=doctype, target_name=target_name, source_audit=source_audit,
                ).insert(ignore_permissions=True)
                if kind == "accounts":
                    accounts[name]["target"] = target_name
                if kind == "schedules":
                    schedules[name]["target"] = target_name
                if kind == "commitments":
                    commitments[name]["target"] = target_name
            entry = {"kind": kind, "source": name, "target": target_name,
                     "action": "exists" if existing else "created" if apply else "create"}
            if not apply and not existing:
                entry["mapped_fields"] = {field: values[field] for field in PLAN_FIELDS if field in values}
                if parent:
                    entry["source_account"] = parent
            report.append(entry)
        return {"dry_run": not apply, "company": company, "records": report,
                "manifest_fingerprint": manifest_fingerprint,
                "manifest_reconciliation": _reconciliation(commitments, report)}
    except frappe.QueryDeadlockError:
        # The database has already rolled back the transaction and removed its savepoints.
        raise
    except Exception:
        if savepoint:
            frappe.db.rollback(save_point=savepoint)
        raise


def _mapped_currency(mapping):
    return json.loads(getattr(mapping, "source_audit", None) or "{}").get("resolved_currency")


def reconcile_legacy_export(manifest, *, expected_fingerprint=None):
    """Compare a validated export with currently persisted native recovery records."""
    frappe.only_for("System Manager")
    manifest = _read_manifest(manifest)
    manifest_fingerprint = _manifest_fingerprint(manifest, expected_fingerprint)
    company, source = manifest["company"], manifest["source"]
    frappe.get_doc("Company", company).check_permission("read")
    persisted = {}
    expected = {}
    source_commitments = {}
    schedule_targets = {}
    schedule_differences = []
    target_differences = []
    settings_differences = []
    account_differences = []
    account_targets = {}
    follow_up_links = {}
    verified_follow_up_links = set()
    follow_up_differences = []
    history_differences = {"assignments": [], "snapshots": []}
    mapped_records = Counter()
    seen_targets = set()

    def mapped_document(kind, row, doctype):
        _key, mapping = _target(company, source, kind, row["name"])
        _require(mapping and mapping.target_doctype == doctype and mapping.fingerprint == _digest(row),
                 _("Source row {0} in {1} has no matching import record.").format(row["name"], kind))
        missing_target = _("The target of previously imported source row {0} in {1} is missing.").format(
            row["name"], kind,
        )
        _require(mapping.target_name, missing_target)
        try:
            return mapping, frappe.get_doc(doctype, mapping.target_name)
        except frappe.DoesNotExistError:
            frappe.throw(missing_target)

    def check_account_link(row, account_name):
        key = row.get("recovery_account")
        if not key:
            return
        if key not in account_targets:
            _key, mapping = _target(company, source, "accounts", key)
            _require(mapping and mapping.target_doctype == ACCOUNT and mapping.target_name,
                     _("The recovery record has no matching native account mapping."))
            account_targets[key] = mapping.target_name
        _require(account_name == account_targets[key],
                 _("The recovery record belongs to a different mapped recovery account."))

    for kind, doctype in TYPES.items():
        if kind in {"commitments", "allocations"}:
            continue
        for row in manifest.get(kind, []):
            mapping, doc = mapped_document(kind, row, doctype)
            target = (doctype, mapping.target_name)
            _require(target not in seen_targets, _("Several source rows map to the same native record."))
            if kind in {"settings", "accounts", "targets"}:
                _require(doc.company == company, _("A mapped recovery record belongs to another company."))
                if kind == "accounts":
                    _require(doc.customer == row.get("customer"),
                             _("A mapped recovery account belongs to another customer."))
                    baseline = _account_row(company, row, already_imported=True)
                    current = {"officer": doc.officer or None, "priority": doc.priority,
                               "next_follow_up": getdate(doc.next_follow_up) if doc.next_follow_up else None}
                    fields = [field for field, value in current.items() if value != baseline[field]]
                    if fields:
                        account_differences.append({"source": row["name"], "target": mapping.target_name,
                                                    "fields": fields})
                if kind == "settings":
                    baseline = _settings_row(company, row)
                    fields = [
                        field for field in ("exclude_internal_customers", "follow_up_interval_days", "minimum_outstanding")
                        if doc.get(field) != baseline[field]
                    ]
                    for field in ("excluded_customers", "excluded_customer_groups"):
                        actual = set((doc.get(field) or "").splitlines())
                        if actual != set(baseline.get(field, "").splitlines()):
                            fields.append(field)
                    if fields:
                        settings_differences.append({"source": row["name"], "target": mapping.target_name,
                                                     "fields": fields})
                if kind == "targets":
                    _require(doc.scope == row.get("target_scope")
                             and (doc.customer or None) == (row.get("customer") or None)
                             and (doc.officer or None) == (row.get("assigned_user") or None),
                             _("A mapped collection target differs from its source scope."))
                    expected_target = {
                        "starts_on": _optional_date(row.get("from_date")),
                        "ends_on": _optional_date(row.get("to_date")),
                        "currency": row.get("currency"),
                        "amount": Decimal(str(_amount(doc, row.get("target_amount")))),
                        "archived": row.get("target_status") == "Inactive",
                    }
                    current_target = {
                        "starts_on": getdate(doc.starts_on) if doc.starts_on else None,
                        "ends_on": getdate(doc.ends_on) if doc.ends_on else None,
                        "currency": doc.currency,
                        "amount": Decimal(str(doc.amount)),
                        "archived": bool(doc.archived),
                    }
                    fields = [field for field, value in current_target.items() if value != expected_target[field]]
                    if fields:
                        target_differences.append({"source": row["name"], "target": mapping.target_name,
                                                   "fields": fields})
            else:
                if kind == "follow_ups":
                    follow_up_links[row["name"]] = (doc.account, doc.commitment)
                check_account_link(row, doc.account)
                account = frappe.get_doc(ACCOUNT, doc.account)
                _require(account.company == company and account.customer == row.get("customer"),
                         _("A mapped recovery record belongs to another company or customer."))
                if kind == "follow_ups":
                    baseline = _child_row(company, kind, row, {"customer": account.customer})
                    current = {
                        "outcome": doc.outcome,
                        "next_follow_up": getdate(doc.next_follow_up) if doc.next_follow_up else None,
                        "remarks": doc.remarks or None,
                    }
                    baseline["remarks"] = baseline["remarks"] or None
                    fields = [field for field, value in current.items() if value != baseline[field]]
                    if fields:
                        follow_up_differences.append({"source": row["name"], "target": mapping.target_name,
                                                      "fields": fields})
            fields = []
            if kind == "assignments":
                baseline = _assignment_row(row)
                fields = [field for field, value in baseline.items() if (doc.get(field) or None) != value]
            elif kind == "snapshots":
                source_key = _digest([company, source, kind, row["name"]])
                baseline = _snapshot_row(row, source_key)
                fields = [
                    field for field in ("as_of_date", "through_date")
                    if (getdate(doc.get(field)) if doc.get(field) else None) != baseline[field]
                ]
                if doc.fingerprint != baseline["fingerprint"]:
                    fields.append("fingerprint")
                try:
                    current_payload = json.loads(doc.forecast_data or "null")
                except (TypeError, ValueError):
                    current_payload = None
                if current_payload != json.loads(baseline["forecast_data"]):
                    fields.append("forecast_data")
            if fields and kind in history_differences:
                history_differences[kind].append({"source": row["name"], "target": mapping.target_name,
                                                  "fields": fields})
            seen_targets.add(target)
            if kind == "schedules":
                schedule_targets[row["name"]] = (mapping.target_name, doc.account)
                # Compare the imported terms regardless of current enrollment or generation state.
                terms = _schedule_row(row, account_active=False)
                current = {
                    "frequency": doc.frequency,
                    "starts_on": getdate(doc.starts_on),
                    "ends_on": getdate(doc.ends_on) if doc.ends_on else None,
                    "interval_days": doc.interval_days or None,
                    "interval_months": doc.interval_months or 1,
                    "purpose": doc.purpose,
                    "currency": doc.currency,
                    "amount": Decimal(str(doc.amount)),
                }
                terms["amount"] = Decimal(str(terms["amount"]))
                fields = [field for field, value in current.items() if value != terms[field]]
                if fields:
                    schedule_differences.append({"source": row["name"], "target": mapping.target_name,
                                                 "fields": fields})
            if kind == "accounts":
                account_targets[row["name"]] = mapping.target_name
            mapped_records[kind] += 1
    for row in manifest.get("commitments", []):
        mapping, commitment = mapped_document("commitments", row, COMMITMENT)
        account = frappe.get_doc(ACCOUNT, commitment.account)
        _require(account.company == company and account.customer == row.get("customer"),
                 _("A mapped commitment belongs to another company or customer."))
        check_account_link(row, commitment.account)
        if row.get("source_followup"):
            _require(follow_up_links.get(row["source_followup"]) == (commitment.account, commitment.name),
                     _("The mapped promise and its source follow-up no longer share the expected link."))
            verified_follow_up_links.add(row["source_followup"])
        _require(commitment.name not in persisted, _("Several source rows map to the same commitment."))
        source_commitments[row["name"]] = commitment.name
        mapped_records["commitments"] += 1
        currency = (row.get("commitment_currency") or _mapped_currency(mapping)
                    or frappe.get_cached_value("Company", company, "default_currency"))
        schedule_key = row.get("recurring_agreement")
        expected_schedule = None
        if schedule_key:
            if schedule_key not in schedule_targets:
                _key, schedule_mapping = _target(company, source, "schedules", schedule_key)
                _require(schedule_mapping and schedule_mapping.target_doctype == SCHEDULE and schedule_mapping.target_name,
                         _("The recurring commitment has no matching native schedule."))
                schedule_account = frappe.db.get_value(SCHEDULE, schedule_mapping.target_name, "account")
                _require(schedule_account, _("The recurring commitment has no matching native schedule."))
                schedule_targets[schedule_key] = (schedule_mapping.target_name, schedule_account)
            expected_schedule, schedule_account = schedule_targets[schedule_key]
            _require(schedule_account == commitment.account,
                     _("The mapped schedule belongs to a different recovery account."))
        expected[commitment.name] = {
            "values": {"currency": currency, "amount": row["promised_amount"]},
            "received": Decimal(str(row.get("received_amount") or 0)), "matched": Decimal(0),
            "officer": row.get("assigned_user"),
            "account": commitment.account, "customer": account.customer,
            "state": _commitment_state(row.get("commitment_status")),
            "due_date": _optional_date(row.get("promised_date")),
            "occurs_on": _optional_date(row.get("scheduled_due_date")) if schedule_key else None,
            "schedule": expected_schedule,
            "sales_invoice": row.get("purpose_invoice") or None,
            "purpose": _commitment_purpose(row),
        }
        persisted[commitment.name] = {
            "values": {"currency": commitment.currency, "amount": commitment.amount},
            "received": Decimal(str(commitment.received_amount or 0)), "matched": Decimal(0),
            "state": commitment.state, "due_date": getdate(commitment.due_date),
            "occurs_on": getdate(commitment.occurs_on) if commitment.occurs_on else None,
            "schedule": commitment.schedule or None,
            "sales_invoice": commitment.sales_invoice or None,
            "purpose": commitment.purpose,
        }

    for name, (_account, commitment) in follow_up_links.items():
        _require(not commitment or name in verified_follow_up_links,
                 _("Include the source promise when reconciling linked follow-up {0}.").format(name))

    allocation_differences = []
    seen_allocations = set()
    for row in manifest.get("allocations", []):
        target_commitment = source_commitments[row["commitment"]]
        _mapping, allocation = mapped_document("allocations", row, ALLOCATION)
        _require(allocation.commitment == target_commitment,
                 _("A mapped allocation falls outside its source commitment."))
        _require(allocation.name not in seen_allocations, _("Several source rows map to the same allocation."))
        seen_allocations.add(allocation.name)
        mapped_records["allocations"] += 1
        source_commitment = expected[target_commitment]
        _require(allocation.account == source_commitment["account"]
                 and row.get("customer") == source_commitment["customer"],
                 _("A mapped allocation falls outside its source account or customer."))
        source_amount = Decimal(str(row["allocated_amount"]))
        source_reversed = row["allocation_status"] == "Reversed"
        if not source_reversed:
            source_commitment["matched"] += source_amount
        expected_fields = {
            "payment_entry": row["payment_entry"],
            "amount": source_amount,
            "reason": _allocation_reason(row),
            "currency": source_commitment["values"]["currency"],
            "reversed": source_reversed,
            "credited_officer": _allocation_credit(row, source_commitment["officer"]),
        }
        actual_fields = {
            "payment_entry": allocation.payment_entry,
            "amount": Decimal(str(allocation.amount)),
            "reason": allocation.reason,
            "currency": allocation.currency,
            "reversed": bool(allocation.reversed),
            "credited_officer": allocation.credited_officer or None,
        }
        if source_reversed:
            expected_fields.update(
                reversed_by=row["reversed_by"],
                reversed_at=_historical_time(row["reversed_on"]),
                reversal_reason=row["reversal_reason"].strip(),
            )
            actual_fields.update(
                reversed_by=allocation.reversed_by,
                reversed_at=datetime.fromisoformat(str(allocation.reversed_at)) if allocation.reversed_at else None,
                reversal_reason=allocation.reversal_reason,
            )
        fields = [field for field in expected_fields if actual_fields[field] != expected_fields[field]]
        if fields:
            allocation_differences.append({"source": row["name"], "target": allocation.name, "fields": fields})

    for source_name, target_name in source_commitments.items():
        source_commitment = expected[target_name]
        _require(source_commitment["matched"] == source_commitment["received"],
                 _("Active allocations must reconcile to the legacy received amount for source commitment {0}.")
                 .format(source_name))

    mismatched_totals = {}
    unlisted_allocations = {False: [], True: []}
    if persisted:
        allocation_rows = frappe.db.get_values(
            ALLOCATION, {"commitment": ("in", sorted(persisted))},
            ["name", "commitment", "account", "reversed", "currency", "amount"], order_by="name asc",
        )
        for name, commitment, account, reversed_flag, currency, amount in allocation_rows:
            _require(account == expected[commitment]["account"],
                     _("A persisted allocation belongs to a different account from its commitment."))
            if name not in seen_allocations:
                unlisted_allocations[bool(reversed_flag)].append({"target": name, "commitment": commitment})
            if reversed_flag:
                continue
            current = persisted[commitment]
            amount = Decimal(str(amount or 0))
            if currency == current["values"]["currency"]:
                current["matched"] += amount
            else:
                key = (commitment, currency)
                mismatched_totals[key] = mismatched_totals.get(key, Decimal(0)) + amount

    currency_mismatches = [
        {"commitment": commitment, "currency": currency, "amount": str(total)}
        for (commitment, currency), total in sorted(
            mismatched_totals.items(), key=lambda item: (item[0][0], item[0][1] or ""),
        )
    ]
    differences = {}
    mismatched_commitments = {row["commitment"] for row in currency_mismatches}
    for name, current in sorted(persisted.items()):
        original = expected[name]
        fields = [
            field for field in ("received", "matched", "state", "due_date", "occurs_on", "schedule", "sales_invoice", "purpose")
            if current[field] != original[field]
        ]
        if current["values"]["currency"] != original["values"]["currency"]:
            fields.append("currency")
        if Decimal(str(current["values"]["amount"])) != Decimal(str(original["values"]["amount"])):
            fields.append("amount")
        if name in mismatched_commitments:
            fields.append("allocation_currency")
        if fields:
            differences[name] = fields
    return {
        "company": company,
        "mapped_records": dict(sorted(mapped_records.items())),
        "manifest_fingerprint": manifest_fingerprint,
        "manifest": _reconciliation(expected, [])["currencies"],
        "persisted": _reconciliation(persisted, [])["currencies"],
        "different_commitments": list(differences),
        "commitment_difference_fields": differences,
        "different_allocations": allocation_differences,
        "unlisted_active_allocations": unlisted_allocations[False],
        "unlisted_reversed_allocations": unlisted_allocations[True],
        "different_schedules": schedule_differences,
        "different_targets": target_differences,
        "different_settings": settings_differences,
        "different_accounts": account_differences,
        "different_follow_ups": follow_up_differences,
        "different_assignments": history_differences["assignments"],
        "different_snapshots": history_differences["snapshots"],
        "allocation_currency_mismatches": currency_mismatches,
    }
