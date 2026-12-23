import importlib.util
import json
import pathlib
import sys
import types
import unittest
from contextlib import contextmanager

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
_ORIGINAL_MODULES = dict(sys.modules)
sys.path.insert(
    0,
    str(REPO_ROOT / "posawesome" / "posawesome" / "api" / "test_support"),
)

from offline_sync_harness import install_offline_sync_package_stubs


def tearDownModule():
    for name in list(sys.modules):
        if name.startswith(("frappe", "posawesome")) and name not in _ORIGINAL_MODULES:
            sys.modules.pop(name, None)
    for name, module in _ORIGINAL_MODULES.items():
        if name.startswith(("frappe", "posawesome")):
            sys.modules[name] = module


def _install_stubs():
    install_offline_sync_package_stubs()

    frappe_module = types.ModuleType("frappe")
    frappe_module._ = lambda text: text
    frappe_module.throw = lambda message: (_ for _ in ()).throw(Exception(message))
    frappe_module.whitelist = lambda *args, **kwargs: (lambda fn: fn)
    sys.modules["frappe"] = frappe_module

    # The offline-sync harness installs namespace stubs with empty package paths,
    # so load the real shared identity helper explicitly.
    idempotency_name = "posawesome.posawesome.api.idempotency"
    idempotency_path = (
        REPO_ROOT / "posawesome" / "posawesome" / "api" / "idempotency.py"
    )
    idempotency_spec = importlib.util.spec_from_file_location(
        idempotency_name, idempotency_path
    )
    idempotency_module = importlib.util.module_from_spec(idempotency_spec)
    sys.modules[idempotency_name] = idempotency_module
    idempotency_spec.loader.exec_module(idempotency_module)

    creation_module = types.ModuleType("posawesome.posawesome.api.invoice_processing.creation")
    creation_module.submit_invoice = lambda invoice, data, submit_in_background=0: {
        "name": "ACC-SINV-OUTBOX-0001",
        "doctype": "Sales Invoice",
        "docstatus": 1,
        "status": 1,
        "client_request_id": json.loads(invoice).get("posa_client_request_id"),
    }
    creation_module.repair_invoice_submission = lambda **kwargs: {
        "name": "ACC-SINV-OUTBOX-0001",
        "doctype": kwargs.get("document_type"),
        "docstatus": 1,
        "ledger_state": "POST_SUBMIT_DONE",
        "repaired": True,
    }

    @contextmanager
    def trusted_shift(invoice, data, source):
        original = invoice.get("posa_pos_opening_shift")
        invoice["posa_pos_opening_shift"] = "POS-OPEN-CURRENT"
        data["posa_pos_opening_shift"] = "POS-OPEN-CURRENT"
        data["_posa_shift_reassignment_audit"] = {
            "source": source,
            "original_opening_shift": original,
            "assigned_opening_shift": "POS-OPEN-CURRENT",
        }
        yield data["_posa_shift_reassignment_audit"]

    creation_module.trusted_invoice_shift_reassignment = trusted_shift
    sys.modules["posawesome.posawesome.api.invoice_processing.creation"] = creation_module


def _load_module():
    module_name = "test_offline_sync_invoices_target"
    file_path = REPO_ROOT / "posawesome" / "posawesome" / "api" / "offline_sync" / "invoices.py"
    spec = importlib.util.spec_from_file_location(module_name, file_path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


class TestOfflineSyncInvoices(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _install_stubs()
        cls.module = _load_module()

    def test_submitted_replay_does_not_reserve_coupon_or_return_twice(self):
        from unittest.mock import patch
        identity = sys.modules["posawesome.posawesome.api.idempotency"]
        invoice = dict(posa_client_request_id="req", pos_profile="P", company="C", doctype="Sales Invoice")
        with patch.object(identity, "find_invoice_by_client_request_id", return_value=types.SimpleNamespace(docstatus=1)) as lookup:
            for key in ("terminal_return", "terminal_offer", "terminal_supervisor"):
                data = {key: True}
                self.module._recheck_terminal_sale(invoice, data)
                self.assertEqual(data, {})
                lookup.assert_called_with("req", preferred_doctype="Sales Invoice", pos_profile="P", company="C", permission_type="read")

    def test_offer_revalidation_and_supervisor_scope(self):
        from unittest.mock import Mock, patch

        profile = types.SimpleNamespace(name="P", company="Co", currency="PKR")
        creation = Mock()
        creation._resolve_authorized_invoice_profile.return_value = profile
        actor = Mock(return_value="boss")
        offer = dict(name="Save", offer="Grand Total", apply_on="Item Code", item="ABC",
                     min_qty=4, min_amt=100, discount_type="Discount Percentage", discount_percentage=10,
                     coupon_based=1)
        coupon = types.SimpleNamespace(coupon_type="Promotional", customer="C", name="CP",
                                       coupon_code="CODE", pos_offer="Save")
        modules = {
            "frappe.utils": types.SimpleNamespace(cint=lambda v: int(v or 0), flt=lambda v, *p: float(v or 0),
                                                   nowdate=lambda: "2026-01-01"),
            "posawesome.posawesome.api.invoice_processing": types.SimpleNamespace(creation=creation),
            "posawesome.posawesome.api.item_sale_controls": types.SimpleNamespace(_authorize_below_cost_override=actor),
            "posawesome.posawesome.api.offers": types.SimpleNamespace(get_offers=lambda p: [offer]),
            "posawesome.posawesome.doctype.pos_coupon.pos_coupon": types.SimpleNamespace(
                validate_coupon_code=lambda *_: {"coupon": coupon}),
        }
        invoice = dict(customer="C", currency="PKR", doctype="Sales Invoice", total=100,
                       items=[dict(item_code="ABC", qty=1, stock_qty=4, price_list_rate=25, amount=100)],
                       posting_date="2026-01-01", posa_cashier="cashier", posa_pos_opening_shift="O",
                       posa_coupons=[dict(applied=1, coupon_code="CODE", coupon="CP", pos_offer="Save", customer="C")],
                       posa_offers=[dict(offer="Grand Total", offer_name="Save")],
                       discount_amount=10, apply_discount_on="Net Total")
        db = Mock()
        db.get_single_value.return_value = 2
        db.get_value.return_value = types.SimpleNamespace(used=0, maximum_use=1)
        with patch.dict(sys.modules, modules), patch.multiple(
            self.module.frappe, create=True, db=db, throw=Mock(side_effect=PermissionError)
        ):
            with self.assertRaises(PermissionError):
                self.module.terminal_review(invoice, reason="review")
            actor.return_value = "cashier"
            self.assertEqual(self.module.terminal_review(invoice, reason="review")["supervisor"], "cashier")
            self.module._recheck_terminal_sale(invoice, {"terminal_offer": "Save"})
            self.assertTrue(db.get_value.call_args.kwargs["for_update"])
            invoice["posting_date"] = "2025-12-31"
            coupon.get = lambda key: None
            self.module._recheck_terminal_sale(invoice, {"terminal_offer": "Save"})
            offer["valid_from"] = "2026-01-01"
            with self.assertRaises(PermissionError):
                self.module._recheck_terminal_sale(invoice, {"terminal_offer": "Save"})
            invoice["posting_date"] = "2026-01-01"
            db.get_value.return_value.used = 1
            with self.assertRaises(PermissionError):
                self.module._recheck_terminal_sale(invoice, {"terminal_offer": "Save"})
            db.get_value.return_value.used = 0
            offer["discount_percentage"] = 5
            with self.assertRaises(PermissionError):
                self.module._recheck_terminal_sale(invoice, {"terminal_offer": "Save"})
            offer.update(offer="Give Product", apply_type="Item Code", apply_item_code="G", given_qty=1,
                         is_recursive=1, recurse_for=2, round_free_qty=1)
            quote = self.module.terminal_review(invoice, code="CODE")
            self.assertEqual(quote["offer"]["count"], 2)
            offer["apply_recursion_over"] = 1
            self.assertEqual(self.module.terminal_review(invoice, code="CODE")["offer"]["count"], 1)
            offer["min_qty"] = 5
            with self.assertRaises(PermissionError):
                self.module.terminal_review(invoice, code="CODE")

    def test_partial_return_preserves_original_lines_and_separate_limits(self):
        from unittest.mock import Mock, patch

        class Row(dict):
            __getattr__ = dict.get

        profile = Row(name="P", company="Co", currency="PKR", warehouse="WH", posa_allow_return=1)
        doc = Mock(docstatus=1, company="Co", currency="PKR", customer="C", pos_profile="P",
                   items=[Row(item_code="A", qty=3, rate=10, uom="Unit", warehouse="WH")], grand_total=30)
        doc.get.side_effect = {}.get
        result = dict(items=[dict(item_code="A", qty=1)], posa_refundable_amount=10,
                      is_fully_returned=False, posa_return_expired=False)
        modules = {
            "frappe.utils": types.SimpleNamespace(cint=lambda v: int(v or 0), flt=float),
            "posawesome.posawesome.api.pos_access": types.SimpleNamespace(get_authorized_pos_profile=lambda *_: profile),
            "posawesome.posawesome.api.invoice_processing": types.SimpleNamespace(creation=Mock()),
            "posawesome.posawesome.api.invoice_processing.returns": types.SimpleNamespace(
                get_invoice_for_return=lambda *_: result),
        }
        with patch.dict(sys.modules, modules), patch.multiple(
            self.module.frappe, create=True, get_doc=Mock(return_value=doc), session=Row(user="U"),
            PermissionError=PermissionError, throw=Mock(side_effect=PermissionError)
        ):
            def load(kind):
                return self.module.terminal_source("Co", "P", "O", kind, "S")

            reply = load("partial")
            doc.check_permission.assert_called_once_with("read")
            self.assertEqual(reply["items"][0]["qty"], 3)
            self.assertEqual(reply["remaining"], {"A": 1})
            self.assertEqual(reply["refundable"], 10)
            with self.assertRaises(PermissionError):
                load("return")
            result["posa_return_expired"] = True
            with self.assertRaises(PermissionError):
                load("partial")

    def test_exchange_recovery_checks_both_invoices_before_acknowledgement(self):
        from unittest.mock import Mock, patch

        sale = dict(posa_pos_opening_shift="O", posa_client_request_id="x", customer="C",
                    posa_cashier="A", _posa_offline_cashier_token="grant")
        credit = dict(sale, posa_client_request_id="x-return", return_against="OLD")
        result = dict(sale, name="NEW", docstatus=1, exchange_status="Completed",
                      return_invoice_doc=dict(credit, name="RET", docstatus=1))
        exchange = Mock()
        exchange.get_item_exchange.return_value = result
        writer = Mock()
        writer._read.return_value.state = "Native"
        creation = Mock()
        creation._resolve_authorized_invoice_profile.return_value = types.SimpleNamespace(name="P", company="Co")
        flags = types.SimpleNamespace(pos_writer="prior")
        modules = {
            "posawesome.posawesome.api.exchange": exchange,
            "posawesome.posawesome.api.terminal_cutover": writer,
            "posawesome.posawesome.api.invoice_processing": types.SimpleNamespace(creation=creation),
        }
        with patch.dict(sys.modules, modules), patch.multiple(
            self.module.frappe, create=True, flags=flags, PermissionError=PermissionError,
            throw=Mock(side_effect=PermissionError)
        ):
            def recover():
                return self.module.terminal_exchange("device", "x", credit, sale)

            self.assertEqual(recover()["replacement_invoice"], "NEW")
            self.assertEqual(writer.check_writer.call_count, 2)
            result["return_invoice_doc"]["posa_pos_opening_shift"] = "other"
            with self.assertRaises(PermissionError):
                recover()
            credit["_posa_offline_cashier_token"] = ""
            with self.assertRaises(PermissionError):
                recover()
            self.assertEqual(flags.pos_writer, "prior")
            exchange.submit_item_exchange.assert_not_called()

    def test_terminal_lookup_respects_opening_and_ledger_before_declaring_missing(self):
        from unittest.mock import patch, Mock

        creation = sys.modules["posawesome.posawesome.api.invoice_processing.creation"]
        auth = Mock(return_value={"company": "C", "name": "P"})
        opening = Mock()
        ledger = Mock(return_value=None)
        find = Mock(return_value=None)
        sessions = types.SimpleNamespace(get_csrf_token=lambda: "token")
        with patch.dict(sys.modules, {"frappe.sessions": sessions,
                                       "posawesome.posawesome.api.invoice_processing": types.SimpleNamespace(creation=creation)}), patch.multiple(
            creation, create=True, _resolve_authorized_invoice_profile=auth,
            _resolve_current_invoice_opening_shift=opening, _get_submission_ledger=ledger,
            _assert_submission_ledger_scope=Mock(), find_invoice_by_client_request_id=find
        ), patch.multiple(self.module.frappe, create=True, PermissionError=PermissionError,
                          session=types.SimpleNamespace(user="terminal")):
            def lookup():
                return self.module.terminal_invoice_status("id", "C", "P", "open")

            self.assertTrue(lookup()["missing"])
            opening.assert_called_once_with(auth.return_value, "open")
            self.assertEqual(find.call_args.kwargs["permission_type"], "read")
            ledger.return_value = {"state": "RECEIVED"}
            self.assertFalse(lookup()["missing"])
            find.return_value = {"doctype": "Sales Invoice", "name": "S1", "docstatus": 1,
                                 "posa_client_request_id": "id", "posa_pos_opening_shift": "open"}
            self.assertEqual(lookup()["invoice"]["name"], "S1")
            auth.return_value["create_pos_invoice_instead_of_sales_invoice"] = 1
            with self.assertRaises(Exception):
                lookup()
            find.return_value["doctype"] = "POS Invoice"
            self.assertEqual(self.module.terminal_invoice_status("id", "C", "P", "open", "POS Invoice")["invoice"]["doctype"], "POS Invoice")
            self.assertEqual(ledger.call_args.args[-1], "POS Invoice")
            auth.return_value["create_pos_invoice_instead_of_sales_invoice"] = 0
            find.return_value["doctype"] = "Sales Invoice"
            find.return_value["posa_pos_opening_shift"] = "different"
            with self.assertRaises(Exception):
                lookup()

    def test_native_recovery_cannot_reassign_or_omit_original_shift(self):
        for original in (None, "POS-OPEN-CLOSED"):
            with self.assertRaisesRegex(Exception, "original opening|another opening"):
                self.module.submit_invoice_outbox_entry("request", {
                    "company": "Test Company", "pos_profile": "Main POS", "posa_pos_opening_shift": original
                }, terminal="device")

    def test_submit_invoice_outbox_entry_returns_acknowledgement(self):
        response = self.module.submit_invoice_outbox_entry(
            client_request_id="outbox-fixed-001",
            invoice={
                "name": "OFFLINE-SINV-0001",
                "company": "Test Company",
                "pos_profile": "Main POS",
            },
            data={},
        )

        self.assertTrue(response["acknowledged"])
        self.assertEqual(response["client_request_id"], "outbox-fixed-001")
        self.assertEqual(response["invoice"]["name"], "ACC-SINV-OUTBOX-0001")

    def test_server_draft_is_not_acknowledged_as_a_completed_sale(self):
        original = self.module.submit_invoice
        self.module.submit_invoice = lambda *args, **kwargs: {"name": "DRAFT-1", "docstatus": 0}
        try:
            response = self.module.submit_invoice_outbox_entry(
                client_request_id="draft-request", invoice={"pos_profile": "Main POS", "company": "Test Company"}, data={}
            )
            self.assertFalse(response["acknowledged"])
            self.assertEqual(response["invoice"]["docstatus"], 0)
        finally:
            self.module.submit_invoice = original

    def test_orders_cannot_be_replayed_as_sales_invoices(self):
        with self.assertRaisesRegex(Exception, "Only Sales Invoice and POS Invoice"):
            self.module.submit_invoice_outbox_entry(client_request_id="order", invoice={"doctype": "Sales Order"}, data={})

    def test_submit_invoice_outbox_entry_normalizes_conflicting_identity_aliases(self):
        captured = {}
        original_submit_invoice = self.module.submit_invoice

        def capture_submit(invoice, data, submit_in_background=0):
            captured["invoice"] = json.loads(invoice)
            captured["data"] = json.loads(data)
            return {
                "name": "ACC-SINV-OUTBOX-0002",
                "doctype": "Sales Invoice",
                "docstatus": 1,
                "status": 1,
            }

        self.module.submit_invoice = capture_submit
        try:
            self.module.submit_invoice_outbox_entry(
                client_request_id="outbox-authoritative-002",
                invoice={"posa_client_request_id": "stale-invoice-id"},
                data={
                    "idempotency_key": "stale-idempotency-key",
                    "client_request_id": "stale-client-id",
                },
            )
        finally:
            self.module.submit_invoice = original_submit_invoice

        self.assertEqual(
            captured["invoice"]["posa_client_request_id"],
            "outbox-authoritative-002",
        )
        self.assertEqual(
            captured["data"]["idempotency_key"],
            "outbox-authoritative-002",
        )
        self.assertEqual(captured["data"]["client_request_id"], "outbox-authoritative-002")

    def test_late_offline_sync_uses_server_controlled_current_shift(self):
        captured = {}
        original_submit_invoice = self.module.submit_invoice

        def capture_submit(invoice, data, submit_in_background=0):
            captured["invoice"] = json.loads(invoice)
            captured["data"] = json.loads(data)
            return {
                "name": "ACC-SINV-OFFLINE-LATE-0001",
                "doctype": "Sales Invoice",
                "docstatus": 1,
                "status": 1,
            }

        self.module.submit_invoice = capture_submit
        try:
            self.module.submit_invoice_outbox_entry(
                client_request_id="offline-late-001",
                invoice={
                    "company": "Test Company",
                    "pos_profile": "Main POS",
                    "posa_pos_opening_shift": "POS-OPEN-CLOSED",
                },
                data={},
            )
        finally:
            self.module.submit_invoice = original_submit_invoice

        self.assertEqual(
            captured["invoice"]["posa_pos_opening_shift"],
            "POS-OPEN-CURRENT",
        )
        self.assertEqual(captured["data"]["posa_pos_opening_shift"], "POS-OPEN-CURRENT")
        self.assertEqual(
            captured["data"]["_posa_shift_reassignment_audit"],
            {
                "source": "offline_sync",
                "original_opening_shift": "POS-OPEN-CLOSED",
                "assigned_opening_shift": "POS-OPEN-CURRENT",
            },
        )

    def test_repair_invoice_outbox_entry_delegates_to_submission_repair(self):
        response = self.module.repair_invoice_outbox_entry(
            client_request_id="outbox-fixed-001",
            company="Test Company",
            pos_profile="Main POS",
            document_type="Sales Invoice",
        )

        self.assertTrue(response["repaired"])
        self.assertEqual(response["ledger_state"], "POST_SUBMIT_DONE")


if __name__ == "__main__":
    unittest.main()
