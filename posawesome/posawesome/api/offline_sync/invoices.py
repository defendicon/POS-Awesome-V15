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


def _offer_quote(profile, invoice, code, offer_name, lock=False):
    """Resolve one POS Offer against the authorized company, profile and priced cart."""
    from frappe.utils import cint, flt, nowdate
    from posawesome.posawesome.api.offers import get_offers

    coupon = None
    if code:
        from posawesome.posawesome.doctype.pos_coupon.pos_coupon import validate_coupon_code
        if lock:
            current = frappe.db.get_value("POS Coupon", {"coupon_code": code.upper()},
                                          ["used", "maximum_use"], as_dict=True, for_update=True)
            if not current or (current.maximum_use and (current.used or 0) >= current.maximum_use):
                frappe.throw("Coupon exhausted or unavailable")
        coupon = validate_coupon_code(code, invoice.get("customer"), profile.company)["coupon"]
        if coupon.coupon_type != "Promotional" or (coupon.customer and coupon.customer != invoice.get("customer")):
            frappe.throw("Use a promotional coupon for this customer")
        offer_name = coupon.pos_offer
    offer = next((o for o in get_offers(profile.name) if o.get("name") == offer_name), None)
    posting = invoice.get("posting_date")
    today = nowdate()
    # Delayed sync still requires a currently redeemable offer and coupon.
    if lock and posting != today:
        from datetime import date
        sale_day = date.fromisoformat(posting)
        if sale_day >= date.fromisoformat(today):
            frappe.throw("Invalid offer date")
        for rule in (offer or {}, coupon or {}):
            if ((rule.get("valid_from") and str(rule.get("valid_from")) > posting)
                    or (rule.get("valid_upto") and str(rule.get("valid_upto")) < posting)):
                frappe.throw("Promotion was unavailable on sale date")
    if (not offer or offer.get("promo_source") or offer.get("offer") not in ("Grand Total", "Give Product") or bool(cint(offer.get("coupon_based"))) != bool(code)
            or (not lock and posting != today) or invoice.get("doctype") != "Sales Invoice"
            or invoice.get("is_return") or invoice.get("currency") != profile.currency):
        frappe.throw("Offer is unavailable for this sale")
    items = invoice.get("items") or []
    gifts = [r for r in items if r.get("is_free_item")]
    rows = [r for r in items if not r.get("is_free_item")]
    if not rows or any(r.get("sales_order") or flt(r.get("qty")) <= 0 for r in rows):
        frappe.throw("Offer requires a regular sale")
    scope = offer.get("apply_on")
    if scope == "Transaction":
        applicable = rows
    elif scope == "Item Code":
        applicable = [r for r in rows if r.get("item_code") == offer.get("item")]
    elif scope in ("Brand", "Item Group"):
        key = "brand" if scope == "Brand" else "item_group"
        codes = frappe.get_all("Item", filters={"name": ["in", [r.get("item_code") for r in rows]],
                                               key: offer.get(key)}, pluck="name")
        applicable = [r for r in rows if r.get("item_code") in codes]
    else:
        frappe.throw("Unsupported offer target")
    # Use the same stock quantities and list rates as useInvoiceOffers.
    qty = sum(flt(r.get("stock_qty")) for r in applicable)
    amount = sum(flt(r.get("stock_qty")) * flt(r.get("price_list_rate")) for r in applicable)
    if (not applicable or qty < flt(offer.get("min_qty")) or amount < flt(offer.get("min_amt"))
            or 0 < flt(offer.get("max_qty")) < qty or 0 < flt(offer.get("max_amt")) < amount):
        frappe.throw("Offer thresholds not met")
    total = flt(invoice.get("total"))
    result = {"name": offer_name, "code": coupon.coupon_code if coupon else "",
              "coupon": coupon.name if coupon else "", "customer": invoice.get("customer"), "total": total,
              "scope": scope, "kind": offer.get("offer")}
    if offer.get("offer") == "Give Product":
        gift = offer.get("apply_item_code") or offer.get("item")
        count = flt(offer.get("given_qty") or 1)
        if cint(offer.get("is_recursive")):
            step = flt(offer.get("recurse_for") or 1)
            offset = flt(offer.get("apply_recursion_over"))
            if step <= 0 or offset < 0:
                frappe.throw("Invalid promotion interval")
            cycles = max(0, qty - offset) / step
            count *= int(cycles) if cint(offer.get("round_free_qty")) else cycles
        if (not gift or offer.get("apply_type") != "Item Code" or offer.get("replace_item")
                or offer.get("replace_cheapest_item") or count <= 0 or int(count) != count
                or flt(offer.get("rate")) or flt(offer.get("discount_amount"))):
            frappe.throw("Use web POS for this product offer")
        if (lock or gifts) and (len(gifts) != 1 or gifts[0].get("item_code") != gift
                or flt(gifts[0].get("qty")) != count or flt(gifts[0].get("rate"))
                or flt(gifts[0].get("stock_qty")) != count or flt(gifts[0].get("amount"))):
            frappe.throw("Review promotional product")
        return dict(result, amount=0, gift=gift, count=count)
    if gifts:
        frappe.throw("Review existing free items")
    kind = offer.get("discount_type")
    if kind not in ("Discount Percentage", "Discount Amount"):
        frappe.throw("Unsupported offer discount")
    value = total * flt(offer.get("discount_percentage")) / 100 if kind == "Discount Percentage" else flt(offer.get("discount_amount"))
    precision = int(frappe.db.get_single_value("System Settings", "currency_precision") or 2)
    value = flt(value, precision)
    if not 0 < value < total:
        frappe.throw("Invalid discount")
    return dict(result, amount=value)


def _review_sale(invoice, code="", offer_name="", reason="", lock=False):
    from posawesome.posawesome.api.invoice_processing import creation
    from posawesome.posawesome.api.item_sale_controls import _authorize_below_cost_override

    profile = creation._resolve_authorized_invoice_profile(invoice)
    creation._resolve_current_invoice_opening_shift(profile, invoice.get("posa_pos_opening_shift"))
    result = {}
    if reason:
        actor = _authorize_below_cost_override(profile.name)
        if actor != invoice.get("posa_cashier") or not reason.strip() or len(reason) > 300:
            frappe.throw("Sign in as the active supervisor and enter a reason")
        result["supervisor"] = actor
    if code or offer_name:
        result["offer"] = _offer_quote(profile, invoice, code, offer_name, lock)
    return result


@frappe.whitelist(methods=["POST"])
def terminal_review(invoice, code="", offer_name="", reason=""):
    return _review_sale(_ensure_dict(invoice), code, offer_name, reason)


def _recheck_terminal_sale(invoice, data):
    reward = data.get("gift_card_redemptions") or invoice.get("loyalty_amount") or invoice.get("redeem_loyalty_points")
    if (reward or any(data.get(key) for key in ("terminal_return", "terminal_offer", "terminal_supervisor"))) and invoice.get("posa_client_request_id"):
        from posawesome.posawesome.api.idempotency import find_invoice_by_client_request_id

        # A lost acknowledgement may already have consumed the coupon or return balance.
        # Leave final replay and any failed post-submit work to submit_invoice's ledger.
        existing = find_invoice_by_client_request_id(
            invoice["posa_client_request_id"], preferred_doctype=invoice.get("doctype"),
            pos_profile=invoice.get("pos_profile"), company=invoice.get("company"), permission_type="read",
        )
        if existing and existing.docstatus == 1:
            for key in ("terminal_return", "terminal_offer", "terminal_supervisor"):
                data.pop(key, None)
            return
    if reward:
        from posawesome.posawesome.api.terminal_cutover import validate_reward
        from posawesome.posawesome.api.reward_reservations import authorize
        cards = data.get("gift_card_redemptions")
        authorize(invoice.get("posa_device_register"), "gift" if cards else "loyalty",
                  cards[0].get("gift_card_code") if cards else invoice.get("customer"))
        validate_reward(invoice, data)
    if data.pop("terminal_return", False):
        from frappe.utils import flt

        if not invoice.get("is_return") or not invoice.get("return_against"):
            frappe.throw("Original invoice required")
        frappe.db.get_value("Sales Invoice", invoice["return_against"], "name", for_update=True)
        original = terminal_source(invoice["company"], invoice["pos_profile"], invoice["posa_pos_opening_shift"],
                                   "partial", invoice["return_against"])
        if (original["customer"] != invoice.get("customer") or original["currency"] != invoice.get("currency")
                or not 0 < -flt(invoice.get("grand_total")) <= original["refundable"]):
            frappe.throw("Check return balance")
        lines = {r["item_code"]: r for r in original["items"]}
        for line in invoice.get("items") or []:
            code = line.get("item_code")
            old = lines.pop(code, None)
            if (not old or not 0 < -flt(line.get("qty")) <= original["remaining"].get(code, 0)
                    or flt(line.get("rate")) != flt(old.get("rate"))
                    or any((old.get(k) or "") != (line.get(k) or "") for k in ("uom", "batch_no", "serial_no"))):
                frappe.throw("Return line changed")
    offer_name = data.pop("terminal_offer", "")
    rows = invoice.get("posa_coupons") or []
    reason = invoice.get("posa_below_cost_override_reason") if invoice.get("posa_below_cost_override") else ""
    if data.pop("terminal_supervisor", False):
        from posawesome.posawesome.api.offline_cashier import validate_offline_cashier
        actor = validate_offline_cashier(invoice.get("_posa_offline_cashier_token"), invoice.get("pos_profile"),
                                         invoice.get("_posa_offline_created_at"), require_supervisor=True)
        if not actor or actor != invoice.get("posa_cashier") or not reason or not reason.strip() or len(reason) > 300:
            frappe.throw("Invalid offline supervisor request")
        frappe.flags.offline_supervisor = {"actor": actor, "profile": invoice["pos_profile"],
                                           "request": invoice["posa_client_request_id"]}
        reason = ""
    if not (offer_name or rows or reason):
        return
    code = rows[0].get("coupon_code") if rows else ""
    review = _review_sale(invoice, code, offer_name, reason, lock=True)
    offer = review.get("offer") or {}
    if code and offer.get("code") == code and offer.get("coupon") and len(rows) == 1 and not rows[0].get("coupon"):
        rows[0]["coupon"] = offer["coupon"]
        for link in invoice.get("posa_offers") or []:
            link["coupon"] = offer["coupon"]
    if not offer_name and not rows:
        return
    links = invoice.get("posa_offers") or []
    if (offer.get("name") != offer_name or len(links) != 1 or links[0].get("offer_name") != offer_name
            or links[0].get("offer") != offer.get("kind")
            or (invoice.get("discount_amount") or 0) != offer.get("amount")
            or (offer.get("amount") and invoice.get("apply_discount_on") != "Net Total")):
        frappe.throw("Offer changed. Reconcile before retrying.")
    if rows and (len(rows) != 1 or not code or not rows[0].get("applied")
                 or rows[0].get("coupon") != offer.get("coupon") or rows[0].get("pos_offer") != offer_name
                 or rows[0].get("customer") != invoice.get("customer")):
        frappe.throw("Coupon changed. Reconcile before retrying.")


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

    original = invoice_payload.get("posa_pos_opening_shift")
    if terminal and (not original or data_payload.get("posa_pos_opening_shift", original) != original):
        frappe.throw("Terminal invoices require one original opening.")
    with trusted_invoice_shift_reassignment(
        invoice_payload,
        data_payload,
        "offline_sync",
    ):
        if terminal:
            if invoice_payload.get("posa_pos_opening_shift") != original:
                frappe.throw("Terminal invoices cannot move to another opening.")
            from posawesome.posawesome.api.terminal_cutover import check_writer

            frappe.flags.pos_writer = terminal
            frappe.flags.offline_supervisor = None
        try:
            if terminal:
                check_writer(invoice_payload)
                local = data_payload.pop("terminal_customer", None)
                if local:
                    from posawesome.posawesome.api.terminal_cutover import resolve_local_customer
                    resolve_local_customer(invoice_payload, terminal, local)
                _recheck_terminal_sale(invoice_payload, data_payload)
            response = submit_invoice(
                json.dumps(invoice_payload),
                json.dumps(data_payload),
                submit_in_background=0,
            )
        finally:
            if terminal:
                frappe.flags.pos_writer = None
                frappe.flags.offline_supervisor = None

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
def terminal_invoice_status(client_request_id, company, pos_profile, opening, document_type="Sales Invoice"):
    """Check a cashier request without invoking supervisor ledger repair."""
    from frappe.sessions import get_csrf_token
    from posawesome.posawesome.api.invoice_processing import creation

    request_id = str(client_request_id or "").strip()
    if not request_id or not opening:
        frappe.throw("Invoice identity and opening are required")
    profile = creation._resolve_authorized_invoice_profile({"company": company, "pos_profile": pos_profile})
    expected = "POS Invoice" if str(profile.get("create_pos_invoice_instead_of_sales_invoice")) in ("1", "True") else "Sales Invoice"
    if profile.get("company") != company or profile.get("name") != pos_profile or document_type != expected:
        frappe.throw("Invoice type or profile changed", frappe.PermissionError)
    creation._resolve_current_invoice_opening_shift(profile, opening)
    ledger = creation._get_submission_ledger(request_id, company, pos_profile, expected)
    creation._assert_submission_ledger_scope(ledger, pos_profile, company, expected)
    doc = creation.find_invoice_by_client_request_id(
        request_id, preferred_doctype=expected, pos_profile=pos_profile,
        company=company, permission_type="read",
    )
    if not doc and ledger and ledger.get("invoice_name"):
        doc = creation._get_scoped_invoice_doc(
            expected, ledger.get("invoice_name"), pos_profile, company, "read"
        )
    if doc and (doc.get("doctype") != expected or doc.get("posa_pos_opening_shift") != opening
                or doc.get("posa_client_request_id") not in (None, "", request_id)):
        frappe.throw("Invoice scope changed", frappe.PermissionError)
    return {
        "client_request_id": request_id,
        "user": frappe.session.user,
        "invoice": _invoice_identity(doc) if doc else None,
        "missing": not doc and not ledger,
        "csrf_token": get_csrf_token(),
    }


@frappe.whitelist(methods=["GET"])
def terminal_source(company, pos_profile, opening, kind, name):
    """Read a permitted source document for the current opening without creating a draft."""
    from frappe.utils import cint, flt
    from posawesome.posawesome.api.invoice_processing import creation
    from posawesome.posawesome.api.pos_access import get_authorized_pos_profile

    profile = get_authorized_pos_profile(pos_profile, company)
    creation._resolve_current_invoice_opening_shift(profile, opening)
    if (kind not in ("order", "return", "partial") or not isinstance(name, str) or not name or profile.get("company") != company
            or profile.get("name") != pos_profile or cint(profile.get("create_pos_invoice_instead_of_sales_invoice"))):
        frappe.throw("Invalid source scope", frappe.PermissionError)
    source = frappe.get_doc("Sales Order" if kind == "order" else "Sales Invoice", name)
    source.check_permission("read")
    if (source.docstatus != 1 or source.company != company or source.currency != profile.currency
            or source.get("is_return") or source.get("status") in ("Closed", "On Hold", "Cancelled")):
        frappe.throw("Source document is unavailable", frappe.PermissionError)
    limits = {}
    if kind == "order":
        from posawesome.posawesome.api.invoices import create_sales_invoice_from_order

        flag = profile.get("custom_allow_select_sales_order")
        if not cint(profile.get("posa_allow_sales_order") if flag is None else flag):
            frappe.throw("Sales Order selection disabled", frappe.PermissionError)
        invoice = create_sales_invoice_from_order(name)
        if invoice.get("advances") or flt(source.get("advance_paid")) or flt(invoice.get("discount_amount")):
            frappe.throw("Use web POS for orders with advances or additional discounts")
        items = invoice.get("items") or []
        total = invoice.grand_total
    else:
        from posawesome.posawesome.api.invoice_processing.returns import get_invoice_for_return

        if not cint(profile.get("posa_allow_return")) or source.pos_profile != pos_profile:
            frappe.throw("Sales Return disabled", frappe.PermissionError)
        original = get_invoice_for_return(name, pos_profile)
        items = original["items"]
        total = source.grand_total
        if original["posa_return_expired"] or original["is_fully_returned"]:
            frappe.throw("Original invoice needs review in web POS")
        refundable = flt(original["posa_refundable_amount"])
        if kind == "partial":
            if len({row.item_code for row in source.items}) != len(source.items) or refundable <= 0:
                frappe.throw("Use web POS for this return")
            limits = {"refundable": refundable, "remaining": {row.get("item_code"): flt(row.get("qty")) for row in items}}
            items = source.items
        elif (refundable + 0.000001 < flt(total) or len(items) != len(source.items)
              or any(flt(row.get("qty")) != flt(old.qty) for row, old in zip(items, source.items))):
            frappe.throw("Original invoice needs review in web POS")
    if not items or any(row.get("warehouse") != profile.warehouse for row in items):
        frappe.throw("Source warehouse mismatch", frappe.PermissionError)
    return {
        **limits, "kind": kind, "name": name, "customer": source.customer, "currency": source.currency,
        "total": flt(total), "user": frappe.session.user, "opening": opening,
        "items": [{k: row.get(k) for k in ("item_code", "qty", "uom", "rate", "so_detail", "batch_no", "serial_no")} for row in items],
    }

@frappe.whitelist(methods=["POST"])
def terminal_exchange(terminal, client_request_id, return_invoice, sale_invoice):
    """Serialize a native exchange and recover a lost response through the existing exchange ledger."""
    from posawesome.posawesome.api.exchange import get_item_exchange, submit_item_exchange
    from posawesome.posawesome.api.invoice_processing import creation
    from posawesome.posawesome.api.terminal_cutover import check_writer

    sale = _ensure_dict(sale_invoice)
    credit = _ensure_dict(return_invoice)
    opening = sale.get("posa_pos_opening_shift")
    profile = creation._resolve_authorized_invoice_profile(sale, credit)
    creation._resolve_current_invoice_opening_shift(profile, opening)
    if (not opening or opening != credit.get("posa_pos_opening_shift") or not terminal
            or not client_request_id or sale.get("posa_client_request_id") != client_request_id
            or credit.get("posa_client_request_id") != f"{client_request_id}-return"
            or not sale.get("_posa_offline_cashier_token")
            or sale.get("_posa_offline_cashier_token") != credit.get("_posa_offline_cashier_token")
            or not credit.get("return_against") or credit.get("customer") != sale.get("customer")
            or not sale.get("posa_cashier") or sale.get("posa_cashier") != credit.get("posa_cashier")):
        frappe.throw("Invalid exchange scope", frappe.PermissionError)
    previous = getattr(frappe.flags, "pos_writer", None)
    frappe.flags.pos_writer = terminal
    try:
        check_writer(sale)
        check_writer(credit)
        result = get_item_exchange(client_request_id, profile.name)
        if not result:
            terminal_source(profile.company, profile.name, opening, "return", credit.get("return_against"))
            result = submit_item_exchange(
                credit, sale, data={}, pos_profile=profile.name, client_request_id=client_request_id
            )
        returned = result.get("return_invoice_doc") or {}
        if (result.get("posa_pos_opening_shift") != opening or result.get("customer") != sale.get("customer")
                or returned.get("posa_pos_opening_shift") != opening
                or result.get("posa_client_request_id") != client_request_id
                or returned.get("posa_client_request_id") != credit.get("posa_client_request_id")
                or returned.get("return_against") != credit.get("return_against")
                or result.get("docstatus") != 1 or returned.get("docstatus") != 1
                or result.get("exchange_status") != "Completed"):
            frappe.throw("Exchange scope or status changed", frappe.PermissionError)
        return {
            "client_request_id": client_request_id,
            "return_invoice": returned.get("name"),
            "replacement_invoice": result.get("name"),
            "reference": result.get("exchange_reference"),
        }
    finally:
        frappe.flags.pos_writer = previous
