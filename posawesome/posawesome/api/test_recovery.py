import importlib.util
import sys
import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class TestNativeRecovery(unittest.TestCase):
    def setUp(self):
        self.frappe = Mock()
        self.frappe.whitelist.return_value = lambda fn: fn
        self.frappe._ = str
        self.frappe.PermissionError = PermissionError
        self.frappe.throw.side_effect = lambda message, error=ValueError: self.raise_error(message, error)
        self.roles = Mock(return_value={"POS Awesome Recovery Officer"})
        accounts = SimpleNamespace(get_authenticated_pos_user=lambda: "officer", get_pos_roles=self.roles)
        utils = SimpleNamespace(
            getdate=lambda value: value if isinstance(value, date) else date.fromisoformat(value),
            today=lambda: "2026-12-08",
        )
        spec = importlib.util.spec_from_file_location("_recovery", Path(__file__).with_name("recovery.py"))
        self.module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe, "frappe.utils": utils,
            "posawesome.posawesome.api.pos_access": accounts,
        }):
            spec.loader.exec_module(self.module)

    @staticmethod
    def raise_error(message, error):
        raise error(message)

    def test_officer_cannot_configure_company(self):
        with self.assertRaises(PermissionError):
            self.module.set_company_settings("Company A", 1)
        self.frappe.new_doc.assert_not_called()

    def test_settings_creation_locks_company_before_checking_for_settings(self):
        self.roles.return_value = {"System Manager"}
        self.frappe.db.get_value.return_value = None
        self.frappe.new_doc.return_value.follow_up_outcomes = ""
        self.module.set_company_settings("Company A", 1)
        calls = self.frappe.mock_calls
        company_lock = calls.index(unittest.mock.call.get_doc("Company", "Company A", for_update=True))
        settings_check = calls.index(
            unittest.mock.call.db.get_value(self.module.SETTINGS, "Company A", "name", for_update=True),
        )
        self.assertLess(company_lock, settings_check)

    def test_officer_cannot_read_another_officers_account_history(self):
        account = SimpleNamespace(company="Company A", officer="other")
        self.frappe.get_doc.side_effect = [account, Mock()]
        with self.assertRaises(PermissionError):
            self.module.get_account_history("ACCOUNT")
        self.frappe.get_all.assert_not_called()

    def test_officer_cannot_read_history_when_customer_read_is_denied(self):
        account = SimpleNamespace(company="Company A", officer="officer", customer="Customer A")
        customer = Mock()
        customer.check_permission.side_effect = PermissionError
        self.frappe.get_doc.side_effect = [account, Mock(), customer]
        self.frappe.db.get_value.return_value = SimpleNamespace(enabled=True)
        with self.assertRaises(PermissionError):
            self.module.get_account_history("ACCOUNT")
        self.frappe.get_all.assert_not_called()

    def test_unconfigured_company_cannot_enroll(self):
        self.frappe.db.get_value.return_value = None
        with self.assertRaises(PermissionError):
            self.module.enroll_customer("Company A", "Customer A")
        self.frappe.get_doc.assert_called_once_with("Company", "Company A")

    def test_follow_up_requires_outcome_specific_fields(self):
        for outcome, remarks, next_date in (
            ("No Answer", None, None),
            ("Dispute", "  ", None),
            ("More Time", None, "2026-12-07"),
            ("Completed", None, "2026-12-09"),
        ):
            with self.subTest(outcome=outcome), self.assertRaises(ValueError):
                self.module._follow_up_fields(outcome, remarks, next_date)
        self.assertEqual(
            self.module._follow_up_fields("More Time", " Call again ", "2026-12-09"),
            ("Call again", date(2026, 12, 9)),
        )

    def test_promised_follow_up_links_commitment_and_updates_account_under_lock(self):
        account = Mock()
        account.name = "ACCOUNT"
        account.company = "Company A"
        commitment = Mock()
        commitment.precision.return_value = 2
        commitment.insert.return_value.name = "COMMITMENT"
        event = Mock()
        event.insert.return_value.name = "EVENT"
        self.frappe.get_doc.side_effect = [commitment, event]
        with (
            patch.object(self.module, "_account", return_value=account) as load_account,
            patch.object(self.module, "_settings", return_value=SimpleNamespace(follow_up_outcomes=None)),
        ):
            result = self.module.record_follow_up(
                "ACCOUNT", "Promised", purpose="Special settlement", amount="200000.00",
                due_date="2026-12-10",
            )
        load_account.assert_called_once_with("ACCOUNT", lock=True)
        self.assertEqual(commitment.amount, 200000)
        self.assertEqual(self.frappe.get_doc.call_args.kwargs["commitment"], "COMMITMENT")
        self.assertEqual(result, {"follow_up": "EVENT", "next_follow_up": None, "commitment": "COMMITMENT"})
        account.save.assert_called_once_with(ignore_permissions=True)

    def test_monthly_occurrences_keep_original_day_after_short_month(self):
        start = date(2028, 1, 31)
        self.assertEqual(self.module.occurrence_date(start, "Monthly", None, 1), date(2028, 2, 29))
        self.assertEqual(self.module.occurrence_date(start, "Monthly", None, 2), date(2028, 3, 31))
        self.assertEqual(self.module.occurrence_date(start, "Custom", 10, 3), date(2028, 3, 1))

    def test_open_status_reflects_amount_and_due_date(self):
        due = date(2026, 12, 8)
        for state, as_of, received, expected in [
            ("Open", date(2026, 12, 7), 0, "Upcoming"),
            ("Open", due, 0, "Due"),
            ("Open", due, 10, "Partial"),
            ("Open", date(2026, 12, 9), 0, "Broken"),
            ("Open", date(2026, 12, 9), 10, "Partial Overdue"),
            ("Open", date(2026, 12, 9), 25, "Completed"),
            ("Rescheduled", date(2026, 12, 9), 10, "Rescheduled"),
        ]:
            with self.subTest(expected=expected):
                self.assertEqual(
                    self.module.commitment_status(state, due, Decimal(25), Decimal(received), as_of),
                    expected,
                )

    def test_reschedule_moves_only_unfulfilled_amount_and_retains_original(self):
        account = SimpleNamespace(name="ACCOUNT")
        original = SimpleNamespace(
            account="ACCOUNT", amount=25000, received_amount=10000, state="Open",
            purpose="Daily collection", save=Mock(),
        )
        self.frappe.get_doc.return_value = original
        with (
            patch.object(self.module, "_account", return_value=account),
            patch.object(self.module, "_new_commitment", return_value=SimpleNamespace(name="NEW")) as create,
        ):
            result = self.module.revise_commitment(
                "ACCOUNT", "OLD", "Reschedule", "Customer requested", "2026-12-09"
            )
        create.assert_called_once_with(
            account, "Daily collection", Decimal(15000), date(2026, 12, 9), source=original
        )
        self.assertEqual(result, {"state": "Rescheduled", "replacement": "NEW"})
        self.assertEqual(original.received_amount, 10000)
        self.assertEqual(original.transition_reason, "Customer requested")
        original.save.assert_called_once_with(ignore_permissions=True)

    def test_generation_uses_persisted_cursor_and_respects_end_date(self):
        account = SimpleNamespace(name="ACCOUNT")
        schedule = SimpleNamespace(
            account="ACCOUNT", name="SCHEDULE", currency="PKR", amount=25000,
            purpose="Daily collection", starts_on=date(2026, 12, 7), ends_on=date(2026, 12, 8),
            frequency="Daily", interval_days=None, stopped=0, next_index=1, save=Mock(),
            next_due_date=date(2026, 12, 8), get=Mock(return_value=date(2026, 12, 8)),
        )
        self.frappe.get_doc.return_value.insert.return_value.name = "OCCURRENCE"
        with (
            patch.object(self.module, "_account", return_value=account) as authorize,
            patch.object(self.module, "_locked_schedule", return_value=schedule),
        ):
            first = self.module.generate_schedule_commitments("ACCOUNT", "SCHEDULE", "2026-12-09")
            retry = self.module.generate_schedule_commitments("ACCOUNT", "SCHEDULE", "2026-12-09")
        authorize.assert_called_with("ACCOUNT", lock=True)
        self.assertEqual(first, {"commitments": ["OCCURRENCE"], "has_more": False})
        self.assertEqual(retry, {"commitments": [], "has_more": False})
        self.assertEqual(schedule.next_index, 2)
        self.frappe.get_doc.assert_called_once_with(
            doctype=self.module.COMMITMENT, account="ACCOUNT", purpose="Daily collection",
            currency="PKR", amount=25000, due_date=date(2026, 12, 8), schedule="SCHEDULE",
            occurs_on=date(2026, 12, 8),
        )


    def test_disabled_follow_up_outcome_does_not_write_history(self):
        with (
            patch.object(self.module, "_account", return_value=SimpleNamespace(company="Company A")),
            patch.object(
                self.module, "_settings", return_value=SimpleNamespace(follow_up_outcomes="Completed")
            ),
            self.assertRaisesRegex(ValueError, "disabled"),
        ):
            self.module.record_follow_up("ACCOUNT", "No Answer", next_follow_up="2026-12-09")
        self.frappe.get_doc.assert_not_called()

    def _allocation_service(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_allocation", Path(__file__).with_name("recovery_allocation.py")
        )
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "posawesome.posawesome.api.recovery": self.module,
        }):
            spec.loader.exec_module(module)
        return module

    def test_explicit_split_keeps_daily_and_special_balances_separate(self):
        service = self._allocation_service()
        account = SimpleNamespace(name="ACCOUNT", company="Company A", customer="Customer A", officer="officer")
        payment = Mock(
            name="receipt", company="Company A", party="Customer A", docstatus=1,
            payment_type="Receive", party_type="Customer", paid_from_account_currency="PKR",
            paid_to_account_currency="PKR", paid_from="Receivable", difference_amount=0,
            paid_amount=30000, received_amount=30000,
        )
        payment.name = "PE-1"
        payment.get.return_value = None
        daily = Mock(account="ACCOUNT", currency="PKR", state="Open", amount=25000, received_amount=0)
        daily.name = "DAILY"
        special = Mock(account="ACCOUNT", currency="PKR", state="Open", amount=200000, received_amount=0)
        special.name = "SPECIAL"
        for commitment in (daily, special):
            commitment.precision.return_value = 2
        row = Mock()
        row.insert.side_effect = [SimpleNamespace(name="A"), SimpleNamespace(name="B")]
        self.frappe.get_doc.side_effect = [payment, daily, special, row, row]
        self.frappe.get_cached_value.side_effect = ["PKR", ("Company A", "Receivable")]
        self.frappe.db.get_values.return_value = []
        with patch.object(service, "_account", return_value=account):
            result = service.allocate_receipt(
                "ACCOUNT", "PE-1", {"DAILY": 25000, "SPECIAL": 5000}, "REQ-1", "Confirmed split",
            )
        self.assertEqual(result, {"allocations": ["A", "B"], "duplicate": False})
        self.assertEqual(daily.received_amount, 25000)
        self.assertEqual(special.received_amount, 5000)
        payment.check_permission.assert_called_once_with("read")

    def test_existing_request_includes_reversed_rows_and_rejects_changed_amount(self):
        service = self._allocation_service()
        row = SimpleNamespace(
            name="A", request_key="request", commitment="DAILY", amount=25000,
            reason="Confirmed split", reversed=True,
        )
        self.frappe.db.get_values.return_value = [row]
        self.assertEqual(
            service._allocation_rows("PE-1", "request", {"DAILY": Decimal(25000)}, "Confirmed split"),
            ([row], Decimal(0)),
        )
        with self.assertRaisesRegex(ValueError, "already used"):
            service._allocation_rows("PE-1", "request", {"DAILY": Decimal(24000)}, "Confirmed split")

    def test_cancellation_reverses_only_matching_rows_and_flags_revised_commitment(self):
        service = self._allocation_service()
        self.frappe.session.user = "cashier"
        payment = SimpleNamespace(name="PE-1", payment_type="Receive", party_type="Customer")
        row = SimpleNamespace(name="A", account="ACCOUNT", commitment="DAILY", amount=10000)
        self.frappe.db.get_values.side_effect = [[row], []]
        commitment = SimpleNamespace(state="Rescheduled", received_amount=25000, save=Mock())
        self.frappe.get_doc.side_effect = [SimpleNamespace(name="ACCOUNT"), commitment]
        with patch.dict(sys.modules, {"frappe.utils": SimpleNamespace(now_datetime=lambda: "now")}):
            service.on_receipt_cancel(payment)
            service.on_receipt_cancel(payment)
        self.assertEqual(commitment.received_amount, 15000)
        self.assertEqual(commitment.reversal_requires_review, 1)
        commitment.save.assert_called_once_with(ignore_permissions=True)
        self.frappe.db.set_value.assert_called_once_with(
            service.ALLOCATION, "A",
            {"reversed": 1, "reversal_reason": "Source Payment Entry cancelled",
             "reversed_by": "cashier", "reversed_at": "now"},
        )

    def test_configured_invoice_match_refuses_two_open_invoice_promises(self):
        service = self._allocation_service()
        account = SimpleNamespace(name="ACCOUNT", company="Company A", customer="Customer A", officer="officer")
        payment = Mock()
        payment.name = "PE-1"
        payment.get.return_value = [
            SimpleNamespace(reference_doctype="Sales Invoice", reference_name="INV-1", allocated_amount=25000)
        ]
        invoice = Mock(company="Company A", customer="Customer A", docstatus=1, is_return=False)
        invoice.name = "INV-1"
        self.frappe.get_doc.side_effect = [payment, invoice]
        self.frappe.db.get_values.side_effect = [
            [], [SimpleNamespace(name=name, amount=25000, received_amount=0) for name in ("FIRST", "SECOND")]
        ]
        self.frappe.db.get_value.return_value = "REVIEW-1"
        with (
            patch.object(service, "_account", return_value=account),
            patch.object(service, "_settings", return_value=SimpleNamespace(match_single_invoice_receipts=True)),
            patch.object(service, "_receipt_capacity", return_value=Decimal(25000)),
            patch.object(service, "_allocate_locked") as allocate,
        ):
            result = service.match_single_invoice_receipt("ACCOUNT", "PE-1")
        self.assertEqual(result["status"], "Review")
        self.assertEqual(result["review"], "REVIEW-1")
        self.frappe.db.get_value.assert_called_once_with(
            service.MATCH_REVIEW,
            {"account": "ACCOUNT", "payment_entry": "PE-1", "status": "Open", "issue": "commitment-count"},
            "name", for_update=True,
        )
        self.assertEqual(self.frappe.db.get_values.call_args.args[1]["sales_invoice"], "INV-1")
        allocate.assert_not_called()
        invoice.check_permission.assert_called_once_with("read")

    def test_outstanding_reconciliation_keeps_currencies_and_excess_separate(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_receivables", Path(__file__).with_name("recovery_receivables.py")
        )
        module = importlib.util.module_from_spec(spec)
        assert_read = Mock()
        with patch.dict(sys.modules, {
            "frappe": self.frappe, "frappe.utils": SimpleNamespace(today=lambda: "2026-12-08"),
            "posawesome.posawesome.api.recovery": self.module,
            "posawesome.posawesome.api.pos_access": SimpleNamespace(assert_doctype_read_permission=assert_read),
        }):
            spec.loader.exec_module(module)
        account = SimpleNamespace(name="ACCOUNT", company="Company A", customer="Customer A", officer="officer")
        self.frappe.get_list.side_effect = [
            [SimpleNamespace(customer="Customer A", party_account_currency="PKR", outstanding=25000),
             SimpleNamespace(customer="Customer A", party_account_currency="USD", outstanding=20)],
            [SimpleNamespace(customer="Customer A", party_account_currency="PKR", outstanding=15000)],
        ]
        self.frappe.get_all.return_value = [SimpleNamespace(currency="PKR", promised=40000, received=5000)]
        with patch.object(module, "_account", return_value=account):
            result = module.get_outstanding_reconciliation("ACCOUNT")
        self.assertEqual(result[0], {
            "currency": "PKR", "outstanding": 25000, "overdue": 15000,
            "remaining_commitments": Decimal(35000), "exceeds_visible_outstanding": True,
        })
        self.assertEqual(result[1]["outstanding"], 20)
        self.assertFalse(result[1]["exceeds_visible_outstanding"])
        self.assertEqual(
            self.frappe.get_list.call_args.kwargs["filters"],
            {"company": "Company A", "customer": ("in", ["Customer A"]), "docstatus": 1,
             "outstanding_amount": (">", 0), "posting_date": ("<=", "2026-12-08"),
             "due_date": ("<", "2026-12-08")},
        )

    def test_match_review_can_only_be_closed_as_allocated_with_active_row(self):
        service = self._allocation_service()
        account = SimpleNamespace(name="ACCOUNT", company="Company A", customer="Customer A", officer="officer")
        payment = Mock(company="Company A", party_type="Customer", party="Customer A")
        payment.name = "PE-1"
        review = Mock(account="ACCOUNT", payment_entry="PE-1", status="Open")
        self.frappe.get_doc.side_effect = [payment, review, payment, review]
        self.frappe.db.get_value.side_effect = [None, "ALLOCATION"]
        with (
            patch.object(service, "_account", return_value=account),
            patch.object(service, "_authorize", return_value=("manager", True)) as authorize,
            patch.dict(sys.modules, {"frappe.utils": SimpleNamespace(now_datetime=lambda: "now")}),
        ):
            with self.assertRaisesRegex(ValueError, "no active"):
                service.resolve_receipt_review("ACCOUNT", "PE-1", "REVIEW", "Allocated", "Matched")
            review.save.assert_not_called()
            result = service.resolve_receipt_review("ACCOUNT", "PE-1", "REVIEW", "Allocated", "Matched")
        authorize.assert_called_with("Company A", manage=True)
        self.assertEqual(result, {"status": "Allocated", "duplicate": False})
        self.assertEqual(review.resolution_note, "Matched")
        self.assertEqual(review.resolved_by, "manager")

    def test_queue_checks_customer_permission_before_reading_commitment_dates(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_queue", Path(__file__).with_name("recovery_queue.py")
        )
        queue = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(getdate=date.fromisoformat, today=lambda: "2026-12-08"),
            "posawesome.posawesome.api.recovery": self.module,
        }):
            spec.loader.exec_module(queue)

        class Row(dict):
            __getattr__ = dict.__getitem__

        self.frappe.get_all.return_value = [
            Row(name="DENIED", customer="Hidden Customer"),
            Row(name="VISIBLE", customer="Visible Customer"),
            Row(name="NEXT", customer="Next Customer"),
        ]
        self.frappe.get_list.return_value = [
            Row(name="Visible Customer", customer_name="Visible Customer", customer_group="Retail"),
        ]
        query = Mock(return_value={
            "VISIBLE": SimpleNamespace(upcoming=1, oldest_due_date=date(2026, 12, 8),
                                       next_due_date=date(2026, 12, 8)),
        })
        with (
            patch.object(queue, "_authorize", return_value=("officer", False)),
            patch.object(queue, "_settings"),
            patch.object(queue, "_commitment_dates", query),
            patch.object(queue, "SCAN_LENGTH", 2),
        ):
            result = queue.list_accounts(
                "Company A", queue="upcoming", due_from="2026-12-08", status="Upcoming",
            )
            with self.assertRaises(PermissionError):
                queue.list_accounts("Company A", officer="other")
        self.assertEqual([row["name"] for row in result["accounts"]], ["VISIBLE"])
        self.assertEqual(result["next_start"], 2)
        self.assertEqual(self.frappe.get_all.call_args.kwargs["filters"], {
            "company": "Company A", "officer": "officer",
        })
        query.assert_called_once_with(
            ["VISIBLE"], date(2026, 12, 8), due_from=date(2026, 12, 8), due_to=None, status="Upcoming",
        )


    def test_workflow_defaults_suggest_follow_up_using_company_interval(self):
        settings = SimpleNamespace(
            default_priority="High", follow_up_interval_days=3, match_single_invoice_receipts=0,
        )
        self.frappe.db.get_value.return_value = settings
        settings.enabled = 1
        self.assertEqual(self.module.get_workflow_defaults("Company A"), {
            "default_priority": "High", "follow_up_interval_days": 3,
            "suggested_follow_up": date(2026, 12, 11), "match_single_invoice_receipts": False,
            "can_discover_customers": False,
        })

    def test_context_intersects_readable_and_enabled_companies(self):
        self.frappe.get_list.return_value = ["Allowed", "Disabled"]
        self.frappe.get_all.return_value = ["Allowed"]
        self.frappe.defaults.get_user_default.return_value = "Disabled"
        self.assertEqual(self.module.get_recovery_context(), {
            "companies": ["Allowed"], "default_company": None,
        })
        self.assertEqual(self.frappe.get_all.call_args.kwargs["filters"], {
            "enabled": 1, "company": ("in", ["Allowed", "Disabled"]),
        })

    def test_context_for_non_recovery_role_does_not_query_companies(self):
        self.roles.return_value = {"Sales User"}
        self.assertEqual(self.module.get_recovery_context(), {"companies": [], "default_company": None})
        self.frappe.get_list.assert_not_called()

    def test_reminder_uses_readable_current_customer_and_preserves_local_number_privacy(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_reminders", Path(__file__).with_name("recovery_reminders.py")
        )
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(formatdate=str, fmt_money=Mock()),
            "posawesome.posawesome.api.recovery": self.module,
            "posawesome.posawesome.api.recovery_receivables": SimpleNamespace(_balances=Mock()),
        }):
            spec.loader.exec_module(module)
        account = SimpleNamespace(company="Company A", customer="CUSTOMER")
        self.frappe.get_list.return_value = [{"customer_name": "Sample Customer", "mobile_no": "0300 0000000"}]
        with patch.object(module, "_account", return_value=account):
            preview = module.preview_reminder("ACCOUNT", "ur", "normal")
        self.assertIn("Sample Customer", preview["text"])
        self.assertIsNone(preview["whatsapp_number"])
        self.assertEqual(module._international_number("+92 (300) 0000000"), "923000000000")

    def test_reminder_acknowledgment_denies_receipt_for_another_customer(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_reminders", Path(__file__).with_name("recovery_reminders.py")
        )
        module = importlib.util.module_from_spec(spec)
        fmt_money = Mock()
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(formatdate=str, fmt_money=fmt_money),
            "posawesome.posawesome.api.recovery": self.module,
            "posawesome.posawesome.api.recovery_receivables": SimpleNamespace(_balances=Mock()),
        }):
            spec.loader.exec_module(module)
        self.frappe.get_doc.return_value = Mock(company="Company A", party_type="Customer", party="OTHER")
        with self.assertRaises(PermissionError):
            module._receipt_values(SimpleNamespace(company="Company A", customer="CUSTOMER"), "PE-1")
        fmt_money.assert_not_called()

    def test_queue_metrics_only_use_readable_assigned_accounts(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_receivables", Path(__file__).with_name("recovery_receivables.py")
        )
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe, "frappe.utils": SimpleNamespace(today=lambda: "2026-12-08"),
            "posawesome.posawesome.api.recovery": self.module,
            "posawesome.posawesome.api.pos_access": SimpleNamespace(assert_doctype_read_permission=Mock()),
        }):
            spec.loader.exec_module(module)
        self.frappe.get_all.return_value = [
            SimpleNamespace(name="VISIBLE", customer="Customer A", next_follow_up="2026-12-08"),
            SimpleNamespace(name="DENIED", customer="Customer B", next_follow_up="2026-12-01"),
        ]
        self.frappe.get_list.return_value = ["Customer A"]
        self.frappe.has_permission.return_value = False
        self.frappe.db.sql.return_value = [SimpleNamespace(currency="PKR", expected=100, overdue=2)]
        with patch.object(module, "_settings"):
            result = module.get_queue_page_metrics("Company A", ["VISIBLE", "DENIED"])
        self.assertEqual(self.frappe.get_all.call_args.kwargs["filters"]["officer"], "officer")
        self.assertEqual(self.frappe.db.sql.call_args.args[1]["accounts"], ("VISIBLE",))
        self.assertEqual(result["due_follow_ups"], 1)
        self.assertEqual(result["overdue_commitments"], 2)
        self.assertFalse(result["outstanding_available"])
        self.assertFalse(result["received_available"])

    def test_reassignment_rejects_stale_selection_and_audits_confirmed_change(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_assignment", Path(__file__).with_name("recovery_assignment.py")
        )
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe, "posawesome.posawesome.api.recovery": self.module,
        }):
            spec.loader.exec_module(module)
        account = SimpleNamespace(
            name="ACCOUNT", company="Company A", customer="Customer A", officer="current", save=Mock(),
        )
        self.frappe.db.get_value.return_value = 1
        with (
            patch.object(module, "_account", return_value=account) as load,
            patch.object(module, "_authorize", return_value=("manager", True)) as authorize,
            patch.object(module, "_validate_officer") as validate,
        ):
            with self.assertRaisesRegex(ValueError, "assignment changed"):
                module.reassign_account("ACCOUNT", "new", "Coverage", "stale")
            account.save.assert_not_called()
            self.frappe.get_doc.assert_not_called()
            result = module.reassign_account("ACCOUNT", "new", "Coverage", "current")
        self.assertEqual(result, {"officer": "new", "changed": True})
        self.assertEqual(account.officer, "new")
        load.assert_called_with("ACCOUNT", lock=True)
        authorize.assert_called_with("Company A", manage=True)
        validate.assert_called_once_with("Company A", "Customer A", "new")
        self.frappe.get_doc.assert_called_once_with(
            doctype=module.ASSIGNMENT, account="ACCOUNT", previous_officer="current",
            officer="new", reason="Coverage",
        )
        account.save.assert_called_once_with(ignore_permissions=True)

    def test_target_achievement_uses_historical_officer_and_visible_posted_receipts(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_targets", Path(__file__).with_name("recovery_targets.py")
        )
        module = importlib.util.module_from_spec(spec)
        allocation = self._allocation_service()
        with patch.dict(sys.modules, {
            "frappe": self.frappe, "frappe.utils": SimpleNamespace(getdate=date.fromisoformat),
            "posawesome.posawesome.api.recovery": self.module,
            "posawesome.posawesome.api.recovery_allocation": allocation,
            "posawesome.posawesome.api.pos_access": SimpleNamespace(
                assert_doctype_read_permission=Mock(), get_pos_roles=self.roles,
            ),
        }):
            spec.loader.exec_module(module)
        self.frappe.get_list.side_effect = [
            [SimpleNamespace(name="PE-A", party="Customer A"), SimpleNamespace(name="PE-B", party="Customer B")],
            ["Customer A"],
        ]
        self.frappe.get_all.return_value = [SimpleNamespace(amount="25000.00")]
        target = SimpleNamespace(
            starts_on="2026-12-01", ends_on="2026-12-31", currency="PKR",
            customer=None, officer="original", amount=50000,
        )
        with patch.object(module, "_target", return_value=target):
            result = module.get_target_performance("Company A", "TARGET")
        self.assertEqual(result["matched"], Decimal("25000.00"))
        self.assertEqual(self.frappe.get_all.call_args.kwargs["filters"], {
            "payment_entry": ("in", ["PE-A"]), "reversed": 0, "currency": "PKR",
            "credited_officer": "original",
        })

    def test_forecast_separates_overdue_and_ungenerated_installments(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_forecast", Path(__file__).with_name("recovery_forecast.py")
        )
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(getdate=lambda value: value, today=lambda: date(2026, 12, 8)),
            "posawesome.posawesome.api.recovery": self.module,
        }):
            spec.loader.exec_module(module)
        as_of = date(2026, 12, 8)
        self.frappe.db.sql.return_value = [
            SimpleNamespace(currency="PKR", due_date=date(2026, 12, 7), remaining=200000),
            SimpleNamespace(currency="PKR", due_date=as_of, remaining=15000),
        ]
        self.frappe.get_all.return_value = [
            SimpleNamespace(currency="PKR", amount=25000, starts_on=date(2026, 12, 7),
                            ends_on=None, frequency="Daily", interval_days=None, next_index=2),
        ]
        result = module._forecast(["ACCOUNT"], as_of, date(2026, 12, 9))
        self.assertEqual(result["overdue"], [{"currency": "PKR", "amount": Decimal(200000)}])
        self.assertEqual(result["rows"], [
            {"date": as_of, "currency": "PKR", "committed": Decimal(15000),
             "recurring": Decimal(0), "expected_cash_in": Decimal(15000)},
            {"date": date(2026, 12, 9), "currency": "PKR", "committed": Decimal(0),
             "recurring": Decimal(25000), "expected_cash_in": Decimal(25000)},
        ])

    def test_snapshot_read_rejects_another_accounts_saved_forecast(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_forecast_snapshot", Path(__file__).with_name("recovery_forecast.py")
        )
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(getdate=lambda value: value, today=lambda: date(2026, 12, 8)),
            "posawesome.posawesome.api.recovery": self.module,
        }):
            spec.loader.exec_module(module)
        self.frappe.get_doc.return_value = SimpleNamespace(account="OTHER", forecast_data='{"rows":[]}')
        with (
            patch.object(module, "_forecast_access", return_value=(SimpleNamespace(name="ACCOUNT"), True)),
            self.assertRaises(PermissionError),
        ):
            module.get_snapshot("ACCOUNT", "SNAPSHOT")

    def test_saved_snapshot_reuses_identical_forecast_under_account_lock(self):
        import json

        spec = importlib.util.spec_from_file_location(
            "_recovery_forecast_snapshot", Path(__file__).with_name("recovery_forecast.py")
        )
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(getdate=lambda value: value, today=lambda: date(2026, 12, 8)),
            "posawesome.posawesome.api.recovery": self.module,
        }):
            spec.loader.exec_module(module)
        self.frappe.as_json.side_effect = json.dumps
        self.frappe.db.get_value.return_value = "SAVED"
        forecast = {"as_of": "2026-12-08", "through": "2026-12-09", "rows": []}
        with (
            patch.object(module, "_forecast_access", return_value=(SimpleNamespace(name="ACCOUNT"), False)) as access,
            patch.object(module, "_account_forecast", return_value=forecast),
        ):
            self.assertEqual(module.save_snapshot("ACCOUNT"), {"snapshot": "SAVED", "created": False})
        access.assert_called_once_with("ACCOUNT", lock=True)
        self.frappe.get_doc.assert_not_called()

    def test_company_report_aggregates_only_the_authorized_queue_page(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_report", Path(__file__).with_name("recovery_report.py")
        )
        module = importlib.util.module_from_spec(spec)
        as_of = date(2026, 12, 8)
        through = date(2027, 1, 6)
        page = Mock(return_value={
            "accounts": [{"name": "VISIBLE", "customer": "Customer A", "customer_name": "Customer A",
                          "officer": "officer"}],
            "next_start": 100,
        })
        forecast = Mock(return_value={"rows": [], "overdue": []})
        balances = Mock(return_value={"Customer A": {"PKR": 25000, "USD": 20}})
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "posawesome.posawesome.api.recovery": self.module,
            "posawesome.posawesome.api.recovery_forecast": SimpleNamespace(
                _forecast=forecast, _forecast_window=lambda _: (as_of, through),
            ),
            "posawesome.posawesome.api.recovery_queue": SimpleNamespace(list_accounts=page),
            "posawesome.posawesome.api.recovery_receivables": SimpleNamespace(_balances=balances),
        }):
            spec.loader.exec_module(module)
        self.frappe.has_permission.return_value = True
        self.frappe.db.get_value.return_value = 1
        self.frappe.db.sql.return_value = [
            SimpleNamespace(account="VISIBLE", currency="PKR", committed=35000, overdue=10000),
        ]
        report = module.get_company_recovery_report("Company A", officer="officer")
        page.assert_called_once_with("Company A", officer="officer", start=0)
        balances.assert_called_once_with("Company A", ["Customer A"])
        forecast.assert_called_once_with(["VISIBLE"], as_of, through)
        self.assertEqual(self.frappe.db.sql.call_args.args[1]["accounts"], ("VISIBLE",))
        self.assertEqual(report["next_start"], 100)
        self.assertEqual([row["excess"] for row in report["rows"]], [Decimal(10000), Decimal(0)])

    def test_scheduled_generation_rechecks_company_activation_under_lock(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_automation", Path(__file__).with_name("recovery_automation.py")
        )
        module = importlib.util.module_from_spec(spec)
        as_of = date(2026, 12, 8)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(getdate=lambda value: value, today=lambda: as_of),
            "posawesome.posawesome.api.recovery": self.module,
        }):
            spec.loader.exec_module(module)
        self.frappe.db.sql.return_value = [
            SimpleNamespace(name="SKIPPED", account="OFF"),
            SimpleNamespace(name="EXCLUDED-SCHEDULE", account="EXCLUDED"),
            SimpleNamespace(name="SCHEDULE", account="ON"),
        ]
        off = SimpleNamespace(name="OFF", company="Company Off")
        excluded = SimpleNamespace(name="EXCLUDED", company="Company On", customer="CUSTOMER-EXCLUDED")
        on = SimpleNamespace(name="ON", company="Company On", customer="CUSTOMER")
        schedule = SimpleNamespace(account="ON")
        self.frappe.get_doc.side_effect = [off, excluded, on, schedule]
        settings = SimpleNamespace(enabled=1, auto_generate_commitments=1, generation_lead_days=2,
                                   exclude_internal_customers=0, excluded_customers="CUSTOMER-EXCLUDED",
                                   excluded_customer_groups="")
        customer = SimpleNamespace(disabled=0, is_internal_customer=0, customer_group="GROUP")
        self.frappe.db.get_value.side_effect = [
            SimpleNamespace(enabled=1, auto_generate_commitments=0),
            settings, customer, settings, customer,
        ]
        with patch.object(module, "_generate_locked_schedule", return_value={"commitments": ["PROMISE"]}) as generate:
            self.assertEqual(module.generate_due_commitments(), 1)
        generate.assert_called_once_with(on, schedule, date(2026, 12, 10))
        self.assertTrue(self.frappe.db.get_value.call_args_list[-2].kwargs["for_update"])
        self.assertEqual(self.frappe.db.commit.call_count, 3)

    def test_follow_up_reminder_marks_only_once_per_follow_up_date(self):
        spec = importlib.util.spec_from_file_location(
            "_recovery_automation", Path(__file__).with_name("recovery_automation.py")
        )
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(getdate=lambda value: value, today=lambda: date(2026, 12, 8)),
            "posawesome.posawesome.api.recovery": self.module,
        }):
            spec.loader.exec_module(module)
        account = SimpleNamespace(name="ACCOUNT", customer="CUSTOMER",
                                  next_follow_up=date(2026, 12, 10), reminder_for_date=None)
        settings = SimpleNamespace(enabled=1, enable_follow_up_reminders=1, reminder_lead_days=2,
                                   exclude_internal_customers=0, excluded_customers="", excluded_customer_groups="")
        self.frappe.db.get_value.return_value = SimpleNamespace(
            disabled=0, is_internal_customer=0, customer_group="GROUP",
        )
        self.assertFalse(module._mark_follow_up_reminder(account, settings, date(2026, 12, 7)))
        settings.excluded_customers = "OTHER\nCUSTOMER"
        self.assertFalse(module._mark_follow_up_reminder(account, settings, date(2026, 12, 8)))
        settings.excluded_customers = ""
        settings.excluded_customer_groups = "GROUP"
        self.assertFalse(module._mark_follow_up_reminder(account, settings, date(2026, 12, 8)))
        settings.excluded_customer_groups = ""
        self.assertTrue(module._mark_follow_up_reminder(account, settings, date(2026, 12, 8)))
        account.reminder_for_date = account.next_follow_up
        self.assertFalse(module._mark_follow_up_reminder(account, settings, date(2026, 12, 9)))
        self.frappe.db.set_value.assert_called_once_with(
            module.ACCOUNT, "ACCOUNT", "reminder_for_date", date(2026, 12, 10), update_modified=False,
        )
