"""Permission-scoped manual reminder previews in English and Urdu."""

import re
from decimal import Decimal

import frappe
from frappe import _
from frappe.utils import formatdate, fmt_money

from posawesome.posawesome.api.recovery import COMMITMENT, _account
from posawesome.posawesome.api.recovery_receivables import _balances

TEMPLATES = {
    "en": {
        "normal": "Hello {customer}, this is a payment reminder from {company}. Please contact us to discuss your balance.",
        "due": "Hello {customer}, your commitment of {amount} for {purpose} is due on {date}. Please confirm your payment plan. {company}",
        "broken": "Hello {customer}, your commitment for {purpose} was due on {date}. The remaining amount is {amount}. Please let us know when you can pay. {company}",
        "strict": "Hello {customer}, {amount} remains unpaid on your commitment for {purpose}, due on {date}. Please contact {company} promptly to arrange payment.",
        "statement": "Hello {customer}, your open invoice balances with {company} are {balances}. Please contact us for your statement.",
        "confirmation": "Hello {customer}, please confirm your commitment to pay {amount} for {purpose} by {date}. {company}",
        "acknowledgment": "Hello {customer}, {company} acknowledges receipt of {amount} on {date}. Receipt: {receipt}. Thank you.",
        "recurring-shortfall": "Hello {customer}, {amount} remains due for your recurring commitment for {purpose} dated {date}. Please confirm when you can pay. {company}",
    },
    "ur": {
        "normal": "السلام علیکم {customer}، یہ {company} کی طرف سے ادائیگی کی یاد دہانی ہے۔ براہِ کرم اپنے بقایا کے بارے میں رابطہ کریں۔",
        "due": "السلام علیکم {customer}، {purpose} کے لیے {amount} کی ادائیگی {date} کو واجب ہے۔ براہِ کرم ادائیگی کی تصدیق کریں۔ {company}",
        "broken": "السلام علیکم {customer}، {purpose} کی ادائیگی {date} کو واجب تھی۔ {amount} باقی ہے۔ براہِ کرم ادائیگی کی متوقع تاریخ بتائیں۔ {company}",
        "strict": "السلام علیکم {customer}، {purpose} کی {date} کو واجب ادائیگی میں سے {amount} باقی ہے۔ براہِ کرم ادائیگی کا انتظام کرنے کے لیے فوری طور پر {company} سے رابطہ کریں۔",
        "statement": "السلام علیکم {customer}، {company} کے کھلے انوائسز کا بقایا {balances} ہے۔ تفصیلی حساب کے لیے رابطہ کریں۔",
        "confirmation": "السلام علیکم {customer}، براہِ کرم تصدیق کریں کہ آپ {purpose} کے لیے {amount} کی ادائیگی {date} تک کریں گے۔ {company}",
        "acknowledgment": "السلام علیکم {customer}، {company} کو {date} کو {amount} موصول ہوئے۔ رسید: {receipt}۔ شکریہ۔",
        "recurring-shortfall": "السلام علیکم {customer}، {purpose} کی {date} والی باقاعدہ ادائیگی میں سے {amount} باقی ہے۔ براہِ کرم ادائیگی کی تاریخ بتائیں۔ {company}",
    },
}
PROMISE_TEMPLATES = {"due", "broken", "strict", "confirmation", "recurring-shortfall"}


def _international_number(mobile):
    normalized = re.sub(r"[\s()-]", "", mobile or "")
    return normalized[1:] if re.fullmatch(r"\+[1-9][0-9]{7,14}", normalized) else None


def _commitment_values(account, commitment, template):
    if not commitment:
        frappe.throw(_("Select a commitment to preview this reminder."))
    row = frappe.get_doc(COMMITMENT, commitment)
    if row.account != account.name:
        frappe.throw(_("This commitment is outside the recovery account."), frappe.PermissionError)
    remaining = Decimal(str(row.amount)) - Decimal(str(row.received_amount or 0))
    if row.state != "Open" or remaining <= 0 or (template == "recurring-shortfall" and not row.schedule):
        frappe.throw(_("Select an open commitment applicable to this reminder."))
    return {"purpose": row.purpose, "amount": fmt_money(remaining, currency=row.currency),
            "date": formatdate(row.due_date)}


def _receipt_values(account, payment_entry):
    if not payment_entry:
        frappe.throw(_("Select a submitted receipt for the acknowledgment."))
    receipt = frappe.get_doc("Payment Entry", payment_entry)
    receipt.check_permission("read")
    if receipt.company != account.company or receipt.party_type != "Customer" or receipt.party != account.customer:
        frappe.throw(_("This receipt is outside the recovery account."), frappe.PermissionError)
    if receipt.docstatus != 1 or receipt.payment_type != "Receive":
        frappe.throw(_("Select a submitted customer receipt."))
    return {
        "amount": fmt_money(receipt.received_amount, currency=receipt.paid_to_account_currency),
        "date": formatdate(receipt.posting_date),
        "receipt": receipt.name,
    }


@frappe.whitelist()
def preview_reminder(account, language, template, commitment=None, payment_entry=None):
    account = _account(account)
    if language not in TEMPLATES or template not in TEMPLATES[language]:
        frappe.throw(_("Select a valid recovery reminder template."))
    customers = frappe.get_list(
        "Customer", filters={"name": account.customer}, fields=["customer_name", "mobile_no"], page_length=1,
    )
    if not customers:
        frappe.throw(_("You cannot access this customer."), frappe.PermissionError)
    customer = customers[0]
    values = {"company": account.company, "customer": customer.get("customer_name") or account.customer}
    if template in PROMISE_TEMPLATES:
        values.update(_commitment_values(account, commitment, template))
    elif template == "acknowledgment":
        values.update(_receipt_values(account, payment_entry))
    elif template == "statement":
        balances = _balances(account.company, [account.customer]).get(account.customer, {})
        if not balances:
            frappe.throw(_("No open invoice balances are visible for this customer."))
        values["balances"] = ", ".join(fmt_money(amount, currency=currency) for currency, amount in sorted(balances.items()))
    return {
        "text": TEMPLATES[language][template].format_map(values),
        "whatsapp_number": _international_number(customer.get("mobile_no")),
    }
