import importlib.util
import sys
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch


class TestBarcodePrintLog(TestCase):
    def setUp(self):
        name = f"{__package__}.barcode_print_log"
        spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name("barcode_print_log.py"))
        self.module = importlib.util.module_from_spec(spec)
        self.frappe = SimpleNamespace(
            _=str,
            whitelist=lambda **kwargs: lambda function: function,
            session=SimpleNamespace(user="operator"),
            db=Mock(),
            get_doc=Mock(),
        )
        self.authorize = Mock(return_value=SimpleNamespace(name="Profile A", company="Company A"))
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(cint=int, now_datetime=lambda: datetime(2026, 1, 1)),
            f"{__package__}.pos_access": SimpleNamespace(get_authorized_pos_profile=self.authorize),
        }):
            spec.loader.exec_module(self.module)

    def test_print_batch_uses_server_identity_and_persists_document_name(self):
        doc = Mock()
        self.frappe.get_doc.return_value = doc
        doc.set_new_name.side_effect = lambda: setattr(doc, "name", "LABEL-1")
        doc.get.side_effect = lambda field: self.frappe.get_doc.call_args.args[0].get(
            field, doc.name if field == "name" else None
        )

        result = self.module.batch_create_print_logs([
            {"pos_profile": "Profile A", "company": "Company A", "user": "another-user", "barcode": "123"}
        ])

        self.assertEqual(result, ["LABEL-1"])
        self.authorize.assert_called_once_with("Profile A", company="Company A")
        fields = self.frappe.db.bulk_insert.call_args.kwargs
        first_row = dict(zip(fields["fields"], fields["values"][0]))
        self.assertEqual(first_row["user"], "operator")
        self.assertEqual(first_row["name"], "LABEL-1")
        self.assertEqual(first_row["verification_status"], "Unverified")

    def test_scan_compares_the_saved_barcode_and_checks_scope(self):
        doc = Mock(name="log", pos_profile="Profile A", company="Company A", user="operator", barcode="123")
        self.frappe.get_doc.return_value = doc

        result = self.module.verify_barcode("LABEL-1", "456", status="Verified")

        self.assertEqual(result["verification_status"], "Mismatch")
        self.authorize.assert_called_once_with("Profile A", company="Company A")
        doc.save.assert_called_once_with(ignore_permissions=True)

    def test_history_pages_and_aggregates_share_operator_and_profile_scope(self):
        self.frappe.db.sql.side_effect = [[], [{"cnt": 0}], [{"total": 0}]]

        self.module.get_print_logs({"user": "another-user"}, pos_profile="Profile A")

        for query, params in (call.args for call in self.frappe.db.sql.call_args_list):
            self.assertIn("pos_profile = %(pos_profile)s", query)
            self.assertIn("company = %(company)s", query)
            self.assertIn("`user` = %(actor)s", query)
            self.assertEqual(params["actor"], "operator")
