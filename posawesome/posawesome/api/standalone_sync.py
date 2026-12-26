import json
import hashlib
from uuid import UUID

import frappe

DOCTYPE = "POS Standalone Record"
MASTERS = {"Items": "Item", "Customers": "Customer", "Suppliers": "Supplier",
           "Prices": "Item Price", "Units": "UOM Conversion Detail",
           "Settings": "POS Profile", "Staff": "Employee"}
TARGETS = {**MASTERS, "Purchases": "Purchase Invoice", "Expenses": "Journal Entry",
           "Opening": "Stock Reconciliation", "Adjustments": "Stock Entry",
           "Sale": "Sales Invoice", "Return": "Sales Invoice",
           "Open": "POS Opening Shift", "Close": "POS Closing Shift"}


def profile_info(profile):
    frappe.only_for("System Manager")
    from .pos_access import get_authorized_pos_profile
    p = get_authorized_pos_profile(profile)
    p.check_permission("read")
    company = frappe.get_doc("Company", p.company)
    company.check_permission("read")
    if p.disabled or not p.warehouse or not p.selling_price_list:
        frappe.throw("Choose an enabled POS Profile with warehouse and price list.")
    return dict(profile=p.name, company=p.company, currency=p.currency or company.default_currency,
                warehouse=p.warehouse, priceList=p.selling_price_list, customer=p.customer,
                payments=[x.mode_of_payment for x in p.payments])


@frappe.whitelist(methods=["GET"])
def inspect_profile(profile):
    from frappe.sessions import get_csrf_token
    return dict(target=profile_info(profile), token=get_csrf_token(), stock_audit=True)


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def identity(source, kind, row):
    fields = {"Items": ["code"], "Suppliers": ["code"], "Customers": ["code"],
              "Staff": ["id"], "Units": ["item", "unit"], "Prices": ["list", "item", "unit"],
              "Opening": ["item"], "Purchases": ["supplier", "reference"], "Settings": []}
    values = [row.get(k) for k in fields.get(kind, ["reference"])]
    if not all(isinstance(x, str) and x.strip() for x in values):
        frappe.throw("Invalid source identity.")
    return hashlib.sha256(encode([source, kind, *[x.lower() for x in values]]).encode()).hexdigest()


def receive(source, target, version, row):
    kind = row.get("kind")
    if kind not in TARGETS:
        frappe.throw("Unsupported standalone record.")
    if kind == "Staff":
        row = {k: row[k] for k in ("kind", "id", "name", "role", "enabled")}
    uid = identity(source, kind, row)
    payload = encode(row)
    old = frappe.db.get_value(DOCTYPE, {"source_key": uid},
        ["name", "company", "pos_profile", "source_version", "payload"], as_dict=True, for_update=True)
    if old:
        if old.company != target["company"] or old.pos_profile != target["profile"]:
            frappe.throw("Source already linked elsewhere.")
        if kind == "Settings":
            prior = json.loads(old.payload)
            if prior.get("target", {}).get("warehouse") != row["target"].get("warehouse"):
                frappe.throw("Warehouse changed. Reconcile the source before changing warehouse.")
        if kind == "Settings" and version < int(old.source_version):
            frappe.throw("This backup predates the latest synced version.")
        if old.payload == payload:
            if kind in MASTERS and version > int(old.source_version):
                frappe.db.set_value(DOCTYPE, old.name, "source_version", version, update_modified=False)
            return "unchanged"
        if kind not in MASTERS or version <= int(old.source_version):
            frappe.throw("Source conflict. Review the original record before retrying.")
        frappe.db.set_value(DOCTYPE, old.name, {"payload": payload, "source_version": version})
        return "updated"
    frappe.get_doc(dict(doctype=DOCTYPE, source_key=uid, source_id=source,
                        company=target["company"], pos_profile=target["profile"],
                        record_kind=kind, target_type=TARGETS[kind], source_version=version,
                        reference=str(row.get("reference") or row.get("code") or row.get("item") or kind)[:140],
                        payload=payload)).insert(ignore_permissions=True)
    return "created"


@frappe.whitelist(methods=["POST"])
def ingest(source, target, version, rows, mapping):
    frappe.only_for("System Manager")
    source = str(UUID(source))
    if not isinstance(rows, list) or len(rows) > 100 or not isinstance(version, int) or version < 1:
        frappe.throw("Invalid standalone batch.")
    if target != profile_info(target["profile"]):
        frappe.throw("Profile changed. Reconnect.")
    if mapping.get("local", {}).get("currency") != target["currency"]:
        frappe.throw("Currency mismatch.")
    if mapping.get("cash") not in target["payments"] or (mapping.get("bank") and
            (mapping["bank"] not in target["payments"] or mapping["bank"] == mapping["cash"])):
        frappe.throw("Check payment mapping.")
    if not mapping.get("customer") or not frappe.db.exists("Customer", mapping["customer"]):
        frappe.throw("Check default customer mapping.")
    # The unique settings key binds the full source to one company and profile.
    # All batches take the same row lock. Concurrent first inserts are protected by the unique index.
    header = {"kind": "Settings", "mapping": mapping, "target": target}
    receive(source, target, version, header)
    counts = {"created": 0, "updated": 0, "unchanged": 0}
    for row in rows:
        if row.get("kind") == "Settings":
            frappe.throw("Reserved record.")
        counts[receive(source, target, version, row)] += 1
    return dict(source=source, version=version, accepted=len(rows), counts=counts)


def validate_link(row, data, doc):
    if doc.doctype != TARGETS[row.record_kind] or doc.get("disabled") or doc.docstatus == 2:
        frappe.throw("Choose an active document of the expected type.")
    if doc.get("company") and doc.company != row.company:
        frappe.throw("Company mismatch.")
    if row.record_kind == "Items" and doc.stock_uom != data["unit"]:
        frappe.throw("Base UOM mismatch.")
    if row.record_kind in ("Sale", "Return", "Purchases"):
        from decimal import Decimal
        is_return = row.record_kind == "Return"
        if bool(doc.is_return) != is_return or str(doc.posting_date) != data["date"]:
            frappe.throw("Invoice type or date mismatch.")
        if data.get("currency") and data["currency"] != doc.currency:
            frappe.throw("Currency mismatch.")
        expected = Decimal(str(data["total"])) * (-1 if is_return else 1)
        if Decimal(str(doc.grand_total)) != expected:
            frappe.throw("Invoice total mismatch.")


def locked_record(name):
    frappe.only_for("System Manager")
    if not isinstance(name, str):
        frappe.throw("Invalid record.")
    locked = frappe.db.get_value(DOCTYPE, name, ["name", "linked_name", "payload"], as_dict=True, for_update=True)
    if not locked:
        frappe.throw("Standalone record unavailable.")
    row = frappe.get_doc(DOCTYPE, name)
    row.check_permission("read")
    row.linked_name = locked.linked_name
    row.payload = locked.payload
    target = profile_info(row.pos_profile)
    if row.company != target["company"]:
        frappe.throw("POS Profile company changed.")
    return row, json.loads(row.payload)


def store_link(row, doc):
    frappe.db.set_value(DOCTYPE, row.name, dict(linked_name=doc.name, linked_by=frappe.session.user,
                                               linked_at=frappe.utils.now_datetime()))
    return doc.name


@frappe.whitelist(methods=["POST"])
def link_existing(name, target_name):
    row, data = locked_record(name)
    if not isinstance(target_name, str) or not target_name or row.record_kind not in ("Items", "Customers", "Suppliers", "Staff"):
        frappe.throw("Select a master record.")
    if row.linked_name and row.linked_name != target_name:
        frappe.throw("This record is already mapped.")
    doc = frappe.get_doc(TARGETS[row.record_kind], target_name)
    doc.check_permission("read")
    validate_link(row, data, doc)
    return row.linked_name or store_link(row, doc)


def master_fields(kind, data, options):
    if kind == "Items":
        values = dict(doctype="Item", item_code=data["code"], item_name=data["name"],
                      stock_uom=data["unit"], item_group=options.get("item_group"), is_stock_item=1)
        if data.get("barcode"):
            values["barcodes"] = [{"barcode": data["barcode"], "uom": data["unit"]}]
        return values
    if kind == "Customers":
        return dict(doctype="Customer", customer_name=data["name"], customer_type="Individual",
                    customer_group=options.get("customer_group"), territory=options.get("territory"),
                    mobile_no=data.get("phone"))
    if kind == "Suppliers":
        return dict(doctype="Supplier", supplier_name=data["name"], supplier_type="Company",
                    supplier_group=options.get("supplier_group"), mobile_no=data.get("phone"))
    frappe.throw("Choose an item, customer or supplier.")


@frappe.whitelist(methods=["POST"])
def create_master(name, options):
    row, data = locked_record(name)
    if row.linked_name:
        return row.linked_name
    if isinstance(options, str):
        options = frappe.parse_json(options)
    if not isinstance(options, dict):
        frappe.throw("Check master settings.")
    values = master_fields(row.record_kind, data, options)
    doctype = values["doctype"]
    if not frappe.has_permission(doctype, "create"):
        frappe.throw("Create permission required.", frappe.PermissionError)
    field = {"Item": "item_name", "Customer": "customer_name", "Supplier": "supplier_name"}[doctype]
    checks = [{"name": data["code"]}, {field: data["name"]}]
    if doctype == "Item":
        checks.append({"item_code": data["code"]})
        if data.get("barcode") and frappe.db.exists("Item Barcode", {"barcode": data["barcode"]}):
            frappe.throw("Barcode exists. Link the existing item.")
    elif data.get("phone") and frappe.get_meta(doctype).has_field("mobile_no"):
        checks.append({"mobile_no": data["phone"]})
    if any(frappe.db.exists(doctype, filters) for filters in checks):
        frappe.throw("Possible duplicate. Review and link the existing ERPNext document.")
    doc = frappe.get_doc(values)
    doc.insert()
    validate_link(row, data, doc)
    return store_link(row, doc)


def related(row, kind, **values):
    name = frappe.db.get_value(DOCTYPE, {"source_key": identity(row.source_id, kind, values)}, "name")
    if not name:
        frappe.throw(f"Missing {kind} record. Finish standalone sync first.")
    record = frappe.get_doc(DOCTYPE, name)
    if record.company != row.company or record.pos_profile != row.pos_profile:
        frappe.throw("Linked record belongs to another register.")
    return record


def mapped(row, kind, **values):
    record = related(row, kind, **values)
    if not record.linked_name:
        frappe.throw(f"Link {kind} record {record.reference} first.")
    return record.linked_name


def invoice_fields(row, data, header):
    from decimal import Decimal
    purchase = row.record_kind == "Purchases"
    returning = row.record_kind == "Return"
    target, mapping = header["target"], header["mapping"]
    sign = -1 if returning else 1
    values = dict(doctype=TARGETS[row.record_kind], company=row.company,
                  currency=target["currency"], posting_date=data["date"], set_posting_time=1,
                  update_stock=1, ignore_pricing_rule=1, disable_rounded_total=1,
                  remarks="Standalone " + row.source_key, items=[])
    if purchase:
        values.update(supplier=mapped(row, "Suppliers", code=data["supplier"]),
                      bill_no=data["reference"], bill_date=data["date"])
    else:
        customer = mapped(row, "Customers", code=data["customerCode"]) if data.get("customerCode") else mapping["customer"]
        values.update(customer=customer, is_pos=1, pos_profile=row.pos_profile,
                      selling_price_list=target["priceList"], is_return=int(returning),
                      apply_discount_on="Net Total", discount_amount=sign * data["discount"], payments=[])
        if returning:
            original = mapped(row, "Sale", reference=data["original"])
            if frappe.db.get_value("Sales Invoice", original, "docstatus") != 1:
                frappe.throw("Submit and reconcile the original invoice first.")
            values["return_against"] = original
        for field, key in (("due", "cash"), ("bank", "bank")):
            if not data[field]:
                continue
            method = mapping.get(key)
            if not method or data.get(key + "Method") != mapping["local"].get(key):
                frappe.throw("Payment mapping does not match the original tender.")
            account = frappe.db.get_value("Mode of Payment Account",
                {"parent": method, "company": row.company}, "default_account")
            if not account:
                frappe.throw("Configure a payment account for " + method)
            values["payments"].append(dict(mode_of_payment=method, account=account, amount=sign * data[field]))
    for line in data["lines"]:
        item = mapped(row, "Items", code=line["item"])
        product = frappe.get_doc("Item", item)
        product.check_permission("read")
        unit = line["unit"]
        factor = 1 if unit == product.stock_uom else next(
            (x.conversion_factor for x in product.uoms if x.uom == unit), None)
        qty = Decimal(str(line["quantity"]))
        if not factor or qty <= 0 or qty * Decimal(str(factor)) != Decimal(str(line["received"])):
            frappe.throw("Check UOM conversion for " + item)
        values["items"].append(dict(item_code=item, uom=unit, qty=float(qty) * sign,
                                     conversion_factor=factor, rate=float(line["rate"]),
                                     warehouse=target["warehouse"]))
    return values


@frappe.whitelist(methods=["POST"])
def invoice_draft(name):
    from decimal import Decimal
    row, data = locked_record(name)
    if row.record_kind not in ("Sale", "Return", "Purchases"):
        frappe.throw("Select an invoice record.")
    if row.linked_name:
        return row.linked_name
    header = json.loads(related(row, "Settings").payload)
    if header["target"] != profile_info(row.pos_profile):
        frappe.throw("Check POS Profile mapping before creating drafts.")
    values = invoice_fields(row, data, header)
    doctype = values["doctype"]
    if not frappe.has_permission(doctype, "create"):
        frappe.throw("Create permission required.", frappe.PermissionError)
    filters = {"company": row.company, "docstatus": ["!=", 2]}
    if row.record_kind == "Purchases":
        filters.update(supplier=values["supplier"], bill_no=values["bill_no"])
    else:
        filters.update(remarks=values["remarks"])
    if frappe.db.exists(doctype, filters):
        frappe.throw("Possible duplicate invoice. Reconcile before retrying.")
    doc = frappe.get_doc(values)
    doc.run_method("set_missing_values")
    doc.insert()
    validate_link(row, data, doc)
    sign = -1 if doc.is_return else 1
    if len(doc.items) != len(data["lines"]) or not doc.update_stock:
        frappe.throw("Invoice lines or stock settings differ.")
    for item, source in zip(doc.items, data["lines"]):
        if (item.warehouse != header["target"]["warehouse"]
                or Decimal(str(item.stock_qty)) != sign * Decimal(str(source["received"]))
                or Decimal(str(item.rate)) != Decimal(str(source["rate"]))):
            frappe.throw("Check item prices, warehouse and conversion.")
    if row.record_kind != "Purchases":
        if (Decimal(str(doc.total_taxes_and_charges or 0)) != sign * Decimal(str(data["tax"]))
                or Decimal(str(doc.discount_amount or 0)) != sign * Decimal(str(data["discount"]))
                or Decimal(str(doc.paid_amount or 0)) != sign * Decimal(str(data["total"]))):
            frappe.throw("Taxes, discount or payment differ. Check POS Profile.")
    return store_link(row, doc)


def payment_account(row, header, method):
    mapping = header["mapping"]
    key = next((k for k in ("cash", "bank") if method and mapping["local"].get(k) == method), None)
    if not key or mapping.get(key) not in header["target"]["payments"]:
        frappe.throw("Unknown payment method.")
    account = frappe.db.get_value("Mode of Payment Account",
        {"parent": mapping[key], "company": row.company}, "default_account")
    if not account:
        frappe.throw("Configure payment account.")
    return account


def movement_fields(row, data, header):
    from decimal import Decimal
    marker = "Standalone " + row.source_key
    values = dict(doctype=TARGETS[row.record_kind], company=row.company, posting_date=data["date"])
    company = frappe.get_doc("Company", row.company)
    if company.default_currency != header["target"]["currency"]:
        frappe.throw("Local stock and cash movements require company currency.")
    if row.record_kind == "Expenses":
        account = frappe.get_doc("Account", data["account"])
        account.check_permission("read")
        if (account.company != row.company or account.root_type != "Expense" or account.is_group
                or account.disabled or account.account_currency != company.default_currency):
            frappe.throw("Choose an enabled company expense account.")
        amount = Decimal(str(data["amount"]))
        if not amount.is_finite() or amount <= 0 or amount > 1000000000:
            frappe.throw("Invalid expense amount.")
        paid_from = payment_account(row, header, data["method"])
        if frappe.db.get_value("Account", paid_from, "account_currency") != company.default_currency:
            frappe.throw("Payment account currency mismatch.")
        return dict(**values, voucher_type="Journal Entry", user_remark=marker, accounts=[
            dict(account=account.name, debit_in_account_currency=float(amount), cost_center=company.cost_center),
            dict(account=paid_from, credit_in_account_currency=float(amount))])
    warehouse = header["target"]["warehouse"]
    item = mapped(row, "Items", code=data["item"])
    product = frappe.get_doc("Item", item)
    product.check_permission("read")
    qty = Decimal(str(data["received"]))
    if not qty.is_finite() or qty <= 0 or not product.is_stock_item or product.has_batch_no or product.has_serial_no:
        frappe.throw("Review stock quantity or item tracking.")
    opening = row.record_kind == "Opening"
    direction = "In" if opening else data["direction"]
    if direction not in ("In", "Out"):
        frappe.throw("Invalid stock direction.")
    filters = dict(item_code=item, warehouse=warehouse)
    rate = frappe.db.get_value("Bin", filters, "valuation_rate") or product.valuation_rate
    if direction == "In" and (not rate or float(rate) <= 0):
        frappe.throw("Set an ERPNext valuation rate before receiving stock.")
    if opening:
        if frappe.db.exists("Stock Ledger Entry", dict(**filters, is_cancelled=0)):
            frappe.throw("Existing ledger. Reconcile opening stock before sync.")
        return dict(**values, purpose="Opening Stock", set_posting_time=1,
                    items=[dict(**filters, qty=float(qty), valuation_rate=rate)])
    purpose = "Material Receipt" if direction == "In" else "Material Issue"
    line = dict(item_code=item, qty=float(qty), uom=product.stock_uom, conversion_factor=1)
    if direction == "In":
        line.update(t_warehouse=warehouse, basic_rate=rate)
    else:
        line.update(s_warehouse=warehouse)
    return dict(**values, purpose=purpose, stock_entry_type=purpose, remarks=marker,
                set_posting_time=1, items=[line])


POSTABLE = {"Sale", "Return", "Purchases", "Expenses", "Opening", "Adjustments"}


def submit_record(row, data, header):
    from decimal import Decimal
    kind = row.record_kind
    invoice = kind in ("Sale", "Return", "Purchases")
    if row.linked_name:
        doc = frappe.get_doc(TARGETS[kind], row.linked_name)
        doc.check_permission("read")
        if doc.docstatus == 1:
            if doc.company != row.company:
                frappe.throw("Linked company mismatch.")
            if invoice or kind == "Expenses":
                difference = linked_difference(row, kind, data, doc, header["target"])
                # Later settlements can change outstanding without altering the original posting.
                if difference not in ("Matched", "Outstanding changed"):
                    frappe.throw(f"Linked posting requires reconciliation. {difference}")
            return doc.name
        if doc.docstatus == 2 or not invoice:
            frappe.throw("Linked document cancelled or changed. Manual reconciliation required.")
    elif invoice:
        doc = frappe.get_doc(TARGETS[kind], invoice_draft(row.name))
    else:
        fields = movement_fields(row, data, header)
        doc = frappe.get_doc(fields)
        doc.insert()
    doc.check_permission("submit")
    if invoice:
        expected = invoice_fields(row, data, header)
        validate_link(row, data, doc)
        for k in ("customer", "supplier", "bill_no", "return_against", "pos_profile", "currency", "update_stock"):
            if k in expected and doc.get(k) != expected[k]:
                frappe.throw("Changed invoice. Review before submission.")
        if len(doc.items) != len(expected["items"]):
            frappe.throw("Changed invoice lines.")
        for actual, wanted in zip(doc.items, expected["items"]):
            for field in ("item_code", "warehouse", "uom", "qty", "conversion_factor", "rate"):
                if actual.get(field) != wanted[field]:
                    frappe.throw("Invoice item or UOM changed.")
        if kind != "Purchases":
            tenders = lambda lines: sorted((x.get("mode_of_payment"), x.get("account"),
                                           Decimal(str(x.get("amount")))) for x in lines if x.get("amount"))
            if (tenders(doc.payments) != tenders(expected["payments"])
                    or Decimal(str(doc.discount_amount or 0)) != Decimal(str(expected["discount_amount"]))
                    or Decimal(str(doc.total_taxes_and_charges or 0)) != Decimal(str(data["tax"])) * (-1 if doc.is_return else 1)):
                frappe.throw("Tender or tax mismatch.")
        elif doc.is_paid:
            frappe.throw("Check purchase payment before submission.")
    doc.submit()
    if doc.docstatus != 1:
        frappe.throw("Submission incomplete.")
    if kind == "Purchases" and Decimal(str(data["paid"])) > 0:
        from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
        amount = Decimal(str(data["paid"]))
        if amount > Decimal(str(doc.outstanding_amount)) or doc.conversion_rate != 1:
            frappe.throw("Check purchase outstanding or currency.")
        bank = payment_account(row, header, data["method"])
        payment = get_payment_entry("Purchase Invoice", doc.name, party_amount=float(amount),
                                    bank_account=bank, bank_amount=float(amount))
        payment.posting_date = data["date"]
        payment.reference_no = row.source_key[:32]
        payment.reference_date = data["date"]
        if (payment.paid_from != bank or Decimal(str(payment.paid_amount)) != amount
                or len(payment.references) != 1 or payment.references[0].reference_name != doc.name
                or Decimal(str(payment.references[0].allocated_amount)) != amount):
            frappe.throw("Payment allocation mismatch.")
        payment.insert()
        payment.submit()
        frappe.db.set_value(DOCTYPE, row.name, "payment_entry", payment.name)
    return store_link(row, doc)


@frappe.whitelist(methods=["POST"])
def post_record(source, target, record):
    frappe.only_for("System Manager")
    kind = record.get("kind")
    if kind not in POSTABLE:
        frappe.throw("Unsupported posting.")
    source = str(UUID(source))
    key = identity(source, kind, record)
    name = frappe.db.get_value(DOCTYPE, {"source_key": key}, "name")
    row, data = locked_record(name)
    header = json.loads(related(row, "Settings").payload)
    if (header["target"] != target or target != profile_info(row.pos_profile)
            or encode(data) != encode(record) or row.source_id != source):
        frappe.throw("Staged record or mapping changed.")
    return {"source": source, "document": submit_record(row, data, header), "reference": data["reference"]}


# The link timestamp includes masters linked after the native document was last edited.
@frappe.whitelist(methods=["POST"])
def changes(source, target, cursor=None, stock=False):
    frappe.only_for("System Manager")
    source = str(UUID(source))
    if target != profile_info(target["profile"]):
        frappe.throw("POS Profile changed.")
    header = frappe.db.get_value(DOCTYPE, {"source_key": identity(source, "Settings", {})}, "payload")
    if not header or json.loads(header)["target"] != target:
        frappe.throw("Unknown register mapping.")
    cursor = cursor or {}
    params = {"source": source, "profile": target["profile"], "company": target["company"],
              "warehouse": target["warehouse"], "price_list": target["priceList"],
              "currency": target["currency"], "after": cursor.get("time") or "1970-01-01 00:00:00",
              "last": cursor.get("key") or ""}
    branches = []
    specs = [("Items", "Item", "item_name"), ("Customers", "Customer", "customer_name"),
             ("Suppliers", "Supplier", "supplier_name"), ("Prices", "Item Price", "price_list_rate")]
    if stock is True:
        specs.append(("Stock", "Bin", "actual_qty"))
    for kind, table, field in specs:
        if not frappe.has_permission("Warehouse" if kind == "Stock" else table, "read"):
            frappe.throw("Missing read permission for " + table, frappe.PermissionError)
        via_item = kind in ("Prices", "Stock")
        link_kind = "Items" if via_item else kind
        join = "d.item_code" if via_item else "d.name"
        unit = "d.uom" if kind == "Prices" else "d.stock_uom" if kind == "Items" else "NULL"
        extra = "AND d.warehouse=%(warehouse)s" if kind == "Stock" else ""
        if kind == "Prices":
            extra = """AND d.price_list=%(price_list)s AND d.currency=%(currency)s AND d.selling=1
                AND COALESCE(d.customer,'')='' AND COALESCE(d.batch_no,'')=''
                AND (d.valid_from IS NULL OR d.valid_from<=CURRENT_DATE) AND d.valid_upto IS NULL
                AND COALESCE(d.packing_unit,0)<=1
                AND NOT EXISTS (SELECT 1 FROM `tabItem Price` newer
                    WHERE newer.item_code=d.item_code AND newer.price_list=d.price_list
                    AND COALESCE(newer.uom,'')=COALESCE(d.uom,'') AND newer.currency=d.currency
                    AND newer.selling=1 AND COALESCE(newer.customer,'')='' AND COALESCE(newer.batch_no,'')=''
                    AND COALESCE(newer.packing_unit,0)<=1 AND newer.valid_upto IS NULL
                    AND (newer.valid_from IS NULL OR newer.valid_from<=CURRENT_DATE)
                    AND (COALESCE(newer.valid_from,'1900-01-01'),newer.modified,newer.name)>
                    (COALESCE(d.valid_from,'1900-01-01'),d.modified,d.name))"""
        disabled = "0" if via_item else "d.disabled"
        branches.append(f"""SELECT '{kind}' AS kind, r.reference AS code, d.{field} AS value,
            {unit} AS unit, {disabled} AS disabled, d.name AS native_name,
            GREATEST(d.modified,COALESCE(r.linked_at,r.creation)) AS stamp,
            CONCAT('{kind}:',r.name,':',d.name) AS sort_key
            FROM `tabPOS Standalone Record` r JOIN `tab{table}` d ON {join}=r.linked_name
            WHERE r.source_id=%(source)s AND r.record_kind='{link_kind}' AND r.company=%(company)s
            AND r.pos_profile=%(profile)s AND r.linked_name IS NOT NULL {extra}
            AND (d.modified >= %(after)s OR r.linked_at >= %(after)s)""")
    # Compare native timestamps and a stable tie breaker so equal timestamps cannot skip a page.
    rows = frappe.db.sql("SELECT * FROM (" + " UNION ALL ".join(branches) + """) delta
        WHERE stamp > %(after)s OR (stamp = %(after)s AND sort_key > %(last)s)
        ORDER BY stamp,sort_key LIMIT 101""", params, as_dict=True)
    page = rows[:100]
    for r in page:
        r.stamp = str(r.stamp)
    return {"source": source, "rows": page, "more": len(rows)>100,
            "cursor": {"time": page[-1].stamp, "key": page[-1].sort_key} if page else cursor}


def invoice_stock_difference(doc, data, target, source):
    from collections import defaultdict
    from decimal import Decimal
    expected, actual = defaultdict(Decimal), defaultdict(Decimal)
    sign = -1 if data["kind"] == "Sale" else 1
    links = {}
    for line in data["lines"]:
        code = line["item"]
        if code not in links:
            item = linked_item(source, target, code)
            if not item:
                return "Missing item mapping"
            links[code] = item if frappe.get_cached_value("Item", item, "is_stock_item") else None
        if links[code]:
            expected[links[code]] += sign * Decimal(str(line["received"]))
    rows = frappe.get_list("Stock Ledger Entry", filters=dict(company=doc.company, voucher_type=doc.doctype,
        voucher_no=doc.name, is_cancelled=0), fields=["item_code", "warehouse", "posting_date", "actual_qty"],
        limit_page_length=0)
    for row in rows:
        if row.warehouse != target["warehouse"] or str(row.posting_date) != data["date"]:
            return "Invoice stock warehouse or date differs"
        actual[row.item_code] += Decimal(str(row.actual_qty))
    if expected != actual:
        return "Invoice stock item or quantity differs"
    return "Matched"


def linked_item(source, target, code):
    return frappe.db.get_value(DOCTYPE, {"source_key": identity(source, "Items", {"code": code}),
        "company": target["company"], "pos_profile": target["profile"]}, "linked_name")


def stock_difference(doc, data, target, item):
    from decimal import Decimal
    if doc.docstatus != 1:
        return "Cancelled" if doc.docstatus == 2 else "Draft"
    if doc.company != target["company"] or str(doc.posting_date) != data["date"]:
        return "Stock company or date differs"
    rows = frappe.get_list("Stock Ledger Entry", filters=dict(company=doc.company, voucher_type=doc.doctype,
        voucher_no=doc.name, is_cancelled=0), fields=["item_code", "warehouse", "posting_date", "actual_qty",
        "stock_value_difference"], limit_page_length=0)
    if not rows:
        return "Missing stock ledger"
    if any(r.item_code != item or r.warehouse != target["warehouse"] or str(r.posting_date) != data["date"]
           for r in rows):
        return "Stock item, warehouse or date differs"
    expected = Decimal(str(data["received"])) * (-1 if data.get("direction") == "Out" else 1)
    if sum(Decimal(str(r.actual_qty)) for r in rows) != expected:
        return "Stock quantity differs"
    value = sum(Decimal(str(r.stock_value_difference)) for r in rows)
    if value * expected < 0:
        return "Stock value direction differs"
    if value and frappe.get_cached_value("Company", doc.company, "enable_perpetual_inventory"):
        return ledger_difference(doc, abs(value))
    return "Matched"


def ledger_difference(doc, stock_value=None):
    """Compare active company-currency GL postings, retaining party and account boundaries."""
    from collections import defaultdict
    from decimal import Decimal

    def amount(value):
        return Decimal(str(value or 0))

    rows = frappe.get_list("GL Entry", filters=dict(company=doc.company, voucher_type=doc.doctype,
        voucher_no=doc.name, is_cancelled=0), fields=["account", "party_type", "party", "posting_date",
        "debit", "credit"], limit_page_length=0)
    if not rows:
        return "Missing active GL entries"
    actual, expected = defaultdict(Decimal), defaultdict(Decimal)
    debit = credit = Decimal(0)
    for line in rows:
        if str(line.posting_date) != str(doc.posting_date):
            return "GL posting date differs"
        debit += amount(line.debit)
        credit += amount(line.credit)
        actual[line.account, line.party_type or "", line.party or ""] += amount(line.debit) - amount(line.credit)
    if debit != credit:
        return "Unbalanced GL"
    if stock_value is not None and debit != stock_value:
        return "Stock GL value differs"
    if not debit:
        return "Empty GL"

    def add(account, value, role="", party=""):
        expected[account, role or "", party or ""] += amount(value)

    if doc.doctype == "Journal Entry":
        for line in doc.accounts:
            add(line.account, amount(line.debit) - amount(line.credit), line.party_type, line.party)
    elif doc.doctype == "Payment Entry":
        add(doc.paid_from, -amount(doc.base_paid_amount))
        add(doc.paid_to, doc.base_received_amount, doc.party_type, doc.party)
    elif doc.doctype == "Sales Invoice":
        add(doc.debit_to, amount(doc.base_grand_total) - amount(doc.base_paid_amount), "Customer", doc.customer)
        for line in doc.payments:
            add(line.account, line.base_amount)
        for line in doc.items:
            add(line.income_account, -amount(line.base_net_amount))
        for tax in doc.taxes:
            add(tax.account_head, -amount(tax.base_tax_amount_after_discount_amount))
    elif doc.doctype == "Purchase Invoice":
        add(doc.credit_to, -amount(doc.base_grand_total), "Supplier", doc.supplier)
        if debit != abs(amount(doc.base_grand_total)):
            return "Purchase GL amount differs"
    for key, value in expected.items():
        if actual.get(key, 0) != value:
            return "GL account or party differs · " + str(key[0])
    if doc.doctype in ("Payment Entry", "Journal Entry"):
        if any(value != expected.get(key, 0) for key, value in actual.items()):
            return "Unexpected GL account"
    return "Matched"


def linked_difference(row, kind, data, doc, target, audit=False):
    if doc.company != target["company"] or getattr(doc, "currency", None) not in (None, target["currency"]):
        return "Company or currency differs"
    payment = None
    if getattr(row, "payment_entry", None):
        payment = frappe.get_doc("Payment Entry", row.payment_entry)
        payment.check_permission("read")
    status = accounting_difference(kind, data, doc, payment)
    if audit and status in ("Matched", "Outstanding changed"):
        for voucher in (doc, payment):
            if voucher:
                result = ledger_difference(voucher)
                if result != "Matched":
                    return f"{voucher.name} · {result}"
    return status


def accounting_difference(kind, data, doc, payment=None):
    from decimal import Decimal
    def amount(n):
        return Decimal(str(n or 0))
    if doc.docstatus != 1:
        return "Cancelled" if doc.docstatus == 2 else "Draft"
    if str(doc.posting_date) != data["date"]:
        return "Posting date differs"
    if kind == "Expenses":
        expected = amount(data["amount"])
        if amount(doc.total_debit) != expected or amount(doc.total_credit) != expected:
            return "Journal amount differs"
        if not any(x.account == data["account"] and amount(x.debit) == expected for x in doc.accounts):
            return "Expense account differs"
        return "Matched"
    sign = -1 if kind == "Return" else 1
    if bool(doc.is_return) != (kind == "Return") or amount(doc.grand_total) != sign * amount(data["total"]):
        return "Invoice total differs"
    if kind == "Purchases":
        paid = amount(data["paid"])
        if not paid and payment:
            return "Unexpected supplier payment"
        if paid and (not payment or payment.docstatus != 1 or payment.company != doc.company
                     or amount(payment.paid_amount) != paid
                     or not any(x.reference_doctype == "Purchase Invoice" and x.reference_name == doc.name
                                and amount(x.allocated_amount) == paid for x in payment.references)):
            return "Supplier payment differs"
        if amount(doc.outstanding_amount) != amount(data["outstanding"]):
            return "Outstanding changed"
    else:
        if amount(doc.total_taxes_and_charges) != sign * amount(data["tax"]):
            return "Tax differs"
        if amount(doc.discount_amount) != sign * amount(data["discount"]):
            return "Discount differs"
        if amount(doc.paid_amount) != sign * (amount(data["due"]) + amount(data["bank"])):
            return "Payment differs"
    return "Matched"


@frappe.whitelist(methods=["POST"])
def reconcile(source, target, rows):
    frappe.only_for("System Manager")
    source = str(UUID(source))
    if not isinstance(rows, list) or len(rows) > 50 or target != profile_info(target["profile"]):
        frappe.throw("Invalid reconciliation request.")
    results = []
    for data in rows:
        kind = data["kind"]
        if kind not in POSTABLE:
            frappe.throw("Invalid document type.")
        key = identity(source, kind, data)
        row = frappe.db.get_value(DOCTYPE, {"source_key": key, "company": target["company"],
            "pos_profile": target["profile"]}, ["linked_name", "payment_entry", "payload"], as_dict=True)
        status = "Not uploaded"
        if row:
            status = "Awaiting posting"
            if row.payload != encode(data):
                status = "Source conflict"
            elif row.linked_name:
                try:
                    doc = frappe.get_doc(TARGETS[kind], row.linked_name)
                    doc.check_permission("read")
                    if kind in ("Opening", "Adjustments"):
                        item = linked_item(source, target, data["item"])
                        status = stock_difference(doc, data, target, item)
                    else:
                        status = linked_difference(row, kind, data, doc, target, audit=True)
                        if kind != "Expenses" and status in ("Matched", "Outstanding changed"):
                            stock = invoice_stock_difference(doc, data, target, source)
                            if stock != "Matched":
                                status = stock
                except frappe.DoesNotExistError:
                    status = "Missing linked document"
        results.append(dict(reference=data["reference"], kind=kind, status=status,
                            document=row.linked_name if row else None))
    return dict(source=source, results=results, ledger_version=1)


def trial_totals(groups):
    from decimal import Decimal
    totals = [Decimal(0)] * 6
    accounts = []
    for account, opening, debit, credit in groups:
        opening, debit, credit = (Decimal(str(x or 0)) for x in (opening, debit, credit))
        closing = opening + debit - credit
        values = [max(opening, 0), max(-opening, 0), debit, credit, max(closing, 0), max(-closing, 0)]
        totals = [a + b for a, b in zip(totals, values)]
        accounts.append(dict(account=account, amounts=[format(x, "f") for x in values]))
    return dict(accounts=accounts, totals=[format(x, "f") for x in totals],
                balanced=bool(accounts) and totals[::2] == totals[1::2])


@frappe.whitelist(methods=["POST"])
def trial_balance(profile, start, end):
    """Company-wide, all finance books. Explicit unrestricted accounting access for aggregate SQL."""
    from datetime import date
    target = profile_info(profile)
    frappe.only_for("Accounts Manager")
    if (not frappe.has_permission("GL Entry", "read") or
            frappe.db.exists("User Permission", {"user": frappe.session.user})):
        frappe.throw("Unrestricted GL access required for company trial balance.")
    try:
        first, last = date.fromisoformat(start), date.fromisoformat(end)
        if start != first.isoformat() or end != last.isoformat() or last < first:
            raise ValueError
    except (ValueError, TypeError):
        frappe.throw("Invalid trial balance period.")
    company = target["company"]
    currency = frappe.get_cached_value("Company", company, "default_currency")
    args = dict(company=company, start=start, end=end)
    groups = frappe.db.sql("""
        SELECT account,
          SUM(CASE WHEN posting_date < %(start)s THEN debit-credit ELSE 0 END),
          SUM(CASE WHEN posting_date >= %(start)s THEN debit ELSE 0 END),
          SUM(CASE WHEN posting_date >= %(start)s THEN credit ELSE 0 END)
        FROM `tabGL Entry`
        WHERE company=%(company)s AND is_cancelled=0 AND posting_date <= %(end)s
        GROUP BY account ORDER BY account
    """, args)
    result = trial_totals(groups)
    problems = frappe.db.sql("""
        SELECT voucher_type, voucher_no, SUM(debit-credit) AS difference
        FROM `tabGL Entry`
        WHERE company=%(company)s AND is_cancelled=0 AND posting_date <= %(end)s
        GROUP BY voucher_type, voucher_no
        HAVING SUM(debit-credit) <> 0
        ORDER BY voucher_type, voucher_no LIMIT 51
    """, args)
    result.update(company=company, currency=currency, start=start, end=end,
        balanced=result["balanced"] and not problems, more=len(problems) > 50,
        issues=[dict(kind=k, document=n, difference=str(v)) for k,n,v in problems[:50]])
    return result
