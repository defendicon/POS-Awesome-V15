"""Bounded company recovery reporting under the operational queue permissions."""

from decimal import Decimal

import frappe

from posawesome.posawesome.api.recovery import COMMITMENT, SETTINGS
from posawesome.posawesome.api.recovery_forecast import _forecast, _forecast_window
from posawesome.posawesome.api.recovery_queue import list_accounts
from posawesome.posawesome.api.recovery_receivables import _balances


@frappe.whitelist()
def get_company_recovery_report(company, officer=None, start=0, through_date=None):
    page = list_accounts(company, officer=officer, start=start)
    accounts = page["accounts"]
    invoice_access = frappe.has_permission("Sales Invoice", "read")
    result = {
        "rows": [], "next_start": page["next_start"], "outstanding_available": bool(invoice_access),
        "forecast": None,
    }
    if not accounts:
        return result

    account_names = [row["name"] for row in accounts]
    as_of, through = _forecast_window(through_date)
    rows = frappe.db.sql(
        f"""
        select account, currency,
               sum(amount - coalesce(received_amount, 0)) as committed,
               sum(case when due_date < %(as_of)s then amount - coalesce(received_amount, 0) else 0 end) as overdue
        from `tab{COMMITMENT}`
        where account in %(accounts)s and state in ('Open', 'Disputed', 'Review')
          and amount > coalesce(received_amount, 0)
        group by account, currency
        """,
        {"accounts": tuple(account_names), "as_of": as_of}, as_dict=True,
    )
    promises = {}
    for row in rows:
        promises.setdefault(row.account, {})[row.currency] = row
    balances = _balances(company, [row["customer"] for row in accounts]) if invoice_access else {}
    for account in accounts:
        account_promises = promises.get(account["name"], {})
        account_balances = balances.get(account["customer"], {})
        for currency in sorted(account_promises.keys() | account_balances.keys()):
            pending = account_promises.get(currency)
            outstanding = Decimal(str(account_balances.get(currency, 0))) if invoice_access else None
            committed = Decimal(str(pending.committed)) if pending else Decimal(0)
            result["rows"].append({
                "account": account["name"], "customer_name": account["customer_name"],
                "officer": account["officer"], "currency": currency,
                "committed": committed, "outstanding": outstanding,
                "overdue": Decimal(str(pending.overdue)) if pending else Decimal(0),
                "excess": max(committed - outstanding, Decimal(0)) if outstanding is not None else None,
            })
    if frappe.db.get_value(SETTINGS, company, "enable_forecasting"):
        result["forecast"] = {"as_of": as_of, "through": through, **_forecast(account_names, as_of, through)}
    return result
