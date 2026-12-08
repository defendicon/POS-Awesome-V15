import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class TestWorkspaceContext(unittest.TestCase):
    def setUp(self):
        self.frappe = Mock()
        self.frappe.whitelist.return_value = lambda fn: fn
        self.frappe.PermissionError = PermissionError
        self.frappe.throw.side_effect = PermissionError
        self.frappe.get_cached_doc.return_value.is_permitted.return_value = True
        self.frappe.get_list.return_value = ["Allowed Company"]
        self.frappe.defaults.get_user_default.return_value = "Restricted Company"
        self.frappe.has_permission.side_effect = (
            lambda doctype, action, user: (doctype, action, user) == ("Purchase Order", "read", "buyer")
        )
        self.get_user = Mock(return_value="buyer")
        spec = importlib.util.spec_from_file_location(
            "_workspace_under_test", Path(__file__).with_name("workspace.py")
        )
        module = importlib.util.module_from_spec(spec)
        with patch.dict(
            sys.modules,
            {
                "frappe": self.frappe,
                "posawesome.posawesome.api.inventory_workspace": SimpleNamespace(
                    can_browse_inventory=lambda user: self.frappe.has_permission("Bin", "read", user=user),
                ),
                "posawesome.posawesome.api.purchase_workspace": SimpleNamespace(available_purchase_types=lambda user: []),
                "posawesome.posawesome.api.parties_workspace": SimpleNamespace(available_party_types=lambda user: []),
                "posawesome.posawesome.api.pos_access": SimpleNamespace(
                    get_authenticated_pos_user=self.get_user
                ),
            },
        ):
            spec.loader.exec_module(module)
        self.get_context = module.get_workspace_context
        self.list_drafts = module.list_workspace_drafts

    def test_context_uses_company_match_permissions_and_session_doctype_roles(self):
        self.assertEqual(
            self.get_context(),
            {
                "companies": ["Allowed Company"],
                "default_company": None,
                "destinations": [{"label": "Purchase Order", "path": "/app/purchase-order"}],
                "inventory_available": False,
                "party_types": [],
                "purchase_types": [],
                "quick_create": [],
            },
        )
        self.frappe.get_list.assert_called_once_with(
            "Company", pluck="name", order_by="name asc", limit_page_length=0
        )
        self.frappe.defaults.get_user_default.assert_called_once_with("Company", user="buyer")

    def test_operational_page_access_does_not_require_billing_page_access(self):
        self.frappe.get_cached_doc.side_effect = lambda doctype, name: SimpleNamespace(
            is_permitted=lambda: name == "posa-workspace"
        )
        self.assertEqual(self.get_context()["companies"], ["Allowed Company"])
        self.assertEqual(self.frappe.get_cached_doc.call_count, 2)

    def test_page_denial_precedes_company_query(self):
        self.frappe.get_cached_doc.return_value.is_permitted.return_value = False
        with self.assertRaises(PermissionError):
            self.get_context()
        self.frappe.get_list.assert_not_called()

    def test_no_company_scope_returns_no_destinations(self):
        self.frappe.get_list.return_value = []
        self.assertEqual(self.get_context()["destinations"], [])
        self.frappe.has_permission.assert_not_called()


    def test_saved_drafts_are_owned_company_scoped_and_readable(self):
        self.frappe.get_list.return_value = [SimpleNamespace(name="PO-1", modified="2026-12-08")]
        drafts = self.list_drafts("Allowed Company")
        self.frappe.get_doc.assert_called_once_with("Company", "Allowed Company")
        self.frappe.get_doc.return_value.check_permission.assert_called_once_with("read")
        self.frappe.get_list.assert_called_once_with(
            "Purchase Order", filters={"company": "Allowed Company", "docstatus": 0, "owner": "buyer"},
            fields=["name", "modified"], order_by="modified desc, name asc", page_length=5,
        )
        self.assertEqual(drafts, [{"doctype": "Purchase Order", "route": "purchase-order", "name": "PO-1",
                                  "modified": "2026-12-08"}])
