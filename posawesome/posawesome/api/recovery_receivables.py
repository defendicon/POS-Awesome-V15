"""Permission-scoped ERPNext receivables for the recovery workspace."""

from decimal import Decimal

import frappe
from frappe import _
from frappe.utils import today

from posawesome.posawesome.api.pos_access import assert_doctype_read_permission
from posawesome.posawesome.api.query_fields import sum_field
from posawesome.posawesome.api.recovery import ACCOUNT, COMMITMENT, _account, _authorize, _settings


def _balances(company, customers, *, overdue=False):
    assert_doctype_read_permission("Sales Invoice")
    version = getattr(frappe, "__version__", "")
    filters = {
        "company": company, "customer": ("in", customers), "docstatus": 1,
        "outstanding_amount": (">", 0), "posting_date": ("<=", today()),
    }
    if overdue:
        filters["due_date"] = ("<", today())
    rows = frappe.get_list(
        "Sales Invoice", filters=filters,
        fields=["customer", "party_account_currency", sum_field("outstanding_amount", "outstanding", version)],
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
    version = getattr(frappe, "__version__", "")
    balances = _balances(account.company, [account.customer]).get(account.customer, {})
    overdue = _balances(account.company, [account.customer], overdue=True).get(account.customer, {})
    rows = frappe.get_all(
        COMMITMENT, filters={"account": account.name, "state": ("in", ["Open", "Disputed", "Review"])},
        fields=["currency", sum_field("amount", "promised", version),
                sum_field("received_amount", "received", version)],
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


@frappe.whitelist()
def get_account_document_access(account):
    account = _account(account)
    _, manager = _authorize(account.company)
    ledger = frappe.get_cached_doc("Report", "General Ledger")
    return {
        "company": account.company,
        "customer": account.customer,
        "can_receive": frappe.has_permission("Payment Entry", "create"),
        "can_match_invoice": bool(_settings(account.company).match_single_invoice_receipts),
        "can_resolve_reviews": manager,
        "can_view_invoices": frappe.has_permission("Sales Invoice", "read"),
        "can_view_ledger": bool(ledger.is_permitted() and frappe.has_permission(ledger.ref_doctype, "report")),
    }


@frappe.whitelist()
def get_queue_page_metrics(company, accounts):
    """Summarize one queue page after reapplying its account and document permissions."""
    import json

    user, manager = _authorize(company)
    _settings(company)
    if isinstance(accounts, str):
        try:
            accounts = json.loads(accounts)
        except ValueError:
            frappe.throw(_("Select valid recovery accounts."))
    if (
        not isinstance(accounts, list) or not 1 <= len(accounts) <= 30
        or any(not isinstance(name, str) or not name for name in accounts)
    ):
        frappe.throw(_("Select up to 30 recovery accounts."))
    filters = {"company": company, "name": ("in", accounts)}
    if not manager:
        filters["officer"] = user
    candidates = frappe.get_all(ACCOUNT, filters=filters, fields=["name", "customer", "next_follow_up"])
    customers = frappe.get_list(
        "Customer", filters={"name": ("in", [row.customer for row in candidates]), "disabled": 0},
        pluck="name", limit_page_length=0,
    ) if candidates else []
    readable = [row for row in candidates if row.customer in customers]
    if not readable:
        return {"totals": [], "overdue_commitments": 0, "due_follow_ups": 0}
    as_of = today()
    totals = {}

    def add(currency, metric, amount):
        values = totals.setdefault(currency, {"currency": currency, "outstanding": 0, "expected": 0, "received": 0})
        values[metric] += amount or 0

    invoice_access = frappe.has_permission("Sales Invoice", "read")
    receipt_access = frappe.has_permission("Payment Entry", "read")
    version = getattr(frappe, "__version__", "")
    if invoice_access:
        for balances in _balances(company, customers).values():
            for currency, amount in balances.items():
                add(currency, "outstanding", amount)
    if receipt_access:
        for row in frappe.get_list(
            "Payment Entry",
            filters={"company": company, "party_type": "Customer", "party": ("in", customers),
                     "payment_type": "Receive", "docstatus": 1, "posting_date": as_of},
            fields=["paid_to_account_currency", sum_field("received_amount", "total", version)],
            group_by="paid_to_account_currency", limit_page_length=0,
        ):
            add(row.paid_to_account_currency, "received", row.total)
    commitments = frappe.db.sql(
        """
        select currency,
               sum(case when due_date = %(as_of)s then amount - coalesce(received_amount, 0) else 0 end) as expected,
               sum(case when due_date < %(as_of)s then 1 else 0 end) as overdue
        from `tabPOSA Recovery Commitment`
        where account in %(accounts)s and state = 'Open'
          and due_date <= %(as_of)s and amount > coalesce(received_amount, 0)
        group by currency
        """,
        {"accounts": tuple(row.name for row in readable), "as_of": as_of}, as_dict=True,
    )
    for row in commitments:
        add(row.currency, "expected", row.expected)
    return {
        "totals": sorted(totals.values(), key=lambda value: value["currency"]),
        "outstanding_available": bool(invoice_access),
        "received_available": bool(receipt_access),
        "overdue_commitments": sum(int(row.overdue) for row in commitments),
        "due_follow_ups": sum(bool(row.next_follow_up and str(row.next_follow_up) <= as_of) for row in readable),
    }


@frappe.whitelist()
def get_customer_recovery_detail(account):
    from erpnext.selling.doctype.customer.customer import get_credit_limit

    account = _account(account)
    customer = frappe.get_doc("Customer", account.customer)
    customer.apply_fieldlevel_read_permissions()
    permitted = customer.meta.get_permitted_fieldnames()
    result = {
        "mobile_no": customer.get("mobile_no"),
        "email_id": customer.get("email_id"),
        "next_follow_up": account.next_follow_up,
        "currency": frappe.get_cached_value("Company", account.company, "default_currency"),
        "credit_limit": get_credit_limit(account.customer, account.company) if "credit_limits" in permitted else None,
        "last_receipt": None,
    }
    if frappe.has_permission("Payment Entry", "read"):
        receipts = frappe.get_list(
            "Payment Entry",
            filters={"company": account.company, "party_type": "Customer", "party": account.customer,
                     "payment_type": "Receive", "docstatus": 1},
            fields=["name", "posting_date", "received_amount", "paid_to_account_currency"],
            order_by="posting_date desc, name desc", page_length=1,
        )
        result["last_receipt"] = receipts[0] if receipts else None
    return result
