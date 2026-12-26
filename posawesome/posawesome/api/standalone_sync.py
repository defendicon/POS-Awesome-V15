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
           "Open": "POS Opening Entry", "Close": "POS Closing Entry"}


def profile_info(profile):
    frappe.only_for("System Manager")
    p = frappe.get_doc("POS Profile", profile)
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
    return dict(target=profile_info(profile), token=get_csrf_token())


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
