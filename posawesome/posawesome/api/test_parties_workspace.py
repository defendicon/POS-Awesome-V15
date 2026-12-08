import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class TestPartiesWorkspace(unittest.TestCase):
    def setUp(self):
        self.frappe = Mock()
        self.frappe._ = str
        self.frappe.PermissionError = PermissionError
        self.frappe.throw.side_effect = PermissionError
        self.frappe.whitelist.return_value = lambda fn: fn
        self.balances = Mock()
        spec = importlib.util.spec_from_file_location(
            "_parties_workspace", Path(__file__).with_name("parties_workspace.py"),
        )
        self.module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(today=lambda: "2026-12-08"),
            "posawesome.posawesome.api.pos_access": SimpleNamespace(get_authenticated_pos_user=lambda: "operator"),
            "posawesome.posawesome.api.inventory_workspace": SimpleNamespace(_can_view_report=lambda _: False),
            "posawesome.posawesome.api.recovery_receivables": SimpleNamespace(_balances=self.balances),
        }):
            spec.loader.exec_module(self.module)

    def test_denied_party_type_cannot_trigger_company_or_party_query(self):
        self.frappe.has_permission.side_effect = lambda doctype, *_args, **_kwargs: doctype == "Customer"
        with self.assertRaises(PermissionError):
            self.module.list_parties("Company A", "Supplier")
        self.frappe.get_doc.assert_not_called()
        self.frappe.get_list.assert_not_called()

    def test_supplier_detail_checks_document_and_hides_denied_invoice_balances(self):
        supplier = Mock(name="supplier")
        supplier.name = "SUPPLIER-A"
        supplier.get.side_effect = {"supplier_name": "Supplier A", "supplier_primary_address": "ADDRESS-A"}.get
        self.frappe.has_permission.side_effect = lambda doctype, *_args, **_kwargs: doctype == "Supplier"
        self.frappe.get_doc.side_effect = [Mock(), supplier]
        result = self.module.get_party_detail("Company A", "Supplier", "SUPPLIER-A")
        supplier.check_permission.assert_called_once_with("read")
        supplier.apply_fieldlevel_read_permissions.assert_called_once()
        self.assertIsNone(result["address"])
        self.assertIsNone(result["balances"])
        self.frappe.get_list.assert_not_called()
