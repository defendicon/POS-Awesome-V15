import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_field


def execute():
    for doctype in ("Sales Invoice", "POS Invoice"):
        if not frappe.db.exists("Custom Field", f"{doctype}-posa_device_register"):
            create_custom_field(doctype, {
                "fieldname": "posa_device_register", "label": "POS Register",
                "fieldtype": "Data", "insert_after": "posa_pos_opening_shift",
                "read_only": 1, "no_copy": 1, "in_standard_filter": 1,
            })
