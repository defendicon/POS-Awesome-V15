import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch


class TestShiftHistory(TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location(
            f"{__package__}.shift_history", Path(__file__).with_name("shift_history.py")
        )
        self.module = importlib.util.module_from_spec(spec)
        self.frappe = SimpleNamespace(
            whitelist=lambda: lambda function: function,
            session=SimpleNamespace(user="cashier"),
            get_list=Mock(),
            has_permission=Mock(return_value=True),
            get_cached_value=Mock(return_value="USD"),
        )
        self.authorize = Mock(return_value=SimpleNamespace(name="Register", company="Company A"))
        self.manager = Mock(return_value=False)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(cint=int),
            "posawesome.posawesome.api.pos_access": SimpleNamespace(
                get_authorized_pos_profile=self.authorize, user_is_pos_profile_manager=self.manager
            ),
        }):
            spec.loader.exec_module(self.module)

    def test_history_scopes_both_queries_and_hides_unreadable_closing_rows(self):
        openings = [{"name": f"OPEN-{index}"} for index in range(26)]
        closing = {"name": "CLOSE-1", "pos_opening_shift": "OPEN-1", "grand_total": 40}
        self.frappe.get_list.side_effect = [openings, [closing]]

        result = self.module.get_shift_history("Register", 25)

        self.authorize.assert_called_once_with("Register")
        self.assertTrue(result["has_more"])
        self.assertEqual(len(result["rows"]), 25)
        self.assertIsNone(result["rows"][0]["closing"])
        self.assertEqual(result["rows"][1]["closing"], closing)
        self.frappe.get_cached_value.assert_called_once_with("Company", "Company A", "default_currency")
        opening_query, closing_query = self.frappe.get_list.call_args_list
        for query in (opening_query, closing_query):
            filters = query.kwargs["filters"]
            self.assertEqual(filters["user"], "cashier")
            self.assertEqual(filters["company"], "Company A")
            self.assertEqual(filters["pos_profile"], "Register")
            self.assertEqual(filters["docstatus"], 1)
        self.assertEqual(opening_query.kwargs["limit_start"], 25)
        self.assertNotIn("OPEN-25", closing_query.kwargs["filters"]["pos_opening_shift"][1])

    def test_opening_permission_is_required_before_querying(self):
        self.frappe.has_permission.return_value = False
        self.assertFalse(self.module.get_shift_history("Register")["available"])
        self.frappe.get_list.assert_not_called()
