"""MariaDB transactional invalidations. No POS network calls in ERP write transactions."""

import uuid

import frappe

TABLE = "posa_terminal_changes"
# Child edits invalidate the parent. Scope changes require a new baseline.
SOURCES = {
    "Item": ("items", "item_code"),
    "Batch": ("items", "item"),
    "Serial No": ("items", "item_code"),
    "BOM": ("items", "item"),
    "Mode of Payment": ("payments", "name"),
    "Item Barcode": ("items", "parent"),
    "Item Tax": ("items", "parent"),
    "Item Variant Attribute": ("items", "parent"),
    "UOM Conversion Detail": ("items", "parent"),
    "Customer": ("customers", "name"),
    "Item Price": ("prices", "name", "item_code"),
    "Bin": ("stock", "item_code", "warehouse"),
    "Pricing Rule": ("rules", "name"),
    "Pricing Rule Item Code": ("rules", "parent"),
    "Pricing Rule Item Group": ("rules", "parent"),
    "Pricing Rule Brand": ("rules", "parent"),
    "Currency": ("currencies", "name"),
    "Currency Exchange": ("currencies", "name"),
    "Mode of Payment Account": ("payments", "parent"),
    "Account": ("payments", "name"),
    **{table: ("reset", "name") for table in (
        "Item Group", "Customer Group", "Warehouse", "Price List", "Item Attribute",
    )},
}


def triggers():
    for table, (kind, field, *extra) in SOURCES.items():
        for event in ("INSERT", "UPDATE", "DELETE"):
            name = "posa_sync_" + table.lower().replace(" ", "_") + "_" + event.lower()
            def values(alias):
                ref = f"{alias}.`{extra[0]}`" if extra else "NULL"
                return f"('{kind}', {alias}.`{field}`, {ref})"

            insert = f"INSERT INTO {TABLE} (kind, identity_key, related) VALUES "
            if event == "UPDATE":
                same = " AND ".join(f"BINARY OLD.`{key}` <=> BINARY NEW.`{key}`" for key in [field, *extra])
                body = (f"BEGIN {insert}{values('NEW')}; IF NOT ({same}) THEN "
                        f"{insert}{values('OLD')}; END IF; END")
            else:
                body = insert + values("OLD" if event == "DELETE" else "NEW")
            yield name, f"CREATE TRIGGER `{name}` AFTER {event} ON `tab{table}` FOR EACH ROW {body}"


def exists():
    if (frappe.conf.get("db_type") or frappe.db.db_type) != "mariadb":
        return False
    return bool(frappe.db.sql(
        "SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=%s",
        (TABLE,),
    ))


def installed():
    if not exists():
        return False
    found = frappe.db.sql(
        "SELECT trigger_name FROM information_schema.triggers "
        "WHERE trigger_schema=DATABASE() AND trigger_name LIKE 'posa_sync_%%'"
    )
    return {name for name, _ in triggers()}.issubset({row[0] for row in found})


def before_uninstall():
    if exists():
        uninstall()


def uninstall():
    if (frappe.conf.get("db_type") or frappe.db.db_type) == "mariadb":
        for name, _ in triggers():
            frappe.db.sql(f"DROP TRIGGER IF EXISTS `{name}`")
        frappe.db.sql(f"DROP TABLE IF EXISTS {TABLE}")


def ensure_installed():
    """Migration hook. Sites without trigger privileges retain page comparison."""
    if frappe.conf.get("posa_disable_terminal_journal"):
        return
    try:
        install()
    except Exception:
        frappe.log_error(title="POS catalog journal unavailable", message=frappe.get_traceback())
        print("POS Awesome: journal unavailable. Using catalog page comparison. See Error Log.")


def install():
    """Run during site maintenance. A fresh installation invalidates previous checkpoints."""
    if (frappe.conf.get("db_type") or frappe.db.db_type) != "mariadb":
        return
    if installed():
        return {"installed": True, "triggers": len(SOURCES) * 3}
    if exists():
        uninstall()
    frappe.db.sql(f"""CREATE TABLE {TABLE} (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        batch BIGINT NULL,
        kind VARCHAR(16) NOT NULL,
        identity_key VARCHAR(255),
        related VARCHAR(255),
        KEY batch_id (batch, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""")
    frappe.db.sql(f"INSERT INTO {TABLE} (id,batch,kind,identity_key) VALUES (1,0,'epoch',%s)", (uuid.uuid4().hex,))
    frappe.db.commit()
    try:
        for _, ddl in triggers():
            frappe.db.sql(ddl)
        if not installed():
            frappe.throw("Terminal journal setup incomplete")
        return {"triggers": len(SOURCES) * 3, "installed": True}
    except Exception:
        uninstall()
        raise


def checkpoint_state():
    # Assign batches only to committed rows. Auto-increment ids alone can commit out of order.
    # Lock the single head only between pollers. ERP writes append independent pending rows.
    head, epoch = frappe.db.sql(
        f"SELECT batch,identity_key FROM {TABLE} WHERE kind='epoch' AND id=1 FOR UPDATE"
    )[0]
    ids = frappe.db.sql(f"SELECT id FROM {TABLE} WHERE batch IS NULL ORDER BY id LIMIT 2001")
    if ids:
        head += 1
        frappe.db.sql(
            f"UPDATE {TABLE} SET batch=%s WHERE batch IS NULL AND id IN %s",
            (head, tuple(row[0] for row in ids)),
        )
        frappe.db.sql(f"UPDATE {TABLE} SET batch=%s WHERE id=1", (head,))
        if head > 256:
            frappe.db.sql(f"DELETE FROM {TABLE} WHERE batch<=%s AND id<>1 LIMIT 4000", (head - 256,))
    return {"epoch": epoch, "batch": head, "more": len(ids) == 2001}


def window(epoch, start, end, position):
    head, current = frappe.db.sql(f"SELECT batch,identity_key FROM {TABLE} WHERE id=1")[0]
    if current != epoch or start < head - 256 or end > head:
        return None
    batch, row_id = position
    return frappe.db.sql(f"""SELECT batch,id,kind,identity_key,related FROM {TABLE}
        WHERE id<>1 AND batch > %s AND batch <= %s AND (batch > %s OR (batch=%s AND id>%s))
        ORDER BY batch,id LIMIT 101""", (start, end, batch, batch, row_id))


def maintain():
    """Drain pending changes even if no terminals poll for a long time."""
    if installed():
        for _ in range(20):
            state = checkpoint_state()
            frappe.db.commit()
            if not state["more"]:
                break
