import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class TestWorkspaceDashboard(unittest.TestCase):
    def setUp(self):
        self.frappe = Mock()
        self.frappe._.side_effect = lambda message: message
        self.frappe.__version__ = "16.0.0"
        self.frappe.whitelist.return_value = lambda function: function
        self.frappe.has_permission.return_value = True
        self.frappe.db.get_value.return_value = "PKR"
        self.frappe.get_list.return_value = [{"count": 2, "amount": 125}]
        module_name = "posawesome.posawesome.api._dashboard_under_test"
        spec = importlib.util.spec_from_file_location(module_name, Path(__file__).with_name("dashboard.py"))
        self.dashboard = importlib.util.module_from_spec(spec)
        prefix = "posawesome.posawesome.api"
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(
                cint=lambda value: int(value or 0), cstr=str, flt=lambda value: float(value or 0),
                nowdate=lambda: "2026-12-08", add_months=Mock(), getdate=Mock(), now_datetime=Mock(),
            ),
            f"{prefix}.pos_access": SimpleNamespace(
                get_authorized_pos_profile=Mock(), user_can_manage_pos=Mock(),
                user_is_pos_privileged_manager=Mock(),
            ),
            f"{prefix}.terminal_state": SimpleNamespace(get_active_terminal_cashier=Mock()),
            f"{prefix}.utils": SimpleNamespace(get_default_warehouse=Mock()),
        }):
            spec.loader.exec_module(self.dashboard)
        self.profile = {"name": "POS A", "company": "Company A"}
        self.authorize = Mock(return_value=(self.profile, "test-supervisor"))
        self.dashboard._get_authorized_dashboard_profile = self.authorize
        self.dashboard._is_dashboard_enabled = Mock(return_value=True)
        self.dashboard._iter_invoice_sources = Mock(return_value=[("Sales Invoice", "Sales Invoice Item")])
        self.dashboard._collect_daily_sales_summary = Mock(return_value={"net_sales": 190})

    def test_supervisor_without_company_scope_gets_profile_only_drilldowns(self):
        self.dashboard._user_can_view_all_profiles = Mock(return_value=False)
        result = self.dashboard.get_workspace_dashboard("Requested POS")
        self.authorize.assert_called_once_with("Requested POS")
        self.assertEqual(result["company_metrics"], [])
        self.assertEqual(result["sales_links"][0]["filters"], {
            "company": "Company A", "pos_profile": "POS A", "docstatus": 1, "posting_date": "2026-12-08",
        })
        sales, drafts = self.frappe.get_list.call_args_list
        self.assertEqual(sales.kwargs["filters"], result["sales_links"][0]["filters"])
        self.assertEqual(sales.kwargs["fields"][-1], {"SUM": "base_grand_total", "as": "amount"})
        self.assertEqual(drafts.kwargs["filters"]["docstatus"], 0)
        self.assertEqual(result["sales"], {"net_sales": 125})
        self.dashboard._collect_daily_sales_summary.assert_not_called()

    def test_unreadable_invoice_sources_do_not_contribute_to_sales(self):
        self.dashboard._user_can_view_all_profiles = Mock(return_value=False)
        self.frappe.has_permission.return_value = False
        result = self.dashboard.get_workspace_dashboard()
        self.assertIsNone(result["sales"])
        self.assertEqual(result["sales_links"], [])
        self.frappe.get_list.assert_not_called()

    def test_company_metrics_keep_read_permissions_and_share_exact_filters(self):
        self.dashboard._user_can_view_all_profiles = Mock(return_value=True)
        self.frappe.has_permission.side_effect = lambda doctype, _: doctype != "Purchase Invoice"
        result = self.dashboard.get_workspace_dashboard()
        self.assertTrue(all(row["doctype"] != "Purchase Invoice" for row in result["company_metrics"]))
        receipts = next(row for row in result["company_metrics"] if row["filters"].get("payment_type") == "Receive")
        query = next(call for call in self.frappe.get_list.call_args_list if call.kwargs["filters"] == receipts["filters"])
        self.assertEqual(receipts["amount"], 125)
        self.assertEqual(query.kwargs["fields"][-1], {"SUM": "base_received_amount", "as": "amount"})
        self.assertEqual(receipts["filters"]["company"], "Company A")

    def test_permission_denial_stops_before_metrics(self):
        self.authorize.side_effect = PermissionError
        with self.assertRaises(PermissionError):
            self.dashboard.get_workspace_dashboard("Denied POS")
        self.frappe.get_list.assert_not_called()
        self.dashboard._collect_daily_sales_summary.assert_not_called()

    def test_disabled_profile_stops_before_metrics(self):
        self.dashboard._is_dashboard_enabled.return_value = False
        self.assertEqual(self.dashboard.get_workspace_dashboard(), {"enabled": False})
        self.frappe.get_list.assert_not_called()
        self.dashboard._collect_daily_sales_summary.assert_not_called()

    def test_low_stock_requires_readable_warehouse_inside_company(self):
        self.profile["warehouse"] = "Warehouse A"
        self.dashboard._user_can_view_all_profiles = Mock(return_value=False)
        self.frappe.get_list.side_effect = lambda doctype, **kwargs: (
            [] if doctype == "Warehouse" else [{"count": 2}]
        )
        self.assertIsNone(self.dashboard.get_workspace_dashboard()["low_stock"])
        self.frappe.get_list.assert_any_call(
            "Warehouse", filters={"name": ["in", ["Warehouse A"]], "company": "Company A"},
            pluck="name", limit_page_length=0,
        )
        self.frappe.db.sql.assert_not_called()

    def test_low_stock_applies_item_and_bin_permissions_before_limit(self):
        match = Mock(side_effect=lambda dt: f" and (`tab{dt}`.owner = 'operator')")
        self.frappe.get_list.return_value = ["Warehouse A"]
        with patch.dict(sys.modules, {"frappe.desk.reportview": SimpleNamespace(get_match_cond=match)}):
            self.dashboard._collect_low_stock_items("Company A", ["Warehouse A", "Denied"], 10, 5)

        self.assertEqual([call.args for call in match.call_args_list], [("Item",), ("Bin",)])
        sql, params = self.frappe.db.sql.call_args.args
        for doctype in ("Item", "Bin"):
            self.assertLess(sql.index(f"`tab{doctype}`.owner"), sql.index("limit %s"))
        self.assertEqual(params, ("Warehouse A", 10, 5))

    def test_aging_reports_require_company_scope_and_native_report_permissions(self):
        get_reports = self.dashboard._get_company_aging_reports
        self.assertEqual(get_reports("Company A", "2026-12-08", "current", True), [])
        self.assertEqual(get_reports("Company A", "2026-12-08", "all", False), [])
        self.frappe.db.exists.assert_not_called()

        self.frappe.db.exists.return_value = True
        self.frappe.get_cached_doc.side_effect = [
            SimpleNamespace(disabled=0, is_permitted=lambda: True, ref_doctype="Sales Invoice"),
            SimpleNamespace(disabled=0, is_permitted=lambda: True, ref_doctype="Purchase Invoice"),
        ]
        self.frappe.has_permission.side_effect = lambda doctype, kind: (doctype, kind) == ("Sales Invoice", "report")
        self.assertEqual(get_reports("Company A", "2026-12-08", "all", True), [
            {"name": "Accounts Receivable", "filters": {"company": "Company A", "report_date": "2026-12-08"}}
        ])

    def test_company_payment_period_links_use_the_aggregate_filters_and_base_amounts(self):
        date_filter = ["between", ["2026-12-01", "2026-12-08"]]
        metrics = self.dashboard._company_payment_metrics("Company A", date_filter, ("Receipts", "Payments"))
        self.assertEqual(len(metrics), 2)
        for metric, query, direction, amount_field in zip(
            metrics, self.frappe.get_list.call_args_list,
            ("Receive", "Pay"), ("base_received_amount", "base_paid_amount"),
        ):
            self.assertEqual(query.kwargs["filters"], metric["filters"])
            self.assertEqual(metric["filters"], {
                "company": "Company A", "docstatus": 1, "posting_date": date_filter, "payment_type": direction,
            })
            self.assertEqual(query.kwargs["fields"][-1], {"SUM": amount_field, "as": "amount"})

        self.frappe.has_permission.return_value = False
        self.frappe.get_list.reset_mock()
        self.assertEqual(self.dashboard._company_payment_metrics("Company A", date_filter, ("R", "P")), [])
        self.frappe.get_list.assert_not_called()

    def test_cash_shift_report_keeps_profile_and_native_document_scope(self):
        self.frappe.has_permission.side_effect = lambda doctype, _: doctype != "POS Closing Shift"
        metrics = self.dashboard._cash_shift_report_metrics(
            "Company A", ["POS A", "POS B"], "2026-12-01", "2026-12-08"
        )

        self.assertEqual([row["label"] for row in metrics], ["Cash expenses", "Cash deposits", "Opening shifts"])
        for row, query in zip(metrics, self.frappe.get_list.call_args_list):
            self.assertEqual(query.kwargs["filters"], row["filters"])
            self.assertEqual(row["filters"]["company"], "Company A")
            self.assertEqual(row["filters"]["pos_profile"], ["in", ["POS A", "POS B"]])
            self.assertEqual(row["filters"]["posting_date"], ["between", ["2026-12-01", "2026-12-08"]])
            self.assertEqual(row["filters"]["docstatus"], 1)
        self.assertEqual(metrics[0]["filters"]["movement_type"], "Expense")
        self.assertEqual(metrics[1]["filters"]["movement_type"], "Deposit")
        self.assertNotIn("amount", metrics[2])

    def test_supplier_analytics_require_company_scope_and_filter_all_invoice_queries(self):
        collect = self.dashboard._collect_supplier_overview_report
        self.assertFalse(collect("Company A", "2026-12-01", "2026-12-08", 10, company_scope_allowed=False)["available"])
        self.frappe.has_permission.return_value = False
        self.assertFalse(collect("Company A", "2026-12-01", "2026-12-08", 10, company_scope_allowed=True)["available"])
        self.frappe.db.sql.assert_not_called()

        self.frappe.has_permission.return_value = True
        self.frappe.db.sql.return_value = []
        condition = " and (`tabPurchase Invoice`.owner = 'operator')"
        with patch.dict(sys.modules, {"frappe.desk.reportview": SimpleNamespace(get_match_cond=lambda _: condition)}):
            collect("Company A", "2026-12-01", "2026-12-08", 10, company_scope_allowed=True)
        self.assertEqual(self.frappe.db.sql.call_count, 3)
        for query in self.frappe.db.sql.call_args_list:
            self.assertIn(condition, query.args[0])

    def test_report_invoice_filter_preserves_native_conditions_and_consolidation(self):
        self.frappe.has_permission.return_value = False
        self.assertEqual(self.dashboard._authorized_invoice_filter("POS Invoice", "inv"), " and 1 = 0")
        self.frappe.has_permission.return_value = True
        match = " and (`tabPOS Invoice`.owner = 'operator')"
        with patch.dict(sys.modules, {"frappe.desk.reportview": SimpleNamespace(get_match_cond=lambda _: match)}):
            sql = self.dashboard._authorized_invoice_filter("POS Invoice", "inv")
        self.assertIn("ifnull(inv.consolidated_invoice, '') = ''", sql)
        self.assertIn(f"inv.name in (select name from `tabPOS Invoice` where 1 = 1{match})", sql)

    def test_stock_movement_aggregates_only_readable_warehouse_items_and_ledger(self):
        collect = self.dashboard._collect_stock_movement_report
        self.frappe.has_permission.side_effect = lambda doctype, _: doctype != "Stock Ledger Entry"
        self.assertEqual(collect("Company A", ["Allowed"], "2026-12-01", "2026-12-08")["recent_movements"], [])
        self.frappe.db.sql.assert_not_called()

        self.frappe.has_permission.side_effect = None
        self.frappe.get_list.return_value = ["Allowed"]
        self.frappe.db.sql.return_value = []
        with patch.dict(sys.modules, {
            "frappe.desk.reportview": SimpleNamespace(get_match_cond=lambda dt: f" and `tab{dt}`.owner = 'operator'")
        }):
            collect("Company A", ["Allowed", "Restricted"], "2026-12-01", "2026-12-08")
        sql, params = self.frappe.db.sql.call_args.args
        self.assertIn("`tabStock Ledger Entry`.owner = 'operator'", sql)
        self.assertIn("`tabItem`.owner = 'operator'", sql)
        self.assertEqual(params, ("Company A", "2026-12-01", "2026-12-08", "Allowed"))

    def test_stock_balance_and_reorder_apply_native_conditions_to_bin_totals(self):
        collectors = (
            self.dashboard._collect_inventory_status_report,
            self.dashboard._collect_reorder_purchase_suggestions,
        )
        args = (["POS A"], "Company A", ["Allowed", "Restricted"], 10, "2026-12-01", "2026-12-08")
        self.frappe.get_list.return_value = ["Allowed"]
        self.frappe.db.sql.return_value = []
        with patch.dict(sys.modules, {
            "frappe.desk.reportview": SimpleNamespace(
                get_match_cond=lambda dt: f" and `tab{dt}`.owner = 'operator'"
            ),
        }):
            for collect in collectors:
                collect(*args)
                sql, params = self.frappe.db.sql.call_args.args
                self.assertIn("`tabItem`.owner = 'operator'", sql)
                self.assertIn("`tabBin`.owner = 'operator'", sql)
                self.assertEqual(params, ("Allowed",))

    def test_sales_summary_filters_opening_and_closing_snapshot_records(self):
        self.dashboard._get_cash_modes = Mock(return_value=set())
        self.dashboard._iter_invoice_sources.return_value = []
        self.frappe.db.sql.return_value = []
        self.frappe.has_permission.side_effect = lambda doctype, _: doctype != "POS Closing Shift"
        condition = " and (`tabPOS Opening Shift`.owner = 'operator')"
        with patch.dict(sys.modules, {"frappe.desk.reportview": SimpleNamespace(get_match_cond=lambda _: condition)}):
            summary = self.dashboard._collect_sales_summary(["POS A"], "Company A", "2026-12-08", "2026-12-08")
        opening, closing = self.frappe.db.sql.call_args_list
        self.assertIn(condition, opening.args[0])
        self.assertIn("and 1 = 0", closing.args[0])
        self.assertFalse(summary["has_closing_snapshot"])

    def test_reorder_supplier_lookup_uses_native_permissions(self):
        self.frappe.has_permission.return_value = False
        self.assertEqual(self.dashboard._readable_report_suppliers({"Visible", "Restricted"}), set())
        self.frappe.get_list.assert_not_called()

        self.frappe.has_permission.return_value = True
        self.frappe.get_list.return_value = ["Visible"]
        self.assertEqual(self.dashboard._readable_report_suppliers({"Visible", "Restricted"}), {"Visible"})
        self.frappe.get_list.assert_called_once_with(
            "Supplier", filters={"name": ["in", ["Restricted", "Visible"]]},
            pluck="name", limit_page_length=0,
        )

    def test_report_profile_candidates_use_native_list_permissions(self):
        self.frappe.get_list.return_value = [{"name": "Visible", "company": "Company A"}]
        result = self.dashboard._get_company_profiles("Company A")
        self.assertEqual([profile["name"] for profile in result], ["Visible"])
        query = self.frappe.get_list.call_args
        self.assertEqual(query.args, ("POS Profile",))
        self.assertEqual(query.kwargs["filters"], {"company": "Company A", "disabled": 0})
        self.assertEqual(query.kwargs["limit_page_length"], 0)
