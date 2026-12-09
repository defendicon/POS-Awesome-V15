"""Forecasts for open recovery commitments and ungenerated recurring installments."""

import json
from datetime import timedelta
from decimal import Decimal
from hashlib import sha256

import frappe
from frappe import _
from frappe.utils import getdate, today

from posawesome.posawesome.api.recovery import COMMITMENT, SCHEDULE, SETTINGS, _account, _authorize, _settings
from posawesome.posawesome.api.recovery_schedule import occurrences_between

MAX_HORIZON_DAYS = 91
SNAPSHOT = "POSA Recovery Forecast Snapshot"


@frappe.whitelist(methods=["POST"])
def set_forecasting_enabled(company, enabled):
    _authorize(company, manage=True)
    _settings(company, lock=True)
    if str(enabled) not in {"0", "1"}:
        frappe.throw(_("The forecasting flag must be 0 or 1."))
    frappe.db.set_value(SETTINGS, company, "enable_forecasting", int(enabled))
    return {"enabled": bool(int(enabled))}


@frappe.whitelist()
def get_forecast_settings(company):
    _authorize(company)
    _settings(company)
    enabled, behavioral = frappe.db.get_value(
        SETTINGS, company, ["enable_forecasting", "enable_behavioral_forecast"]
    )
    return {"enabled": bool(enabled), "behavioral": bool(enabled and behavioral)}


def _forecast_window(through_date):
    as_of = getdate(today())
    through = getdate(through_date) if through_date else as_of + timedelta(days=29)
    if not 0 <= (through - as_of).days < MAX_HORIZON_DAYS:
        frappe.throw(_("Select a forecast end date within the next 91 calendar days."))
    return as_of, through


def _forecast(accounts, as_of, through):
    if not accounts:
        return {"rows": [], "overdue": []}
    committed = frappe.db.sql(
        f"""
        select currency, due_date, sum(amount - coalesce(received_amount, 0)) as remaining
        from `tab{COMMITMENT}`
        where account in %(accounts)s and state = 'Open'
          and due_date <= %(through)s and amount > coalesce(received_amount, 0)
        group by currency, due_date
        """,
        {"accounts": tuple(accounts), "through": through}, as_dict=True,
    )
    schedules = frappe.get_all(
        SCHEDULE, filters={"account": ("in", accounts), "stopped": 0, "starts_on": ("<=", through)},
        fields=["currency", "amount", "starts_on", "ends_on", "frequency", "interval_days", "interval_months", "next_index"],
        limit_page_length=0,
    )
    totals = {}
    overdue = {}

    def bucket(date, currency):
        return totals.setdefault((date, currency), {"committed": Decimal(0), "recurring": Decimal(0)})

    for row in committed:
        due = getdate(row.due_date)
        amount = Decimal(str(row.remaining))
        if due < as_of:
            overdue[row.currency] = overdue.get(row.currency, Decimal(0)) + amount
        else:
            bucket(due, row.currency)["committed"] += amount
    for row in schedules:
        ends = min(through, getdate(row.ends_on)) if row.ends_on else through
        for due in occurrences_between(
            getdate(row.starts_on), row.frequency, row.interval_days, row.next_index or 0, as_of, ends,
            interval_months=getattr(row, "interval_months", None) or 1,
        ):
            bucket(due, row.currency)["recurring"] += Decimal(str(row.amount))
    return {
        "rows": [
            {"date": date, "currency": currency, **totals_for_day,
             "expected_cash_in": totals_for_day["committed"] + totals_for_day["recurring"]}
            for (date, currency), totals_for_day in sorted(totals.items())
        ],
        "overdue": [{"currency": currency, "amount": amount} for currency, amount in sorted(overdue.items())],
    }


def _behavioral_rates(account, as_of):
    rows = frappe.db.sql(
        f"""
        select currency, count(*) as observations, sum(amount) as promised,
               sum(least(amount, greatest(0, coalesce(received_amount, 0)))) as collected
        from `tab{COMMITMENT}`
        where account = %(account)s and state = 'Open'
          and due_date >= %(start)s and due_date < %(as_of)s
        group by currency
        having count(*) >= 3 and sum(amount) > 0
        """,
        {"account": account, "start": as_of - timedelta(days=90), "as_of": as_of}, as_dict=True,
    )
    return {
        row.currency: Decimal(str(row.collected)) / Decimal(str(row.promised))
        for row in rows
    }


def _forecast_access(name, *, lock=False):
    account = _account(name, lock=lock)
    enabled, behavioral = frappe.db.get_value(
        SETTINGS, account.company, ["enable_forecasting", "enable_behavioral_forecast"]
    )
    if not enabled:
        frappe.throw(_("Recovery forecasting is disabled for this company."), frappe.PermissionError)
    return account, bool(behavioral)


def _account_forecast(account, behavioral, through_date):
    as_of, through = _forecast_window(through_date)
    forecast = _forecast([account.name], as_of, through)
    if behavioral:
        rates = _behavioral_rates(account.name, as_of)
        for row in forecast["rows"]:
            rate = rates.get(row["currency"])
            if rate is not None:
                row["behavioral_cash_in"] = row["expected_cash_in"] * rate
    return {"as_of": as_of, "through": through, **forecast}


@frappe.whitelist()
def get_account_forecast(account, through_date=None):
    account, behavioral = _forecast_access(account, lock=True)
    return _account_forecast(account, behavioral, through_date)


@frappe.whitelist(methods=["POST"])
def set_behavioral_enabled(company, enabled):
    _authorize(company, manage=True)
    _settings(company, lock=True)
    if str(enabled) not in {"0", "1"}:
        frappe.throw(_("The behavioral forecast flag must be 0 or 1."))
    if not frappe.db.get_value(SETTINGS, company, "enable_forecasting", for_update=True):
        frappe.throw(_("Enable forecasting first."))
    frappe.db.set_value(SETTINGS, company, "enable_behavioral_forecast", int(enabled))
    return {"behavioral": bool(int(enabled))}


@frappe.whitelist(methods=["POST"])
def save_snapshot(account, through_date=None):
    account, behavioral = _forecast_access(account, lock=True)
    forecast = _account_forecast(account, behavioral, through_date)
    payload = frappe.as_json(forecast)
    fingerprint = sha256(frappe.as_json([account.name, payload]).encode()).hexdigest()
    existing = frappe.db.get_value(SNAPSHOT, {"fingerprint": fingerprint}, "name", for_update=True)
    if existing:
        return {"snapshot": existing, "created": False}
    snapshot = frappe.get_doc(
        doctype=SNAPSHOT, account=account.name, as_of_date=forecast["as_of"],
        through_date=forecast["through"], fingerprint=fingerprint, forecast_data=payload,
    ).insert(ignore_permissions=True)
    return {"snapshot": snapshot.name, "created": True}


@frappe.whitelist()
def list_snapshots(account, start=0):
    account, _behavioral = _forecast_access(account)
    return frappe.get_all(
        SNAPSHOT, filters={"account": account.name},
        fields=["name", "as_of_date", "through_date", "creation", "owner"],
        order_by="creation desc, name desc", start=max(0, int(start)), page_length=25,
    )


@frappe.whitelist()
def get_snapshot(account, snapshot):
    account, _behavioral = _forecast_access(account)
    doc = frappe.get_doc(SNAPSHOT, snapshot)
    if doc.account != account.name:
        frappe.throw(_("This snapshot is outside the recovery account."), frappe.PermissionError)
    return json.loads(doc.forecast_data)
