"""Keep native Recovery records behind their company/officer-aware services.

Frappe adds System Manager CRUD to a newly inserted DocType with an empty
permission table. Remove that implicit grant after schema sync, and deny
generic resource access even if a site adds Custom DocPerm rows later.
Authorized Recovery services use explicit scope checks and ignore_permissions.
"""

RECOVERY_DOCTYPES = (
    "POSA Recovery Settings",
    "POSA Recovery Account",
    "POSA Recovery Follow Up",
    "POSA Recovery Commitment",
    "POSA Recovery Schedule",
    "POSA Recovery Allocation",
    "POSA Recovery Match Review",
    "POSA Recovery Assignment",
    "POSA Recovery Target",
    "POSA Recovery Forecast Snapshot",
    "POSA Recovery Migration Record",
)


def restrict_native_permissions():
    import frappe

    frappe.db.delete("DocPerm", {"parent": ("in", RECOVERY_DOCTYPES)})
    for doctype in RECOVERY_DOCTYPES:
        frappe.clear_cache(doctype=doctype)


def deny_generic_access(doc, user=None, permission_type=None, **kwargs):
    import frappe

    if (user or frappe.session.user) == "Administrator":
        return True
    # Returning False allows Frappe's later DocShare fallback to grant access.
    # Stop the generic path before that fallback; services don't call this hook.
    frappe.throw("Use the authorized Recovery APIs to access native records.", frappe.PermissionError)


def deny_generic_query(user=None, **kwargs):
    import frappe

    if (user or frappe.session.user) == "Administrator":
        return ""
    # A false SQL condition can be OR-ed with DocShare by the query builder.
    frappe.throw("Use the authorized Recovery APIs to access native records.", frappe.PermissionError)
