import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class TestWorkspaceSearch(unittest.TestCase):
    def setUp(self):
        self.frappe = Mock()
        self.frappe.whitelist.return_value = lambda fn: fn
        spec = importlib.util.spec_from_file_location(
            "_workspace_search", Path(__file__).with_name("workspace_search.py"),
        )
        self.module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "posawesome.posawesome.api.pos_access": SimpleNamespace(get_authenticated_pos_user=lambda: "buyer"),
        }):
            spec.loader.exec_module(self.module)

    def test_search_limits_queries_to_readable_doctypes_and_selected_company(self):
        self.frappe.has_permission.side_effect = lambda doctype, *_args, **_kwargs: doctype == "Purchase Order"
        self.frappe.get_list.return_value = [SimpleNamespace(name="PO-1", title="Supplier A")]
        result = self.module.search_records("Company A", " PO ")
        self.frappe.get_doc.assert_called_once_with("Company", "Company A")
        self.frappe.get_doc.return_value.check_permission.assert_called_once_with("read")
        self.frappe.get_list.assert_called_once_with(
            "Purchase Order", filters={"company": "Company A"},
            or_filters=[["Purchase Order", "name", "like", "PO%"], ["Purchase Order", "supplier_name", "like", "PO%"]],
            fields=["name", "supplier_name as title"], order_by="name asc", page_length=5,
        )
        self.assertEqual(result["records"], [
            {"name": "PO-1", "title": "Supplier A", "doctype": "Purchase Order", "route": "purchase-order"},
        ])
        self.assertGreaterEqual(result["elapsed_ms"], 0)

    def test_one_character_query_does_not_issue_record_queries(self):
        self.assertEqual(self.module.search_records("Company A", "P")["records"], [])
        self.frappe.get_list.assert_not_called()
