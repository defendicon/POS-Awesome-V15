"""Permission-scoped ERPNext receivables for the recovery workspace."""

from decimal import Decimal

import frappe
from frappe import _
from frappe.utils import today

from posawesome.posawesome.api.pos_access import assert_doctype_read_permission
from posawesome.posawesome.api.recovery import ACCOUNT, COMMITMENT, _account, _authorize, _settings


def _balances(company, customers, *, overdue=False):
    assert_doctype_read_permission("Sales Invoice")
    filters = {
        "company": company, "customer": ("in", customers), "docstatus": 1,
        "outstanding_amount": (">", 0), "posting_date": ("<=", today()),
    }
    if overdue:
        filters["due_date"] = ("<", today())
    rows = frappe.get_list(
        "Sales Invoice", filters=filters,
        fields=["customer", "party_account_currency", "sum(outstanding_amount) as outstanding"],
        group_by="customer, party_account_currency", limit_page_length=0,
    )
    balances = {}
    for row in rows:
        balances.setdefault(row.customer, {})[row.party_account_currency] = row.outstanding
    return balances


@frappe.whitelist()
def discover_customers(company, search=None, start=0):
    """Scan a bounded page of readable Customer records for enrollment."""
    _authorize(company, manage=True)
    settings = _settings(company)
    filters = {"disabled": 0}
    if settings.exclude_internal_customers:
        filters["is_internal_customer"] = 0
    exclusions = (settings.excluded_customers or "").splitlines()
    if exclusions:
        filters["name"] = ("not in", exclusions)
    excluded_groups = (settings.excluded_customer_groups or "").splitlines()
    if excluded_groups:
        filters["customer_group"] = ("not in", excluded_groups)
    search = (search or "").strip()
    or_filters = (
        {"name": ("like", f"%{search}%"), "customer_name": ("like", f"%{search}%")} if search else None
    )
    start = max(0, int(start))
    page_size = 50
    customers = frappe.get_list(
        "Customer", filters=filters, or_filters=or_filters,
        fields=["name", "customer_name", "customer_group"], order_by="name asc",
        start=start, page_length=page_size + 1,
    )
    names = [row.name for row in customers[:page_size]]
    if not names:
        return {"customers": [], "next_start": None}
    enrolled = set(frappe.get_all(
        ACCOUNT, filters={"company": company, "customer": ("in", names)}, pluck="customer",
    ))
    balances = _balances(company, names)
    currency = frappe.get_cached_value("Company", company, "default_currency")
    minimum = Decimal(str(settings.minimum_outstanding or 0))
    eligible = []
    for row in customers[:page_size]:
        outstanding = balances.get(row.name, {}).get(currency, 0)
        if row.name not in enrolled and outstanding and Decimal(str(outstanding)) >= minimum:
            eligible.append({**row, "outstanding": outstanding, "currency": currency})
    return {"customers": eligible, "next_start": start + page_size if len(customers) > page_size else None}


@frappe.whitelist()
def get_outstanding_reconciliation(account):
    account = _account(account)
    balances = _balances(account.company, [account.customer]).get(account.customer, {})
    overdue = _balances(account.company, [account.customer], overdue=True).get(account.customer, {})
    rows = frappe.get_all(
        COMMITMENT, filters={"account": account.name, "state": ("in", ["Open", "Disputed", "Review"])},
        fields=["currency", "sum(amount) as promised", "sum(received_amount) as received"],
        group_by="currency", limit_page_length=0,
    )
    commitments = {
        row.currency: max(Decimal(str(row.promised or 0)) - Decimal(str(row.received or 0)), Decimal(0))
        for row in rows
    }
    return [
        {
            "currency": currency,
            "outstanding": balances.get(currency, 0),
            "overdue": overdue.get(currency, 0),
            "remaining_commitments": commitments.get(currency, 0),
            "exceeds_visible_outstanding": commitments.get(currency, 0) > Decimal(str(balances.get(currency, 0))),
        }
        for currency in sorted(balances.keys() | commitments.keys())
    ]
