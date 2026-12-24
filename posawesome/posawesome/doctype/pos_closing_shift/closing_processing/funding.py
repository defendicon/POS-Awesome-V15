def gift_cash(frappe, opening):
    """Count cash-funded gift card liabilities once, separately from sale tenders."""
    return sum(float(row["amount"]) for row in frappe.get_all("POS Gift Card Transaction",
        filters={"reference_doctype": "POS Opening Shift", "reference_name": opening,
                 "transaction_type": ["in", ["Issue", "Top Up"]], "offline_request": ["is", "set"]},
        fields=["amount", "offline_request"], limit_page_length=0) if row.get("offline_request"))
