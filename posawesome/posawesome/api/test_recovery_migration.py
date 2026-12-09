import importlib.util
import sys
import unittest
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, call, patch


class SyntheticQueryDeadlockError(Exception):
    pass


class SyntheticMissingDocument(Exception):
    pass


class TestRecoveryMigration(unittest.TestCase):
    def setUp(self):
        self.frappe = Mock()
        self.frappe._ = str
        self.frappe.DoesNotExistError = SyntheticMissingDocument
        self.frappe.QueryDeadlockError = SyntheticQueryDeadlockError
        self.frappe.throw.side_effect = self.raise_validation
        self.frappe.db.get_value.return_value = None
        self.frappe.db.get_values.return_value = []
        self.frappe.db.exists.side_effect = lambda doctype, *_args: doctype == "Currency"
        self.frappe.get_doc.return_value.precision.return_value = 2
        self.validate_officer = Mock()
        self.normalize_exclusions = Mock(side_effect=lambda _doctype, value: value.strip())
        recovery = SimpleNamespace(
            ACCOUNT="Account", COMMITMENT="Commitment", FOLLOW_UP="Follow Up", SETTINGS="Settings", SCHEDULE="Schedule",
            OUTCOMES={"No Answer": (), "Promised": ()}, PRIORITIES={"Normal", "Urgent"}, _amount=Mock(return_value=50.0),
            _validate_officer=self.validate_officer,
            _normalize_exclusions=self.normalize_exclusions,
            _account_key=lambda company, customer: f"{company}/{customer}",
        )
        spec = importlib.util.spec_from_file_location(
            "_recovery_migration", Path(__file__).with_name("recovery_migration.py"),
        )
        self.module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe, "frappe.utils": SimpleNamespace(getdate=lambda value: value if isinstance(value, date) else date.fromisoformat(value)),
            "posawesome.posawesome.api.recovery": recovery,
            "posawesome.posawesome.api.recovery_allocation": SimpleNamespace(ALLOCATION="Allocation", _receipt_capacity=Mock()),
        }):
            spec.loader.exec_module(self.module)
        self.manifest = {
            "version": 1, "company": "Company A", "source": "synthetic-export",
            "settings": [{"name": "SETTINGS-A", "company": "Company A", "exclude_internal": 1}],
            "accounts": [{"name": "ACCOUNT-A", "company": "Company A", "customer": "CUSTOMER",
                          "priority": "Critical", "assigned_user": "officer"}],
            "follow_ups": [{"name": "FOLLOW-A", "company": "Company A", "customer": "CUSTOMER",
                            "recovery_account": "ACCOUNT-A", "outcome": "No Response"}],
        }
        self.frappe.db.get_value.side_effect = lambda doctype, *_args, **_kwargs: 1 if doctype == "User" else None

    @staticmethod
    def raise_validation(message):
        raise ValueError(message)

    def test_invalid_json_reports_location_without_loading_documents(self):
        for operation in (self.module.import_legacy_export, self.module.reconcile_legacy_export):
            with self.assertRaisesRegex(ValueError, "line 2, column 1"):
                operation('{\n,}')
        self.frappe.get_doc.assert_not_called()
        self.frappe.db.savepoint.assert_not_called()

    def test_apply_locks_company_and_checks_current_settings_before_planning(self):
        self.frappe.db.get_value.return_value = 1
        self.frappe.db.get_value.side_effect = None
        with self.assertRaisesRegex(ValueError, "Disable native recovery"):
            self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.get_doc.assert_called_once_with("Company", "Company A", for_update=True)
        self.frappe.db.get_value.assert_called_once_with("Settings", "Company A", "enabled", for_update=True)
        self.frappe.db.savepoint.assert_not_called()

    def test_manifest_rejects_ambiguous_identity_before_loading_documents(self):
        with self.assertRaisesRegex(ValueError, "duplicate fields"):
            self.module.import_legacy_export(
                '{"version":1,"company":"Company A","source":"synthetic-export",'
                '"accounts":[{"name":"A","name":"B"}]}',
            )
        self.manifest["accounts"][0]["name"] = " "
        with self.assertRaisesRegex(ValueError, "source name"):
            self.module.import_legacy_export(self.manifest)
        self.manifest["version"] = True
        with self.assertRaisesRegex(ValueError, "version 1"):
            self.module.import_legacy_export(self.manifest)
        self.frappe.get_doc.assert_not_called()

    def test_nonfinite_values_cannot_enter_a_migration_fingerprint(self):
        for value in (float("nan"), float("inf"), float("-inf")):
            self.manifest["accounts"][0]["legacy_balance"] = value
            with self.assertRaisesRegex(ValueError, "finite numbers"):
                self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.db.savepoint.assert_not_called()
        self.frappe.get_doc.return_value.insert.assert_not_called()

    def test_malformed_manifest_text_is_rejected_before_document_lookup(self):
        self.manifest["follow_ups"][0]["remarks"] = chr(0xD800)
        for operation in (self.module.import_legacy_export, self.module.reconcile_legacy_export):
            with self.assertRaisesRegex(ValueError, "UTF-8 text"):
                operation(self.manifest)
            with patch.object(self.module.json, "loads", side_effect=RecursionError):
                with self.assertRaisesRegex(ValueError, "Invalid recovery export JSON"):
                    operation("{}")
        self.frappe.get_doc.assert_not_called()
        self.frappe.db.savepoint.assert_not_called()

    def test_invalid_source_references_are_rejected_before_document_lookup(self):
        row = self.manifest["follow_ups"][0]
        for reference in (["ACCOUNT-A"], True, " "):
            row["recovery_account"] = reference
            with self.assertRaisesRegex(ValueError, "Source reference recovery_account"):
                self.module.import_legacy_export(self.manifest)
        self.frappe.get_doc.assert_not_called()

    def test_filter_objects_cannot_be_used_as_destination_references(self):
        self.manifest["accounts"][0]["assigned_user"] = {"enabled": 1}
        for operation in (self.module.import_legacy_export, self.module.reconcile_legacy_export):
            with self.assertRaisesRegex(ValueError, "Destination reference assigned_user"):
                operation(self.manifest)
        self.frappe.get_doc.assert_not_called()
        self.frappe.db.get_value.assert_not_called()

    def test_mixed_company_batch_is_rejected_before_locking(self):
        self.manifest["follow_ups"][0]["company"] = "Company B"
        with self.assertRaisesRegex(ValueError, "different company"):
            self.module.import_legacy_export(self.manifest, apply=True)
        with self.assertRaisesRegex(ValueError, "different company"):
            self.module.reconcile_legacy_export(self.manifest)
        self.frappe.get_doc.assert_not_called()
        self.frappe.db.get_value.assert_not_called()

    def test_apply_can_require_the_reviewed_manifest(self):
        report = self.module.import_legacy_export(self.manifest)
        fingerprint = report["manifest_fingerprint"]
        self.frappe.get_doc.reset_mock()
        self.manifest["follow_ups"][0]["remarks"] = "Changed after review"
        with self.assertRaisesRegex(ValueError, "differs from the reviewed manifest"):
            self.module.import_legacy_export(self.manifest, apply=True, expected_fingerprint=fingerprint)
        with self.assertRaisesRegex(ValueError, "differs from the reviewed manifest"):
            self.module.reconcile_legacy_export(self.manifest, expected_fingerprint=fingerprint)
        self.frappe.get_doc.assert_not_called()
        self.frappe.db.savepoint.assert_not_called()
        del self.manifest["follow_ups"][0]["remarks"]
        applied = self.module.import_legacy_export(self.manifest, apply=True, expected_fingerprint=fingerprint)
        self.assertEqual(applied["manifest_fingerprint"], fingerprint)

    def test_apply_checks_current_native_account_before_inserting(self):
        self.frappe.db.get_value.side_effect = lambda doctype, *_args, **_kwargs: (
            1 if doctype == "User" else "EXISTING" if doctype == "Account" else None
        )
        with self.assertRaisesRegex(ValueError, "native recovery account already exists"):
            self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.db.get_value.assert_called_with(
            "Account", {"account_key": "Company A/CUSTOMER"}, "name", for_update=True,
        )
        self.frappe.get_doc.return_value.insert.assert_not_called()

    def test_dry_run_validates_account_mapping_without_writes(self):
        report = self.module.import_legacy_export(self.manifest)
        self.assertTrue(report["dry_run"])
        self.assertEqual([row["action"] for row in report["records"]], ["create", "create", "create"])
        self.assertEqual([row["mapped_fields"] for row in report["records"]],
                         [{"enabled": 0}, {"priority": "Urgent"}, {"outcome": "No Answer"}])
        self.assertEqual(report["records"][-1]["source_account"], "ACCOUNT-A")
        self.validate_officer.assert_called_once_with("Company A", "CUSTOMER", "officer")
        self.frappe.get_doc.return_value.insert.assert_not_called()
        self.frappe.db.savepoint.assert_not_called()

    def test_import_bounds_active_targets_without_truncating_archived_history(self):
        row = {"target_scope": "Company", "target_status": "Active", "currency": "PKR",
               "from_date": "2024-01-01", "to_date": "2025-01-01", "target_amount": 50}
        self.assertEqual(self.module._target_row("Company A", row)["archived"], 0)
        row["to_date"] = "2025-01-02"
        with self.assertRaisesRegex(ValueError, "367 calendar days"):
            self.module._target_row("Company A", row)
        row["target_status"] = "Inactive"
        values = self.module._target_row("Company A", row)
        self.assertEqual(values["archived"], 1)
        self.assertEqual(values["ends_on"], date(2025, 1, 2))

    def test_structured_choice_fields_produce_validation_errors(self):
        account = self.manifest["accounts"][0]
        for priority in ([], {"value": "Normal"}, False):
            with self.assertRaisesRegex(ValueError, "supported priority"):
                self.module._account_row("Company A", {**account, "priority": priority})
        for status in (False, 0, [], {}):
            with self.assertRaisesRegex(ValueError, "legacy recovery account status"):
                self.module._account_row("Company A", {**account, "recovery_status": status})
        for status in (None, ""):
            self.assertEqual(self.module._account_status({"recovery_status": status}), "Active")
        target = {"target_scope": "Company", "target_status": "Active", "currency": "PKR",
                  "from_date": "2026-01-01", "to_date": "2026-01-02", "target_amount": 50}
        with self.assertRaisesRegex(ValueError, "target scope"):
            self.module._target_row("Company A", {**target, "target_scope": ["Company"]})
        with self.assertRaisesRegex(ValueError, "supported status"):
            self.module._target_row("Company A", {**target, "target_status": {"value": "Active"}})

    def test_settings_balance_defaults_only_for_blank_values(self):
        row = self.manifest["settings"][0]
        for value in (False, [], {}):
            row["minimum_balance"] = value
            with self.assertRaisesRegex(ValueError, "minimum balance"):
                self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.db.savepoint.assert_not_called()
        self.frappe.get_doc.return_value.insert.assert_not_called()
        for value in (None, "", 0, "0.00"):
            self.assertEqual(self.module._settings_row("Company A", {"minimum_balance": value})["minimum_outstanding"], 0)

    def test_settings_import_uses_native_exclusion_validation(self):
        row = {"excluded_customers": " CUSTOMER ", "excluded_customer_groups": " GROUP "}
        values = self.module._settings_row("Company A", row)
        self.assertEqual(values["excluded_customers"], "CUSTOMER")
        self.assertEqual(values["excluded_customer_groups"], "GROUP")
        self.assertEqual(values["enabled"], 0)
        self.assertEqual(self.normalize_exclusions.call_args_list, [
            call("Customer", " CUSTOMER "), call("Customer Group", " GROUP "),
        ])
        row["default_interval"] = 0
        with self.assertRaisesRegex(ValueError, "follow-up interval"):
            self.module._settings_row("Company A", row)

    def test_dry_run_rejects_ambiguous_and_invalid_source_dates(self):
        account = self.manifest["accounts"][0]
        for value in ("12/09/2026", "2026-02-29", "20261209", False):
            with self.subTest(value=value):
                account["next_followup_date"] = value
                with self.assertRaisesRegex(ValueError, "YYYY-MM-DD"):
                    self.module.import_legacy_export(self.manifest)
        self.frappe.db.savepoint.assert_not_called()
        self.frappe.get_doc.return_value.insert.assert_not_called()

    def test_inactive_legacy_account_does_not_import_a_pending_reminder(self):
        row = self.manifest["accounts"][0]
        row.update(recovery_status="On Hold", next_followup_date="2026-12-11")
        values = self.module._account_row("Company A", row)
        self.assertIsNone(values["next_follow_up"])
        self.assertEqual(values["account_key"], "Company A/CUSTOMER")
        self.assertIn('"next_followup_date": "2026-12-11"', self.module._audit(row))
        row["recovery_status"] = "Active"
        self.assertEqual(self.module._account_row("Company A", row)["next_follow_up"], date(2026, 12, 11))

    def test_invalid_child_scope_prevents_apply_before_any_write(self):
        self.manifest["follow_ups"][0]["customer"] = "OTHER"
        with self.assertRaisesRegex(ValueError, "different customer"):
            self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.get_doc.return_value.insert.assert_not_called()

    def test_legacy_refusal_and_other_outcomes_remain_distinct_in_history(self):
        row = self.manifest["follow_ups"][0]
        for outcome in ("Payment Refused", "Other"):
            row["outcome"] = outcome
            values = self.module._child_row("Company A", "follow_ups", row, {"customer": "CUSTOMER"})
            self.assertEqual(values["outcome"], outcome)
        row["outcome"] = ["Other"]
        with self.assertRaisesRegex(ValueError, "supported outcome"):
            self.module.import_legacy_export(self.manifest)
        self.frappe.db.savepoint.assert_not_called()

    def test_import_preserves_native_follow_up_and_assignment_history(self):
        self.frappe.db.exists.side_effect = lambda doctype, *_args: doctype in ("Currency", "User")
        self.manifest["follow_ups"][0].update(
            followup_datetime="2026-10-01 09:15:00", followup_by="officer",
        )
        self.manifest["assignments"] = [{
            "name": "ASSIGNMENT-A", "company": "Company A", "customer": "CUSTOMER",
            "recovery_account": "ACCOUNT-A", "new_officer": "officer",
            "reason": "Reassignment", "assigned_on": "2026-09-01T10:00:00", "assigned_by": "manager",
        }]
        self.module.import_legacy_export(self.manifest)
        self.frappe.db.set_value.assert_not_called()
        self.module.import_legacy_export(self.manifest, apply=True)
        assignment = next(
            kwargs for _, kwargs in self.frappe.get_doc.call_args_list
            if kwargs.get("doctype") == self.module.TYPES["assignments"]
        )
        self.assertIsNone(assignment["previous_officer"])
        self.assertEqual(assignment["officer"], "officer")
        target = self.frappe.get_doc.return_value.insert.return_value.name
        self.assertCountEqual(self.frappe.db.set_value.call_args_list, [
            call(self.module.TYPES["follow_ups"], target,
                 {"creation": datetime(2026, 10, 1, 9, 15), "owner": "officer"}, update_modified=False),
            call(self.module.TYPES["assignments"], target,
                 {"creation": datetime(2026, 9, 1, 10), "owner": "manager"}, update_modified=False),
        ])

    def test_history_requires_site_local_time_and_known_actor(self):
        row = self.manifest["follow_ups"][0]
        row["followup_datetime"] = "2026-10-01T09:15:00+00:00"
        with self.assertRaisesRegex(ValueError, "site-local"):
            self.module.import_legacy_export(self.manifest)
        row.update(followup_datetime="2026-10-01T09:15:00", followup_by="unknown")
        with self.assertRaisesRegex(ValueError, "known user"):
            self.module.import_legacy_export(self.manifest)
        self.frappe.db.savepoint.assert_not_called()

    def test_reversed_receipt_preflight_validates_audit_time(self):
        payment = Mock(name="receipt", company="Company A", party="CUSTOMER",
                       party_type="Customer", payment_type="Receive", docstatus=2,
                       paid_to_account_currency="PKR")
        payment.name = "RECEIPT"
        self.frappe.get_doc.return_value = payment
        self.frappe._dict.side_effect = SimpleNamespace
        self.frappe.db.exists.side_effect = lambda doctype, *_args: doctype == "User"
        commitment = {"values": {"currency": "PKR"}, "customer": "CUSTOMER", "officer": None}
        row = {"payment_entry": "RECEIPT", "allocation_status": "Reversed", "allocated_amount": 50,
               "allocation_reason": "Historical match", "reversal_reason": "Receipt cancelled",
               "reversed_by": "officer", "reversed_on": "2026-10-01"}
        with self.assertRaisesRegex(ValueError, "site-local"):
            self.module._allocation_row("Company A", row, commitment, "key", False)
        row["reversed_on"] = "2026-10-01 09:15:00"
        row.update(credited_officer="historical-officer", allocated_by="operator",
                   allocated_on="2026-09-30 09:15:00", reference_invoice="INVOICE")
        invoice = Mock(company="Company A", customer="CUSTOMER")
        self.frappe.get_doc.side_effect = lambda *args, **kwargs: (
            invoice if args == ("Sales Invoice", "INVOICE") else payment
        )
        commitment["officer"] = "current-officer"
        values, capacity = self.module._allocation_row("Company A", row, commitment, "key", False)
        self.assertEqual(values["reversed_at"], datetime(2026, 10, 1, 9, 15))
        self.assertEqual(values["credited_officer"], "historical-officer")
        self.assertEqual(self.module._history_metadata("allocations", row),
                         {"creation": datetime(2026, 9, 30, 9, 15), "owner": "operator"})
        self.assertIsNone(capacity)
        invoice.check_permission.assert_called_once_with("read")
        self.assertIn('"reference_invoice": "INVOICE"', self.module._audit(row))
        row["allocation_status"] = "Active"
        values, _ = self.module._allocation_row("Company A", row, commitment, "key", False, already_imported=True)
        self.assertEqual(values["reversed"], 0)
        payment.paid_to_account_currency = "USD"
        with self.assertRaisesRegex(ValueError, "commitment currency"):
            self.module._allocation_row("Company A", row, commitment, "key", False, already_imported=True)
        invoice.customer = "OTHER"
        with self.assertRaisesRegex(ValueError, "allocation invoice is outside"):
            self.module._allocation_row("Company A", row, commitment, "key", False)

    def test_write_failure_rolls_back_batch(self):
        inserted = SimpleNamespace(name="NATIVE-SETTINGS")
        self.frappe.get_doc.return_value.insert.side_effect = [
            inserted, RuntimeError("mapping insert failed"),
            inserted, RuntimeError("mapping insert failed"),
        ]
        for _ in range(2):
            with self.assertRaisesRegex(RuntimeError, "mapping insert failed"):
                self.module.import_legacy_export(self.manifest, apply=True)
        savepoints = [entry.args[0] for entry in self.frappe.db.savepoint.call_args_list]
        self.assertEqual(len(set(savepoints)), 2)
        self.assertEqual(self.frappe.db.rollback.call_args_list,
                         [call(save_point=savepoint) for savepoint in savepoints])
        self.frappe.db.commit.assert_not_called()

    def test_deadlock_preserves_the_database_error_after_savepoint_loss(self):
        insert = self.frappe.get_doc.return_value.insert
        insert.side_effect = [
            SimpleNamespace(name="NATIVE-SETTINGS"), SyntheticQueryDeadlockError("synthetic deadlock"),
        ]
        with self.assertRaisesRegex(SyntheticQueryDeadlockError, "synthetic deadlock"):
            self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.db.savepoint.assert_called_once()
        self.frappe.db.rollback.assert_not_called()
        self.frappe.db.commit.assert_not_called()

    def test_schedule_cursor_keeps_monthly_anchor(self):
        values = self.module._schedule_row({
            "frequency": "Monthly", "start_date": "2026-01-31",
            "generated_installments": 2, "last_generated_due_date": "2026-02-28",
            "agreement_status": "Active", "agreement_title": "Monthly", "currency": "PKR",
            "installment_amount": 50,
        })
        self.assertEqual(values["next_due_date"], date(2026, 3, 31))
        self.assertEqual(self.module._occurrence({
            "installment_number": 2, "scheduled_due_date": "2026-02-28",
        }, values), date(2026, 2, 28))
        values["ends_on"] = "2026-02-27"
        with self.assertRaisesRegex(ValueError, "after the schedule end date"):
            self.module._occurrence({
                "installment_number": 2, "scheduled_due_date": "2026-02-28",
            }, values)

    def test_schedule_rejects_out_of_bounds_legacy_cursor(self):
        row = {"frequency": "Monthly", "start_date": "2026-01-31", "end_date": "2026-02-27",
               "generated_installments": 2, "last_generated_due_date": "2026-02-28"}
        with self.assertRaisesRegex(ValueError, "after the schedule end date"):
            self.module._schedule_row(row)
        row.update(start_date="9999-12-31", end_date=None)
        with self.assertRaisesRegex(ValueError, "supported calendar"):
            self.module._schedule_row(row)
        for value in (0, False, ""):
            with self.subTest(interval=value):
                with self.assertRaisesRegex(ValueError, "Invalid schedule interval"):
                    self.module._schedule_row({**row, "frequency_interval": value})

    def test_imported_approval_and_expiry_states_do_not_generate_installments(self):
        row = {"frequency": "Monthly", "start_date": "2026-01-31",
               "agreement_title": "Monthly", "currency": "PKR", "installment_amount": 50}
        for state in ("Pending Approval", "Approved", "Rejected", "Expired"):
            with self.subTest(state=state):
                row.update(agreement_status=state, status_reason="Historical reason")
                values = self.module._schedule_row(row)
                self.assertEqual(values["stopped"], 1)
                self.assertEqual(values["stop_reason"], "Historical reason")
                self.assertIn(f'"agreement_status": "{state}"', self.module._audit(row))
        row.update(agreement_status="Rejected", status_reason=None, decision_reason="Terms declined",
                   decision_by="manager", decision_on="2026-01-15 12:00:00")
        self.assertEqual(self.module._schedule_row(row)["stop_reason"], "Terms declined")
        self.assertIn('"decision_by": "manager"', self.module._audit(row))
        self.assertIn('"decision_on": "2026-01-15 12:00:00"', self.module._audit(row))

    def test_later_schedule_batch_uses_mapped_account_scope_and_status(self):
        self.manifest = {
            "version": 1, "source": "synthetic-export", "company": "Company A",
            "schedules": [{"name": "SCHEDULE", "company": "Company A", "customer": "CUSTOMER",
                           "recovery_account": "ACCOUNT-A", "frequency": "Monthly", "currency": "PKR",
                           "start_date": "2026-01-31", "agreement_status": "Active",
                           "agreement_title": "Monthly", "installment_amount": 50}],
        }
        account = SimpleNamespace(name="NATIVE-ACCOUNT", company="Company A", customer="CUSTOMER")
        mapping = SimpleNamespace(target_doctype="Account", target_name=account.name,
                                  source_audit='{"customer":"CUSTOMER","recovery_status":"On Hold"}')
        default_doc = self.frappe.get_doc.return_value
        self.frappe.get_doc.side_effect = lambda *args, **kwargs: (
            account if args == ("Account", account.name) else default_doc
        )
        with patch.object(self.module, "_target", side_effect=[("schedule", None), ("account", mapping)]):
            self.module.import_legacy_export(self.manifest, apply=True)
        self.assertTrue(any(kwargs.get("account") == account.name and kwargs.get("stopped") == 1
                            for _, kwargs in self.frappe.get_doc.call_args_list))
        account.customer = self.manifest["schedules"][0]["customer"] = "OTHER"
        with patch.object(self.module, "_target", side_effect=[("schedule", None), ("account", mapping)]):
            with self.assertRaisesRegex(ValueError, "another company or customer"):
                self.module.import_legacy_export(self.manifest)

    def test_later_commitment_batch_uses_the_original_schedule_cursor(self):
        self.manifest["commitments"] = [{
            "name": "PROMISE", "company": "Company A", "customer": "CUSTOMER",
            "recovery_account": "ACCOUNT-A", "commitment_title": "Promise",
            "commitment_status": "Upcoming", "promised_date": "2026-02-28",
            "promised_amount": 50, "commitment_currency": "PKR", "recurring_agreement": "LEGACY",
            "installment_number": 2, "scheduled_due_date": "2026-02-28",
        }]
        self.manifest.pop("accounts")
        self.manifest.pop("follow_ups")
        doc = self.frappe.get_doc.return_value
        doc.name, doc.account, doc.company, doc.customer = "NATIVE", "NATIVE", "Company A", "CUSTOMER"
        doc.as_dict.return_value = {"starts_on": "2026-01-31", "frequency": "Monthly",
                                    "currency": "PKR", "next_index": 2}
        account = SimpleNamespace(target_doctype="Account", target_name="NATIVE", source_audit=None)
        schedule = SimpleNamespace(target_doctype="Schedule", target_name="NATIVE",
                                   source_audit='{"generated_installments":1}')
        mappings = [("settings", None), ("commitment", None), ("account", account), ("schedule", schedule)]
        with patch.object(self.module, "_target", side_effect=mappings):
            with self.assertRaisesRegex(ValueError, "outside the imported schedule cursor"):
                self.module.import_legacy_export(self.manifest, apply=True)
        doc.insert.assert_not_called()
        schedule.source_audit = None
        with patch.object(self.module, "_target", side_effect=mappings):
            report = self.module.import_legacy_export(self.manifest)
        self.assertEqual(report["records"][-1]["action"], "create")
        original_get_value = self.frappe.db.get_value.side_effect
        def get_value(doctype, filters, field, **kwargs):
            if doctype == "Commitment":
                self.assertEqual(filters, {"schedule": "NATIVE", "occurs_on": date(2026, 2, 28)})
                self.assertTrue(kwargs["for_update"])
                return "EXISTING-PROMISE"
            return original_get_value(doctype, filters, field, **kwargs)

        self.frappe.db.get_value.side_effect = get_value
        with patch.object(self.module, "_target", side_effect=mappings):
            with self.assertRaisesRegex(ValueError, "already exists for the schedule occurrence"):
                self.module.import_legacy_export(self.manifest, apply=True)
        doc.insert.assert_not_called()

    def test_schedule_stops_at_declared_installment_count(self):
        row = {"frequency": "Monthly", "start_date": "2026-01-31", "end_date": "2026-12-31",
               "agreement_title": "Monthly", "agreement_status": "Active", "currency": "PKR",
               "scheduled_installments": 2, "installment_amount": 50}
        row["holiday_policy"] = "Skip"
        values = self.module._schedule_row(row)
        with self.assertRaisesRegex(ValueError, "calendar exceptions"):
            self.module._schedule_row({**row, "excluded_holidays": "2026-02-28"})
        with self.assertRaisesRegex(ValueError, "supported recurrence"):
            self.module._schedule_row({**row, "frequency": ["Monthly"]})
        self.assertEqual(values["ends_on"], date(2026, 2, 28))
        self.assertEqual(values["stopped"], 0)
        every_two_months = self.module._schedule_row({**row, "frequency_interval": 2})
        self.assertEqual(every_two_months["ends_on"], date(2026, 3, 31))
        self.assertEqual(every_two_months["interval_months"], 2)
        self.assertIn('"generated_installments": 0', self.module._audit(row))
        self.assertIn('"generated_installments": 2',
                      self.module._audit({**row, "generated_installments": 2}))
        from posawesome.posawesome.api.recovery_schedule import occurrences_between

        self.assertEqual(list(occurrences_between(
            date(2026, 1, 31), "Monthly", None, 0, date(2026, 2, 1), date(2026, 6, 1),
            interval_months=2,
        )), [date(2026, 3, 31), date(2026, 5, 31)])
        stopped = self.module._schedule_row(row, account_active=False)
        self.assertEqual(stopped["stopped"], 1)
        self.assertEqual(stopped["stop_reason"], "Legacy recovery account was inactive.")
        row.update(agreement_model="Fixed Outstanding", agreement_amount=75)
        with self.assertRaisesRegex(ValueError, "adjusted installment"):
            self.module._schedule_row(row)
        row["generated_installments"] = 3
        with self.assertRaisesRegex(ValueError, "scheduled installment count"):
            self.module._schedule_row(row)

    def test_import_plans_receipt_locks_in_stable_order(self):
        self.manifest["commitments"] = [{
            "name": "PROMISE", "company": "Company A", "customer": "CUSTOMER",
            "recovery_account": "ACCOUNT-A", "commitment_title": "Promise",
            "commitment_status": "Pending", "promised_date": "2026-12-09",
            "promised_amount": 50, "commitment_currency": "PKR",
        }]
        self.manifest["allocations"] = [
            {"name": receipt, "payment_entry": receipt, "company": "Company A",
             "customer": "CUSTOMER", "commitment": "PROMISE"}
            for receipt in ("RECEIPT-B", "RECEIPT-A")
        ]
        with patch.object(self.module, "_allocation_row", return_value=({"reversed": 1, "amount": 10}, None)) as plan:
            self.module.import_legacy_export(self.manifest, apply=True)
        self.assertEqual([args[1]["payment_entry"] for args, _ in plan.call_args_list],
                         ["RECEIPT-A", "RECEIPT-B"])
        self.assertTrue(all(args[4] for args, _ in plan.call_args_list))

    def test_received_amount_uses_destination_field_precision(self):
        values = {"amount": 50, "currency": "PKR"}
        self.assertEqual(self.module._received_amount(values, "12.340"), Decimal("12.34"))
        self.frappe.get_doc.return_value.precision.assert_called_once_with("received_amount")
        with self.assertRaisesRegex(ValueError, "destination field precision"):
            self.module._received_amount(values, "12.345")
        with self.assertRaisesRegex(ValueError, "received amount is invalid"):
            self.module._received_amount(values, False)

    def test_capacity_failure_identifies_receipt_before_writing(self):
        self.manifest["commitments"] = [{
            "name": "PROMISE", "company": "Company A", "customer": "CUSTOMER",
            "recovery_account": "ACCOUNT-A", "commitment_title": "Promise",
            "commitment_status": "Partially Paid", "promised_date": "2026-12-12",
            "promised_amount": 50, "received_amount": 20, "commitment_currency": "PKR",
        }]
        self.manifest["allocations"] = [{
            "name": "ALLOCATION", "company": "Company A", "customer": "CUSTOMER",
            "commitment": "PROMISE", "payment_entry": "RECEIPT",
        }]
        self.frappe.db.get_values.return_value = [(Decimal("35"),)]
        values = {"payment_entry": "RECEIPT", "amount": 20, "reversed": 0}
        with patch.object(self.module, "_allocation_row", return_value=(values, Decimal("50"))):
            with self.assertRaisesRegex(ValueError, "remaining capacity of Payment Entry RECEIPT"):
                self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.db.savepoint.assert_not_called()
        self.frappe.get_doc.return_value.insert.assert_not_called()

    def test_paid_commitment_without_matching_allocations_is_rejected(self):
        self.manifest["commitments"] = [{
            "name": "COMMITMENT-A", "company": "Company A", "customer": "CUSTOMER",
            "recovery_account": "ACCOUNT-A", "commitment_title": "Promise",
            "commitment_status": "Partially Paid", "promised_date": "2026-12-07",
            "promised_amount": 50, "received_amount": 25, "commitment_currency": "PKR",
        }]
        with self.assertRaisesRegex(ValueError, "must reconcile"):
            self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.get_doc.return_value.insert.assert_not_called()

    def test_snapshot_rebuilds_expected_cash_and_rejects_out_of_window_rows(self):
        self.frappe.db.exists.side_effect = None
        self.frappe.db.exists.return_value = True
        row = {
            "from_date": "2026-12-08", "to_date": "2026-12-09", "currency": "PKR",
            "generated_on": "2026-12-08 08:30:00", "generated_by": "officer",
            "snapshot_payload": {"rows": [
                {"date": "2026-12-09", "committed": "25", "recurring": 10, "expected_cash_in": 999},
                {"date": "2026-12-08", "committed": 5, "recurring": 0},
                {"date": "2026-12-09", "committed": 1, "recurring": 2},
            ], "overdue": [{"amount": 4}, {"amount": "2"}]},
        }
        import json

        data = json.loads(self.module._snapshot_row(row, "key")["forecast_data"])
        self.assertEqual([entry["expected_cash_in"] for entry in data["rows"]], [5, 38])
        self.assertEqual(data["overdue"], [{"amount": 6, "currency": "PKR"}])
        self.assertEqual(self.module._history_metadata("snapshots", row),
                         {"creation": datetime(2026, 12, 8, 8, 30), "owner": "officer"})
        row["snapshot_payload"]["rows"][0]["date"] = "2026-12-10"
        with self.assertRaisesRegex(ValueError, "outside"):
            self.module._snapshot_row(row, "key")

    def test_identical_apply_replay_has_no_inserts(self):
        mapped = {}
        for kind in ("settings", "accounts", "follow_ups"):
            row = self.manifest[kind][0]
            key = self.module._digest(["Company A", "synthetic-export", kind, row["name"]])
            mapped[key] = SimpleNamespace(
                fingerprint=self.module._digest(row), target_doctype=self.module.TYPES[kind],
                target_name=f"NATIVE-{row['name']}",
            )

        settings_company = "Company A"

        def get_value(doctype, filters, *args, **kwargs):
            if doctype == "Settings" and args == ("company",):
                self.assertEqual(filters, "NATIVE-SETTINGS-A")
                self.assertTrue(kwargs["for_update"])
                return settings_company
            if doctype == "User":
                return 0
            if doctype == self.module.MIGRATION_RECORD:
                self.assertTrue(kwargs["for_update"])
                self.assertEqual(filters["company"], "Company A")
                return mapped.get(filters["source_key"])
            if args == ("name",) and filters in {row.target_name for row in mapped.values()}:
                self.assertTrue(kwargs["for_update"])
                return filters
            return None

        self.frappe.db.get_value.side_effect = get_value
        self.frappe.db.exists.side_effect = None
        self.frappe.db.exists.return_value = True
        mapped_account = SimpleNamespace(company="Company A", customer="CUSTOMER")
        default_doc = self.frappe.get_doc.return_value
        default_doc.account = "NATIVE-ACCOUNT-A"
        default_doc.commitment = None
        self.frappe.get_doc.side_effect = lambda *args, **kwargs: (
            mapped_account if args == ("Account", "NATIVE-ACCOUNT-A") and kwargs.get("for_update") else default_doc
        )
        report = self.module.import_legacy_export(self.manifest, apply=True)
        self.assertEqual([row["action"] for row in report["records"]], ["exists"] * 3)
        self.frappe.get_doc.return_value.insert.assert_not_called()
        self.validate_officer.assert_not_called()
        settings_company = "Company B"
        with self.assertRaisesRegex(ValueError, "SETTINGS-A belongs to another company"):
            self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.get_doc.return_value.insert.assert_not_called()
        settings_company = "Company A"
        mapped_account.customer = "OTHER"
        with self.assertRaisesRegex(ValueError, "another company or customer"):
            self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.get_doc.return_value.insert.assert_not_called()
        mapped_account.customer = "CUSTOMER"
        default_doc.account = "WRONG-ACCOUNT"
        with self.assertRaisesRegex(ValueError, "different native account"):
            self.module.import_legacy_export(self.manifest, apply=True)
        default_doc.account = "NATIVE-ACCOUNT-A"
        default_doc.commitment = "NATIVE-PROMISE"
        with self.assertRaisesRegex(ValueError, "source promise.*linked follow-up"):
            self.module.import_legacy_export(self.manifest, apply=True)
        self.frappe.get_doc.return_value.insert.assert_not_called()
        default_doc.commitment = None
        duplicate = {**self.manifest["follow_ups"][0], "name": "FOLLOW-B"}
        key = self.module._digest(["Company A", "synthetic-export", "follow_ups", duplicate["name"]])
        mapped[key] = SimpleNamespace(fingerprint=self.module._digest(duplicate), target_doctype="Follow Up",
                                      target_name="NATIVE-FOLLOW-A")
        self.manifest["follow_ups"].append(duplicate)
        with self.assertRaisesRegex(ValueError, "same native record"):
            self.module.import_legacy_export(self.manifest, apply=True)
        self.manifest["follow_ups"].pop()
        self.manifest["follow_ups"][0]["remarks"] = "Changed export"
        with self.assertRaisesRegex(ValueError, "source row changed"):
            self.module.import_legacy_export(self.manifest, apply=True)

    def test_superseded_commitment_retains_closed_state_and_source_audit(self):
        row = {"name": "PROMISE", "customer": "CUSTOMER", "commitment_status": "Superseded",
               "commitment_title": "Promise", "commitment_currency": "PKR", "promised_date": "2026-12-12",
               "commitment_datetime": "2026-12-01 09:00:00", "promised_amount": 50, "remarks": "Revised terms"}
        values = self.module._child_row("Company A", "commitments", row, {"customer": "CUSTOMER"})
        self.assertEqual(values["state"], "Rescheduled")
        self.assertEqual(self.module._history_metadata("commitments", row),
                         {"creation": datetime(2026, 12, 1, 9)})
        self.assertIn('"commitment_status": "Superseded"', self.module._audit(row))
        self.assertIn('"remarks": "Revised terms"', self.module._audit(row))

    def test_mapped_commitment_can_replay_after_invoice_cancellation(self):
        invoice = Mock(company="Company A", customer="CUSTOMER", docstatus=2)
        self.frappe.get_doc.return_value = invoice
        row = {"customer": "CUSTOMER", "commitment_status": "Upcoming", "commitment_title": "Promise",
               "commitment_currency": "PKR", "promised_date": "2026-12-12",
               "promised_amount": 50, "purpose_invoice": "INVOICE"}
        parent = {"customer": "CUSTOMER"}
        with self.assertRaisesRegex(ValueError, "linked invoice"):
            self.module._child_row("Company A", "commitments", row, parent)
        values = self.module._child_row("Company A", "commitments", row, parent, already_imported=True)
        self.assertEqual(values["sales_invoice"], "INVOICE")
        invoice.customer = "OTHER"
        with self.assertRaisesRegex(ValueError, "linked invoice"):
            self.module._child_row("Company A", "commitments", row, parent, already_imported=True)

    def test_import_links_promise_to_its_source_follow_up(self):
        self.manifest["follow_ups"][0]["outcome"] = "Promise to Pay"
        self.manifest["commitments"] = [{
            "name": "PROMISE-A", "company": "Company A", "customer": "CUSTOMER",
            "recovery_account": "ACCOUNT-A", "source_followup": "FOLLOW-A",
            "commitment_title": "Promise", "commitment_status": "Upcoming",
            "promised_date": "2026-12-12", "promised_amount": 50, "commitment_currency": "PKR",
        }]
        original = self.frappe.get_doc.return_value

        def get_doc(*args, **kwargs):
            if args:
                return original
            doc = Mock()
            doc.insert.return_value = SimpleNamespace(name=f"NATIVE-{kwargs['doctype']}")
            return doc

        self.frappe.get_doc.side_effect = get_doc
        self.module.import_legacy_export(self.manifest, apply=True)
        written = [
            call.kwargs for call in self.frappe.get_doc.call_args_list
            if call.kwargs.get("doctype") == "Follow Up"
        ]
        self.assertEqual(len(written), 1)
        self.assertEqual(written[0]["commitment"], "NATIVE-Commitment")
        self.assertEqual(written[0]["account"], "NATIVE-Account")

    def test_reconciliation_preserves_currency_and_exact_decimal_totals(self):
        from decimal import Decimal

        commitments = {
            "P1": {"values": {"currency": "PKR", "amount": "10.05"},
                   "received": Decimal("7.50"), "matched": Decimal("7.50")},
            "P2": {"values": {"currency": "PKR", "amount": "0.15"},
                   "received": Decimal("0.05"), "matched": Decimal("0.05")},
            "P3": {"values": {"currency": "USD", "amount": 2},
                   "received": Decimal(0), "matched": Decimal(0)},
        }
        self.assertEqual(self.module._reconciliation(commitments, [
            {"action": "exists"}, {"action": "create"}, {"action": "create"},
        ]), {
            "counts": {"create": 2, "exists": 1},
            "currencies": [
                {"currency": "PKR", "promised": "10.20", "received": "7.55", "active_allocated": "7.55"},
                {"currency": "USD", "promised": "2", "received": "0", "active_allocated": "0"},
            ],
        })

    def test_reconciliation_compares_schedule_calendar_independently_of_cursor(self):
        row = {"name": "SOURCE-SCHEDULE", "company": "Company A", "customer": "CUSTOMER",
               "recovery_account": "SOURCE-ACCOUNT", "frequency": "Monthly", "frequency_interval": 2,
               "start_date": "2026-12-09", "scheduled_installments": 2, "currency": "PKR",
               "agreement_title": "Monthly", "agreement_status": "Active", "installment_amount": 50}
        manifest = {"version": 1, "source": "synthetic-export", "company": "Company A", "schedules": [row]}
        schedule = SimpleNamespace(account="ACCOUNT", frequency="Monthly", starts_on="2026-12-09",
                                   ends_on=date(2027, 2, 9), interval_days=0, interval_months=2, next_index=2,
                                   purpose="Monthly", currency="PKR", amount=Decimal("50.00"))
        account = SimpleNamespace(company="Company A", customer="CUSTOMER")
        mappings = [
            ("schedule", SimpleNamespace(target_doctype="Schedule", target_name="SCHEDULE",
                                          fingerprint=self.module._digest(row))),
            ("account", SimpleNamespace(target_doctype="Account", target_name="ACCOUNT")),
        ]
        for interval, amount, differences in ((2, Decimal("50.00"), []), (1, Decimal("75.00"), [
            {"source": "SOURCE-SCHEDULE", "target": "SCHEDULE", "fields": ["interval_months", "amount"]},
        ])):
            schedule.interval_months, schedule.amount = interval, amount
            self.frappe.get_doc.side_effect = [Mock(), schedule, account, Mock()]
            with patch.object(self.module, "_target", side_effect=mappings):
                report = self.module.reconcile_legacy_export(manifest)
            self.assertEqual(report["different_schedules"], differences)

    def test_reconciliation_reports_account_changes_without_revalidating_historical_officer(self):
        row = self.manifest["accounts"][0]
        row.update(recovery_status="On Hold", next_followup_date="2026-12-31")
        manifest = {"version": 1, "source": self.manifest["source"], "company": row["company"], "accounts": [row]}
        mapping = SimpleNamespace(target_doctype="Account", target_name="NATIVE-ACCOUNT",
                                  fingerprint=self.module._digest(row))
        doc = self.frappe.get_doc.return_value
        doc.company, doc.customer = row["company"], row["customer"]
        doc.officer, doc.priority, doc.next_follow_up = "officer", "Urgent", None
        with patch.object(self.module, "_target", return_value=("key", mapping)):
            self.assertEqual(self.module.reconcile_legacy_export(manifest)["different_accounts"], [])
            doc.officer, doc.next_follow_up = "replacement", date(2026, 12, 31)
            report = self.module.reconcile_legacy_export(manifest)
        self.assertEqual(report["different_accounts"], [
            {"source": "ACCOUNT-A", "target": "NATIVE-ACCOUNT", "fields": ["officer", "next_follow_up"]},
        ])
        self.validate_officer.assert_not_called()

    def test_reconciliation_checks_nonfinancial_mapping_targets(self):
        row = self.manifest["settings"][0]
        self.manifest = {"version": 1, "source": "synthetic-export", "company": "Company A", "settings": [row]}
        mapped = SimpleNamespace(target_doctype="Settings", target_name="Company A", fingerprint=self.module._digest(row))
        with patch.object(self.module, "_target", return_value=("key", mapped)):
            self.frappe.get_doc.side_effect = [Mock(), SyntheticMissingDocument]
            with self.assertRaisesRegex(ValueError, "target.*SETTINGS-A.*missing"):
                self.module.reconcile_legacy_export(self.manifest)
            self.frappe.get_doc.side_effect = None
            self.frappe.get_doc.return_value.company = "Company B"
            with self.assertRaisesRegex(ValueError, "another company"):
                self.module.reconcile_legacy_export(self.manifest)
            self.frappe.get_doc.return_value.company = "Company A"
            settings = {"exclude_internal_customers": 1, "follow_up_interval_days": 1,
                        "minimum_outstanding": 0, "enabled": 1}
            self.frappe.get_doc.return_value.get.side_effect = settings.get
            result = self.module.reconcile_legacy_export(self.manifest)
            self.assertEqual(result["different_settings"], [])
            settings.update(follow_up_interval_days=7, excluded_customer_groups="ADDED GROUP")
            drift = self.module.reconcile_legacy_export(self.manifest)
            self.assertEqual(drift["different_settings"], [
                {"source": "SETTINGS-A", "target": "Company A",
                 "fields": ["follow_up_interval_days", "excluded_customer_groups"]},
            ])
        self.assertEqual(result["mapped_records"], {"settings": 1})
        self.assertEqual(result["manifest_fingerprint"], self.module._digest(self.manifest))
        self.frappe.get_all.assert_not_called()
        self.frappe.db.set_value.assert_not_called()

    def test_reconciliation_rejects_target_reassigned_to_another_officer(self):
        row = {"name": "TARGET-A", "company": "Company A", "target_scope": "Officer", "assigned_user": "officer",
               "from_date": "2026-12-01", "to_date": "2026-12-31", "currency": "PKR",
               "target_amount": 50, "target_status": "Active"}
        manifest = {"version": 1, "source": "synthetic-export", "company": "Company A", "targets": [row]}
        mapping = SimpleNamespace(target_doctype=self.module.TYPES["targets"], target_name="TARGET",
                                  fingerprint=self.module._digest(row))
        doc = self.frappe.get_doc.return_value
        doc.company, doc.scope, doc.customer, doc.officer = "Company A", "Officer", None, "other"
        self.frappe.db.exists.side_effect = lambda *_args: True
        with patch.object(self.module, "_target", return_value=("target", mapping)):
            with self.assertRaisesRegex(ValueError, "differs from its source scope"):
                self.module.reconcile_legacy_export(manifest)
            doc.officer = "officer"
            doc.starts_on, doc.ends_on = date(2026, 12, 1), date(2026, 12, 31)
            doc.currency, doc.amount, doc.archived = "PKR", 50, 0
            report = self.module.reconcile_legacy_export(manifest)
            self.assertEqual(report["mapped_records"], {"targets": 1})
            self.assertEqual(report["different_targets"], [])
            doc.ends_on, doc.amount, doc.archived = date(2026, 12, 28), 25, 1
            report = self.module.reconcile_legacy_export(manifest)
        self.assertEqual(report["different_targets"], [
            {"source": "TARGET-A", "target": "TARGET", "fields": ["ends_on", "amount", "archived"]},
        ])

    def test_reconciliation_rejects_follow_up_on_wrong_mapped_account(self):
        row = self.manifest["follow_ups"][0]
        self.manifest.pop("settings")
        self.manifest.pop("accounts")
        follow_up = SimpleNamespace(target_doctype="Follow Up", target_name="FOLLOW",
                                   fingerprint=self.module._digest(row))
        account = SimpleNamespace(target_doctype="Account", target_name="EXPECTED")
        self.frappe.get_doc.return_value.account = "OTHER"
        self.frappe.db.exists.side_effect = lambda *_args: True
        with patch.object(self.module, "_target", side_effect=[("follow", follow_up), ("account", account)]):
            with self.assertRaisesRegex(ValueError, "different mapped recovery account"):
                self.module.reconcile_legacy_export(self.manifest)
        self.frappe.db.set_value.assert_not_called()

    def test_reconciliation_compares_normalized_follow_up_fields(self):
        row = self.manifest["follow_ups"][0]
        row.update(next_followup_date="2026-12-31", remarks="Source remarks")
        self.manifest.pop("settings")
        self.manifest.pop("accounts")
        follow_up = SimpleNamespace(target_doctype="Follow Up", target_name="FOLLOW",
                                   fingerprint=self.module._digest(row))
        account_mapping = SimpleNamespace(target_doctype="Account", target_name="ACCOUNT")
        mappings = [("follow", follow_up), ("account", account_mapping)]
        native = SimpleNamespace(account="ACCOUNT", commitment=None, outcome="No Answer",
                                 next_follow_up=date(2026, 12, 31), remarks="Source remarks")
        account = SimpleNamespace(company="Company A", customer="CUSTOMER")
        self.frappe.get_doc.side_effect = [Mock(), native, account]
        with patch.object(self.module, "_target", side_effect=mappings):
            self.assertEqual(self.module.reconcile_legacy_export(self.manifest)["different_follow_ups"], [])
        native.outcome, native.next_follow_up, native.remarks = "Completed", None, "Edited remarks"
        self.frappe.get_doc.side_effect = [Mock(), native, account]
        with patch.object(self.module, "_target", side_effect=mappings):
            report = self.module.reconcile_legacy_export(self.manifest)
        self.assertEqual(report["different_follow_ups"], [
            {"source": "FOLLOW-A", "target": "FOLLOW", "fields": ["outcome", "next_follow_up", "remarks"]},
        ])

    def test_reconciliation_requires_source_promise_for_linked_follow_up(self):
        row = self.manifest["follow_ups"][0]
        row["outcome"] = "Promise to Pay"
        self.manifest.pop("settings")
        self.manifest.pop("accounts")
        follow_up = SimpleNamespace(target_doctype="Follow Up", target_name="FOLLOW",
                                   fingerprint=self.module._digest(row))
        account_mapping = SimpleNamespace(target_doctype="Account", target_name="ACCOUNT")
        native = SimpleNamespace(account="ACCOUNT", commitment="PROMISE", outcome="Promised",
                                 next_follow_up=None, remarks=None)
        account = SimpleNamespace(company="Company A", customer="CUSTOMER")
        self.frappe.get_doc.side_effect = [Mock(), native, account]
        with patch.object(self.module, "_target", side_effect=[("follow", follow_up), ("account", account_mapping)]):
            with self.assertRaisesRegex(ValueError, "source promise.*FOLLOW-A"):
                self.module.reconcile_legacy_export(self.manifest)
        self.frappe.db.set_value.assert_not_called()

    def test_reconciliation_reports_assignment_and_snapshot_changes(self):
        company, source = self.manifest["company"], self.manifest["source"]
        common = {"company": company, "customer": "CUSTOMER", "recovery_account": "SOURCE-ACCOUNT"}
        assignment = {**common, "name": "SOURCE-ASSIGNMENT", "new_officer": "officer", "reason": "Assigned"}
        snapshot = {**common, "name": "SOURCE-SNAPSHOT", "from_date": "2026-12-09", "to_date": "2026-12-31",
                    "currency": "PKR", "snapshot_payload": {"rows": [], "overdue": []}}
        manifest = {"version": 1, "company": company, "source": source,
                    "assignments": [assignment], "snapshots": [snapshot]}
        mappings = {
            ("accounts", "SOURCE-ACCOUNT"): SimpleNamespace(target_doctype="Account", target_name="ACCOUNT"),
        }
        for kind, row in (("assignments", assignment), ("snapshots", snapshot)):
            mappings[kind, row["name"]] = SimpleNamespace(
                target_doctype=self.module.TYPES[kind], target_name=kind,
                fingerprint=self.module._digest(row),
            )
        self.frappe.db.exists.side_effect = lambda doctype, *_args: doctype in {"Currency", "User"}
        native_assignment = Mock(account="ACCOUNT", get={"officer": "officer", "reason": "Changed"}.get)
        native_snapshot = Mock(account="ACCOUNT", forecast_data="{", get={
            "as_of_date": date(2026, 12, 9), "through_date": date(2026, 12, 31),
        }.get)
        native_snapshot.fingerprint = self.module._digest([company, source, "snapshots", snapshot["name"]])
        account = SimpleNamespace(company=company, customer="CUSTOMER")
        self.frappe.get_doc.side_effect = [Mock(), native_assignment, account, native_snapshot, account]
        with patch.object(self.module, "_target", side_effect=lambda c, s, k, n: ("key", mappings[k, n])):
            report = self.module.reconcile_legacy_export(manifest)
        self.assertEqual(report["different_assignments"], [
            {"source": "SOURCE-ASSIGNMENT", "target": "assignments", "fields": ["reason"]},
        ])
        self.assertEqual(report["different_snapshots"], [
            {"source": "SOURCE-SNAPSHOT", "target": "snapshots", "fields": ["forecast_data"]},
        ])

    def test_persisted_report_flags_changed_fulfillment_after_import(self):
        row = {
            "name": "PROMISE-A", "company": "Company A", "customer": "CUSTOMER",
            "promised_amount": "50", "received_amount": "0", "commitment_currency": "PKR",
            "promised_date": "2026-12-12", "commitment_status": "Upcoming", "purpose_description": " Promise ",
        }
        self.manifest = {"version": 1, "source": "synthetic-export", "company": "Company A", "commitments": [row]}
        native = SimpleNamespace(name="PROMISE", account="ACCOUNT", currency="PKR", amount=50,
                                 received_amount=10, due_date=date(2026, 12, 12), state="Open",
                                 occurs_on=None, schedule=None, sales_invoice=None, purpose="Promise")
        account = SimpleNamespace(company="Company A", customer="CUSTOMER")
        self.frappe.get_doc.side_effect = [Mock(), native, account]
        self.frappe.db.get_values.return_value = [("ALLOCATION", "PROMISE", "ACCOUNT", 0, "PKR", 10)]
        mapped = SimpleNamespace(target_doctype="Commitment", target_name="PROMISE", fingerprint=self.module._digest(row))
        with patch.object(self.module, "_target", return_value=("key", mapped)):
            result = self.module.reconcile_legacy_export(self.manifest)
        self.assertEqual(result["different_commitments"], ["PROMISE"])
        self.assertEqual(result["commitment_difference_fields"], {"PROMISE": ["received", "matched"]})
        self.assertEqual(result["manifest"][0]["active_allocated"], "0")
        self.assertEqual(result["persisted"][0]["active_allocated"], "10")
        self.frappe.get_doc.side_effect = [Mock(), native, account]
        self.frappe.db.get_values.return_value.extend([
            ("USD-A", "PROMISE", "ACCOUNT", 0, "USD", 5), ("USD-B", "PROMISE", "ACCOUNT", 0, "USD", 2),
        ])
        with patch.object(self.module, "_target", return_value=("key", mapped)):
            result = self.module.reconcile_legacy_export(self.manifest)
        self.assertEqual(result["persisted"][0]["active_allocated"], "10")
        self.assertEqual(result["allocation_currency_mismatches"], [
            {"commitment": "PROMISE", "currency": "USD", "amount": "7"},
        ])
        self.assertIn("allocation_currency", result["commitment_difference_fields"]["PROMISE"])
        row["source_followup"] = "OMITTED-FOLLOW-UP"
        mapped.fingerprint = self.module._digest(row)
        self.frappe.get_doc.side_effect = [Mock(), native, account]
        with patch.object(self.module, "_target", return_value=("key", mapped)):
            with self.assertRaisesRegex(ValueError, "source follow-up"):
                self.module.reconcile_legacy_export(self.manifest)
        del row["source_followup"]
        row["recovery_account"] = "SOURCE-ACCOUNT"
        mapped.fingerprint = self.module._digest(row)
        self.frappe.get_doc.side_effect = [Mock(), native, account]
        other_account = SimpleNamespace(target_doctype="Account", target_name="OTHER-ACCOUNT")
        with patch.object(self.module, "_target", side_effect=[("key", mapped), ("account", other_account)]):
            with self.assertRaisesRegex(ValueError, "different mapped recovery account"):
                self.module.reconcile_legacy_export(self.manifest)
        self.frappe.db.set_value.assert_not_called()

    def test_reconciliation_flags_changed_receipt_and_credit_even_when_totals_match(self):
        promise = {"name": "SOURCE-PROMISE", "company": "Company A", "customer": "CUSTOMER",
                   "promised_amount": 50, "received_amount": 10,
                   "promised_date": "2026-12-12", "commitment_status": "Superseded",
                   "recurring_agreement": "SOURCE-SCHEDULE", "scheduled_due_date": "2026-12-10",
                   "purpose_invoice": "ORIGINAL-INVOICE", "commitment_title": " Promise "}
        receipt = {"name": "SOURCE-ALLOCATION", "company": "Company A", "commitment": promise["name"],
                   "customer": "CUSTOMER",
                   "payment_entry": "ORIGINAL-RECEIPT", "allocated_amount": 10, "allocation_status": "Active",
                   "credited_officer": "historical-officer", "allocation_reason": " Original reason "}
        self.manifest = {"version": 1, "source": "synthetic-export", "company": "Company A",
                         "commitments": [promise], "allocations": [receipt]}
        allocation = SimpleNamespace(name="ALLOCATION", commitment="PROMISE", account="ACCOUNT",
                                     payment_entry="OTHER-RECEIPT", currency="PKR", amount=10,
                                     reversed=0, credited_officer="current-officer", reason="Changed allocation reason")
        documents = [
            Mock(),
            SimpleNamespace(name="PROMISE", account="ACCOUNT", currency="PKR", amount=50,
                            received_amount=10, due_date=date(2026, 12, 12), state="Rescheduled",
                            occurs_on=date(2026, 12, 10), schedule="SCHEDULE", sales_invoice="ORIGINAL-INVOICE",
                            purpose="Promise"),
            SimpleNamespace(company="Company A", customer="CUSTOMER"),
            allocation,
        ]
        self.frappe.get_doc.side_effect = documents
        self.frappe.db.get_value.side_effect = lambda doctype, *_args: "ACCOUNT" if doctype == "Schedule" else None
        self.frappe.db.get_values.return_value = [("ALLOCATION", "PROMISE", "ACCOUNT", 0, "PKR", 10)]
        mappings = [
            ("promise", SimpleNamespace(target_doctype="Commitment", target_name="PROMISE",
                                        fingerprint=self.module._digest(promise),
                                        source_audit=self.module._audit(promise, resolved_currency="PKR"))),
            ("schedule", SimpleNamespace(target_doctype="Schedule", target_name="SCHEDULE")),
            ("allocation", SimpleNamespace(target_doctype="Allocation", target_name="ALLOCATION",
                                           fingerprint=self.module._digest(receipt))),
        ]
        with patch.object(self.module, "_target", side_effect=mappings):
            result = self.module.reconcile_legacy_export(self.manifest)
        self.assertEqual(result["different_commitments"], [])
        self.assertEqual(result["mapped_records"], {"allocations": 1, "commitments": 1})
        self.assertEqual(result["manifest"], result["persisted"])
        self.frappe.get_cached_value.assert_not_called()
        self.assertEqual(result["different_allocations"], [
            {"source": "SOURCE-ALLOCATION", "target": "ALLOCATION",
             "fields": ["payment_entry", "reason", "credited_officer"]},
        ])
        self.frappe.get_doc.side_effect = [*documents[:-1], SyntheticMissingDocument]
        with patch.object(self.module, "_target", side_effect=mappings):
            with self.assertRaisesRegex(ValueError, "target.*SOURCE-ALLOCATION.*missing"):
                self.module.reconcile_legacy_export(self.manifest)
        self.frappe.get_doc.side_effect = documents
        with patch.object(self.frappe.db, "get_value", return_value="OTHER-ACCOUNT"):
            with patch.object(self.module, "_target", side_effect=mappings):
                with self.assertRaisesRegex(ValueError, "schedule belongs to a different recovery account"):
                    self.module.reconcile_legacy_export(self.manifest)
        documents[1].schedule = "OTHER-SCHEDULE"
        documents[1].sales_invoice = "OTHER-INVOICE"
        documents[1].purpose = "Changed purpose"
        self.frappe.get_doc.side_effect = documents
        with patch.object(self.module, "_target", side_effect=mappings):
            result = self.module.reconcile_legacy_export(self.manifest)
        self.assertEqual(result["different_commitments"], ["PROMISE"])
        self.assertEqual(result["commitment_difference_fields"], {"PROMISE": ["schedule", "sales_invoice", "purpose"]})
        self.assertEqual(result["manifest"], result["persisted"])
        self.manifest["allocations"] = []
        self.frappe.get_doc.side_effect = documents
        with patch.object(self.module, "_target", side_effect=mappings):
            with self.assertRaisesRegex(ValueError, "received amount for source commitment SOURCE-PROMISE"):
                self.module.reconcile_legacy_export(self.manifest)
        self.manifest["allocations"] = [receipt]
        allocation.account = "OTHER"
        self.frappe.get_doc.side_effect = documents
        with patch.object(self.module, "_target", side_effect=mappings):
            with self.assertRaisesRegex(ValueError, "outside its source account or customer"):
                self.module.reconcile_legacy_export(self.manifest)
        allocation.account = "ACCOUNT"
        allocation.payment_entry = receipt["payment_entry"]
        allocation.credited_officer = receipt["credited_officer"]
        allocation.reason = "Original reason"
        allocation.reversed = 1
        allocation.reversed_by = "officer"
        allocation.reversed_at = datetime(2026, 12, 14, 10)
        allocation.reversal_reason = "Changed reason"
        receipt.update(allocation_status="Reversed", reversed_by="officer",
                       reversed_on="2026-12-14 10:00:00", reversal_reason="Original reason")
        promise["received_amount"] = documents[1].received_amount = 0
        documents[1].schedule = "SCHEDULE"
        documents[1].sales_invoice = "ORIGINAL-INVOICE"
        mappings[0][1].fingerprint = self.module._digest(promise)
        mappings[2][1].fingerprint = self.module._digest(receipt)
        self.frappe.get_doc.side_effect = documents
        self.frappe.db.get_values.return_value = [("ALLOCATION", "PROMISE", "ACCOUNT", 1, "PKR", 10)]
        with patch.object(self.module, "_target", side_effect=mappings):
            result = self.module.reconcile_legacy_export(self.manifest)
        self.assertEqual(result["different_allocations"][0]["fields"], ["reversal_reason"])
        self.manifest["allocations"] = []
        self.frappe.get_doc.side_effect = documents[:-1]
        self.frappe.db.get_values.return_value = [
            ("ALLOCATION", "PROMISE", "ACCOUNT", 1, "PKR", 10),
            ("LATER-ACTIVE", "PROMISE", "ACCOUNT", 0, "PKR", 5),
        ]
        with patch.object(self.module, "_target", side_effect=mappings[:2]):
            result = self.module.reconcile_legacy_export(self.manifest)
        self.assertEqual(result["persisted"][0]["active_allocated"], "5")
        self.assertEqual(result["unlisted_active_allocations"], [
            {"target": "LATER-ACTIVE", "commitment": "PROMISE"},
        ])
        self.assertEqual(result["unlisted_reversed_allocations"], [
            {"target": "ALLOCATION", "commitment": "PROMISE"},
        ])
        self.frappe.get_doc.side_effect = documents[:-1]
        self.frappe.db.get_values.return_value.append(("FOREIGN", "PROMISE", "OTHER-ACCOUNT", 0, "PKR", 1))
        self.frappe.get_all.reset_mock()
        with patch.object(self.module, "_target", side_effect=mappings[:2]):
            with self.assertRaisesRegex(ValueError, "different account from its commitment"):
                self.module.reconcile_legacy_export(self.manifest)
        self.frappe.get_all.assert_not_called()

    def test_commitment_occurrence_reports_overflow_from_persisted_schedule(self):
        schedule = {"starts_on": date.max, "frequency": "Daily", "next_index": 2}
        row = {"installment_number": 2, "scheduled_due_date": "9999-12-31"}
        with self.assertRaisesRegex(ValueError, "occurrence exceeds the supported schedule calendar"):
            self.module._occurrence(row, schedule)

    def test_migration_rejects_missing_or_reused_source_follow_up_before_document_reads(self):
        self.manifest["commitments"] = [
            {"name": "PROMISE-A", "company": "Company A", "source_followup": "FOLLOW-A"},
            {"name": "PROMISE-B", "company": "Company A", "source_followup": "FOLLOW-A"},
        ]
        for reference in ("FOLLOW-A", "OMITTED-FOLLOW-UP"):
            self.manifest["commitments"][1]["source_followup"] = reference
            for operation in (self.module.import_legacy_export, self.module.reconcile_legacy_export):
                with self.assertRaisesRegex(ValueError, "unique source follow-up.*PROMISE-B"):
                    operation(self.manifest)
        self.frappe.get_doc.assert_not_called()
        self.frappe.db.savepoint.assert_not_called()

    def test_migration_rejects_allocation_without_source_commitment_before_document_reads(self):
        manifest = {"version": 1, "source": "synthetic-export", "company": "Company A",
                    "allocations": [{"name": "SOURCE-ALLOCATION", "company": "Company A",
                                     "payment_entry": "RECEIPT"}]}
        for reference in (None, "OMITTED-PROMISE"):
            manifest["allocations"][0]["commitment"] = reference
            for operation in (self.module.import_legacy_export, self.module.reconcile_legacy_export):
                with self.assertRaisesRegex(ValueError, "source commitment.*SOURCE-ALLOCATION"):
                    operation(manifest)
        self.frappe.get_doc.assert_not_called()
        self.frappe.db.set_value.assert_not_called()

    def test_dry_run_rejects_missing_currency_before_inserting_any_record(self):
        self.frappe.db.exists.side_effect = lambda *_args: False
        self.manifest["commitments"] = [{
            "name": "PROMISE-A", "company": "Company A", "customer": "CUSTOMER",
            "recovery_account": "ACCOUNT-A", "commitment_currency": "MISSING",
        }]
        with self.assertRaisesRegex(ValueError, "existing Currency"):
            self.module.import_legacy_export(self.manifest)
        self.frappe.get_doc.return_value.insert.assert_not_called()
