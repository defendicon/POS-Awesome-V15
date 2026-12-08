"""Permission-aware history for the Cash & Shift workspace."""

import frappe
from frappe.utils import cint

from ..pos_access import get_authorized_pos_profile, user_is_pos_profile_manager


@frappe.whitelist()
def get_shift_history(pos_profile=None, offset=0):
    profile = get_authorized_pos_profile(pos_profile)
    user = frappe.session.user
    if not frappe.has_permission("POS Opening Shift", "read"):
        return {"available": False, "rows": [], "has_more": False}

    scope = {"company": profile.company, "pos_profile": profile.name, "docstatus": 1}
    if not user_is_pos_profile_manager(user):
        scope["user"] = user

    page_size = 25
    openings = frappe.get_list(
        "POS Opening Shift",
        filters=scope,
        fields=["name", "user", "status", "period_start_date", "period_end_date"],
        order_by="period_start_date desc, name desc",
        limit_start=max(0, cint(offset)),
        limit_page_length=page_size + 1,
    )
    rows = openings[:page_size]
    if rows and frappe.has_permission("POS Closing Shift", "read"):
        closings = frappe.get_list(
            "POS Closing Shift",
            filters={**scope, "pos_opening_shift": ["in", [row["name"] for row in rows]]},
            fields=["name", "pos_opening_shift", "grand_total", "period_end_date"],
            order_by="period_end_date desc, name desc",
            limit_page_length=0,
        )
        closing_by_opening = {}
        for closing in closings:
            closing_by_opening.setdefault(closing["pos_opening_shift"], closing)

        for row in rows:
            row["closing"] = closing_by_opening.get(row["name"])

    return {
        "available": True,
        "rows": rows,
        "has_more": len(openings) > page_size,
        "currency": frappe.get_cached_value("Company", profile.company, "default_currency"),
    }
