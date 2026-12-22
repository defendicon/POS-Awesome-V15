"""Exercise native register boundaries without a running ERPNext site."""
import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace as Row
from unittest.mock import Mock, patch

API = "posawesome.posawesome.api."
CLOSING = "posawesome.posawesome.doctype.pos_closing_shift.closing_processing.creation"


def load(name):
    spec = importlib.util.spec_from_file_location(API + name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class DeviceShiftTests(unittest.TestCase):
    def setUp(self):
        db = Mock()
        db.exists.return_value = False
        self.frappe = Row(db=db, whitelist=lambda **kw: lambda f: f, flags=Row(), session=Row(user="U"),
                          throw=Mock(side_effect=PermissionError), PermissionError=PermissionError)
        self.profile = Row(company="Co", payments=[Row(mode_of_payment="Cash")])
        modules = {
            "frappe": self.frappe,
            API+"pos_access": Row(get_authenticated_pos_user=lambda: "U",
                                  get_authorized_pos_profile=lambda *a, **k: self.profile),
        }
        context = patch.dict(sys.modules, modules)
        context.start()
        self.addCleanup(context.stop)
        self.cutover = load("terminal_cutover")
        sys.modules[API+"terminal_cutover"] = self.cutover
        self.api = load("device_shifts")
        self.marker = "a"*36
        self.shift = Row(name="A", user="U", status="Open", docstatus=1, pos_closing_shift=None,
                         pos_profile="Profile", company="Co", posa_register_session=self.marker,
                         as_dict=lambda: {"name":"A"})

    def test_web_and_terminal_queries_are_isolated(self):
        self.frappe._ = lambda message: message
        self.frappe.db.get_all.return_value = []
        modules = {
            "frappe.utils": Row(cint=int, nowdate=Mock()),
            "posawesome.posawesome.settings.runtime": Row(LAYOUT_FLAGS=[], checkout_profile=Mock()),
            API+"utilities": Row(get_version=Mock()),
        }
        with patch.dict(sys.modules, modules):
            shifts = load("shifts")
        shifts._open_vouchers("U")
        query = self.frappe.db.get_all.call_args.kwargs["filters"]
        self.assertEqual(query["posa_register_session"], ["is", "not set"])
        shifts._open_vouchers("U", "A")
        query = self.frappe.db.get_all.call_args.kwargs["filters"]
        self.assertEqual((query["name"], query["user"], query["status"]), ("A", "U", "Open"))
        self.assertNotIn("posa_register_session", query)

    def test_open_retry_checks_device_and_never_creates_a_second_shift(self):
        create = Mock(return_value={"pos_opening_shift": self.shift})
        sys.modules[API+"shifts"] = Row(_create_opening=create, update_opening_shift_data=Mock())
        self.api._register = Mock(return_value=None)
        self.api._change_register = Mock()
        self.frappe.get_doc = Mock(return_value=self.shift)
        args = [self.marker, "t"*36, "d"*36, "Profile"]
        for balances in ({"Other": 1}, {"Cash": -1}, {"Cash": float("nan")}):
            with self.assertRaises(PermissionError):
                self.api.open_shift(*args, balances)
        self.api.open_shift(*args, {"Cash": 20})
        self.api._register.return_value = Row(state="Active", terminal_user="U", device_id=args[2],
            pos_profile="Profile", terminal=self.api._device_id(args[1]), opening="A")
        self.assertEqual(self.api.open_shift(*args, {"Cash":20})["register"], self.marker)
        create.assert_called_once_with("Profile", "Co", [{"mode_of_payment":"Cash","amount":20}], self.marker)
        with self.assertRaises(PermissionError):
            self.api.open_shift(self.marker, "x"*36, *args[2:], {"Cash":20})

    def test_closing_uses_only_this_opening_and_requires_fresh_counts(self):
        closing = Mock(payment_reconciliation=[Row(mode_of_payment="Cash", currency="PKR",
            expected_amount_in_currency=61)], pos_transactions=[{"sales_invoice":"A-INV"}])
        build = Mock(return_value={"closing_shift":closing})
        sys.modules[CLOSING] = Row(build_closing_shift=build, normalize_pos_payment_references=Mock())
        report = {"rows":[{"mode":"Cash","currency":"PKR","expected":61}], "counts":[60], "invoices":1}
        self.cutover._read = Mock(return_value=None)
        self.cutover._active = lambda opening, lock: {"A":self.marker,"B":"b"*36}.get(opening)
        self.frappe.db.exists.return_value = True
        self.cutover.require_web_opening({"pos_opening_shift":"Web"})
        self.frappe.get_all = Mock(return_value=["W-INV"])
        with self.assertRaises(PermissionError):
            self.cutover.require_web_opening({"pos_opening_shift":"Web",
                "pos_transactions":[{"sales_invoice":"A-INV"}]})
        with self.assertRaises(PermissionError):
            self.cutover.require_web_opening({"pos_opening_shift":"A"})
        self.frappe.db.exists.side_effect = lambda kind, *_: kind == "DocType"

        def submit():
            self.cutover.require_web_opening({"pos_opening_shift":"A"})
            with self.assertRaises(PermissionError):
                self.cutover.require_web_opening({"pos_opening_shift":"B"})

        closing.submit.side_effect = submit
        for bad in ({"counts":[]}, {"rows":[]}, {"invoices":2}, {"counts":[-1]}):
            with self.assertRaises(PermissionError):
                self.api.close_device_shift(self.shift, self.marker, {**report, **bad})
        closing.save.assert_not_called()
        self.api.close_device_shift(self.shift, self.marker, report)
        closing.submit.assert_called_once()
        self.assertIsNone(self.frappe.flags.closing_register)
        self.assertEqual(closing.payment_reconciliation[0].closing_amount_in_currency, 60)
        build.assert_called_with({"name":"A"}, submit_printed=False)
