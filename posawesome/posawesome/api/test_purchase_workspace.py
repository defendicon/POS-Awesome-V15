import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class TestPurchaseWorkspace(unittest.TestCase):
    def setUp(self):
        self.frappe = Mock()
        self.frappe._ = str
        self.frappe.PermissionError = PermissionError
        self.frappe.throw.side_effect = PermissionError
        self.frappe.whitelist.return_value = lambda fn: fn
        self.frappe.has_permission.side_effect = lambda doctype, action, **_: doctype == "Purchase Order" and action == "read"
        spec = importlib.util.spec_from_file_location(
            "_purchase_workspace", Path(__file__).with_name("purchase_workspace.py"),
        )
        self.module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "posawesome.posawesome.api.pos_access": SimpleNamespace(get_authenticated_pos_user=lambda: "buyer"),
            "posawesome.posawesome.api.purchase_orders": SimpleNamespace(
                PURCHASE_FOLLOWUP_BLOCKED_STATUSES={"Cancelled", "Closed", "On Hold"},
            ),
        }):
            spec.loader.exec_module(self.module)

    def test_pending_receipts_use_company_supplier_and_non_held_order_scope(self):
        self.frappe.get_list.return_value = [{"name": "PO-1"}]
        result = self.module.list_purchase_documents("Company A", "Purchase Order", "pending-receipt", "SUPPLIER")
        self.frappe.get_doc.assert_any_call("Company", "Company A")
        self.frappe.get_doc.assert_any_call("Supplier", "SUPPLIER")
        self.assertEqual(self.frappe.get_list.call_args.kwargs["filters"], {
            "company": "Company A", "supplier": "SUPPLIER", "docstatus": 1,
            "status": ("not in", ["Cancelled", "Closed", "On Hold"]), "per_received": ("<", 99.999),
        })
        self.assertFalse(result["can_create"])

    def test_denied_document_never_queries_supplier_or_records(self):
        with self.assertRaises(PermissionError):
            self.module.list_purchase_documents("Company A", "Purchase Invoice", supplier="SUPPLIER")
        self.frappe.get_doc.assert_not_called()
        self.frappe.get_list.assert_not_called()
