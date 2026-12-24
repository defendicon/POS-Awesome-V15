"""Read-only bench check for matched web and native test Sales Invoices."""
from collections import Counter, defaultdict
from decimal import Decimal


def _amount(value):
    return Decimal(str(value or 0)).normalize()


def _rows(rows, keys, amounts):
    return Counter(tuple(row.get(k) or "" for k in keys) + tuple(_amount(row.get(k)) for k in amounts)
                   for row in rows)


def _ledger(rows, keys, amounts):
    result = defaultdict(lambda: [Decimal(0)] * len(amounts))
    for row in rows:
        bucket = result[tuple(row.get(k) or "" for k in keys)]
        for i, key in enumerate(amounts):
            bucket[i] += _amount(row.get(key))
    return dict(result)


def compare(web, native):
    """Return only section names. Exact decimal comparisons deliberately flag rounding changes."""
    def sections(data):
        invoice, gl, stock = data
        totals = ("total", "net_total", "base_net_total", "discount_amount", "total_taxes_and_charges",
                  "grand_total", "base_grand_total", "rounded_total", "rounding_adjustment",
                  "paid_amount", "change_amount", "outstanding_amount", "conversion_rate")
        return {
            "totals": tuple(_amount(invoice.get(k)) for k in totals),
            "items": _rows(invoice.get("items") or [], ("item_code", "warehouse", "uom", "stock_uom"),
                           ("qty", "conversion_factor", "stock_qty", "price_list_rate", "rate", "discount_amount",
                            "discount_percentage", "amount", "net_amount", "base_net_amount")),
            "taxes": _rows(invoice.get("taxes") or [], ("account_head", "charge_type", "included_in_print_rate"),
                           ("rate", "tax_amount", "tax_amount_after_discount_amount", "base_tax_amount")),
            "payments": _rows(invoice.get("payments") or [], ("mode_of_payment", "account"),
                              ("amount", "base_amount")),
            "general_ledger": _ledger(gl, ("account", "account_currency", "party_type", "party", "cost_center"),
                                      ("debit", "credit", "debit_in_account_currency", "credit_in_account_currency")),
            "stock_ledger": _ledger(stock, ("item_code", "warehouse"), ("actual_qty", "stock_value_difference")),
        }

    left, right = sections(web), sections(native)
    differences = [key for key in left if left[key] != right[key]]
    for label, (doc, gl, stock) in (("web", web), ("native", native)):
        if not gl or sum(_amount(r.get("debit")) - _amount(r.get("credit")) for r in gl):
            differences.append(label + "_missing_or_unbalanced_gl")
        if doc.get("update_stock") and not stock:
            differences.append(label + "_verify_missing_stock")
    return {"matched": not differences, "review": differences}


def check(web_invoice, native_invoice):
    """Run from bench execute on the test site. No whitelisted HTTP entry point."""
    import frappe

    frappe.only_for("System Manager")
    docs = [frappe.get_doc("Sales Invoice", name) for name in (web_invoice, native_invoice)]
    for doc in docs:
        doc.check_permission("read")
        if doc.docstatus != 1 or not doc.posa_pos_opening_shift or not doc.pos_profile:
            raise ValueError("Use two submitted POS Sales Invoices.")
    web, native = docs
    if (web.posa_pos_opening_shift == native.posa_pos_opening_shift or
            not (web.posa_device_register or "").startswith("Web") or
            not native.posa_device_register or native.posa_device_register.startswith("Web")):
        raise ValueError("Expected a web and a native invoice on separate openings.")
    for key in ("company", "customer", "currency", "pos_profile", "selling_price_list", "posting_date",
                "is_return", "update_stock"):
        if web.get(key) != native.get(key):
            raise ValueError("Different test scope for " + key)

    def load(doc):
        filters = {"voucher_type": "Sales Invoice", "voucher_no": doc.name, "company": doc.company,
                   "is_cancelled": 0}
        gl = frappe.get_all("GL Entry", filters=filters, fields=[
            "account", "account_currency", "party_type", "party", "cost_center", "debit", "credit",
            "debit_in_account_currency", "credit_in_account_currency"], limit_page_length=0)
        stock = frappe.get_all("Stock Ledger Entry", filters=filters, fields=[
            "item_code", "warehouse", "actual_qty", "stock_value_difference"], limit_page_length=0)
        return doc, gl, stock

    return compare(load(web), load(native))
