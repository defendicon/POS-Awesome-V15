# Copyright (c) 2026, Sungas — POS Awesome customization
# For license information, see license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt, now


def plant_manager_of(territory):
    """posa-0060: the Plant Manager of the plant the territory is named after (None for a region or a plant with none)."""
    wh = frappe.db.get_value("Warehouse", {"warehouse_name": territory, "is_group": 0}, "name")
    return wh and frappe.db.get_value("Warehouse", wh, "outlet_plant_manager")


class LPGPriceChangeRequest(Document):
    def after_insert(self):
        # posa-0060b: no Plant Manager for this territory -> straight to Head of Sales (the workflow itself
        # only allows a Plant Manager to move it, so the step is skipped here and recorded on the request).
        if self.workflow_state == "Pending Plant Manager" and not plant_manager_of(self.territory):
            self.db_set("workflow_state", "Pending Head of Sales")
            self.add_comment("Info", "No Plant Manager for this territory: sent straight to the Head of Sales.")
            if "sungas" in frappe.get_installed_apps():
                frappe.enqueue("sungas.utils.bell.ring_workflow", queue="short", doctype=self.doctype, name=self.name,
                               state="Pending Head of Sales", actor=frappe.session.user, enqueue_after_commit=True)

    def validate(self):
        self._one_order()
        self._stamp_requester()
        self._stamp_current_rate()
        self._validate_qty_window()
        self._track_approval_stamps()
        from posawesome.posawesome.api.lpg_pricing_guards import assert_not_below_cost
        assert_not_below_cost(self.item_code, self.proposed_rate)

    def on_submit(self):
        # Submit only allowed when fully approved (state machine enforces this).
        # posa-0060: a one-order price never becomes a tier; the pricing guard reads it for that order only.
        if self.workflow_state == "Approved" and not self.sales_order:
            self._upsert_tier()

    def _one_order(self):
        """posa-0060: a special price for one draft Sales Order - customer, group and territory come from the order."""
        if not self.sales_order:
            self.customer = None
            return
        from posawesome.posawesome.api.lpg_pricing import _warehouse_territory

        so = frappe.get_doc("Sales Order", self.sales_order)
        before = self.get_doc_before_save()
        if so.docstatus != 0 and self.workflow_state != "Rejected" and not (before and before.workflow_state == "Approved"):
            frappe.throw(_("Sales Order {0} is no longer a draft. A special price can only be approved for a draft order.")
                         .format(so.name))
        rows = [r for r in so.items if r.item_code == self.item_code]
        if not rows:
            frappe.throw(_("{0} is not on Sales Order {1}.").format(self.item_code, so.name))
        self.customer = so.customer
        self.customer_group = frappe.db.get_value("Customer", so.customer, "customer_group")
        self.territory = _warehouse_territory(so.set_warehouse or rows[0].warehouse) or self.territory
        self.valid_from, self.valid_to = so.transaction_date, None
        self.min_qty = 0
        self.max_qty = sum(flt(r.stock_qty) for r in rows)  # kg on the order when the price was asked
        other = frappe.db.get_value("LPG Price Change Request", {
            "sales_order": so.name, "item_code": self.item_code, "name": ["!=", self.name or ""],
            "workflow_state": ["not in", ["Rejected", "Cancelled"]], "docstatus": ["<", 2]}, "name")
        if other:
            frappe.throw(_("Price request {0} already covers {1} on this order.").format(other, self.item_code))

    # ------------------------------------------------------------------
    def _stamp_requester(self):
        if self.is_new() and not self.requester:
            self.requester = frappe.session.user

    def _stamp_current_rate(self):
        if self.is_new() and not self.current_rate:
            # Pick existing tier rate if present, else 0.
            tier = frappe.db.get_value(
                "LPG Outlet Price Tier",
                {
                    "item_code": self.item_code,
                    "customer_group": self.customer_group,
                    "territory": self.territory,
                    "enabled": 1,
                },
                "rate",
                order_by="modified desc",
            )
            self.current_rate = flt(tier or 0)

    def _validate_qty_window(self):
        if self.min_qty and self.max_qty and self.max_qty > 0 and self.min_qty > self.max_qty:
            frappe.throw(_("Min Qty cannot exceed Max Qty."))

    def _track_approval_stamps(self):
        """Record who approved at each stage, when the workflow state advances."""
        before = self.get_doc_before_save()
        old_state = before.workflow_state if before else None
        new_state = self.workflow_state

        if old_state == new_state:
            return

        user = frappe.session.user
        if new_state not in ("Rejected", "Pending Plant Manager") and old_state and user == self.requester:
            frappe.throw(_("You raised this price request, so another person must approve it."))
        if old_state == "Pending Plant Manager" and new_state in ("Pending Head of Sales", "Rejected"):
            pm = plant_manager_of(self.territory)
            if pm and user != pm:
                frappe.throw(_("Only the Plant Manager of {0} ({1}) can act on this price request.").format(self.territory, pm))
        if new_state == "Pending Head of Sales" and old_state == "Pending Plant Manager":
            self.plant_manager = user
            self.plant_manager_approved_on = now()
        elif new_state == "Pending Head of Finance":
            self.head_of_sales = user
            self.head_of_sales_approved_on = now()
        elif new_state == "Approved":
            self.head_of_finance = user
            self.head_of_finance_approved_on = now()

    # ------------------------------------------------------------------
    def _upsert_tier(self):
        """Create or update the LPG Outlet Price Tier from this approved request."""
        existing = frappe.db.get_value(
            "LPG Outlet Price Tier",
            {
                "item_code": self.item_code,
                "customer_group": self.customer_group,
                "territory": self.territory,
                "min_qty": self.min_qty or 0,
            },
            "name",
        )
        if existing:
            tier = frappe.get_doc("LPG Outlet Price Tier", existing)
            tier.rate = self.proposed_rate
            tier.max_qty = self.max_qty or 0
            tier.valid_from = self.valid_from
            tier.valid_to = self.valid_to
            tier.enabled = 1
            tier.notes = (
                (tier.notes or "")
                + f"\nUpdated by PCR {self.name} on {now()} (was {self.current_rate})"
            ).strip()
            tier.save(ignore_permissions=True)
        else:
            tier = frappe.get_doc({
                "doctype": "LPG Outlet Price Tier",
                "item_code": self.item_code,
                "customer_group": self.customer_group,
                "territory": self.territory,
                "min_qty": self.min_qty or 0,
                "max_qty": self.max_qty or 0,
                "rate": self.proposed_rate,
                "currency": frappe.db.get_single_value("Global Defaults", "default_currency") or "NGN",
                "valid_from": self.valid_from,
                "valid_to": self.valid_to,
                "enabled": 1,
                "notes": f"Created by PCR {self.name} on {now()}",
            })
            tier.insert(ignore_permissions=True)

        # Stamp the link back.
        self.db_set("created_tier", tier.name)
