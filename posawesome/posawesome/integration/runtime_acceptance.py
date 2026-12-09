"""Real ERPNext/Recovery acceptance. Never run against an installed production site.

Invoked with bench execute on a dedicated GitHub Actions site. No mocks, ledger
shortcuts, disabled document validation, or direct calls to cancellation hooks.
"""

import calendar
import copy
import json
import os
import unittest
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import frappe
from frappe.utils import getdate, today

from posawesome.posawesome.api import recovery as recovery
from posawesome.posawesome.api import recovery_allocation as allocation
from posawesome.posawesome.api import recovery_assignment as assignment
from posawesome.posawesome.api import recovery_automation as automation
from posawesome.posawesome.api import recovery_forecast as forecast
from posawesome.posawesome.api import recovery_migration as migration
from posawesome.posawesome.api import recovery_receivables as receivables
from posawesome.posawesome.api import recovery_report as report
from posawesome.posawesome.api import recovery_targets as targets


class RuntimeAcceptance(unittest.TestCase):
    def setUp(self):
        frappe.set_user("Administrator")
        self.day = getdate(today())
        self.token = uuid4().hex[:10]
        self.company = self.make_company("A")
        self.customer_group = frappe.get_doc(
            doctype="Customer Group", customer_group_name=f"Runtime Group {self.token}",
            parent_customer_group="All Customer Groups", is_group=0,
        ).insert().name
        self.territory = frappe.get_doc(
            doctype="Territory", territory_name=f"Runtime Territory {self.token}",
            parent_territory="All Territories", is_group=0,
        ).insert().name
        self.customer = self.make_customer("Customer")
        self.price_list = frappe.get_doc(
            doctype="Price List", price_list_name=f"Runtime Prices {self.token}",
            currency="USD", selling=1, enabled=1,
        ).insert().name
        self.officer = self.make_user("officer", [recovery.OFFICER_ROLE, "Accounts User"])
        self.other_officer = self.make_user("other", [recovery.OFFICER_ROLE, "Accounts User"])
        self.manager = self.make_user("manager", ["Accounts Manager", "System Manager", "Item Manager"])
        for user in (self.officer, self.other_officer, self.manager):
            frappe.get_doc(doctype="User Permission", user=user, allow="Company",
                           for_value=self.company).insert()
        self.account = None
        frappe.set_user(self.manager)

    def tearDown(self):
        frappe.set_user("Administrator")
        # The scheduler commits by design. Disable our company's opt-ins even on
        # failure so later scenarios cannot process a previous test's schedules.
        if frappe.db.exists(recovery.SETTINGS, self.company):
            frappe.db.set_value(recovery.SETTINGS, self.company, {
                "auto_generate_commitments": 0, "enable_follow_up_reminders": 0,
            })
        frappe.db.commit()

    def make_company(self, suffix):
        name = f"Runtime {self.token} {suffix}"
        company = frappe.get_doc(
            doctype="Company", company_name=name, abbr=f"{self.token}{suffix}",
            default_currency="USD", country="United States", chart_of_accounts="Standard",
        ).insert()
        year = str(self.day.year)
        if not frappe.db.exists("Fiscal Year", year):
            frappe.get_doc(doctype="Fiscal Year", year=year,
                           year_start_date=f"{year}-01-01", year_end_date=f"{year}-12-31").insert()
        return company.name

    def make_customer(self, suffix, disabled=0):
        return frappe.get_doc(
            doctype="Customer", customer_name=f"Runtime {self.token} {suffix}",
            customer_type="Company", customer_group=self.customer_group,
            territory=self.territory, disabled=disabled,
        ).insert().name

    def make_user(self, suffix, roles):
        user = frappe.get_doc(
            doctype="User", email=f"{self.token}.{suffix}@example.com",
            first_name=f"Runtime {suffix}", send_welcome_email=0,
            roles=[{"role": role} for role in roles],
        ).insert()
        return user.name

    def enable(self):
        recovery.set_company_settings(self.company, 1)
        self.account = recovery.enroll_customer(
            self.company, self.customer, officer=self.officer,
        )["account"]
        return self.account

    def invoice(self, amount=1000, customer=None):
        """Submit ordinary ERPNext non-stock Sales Invoice using a real chart."""
        customer = customer or self.customer
        item = frappe.get_doc(
            doctype="Item", item_code=f"Runtime Service {uuid4().hex[:10]}",
            item_name="Runtime acceptance service", item_group="Services",
            stock_uom="Nos", is_stock_item=0,
        ).insert()
        receivable = frappe.db.get_value("Account", {
            "company": self.company, "account_type": "Receivable", "is_group": 0,
        }, "name")
        income = frappe.db.get_value("Account", {
            "company": self.company, "root_type": "Income", "is_group": 0,
        }, "name")
        cost_center = frappe.get_cached_value("Company", self.company, "cost_center")
        invoice = frappe.get_doc(
            doctype="Sales Invoice", company=self.company, customer=customer,
            posting_date=self.day, due_date=self.day, currency="USD", conversion_rate=1,
            selling_price_list=self.price_list, price_list_currency="USD", plc_conversion_rate=1,
            debit_to=receivable, update_stock=0,
            items=[dict(item_code=item.name, qty=1, rate=amount,
                        income_account=income, cost_center=cost_center)],
        )
        invoice.set_missing_values()
        invoice.insert()
        invoice.submit()
        self.assertEqual(invoice.docstatus, 1)
        self.assertEqual(invoice.grand_total, amount)
        return invoice

    def receipt(self, invoice, amount):
        from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry

        cash = frappe.db.get_value("Account", {
            "company": self.company, "account_type": "Cash", "is_group": 0,
        }, "name")
        payment = get_payment_entry("Sales Invoice", invoice.name, bank_account=cash)
        payment.paid_amount = amount
        payment.received_amount = amount
        payment.references[0].allocated_amount = amount
        payment.reference_no = f"synthetic-{uuid4().hex[:10]}"
        payment.reference_date = self.day
        payment.insert()
        payment.submit()
        self.assertEqual(payment.docstatus, 1)
        return payment

    def promise(self, amount, invoice=None, due=None):
        return recovery.create_commitment(
            self.account, "Runtime obligation", amount, due or self.day,
            sales_invoice=invoice.name if invoice else None,
        )["commitment"]

    def accounting_state(self):
        """Compare complete persisted rows, including ledger cancellations and amounts."""
        return {
            doctype: frappe.get_all(doctype, filters={"company": self.company},
                                   fields=["*"], order_by="name", limit_page_length=0)
            for doctype in ("GL Entry", "Payment Ledger Entry", "Sales Invoice", "Payment Entry")
        }

    def ledger_balance(self, invoice):
        from erpnext.accounts.utils import get_balance_on

        return get_balance_on(account=invoice.debit_to, date=self.day,
                              party_type="Customer", party=self.customer, company=self.company)

    def recovery_state(self):
        return {doctype: frappe.get_all(doctype, fields=["*"], order_by="name", limit_page_length=0)
                for doctype in set(migration.TYPES.values())}

    def test_installation_configuration(self):
        import posawesome.hooks as hooks

        self.assertNotIn("payment_recovery", frappe.get_installed_apps())
        self.assertEqual(hooks.required_apps, ["erpnext"])
        names = frappe.get_all("DocType", filters={"name": ("like", "POSA Recovery %")}, pluck="name")
        self.assertEqual(len(names), 11)
        self.assertTrue(frappe.db.exists("Role", recovery.OFFICER_ROLE))
        for name in names:
            meta = frappe.get_meta(name)
            self.assertFalse(meta.permissions, name)
            indexes = frappe.db.sql(f"show index from `tab{name}`", as_dict=True)
            indexed = {row.Column_name for row in indexes}
            unique = {row.Column_name for row in indexes if not row.Non_unique}
            for field in meta.fields:
                if field.search_index or field.unique:
                    self.assertIn(field.fieldname, indexed, f"{name}.{field.fieldname}")
                if field.unique:
                    self.assertIn(field.fieldname, unique, f"unique {name}.{field.fieldname}")
            if name != recovery.SETTINGS:
                frappe.set_user(self.officer)
                self.assertFalse(frappe.has_permission(name, "read"), name)
                self.assertFalse(frappe.has_permission(name, "create"), name)
                frappe.set_user(self.manager)
                self.assertFalse(frappe.has_permission(name, "read"), name)
                self.assertFalse(frappe.has_permission(name, "create"), name)
                with self.assertRaises(frappe.PermissionError):
                    frappe.get_list(name, fields=["name"])
        settings = frappe.new_doc(recovery.SETTINGS)
        for field in ("enabled", "auto_generate_commitments", "enable_follow_up_reminders",
                      "enable_forecasting", "enable_behavioral_forecast", "enable_reassignment",
                      "match_single_invoice_receipts"):
            self.assertFalse(settings.get(field), field)
        with self.assertRaises(frappe.PermissionError):
            recovery.enroll_customer(self.company, self.customer)
        self.assertEqual(hooks.doc_events["Payment Entry"]["on_cancel"],
                         "posawesome.posawesome.api.recovery_allocation.on_receipt_cancel")
        for method in hooks.scheduler_events["hourly"]:
            self.assertIn(method, frappe.get_hooks("scheduler_events")["hourly"])
            self.assertTrue(frappe.db.exists("Scheduled Job Type", {"method": method}), method)

    def test_enrollment_follow_up_and_company_access(self):
        self.enable()
        self.assertEqual(recovery.enroll_customer(self.company, self.customer)["account"], self.account)
        self.assertEqual(frappe.db.count(recovery.ACCOUNT, {
            "company": self.company, "customer": self.customer,
        }), 1)
        frappe.set_user("Administrator")
        excluded = self.make_customer("Excluded")
        disabled = self.make_customer("Disabled", disabled=1)
        other_company = self.make_company("B")
        recovery.set_company_settings(other_company, 1)
        other_account = recovery.enroll_customer(other_company, self.customer)["account"]
        frappe.set_user(self.manager)
        recovery.set_company_settings(self.company, 1, excluded_customers=excluded)
        for customer in (excluded, disabled):
            with self.assertRaises(frappe.ValidationError):
                recovery.enroll_customer(self.company, customer)
        event = recovery.record_follow_up(
            self.account, "Promised", remarks="Synthetic call", next_follow_up=self.day,
            purpose="Agreed installment", amount=125, due_date=self.day + timedelta(days=2),
        )
        history = recovery.get_account_history(self.account)
        self.assertEqual(history["follow_ups"][0].name, event["follow_up"])
        self.assertEqual(history["follow_ups"][0].commitment, event["commitment"])
        row = recovery.list_commitments(self.account)[0]
        self.assertEqual((row.amount, getdate(row.due_date), row.status),
                         (125, self.day + timedelta(days=2), "Upcoming"))
        self.assertEqual(frappe.db.get_value(recovery.COMMITMENT, row.name, "account"), self.account)
        # A later site-level grant must not bypass the service's scope checks.
        frappe.set_user("Administrator")
        grant = frappe.get_doc(
            doctype="Custom DocPerm", parent=recovery.ACCOUNT, parenttype="DocType",
            parentfield="permissions", role="System Manager", permlevel=0,
            read=1, write=1, create=1,
        ).insert()
        frappe.clear_cache(doctype=recovery.ACCOUNT)
        from frappe import share

        share.add(recovery.ACCOUNT, self.account, user=self.manager, read=1, write=1, notify=0)
        try:
            frappe.set_user(self.manager)
            with self.assertRaises(frappe.PermissionError):
                frappe.get_list(recovery.ACCOUNT, fields=["name"])
            with self.assertRaises(frappe.PermissionError):
                frappe.get_doc(recovery.ACCOUNT, self.account).check_permission("read")
        finally:
            frappe.set_user("Administrator")
            share.remove(recovery.ACCOUNT, self.account, self.manager)
            frappe.delete_doc("Custom DocPerm", grant.name)
            frappe.clear_cache(doctype=recovery.ACCOUNT)
        frappe.set_user(self.officer)
        self.assertEqual(recovery.get_account_history(self.account)["account"]["officer"], self.officer)
        with self.assertRaises(frappe.PermissionError):
            recovery.get_account_history(other_account)
        with self.assertRaises(frappe.PermissionError):
            recovery.set_company_settings(self.company, 0)
        frappe.set_user(self.other_officer)
        with self.assertRaises(frappe.PermissionError):
            recovery.get_account_history(self.account)

    def test_accounting_receipts_allocations_and_standard_cancellation(self):
        self.enable()
        invoice = self.invoice()
        self.assertEqual(self.ledger_balance(invoice), 1000)
        self.assertEqual(receivables.get_outstanding_reconciliation(self.account)[0]["outstanding"], 1000)
        first = self.promise(200, invoice)
        second = self.promise(300, invoice)
        payment = self.receipt(invoice, 300)
        self.assertEqual(self.ledger_balance(invoice), 700)
        self.assertEqual(receivables.get_outstanding_reconciliation(self.account)[0]["outstanding"], 700)
        metrics = receivables.get_queue_page_metrics(self.company, [self.account])
        self.assertEqual(metrics["totals"][0]["received"], 300)
        self.assertEqual(metrics["totals"][0]["outstanding"], 700)
        before = self.accounting_state()
        request = dict(account=self.account, payment_entry=payment.name,
                       allocations={first: 100, second: 200}, request_id="split-1", reason="Synthetic match")
        match = allocation.allocate_receipt(**request)
        self.assertFalse(match["duplicate"])
        self.assertEqual(len(match["allocations"]), 2)
        replay = allocation.allocate_receipt(**request)
        self.assertTrue(replay["duplicate"])
        self.assertEqual(replay["allocations"], match["allocations"])
        with self.assertRaises(frappe.ValidationError):
            allocation.allocate_receipt(self.account, payment.name, {first: 1}, "overflow", "Receipt capacity")
        self.assertEqual(self.accounting_state(), before)
        self.assertEqual(frappe.db.get_value(recovery.COMMITMENT, first, "received_amount"), 100)
        payment2 = self.receipt(invoice, 700)
        before2 = self.accounting_state()
        with self.assertRaises(frappe.ValidationError):
            allocation.allocate_receipt(self.account, payment2.name, {first: 101}, "too-much", "Promise capacity")
        allocation.allocate_receipt(self.account, payment2.name,
                                    {first: 100, second: 100}, "finish", "Complete obligations")
        self.assertEqual({row.status for row in recovery.list_commitments(self.account)}, {"Completed"})
        self.assertEqual(self.accounting_state(), before2)
        self.assertEqual(frappe.db.get_value("Sales Invoice", invoice.name, "outstanding_amount"), 0)
        self.assertEqual(self.ledger_balance(invoice), 0)
        # Cancellation is deliberately performed as an accounting-only user with
        # Recovery disabled. The registered ERPNext event must unwind the matches.
        recovery.set_company_settings(self.company, 0)
        frappe.set_user("Administrator")
        accountant = self.make_user("accountant", ["Accounts Manager"])
        frappe.set_user(accountant)
        self.assertNotIn(recovery.OFFICER_ROLE, frappe.get_roles())
        frappe.get_doc("Payment Entry", payment.name).cancel()
        self.assertEqual(frappe.db.get_value("Payment Entry", payment.name, "docstatus"), 2)
        rows = frappe.get_all(allocation.ALLOCATION, filters={"payment_entry": payment.name}, fields=["*"])
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(row.reversed and row.reversed_by == accountant and row.reversed_at for row in rows))
        self.assertEqual(frappe.db.get_value(recovery.COMMITMENT, first, "received_amount"), 100)
        self.assertEqual(frappe.db.get_value(recovery.COMMITMENT, second, "received_amount"), 100)
        self.assertEqual(frappe.db.get_value("Sales Invoice", invoice.name, "outstanding_amount"), 300)
        self.assertEqual(self.ledger_balance(invoice), 300)
        self.assertEqual(frappe.db.get_value("Payment Entry", payment.name, "paid_amount"), 300)
        ledger = frappe.get_all("GL Entry", filters={"voucher_no": payment.name}, fields=["is_cancelled"])
        self.assertTrue(ledger)
        self.assertTrue(all(row.is_cancelled for row in ledger))

    def test_recurring_calendars_cursors_and_opt_in_jobs(self):
        self.enable()
        for frequency, days in (("Daily", 1), ("Weekly", 7), ("Custom", 3)):
            schedule = recovery.create_schedule(
                self.account, frequency, 25, self.day, frequency,
                interval_days=days if frequency == "Custom" else None,
            )["schedule"]
            through = self.day + timedelta(days=days * 2)
            generated = recovery.generate_schedule_commitments(self.account, schedule, through)
            actual = frappe.get_all(recovery.COMMITMENT, filters={"schedule": schedule},
                                    pluck="due_date", order_by="due_date")
            self.assertEqual(list(map(getdate, actual)), [self.day + timedelta(days=days * i) for i in range(3)])
            self.assertEqual(len(generated["commitments"]), 3)
            self.assertEqual(frappe.db.get_value(recovery.SCHEDULE, schedule, "next_index"), 3)
            self.assertFalse(recovery.generate_schedule_commitments(self.account, schedule, through)["commitments"])
            recovery.stop_schedule(self.account, schedule, "End synthetic calendar test")
        anchor = self.day
        while anchor.day != 31:
            anchor += timedelta(days=1)
        monthly = recovery.create_schedule(self.account, "Month end", 40, anchor, "Monthly")["schedule"]
        expected = []
        for offset in range(3):
            year, month = divmod(anchor.year * 12 + anchor.month - 1 + offset, 12)
            expected.append(date(year, month + 1, calendar.monthrange(year, month + 1)[1]))
        recovery.generate_schedule_commitments(self.account, monthly, expected[-1])
        self.assertEqual(list(map(getdate, frappe.get_all(
            recovery.COMMITMENT, filters={"schedule": monthly}, pluck="due_date", order_by="due_date",
        ))), expected)
        self.assertEqual(frappe.db.get_value(recovery.SCHEDULE, monthly, "next_index"), 3)
        recovery.stop_schedule(self.account, monthly, "End month-end test")
        scheduled = recovery.create_schedule(self.account, "Automated", 10, self.day, "Daily")["schedule"]
        recovery.record_follow_up(self.account, "No Answer", next_follow_up=self.day)
        before = self.accounting_state()
        self.assertEqual(automation.generate_due_commitments(), 0)
        self.assertEqual(automation.refresh_follow_up_reminders(), 0)
        self.assertEqual(frappe.db.count(recovery.COMMITMENT, {"schedule": scheduled}), 0)
        self.assertFalse(frappe.db.get_value(recovery.ACCOUNT, self.account, "reminder_for_date"))
        automation.configure_automation(self.company, 1, reminders_enabled=1)
        self.assertEqual(automation.generate_due_commitments(), 1)
        self.assertEqual(automation.refresh_follow_up_reminders(), 1)
        self.assertEqual(automation.generate_due_commitments(), 0)
        self.assertEqual(automation.refresh_follow_up_reminders(), 0)
        self.assertEqual(frappe.db.get_value(recovery.SCHEDULE, scheduled, "next_index"), 1)
        self.assertEqual(getdate(frappe.db.get_value(recovery.ACCOUNT, self.account, "reminder_for_date")), self.day)
        self.assertEqual(self.accounting_state(), before)

    def test_assignment_targets_forecast_and_reporting(self):
        self.enable()
        invoice = self.invoice(500)
        commitment = self.promise(300, invoice)
        payment = self.receipt(invoice, 100)
        allocation.allocate_receipt(self.account, payment.name, {commitment: 100}, "attribution", "Officer receipt")
        target = targets.create_target(self.company, "Officer", self.day, self.day, 200,
                                       officer=self.officer)["target"]
        self.assertEqual(targets.get_target_performance(self.company, target)["matched"], 100)
        assignment.set_reassignment_enabled(self.company, 1)
        assignment.reassign_account(self.account, self.other_officer, "Synthetic handover", self.officer)
        history = assignment.get_assignment_history(self.account)
        self.assertEqual(history["officer"], self.other_officer)
        self.assertEqual((history["events"][0].previous_officer, history["events"][0].officer),
                         (self.officer, self.other_officer))
        self.assertEqual(targets.get_target_performance(self.company, target)["matched"], 100)
        other_target = targets.create_target(self.company, "Officer", self.day, self.day, 200,
                                             officer=self.other_officer)["target"]
        self.assertEqual(targets.get_target_performance(self.company, other_target)["matched"], 0)
        # Persisted overdue history is valid imported/aged data; the public API
        # intentionally refuses creation of a new promise in the past.
        frappe.db.set_value(recovery.COMMITMENT, commitment, "due_date", self.day - timedelta(days=1))
        self.promise(50, due=self.day + timedelta(days=1))
        schedule = recovery.create_schedule(self.account, "Forecast daily", 20, self.day, "Daily")["schedule"]
        recovery.generate_schedule_commitments(self.account, schedule, self.day)
        forecast.set_forecasting_enabled(self.company, 1)
        before = self.accounting_state()
        through = self.day + timedelta(days=2)
        result = forecast.get_account_forecast(self.account, through)
        self.assertEqual(sum(row["expected_cash_in"] for row in result["rows"]), 110)
        self.assertEqual(result["overdue"], [{"currency": "USD", "amount": 200}])
        snapshot = forecast.save_snapshot(self.account, through)
        self.assertTrue(snapshot["created"])
        self.assertFalse(forecast.save_snapshot(self.account, through)["created"])
        saved = forecast.get_snapshot(self.account, snapshot["snapshot"])
        self.assertEqual(sum(row["expected_cash_in"] for row in saved["rows"]), 110)
        rows = report.get_company_recovery_report(self.company, through_date=through)["rows"]
        self.assertEqual(len(rows), 1)
        persisted = frappe.db.sql(
            "select sum(amount-received_amount) from `tabPOSA Recovery Commitment` where account=%s",
            (self.account,),
        )[0][0]
        self.assertEqual(rows[0]["committed"], persisted)
        self.assertEqual((rows[0]["outstanding"], rows[0]["overdue"]), (400, 200))
        self.assertEqual(self.accounting_state(), before)
        frappe.set_user(self.officer)
        self.assertEqual(targets.get_target_performance(self.company, target)["matched"], 100)
        with self.assertRaises(frappe.PermissionError):
            targets.get_target_performance(self.company, other_target)
        with self.assertRaises(frappe.PermissionError):
            forecast.get_snapshot(self.account, snapshot["snapshot"])
        self.assertFalse(report.get_company_recovery_report(self.company)["rows"])
        frappe.set_user(self.other_officer)
        self.assertEqual(forecast.get_snapshot(self.account, snapshot["snapshot"])["overdue"][0]["amount"], 200)

    def test_legacy_migration_dry_run_apply_replay_and_rollback(self):
        invoice = self.invoice(500)
        payment = self.receipt(invoice, 100)
        manifest = self.legacy_manifest(invoice, payment)
        accounting = self.accounting_state()
        before = self.recovery_state()
        plan = migration.import_legacy_export(json.dumps(manifest))
        self.assertTrue(plan["dry_run"])
        self.assertEqual(self.recovery_state(), before)
        applied = migration.import_legacy_export(manifest, apply=True,
                                               expected_fingerprint=plan["manifest_fingerprint"])
        self.assertTrue(all(row["action"] == "created" for row in applied["records"]))
        mapped = {(row["kind"], row["source"]): row["target"] for row in applied["records"]}
        follow_up = frappe.get_doc(recovery.FOLLOW_UP, mapped[("follow_ups", "call")])
        self.assertEqual(follow_up.commitment, mapped[("commitments", "promise")])
        self.assertEqual(follow_up.owner, self.officer)
        self.assertEqual(str(follow_up.creation), "2025-01-15 10:30:00")
        self.assertEqual(frappe.db.get_value(recovery.COMMITMENT, follow_up.commitment, "received_amount"), 100)
        self.assertEqual(frappe.db.count(migration.MIGRATION_RECORD, {"company": self.company}), 9)
        replay_before = self.recovery_state()
        replay = migration.import_legacy_export(manifest, apply=True)
        self.assertTrue(all(row["action"] == "exists" for row in replay["records"]))
        self.assertEqual(self.recovery_state(), replay_before)
        reconciled = migration.reconcile_legacy_export(manifest)

        def currency_totals(rows):
            return {row["currency"]: tuple(Decimal(row[field]) for field in
                                           ("promised", "received", "active_allocated"))
                    for row in rows}

        self.assertEqual(currency_totals(reconciled["manifest"]), currency_totals(reconciled["persisted"]))
        for field, value in reconciled.items():
            if field.startswith("different_") or field.startswith("unlisted_") or field == "allocation_currency_mismatches":
                self.assertFalse(value, field)
        settings = frappe.get_doc(recovery.SETTINGS, self.company)
        for field in ("enabled", "auto_generate_commitments", "enable_follow_up_reminders"):
            self.assertFalse(settings.get(field), field)
        self.assertEqual(self.accounting_state(), accounting)
        # Change detected during preflight: no writes and no altered historical row.
        invalid = copy.deepcopy(manifest)
        invalid["commitments"][0]["received_amount"] = 101
        with self.assertRaises(frappe.ValidationError):
            migration.import_legacy_export(invalid, apply=True)
        self.assertEqual(self.recovery_state(), replay_before)
        # Reject a target insert in MariaDB after earlier planned inserts. This
        # exercises real savepoint rollback, including the new account and mapping.
        frappe.set_user("Administrator")
        rollback_customer = self.make_customer("Rollback")
        frappe.set_user(self.manager)
        broken = {"version": 1, "source": "rollback-export", "company": self.company,
                  "accounts": [dict(name="rollback-account", company=self.company,
                                    customer=rollback_customer, assigned_user=self.officer)],
                  "follow_ups": [dict(name="bad-link", company=self.company, customer=rollback_customer,
                                      recovery_account="rollback-account", outcome="Reminded") ]}
        self.assertTrue(migration.import_legacy_export(broken)["dry_run"])
        before_failure = self.recovery_state()
        from pymysql.err import OperationalError

        trigger = f"runtime_reject_{self.token}"
        frappe.db.commit()
        frappe.db.sql(f"""create trigger `{trigger}` before insert on `tabPOSA Recovery Follow Up`
                         for each row signal sqlstate '45000'
                         set message_text = 'Synthetic acceptance rejection'""")
        try:
            with self.assertRaises(OperationalError):
                migration.import_legacy_export(broken, apply=True)
            self.assertEqual(self.recovery_state(), before_failure)
        finally:
            frappe.db.sql(f"drop trigger `{trigger}`")
        self.assertEqual(self.recovery_state(), before_failure)
        self.assertEqual(self.accounting_state(), accounting)

    def legacy_manifest(self, invoice, payment):
        def row(name, **fields):
            return dict(name=name, company=self.company, **fields)

        child = dict(customer=self.customer, recovery_account="account")
        return {
            "version": 1, "source": "synthetic-legacy-v1", "company": self.company,
            "settings": [row("settings", minimum_balance=0, default_interval=1)],
            "accounts": [row("account", customer=self.customer, assigned_user=self.officer,
                             recovery_status="Active", next_followup_date=self.day.isoformat())],
            "schedules": [row("agreement", **child, agreement_title="Legacy installments",
                              currency="USD", installment_amount=25, frequency="Daily",
                              start_date=self.day.isoformat(), agreement_status="Active")],
            "commitments": [row("promise", **child, commitment_title="Legacy promise", promised_amount=200,
                                received_amount=100, promised_date=self.day.isoformat(),
                                commitment_status="Partially Paid", purpose_invoice=invoice.name,
                                source_followup="call", assigned_user=self.officer)],
            "allocations": [row("receipt-match", customer=self.customer, commitment="promise",
                                payment_entry=payment.name, allocated_amount=100, allocation_status="Active",
                                allocation_reason="Historical synthetic receipt match",
                                allocated_by=self.officer, allocated_on="2025-01-15 11:00:00")],
            "follow_ups": [row("call", **child, outcome="Promise to Pay", remarks="Historical call",
                               next_followup_date=self.day.isoformat(), followup_by=self.officer,
                               followup_datetime="2025-01-15 10:30:00")],
            "assignments": [row("assignment", **child, new_officer=self.officer,
                                reason="Legacy enrollment", assigned_by=self.manager,
                                assigned_on="2025-01-15 09:00:00")],
            "targets": [row("target", target_scope="Officer", assigned_user=self.officer,
                            from_date=self.day.isoformat(), to_date=self.day.isoformat(),
                            currency="USD", target_amount=500, target_status="Active")],
            "snapshots": [row("snapshot", **child, from_date=self.day.isoformat(),
                              to_date=self.day.isoformat(), currency="USD",
                              snapshot_payload={"rows": [{"date": self.day.isoformat(),
                                                          "committed": 100, "recurring": 25}], "overdue": []})],
        }


def run():
    """Hard gate database access before loading the suite or creating fixtures."""
    if (os.environ.get("GITHUB_ACTIONS") != "true"
            or os.environ.get("POSA_RUNTIME_ACCEPTANCE") != "1"
            or frappe.local.site != "runtime-acceptance.localhost"):
        raise RuntimeError("Runtime acceptance requires the dedicated disposable GitHub Actions site")
    if "payment_recovery" in frappe.get_installed_apps():
        raise RuntimeError("Standalone acceptance requires payment_recovery to be absent")
    # install-app intentionally leaves Setup Wizard's standard master records
    # uncreated. Use ERPNext's own initializer before constructing valid companies.
    from erpnext.setup.setup_wizard.operations.install_fixtures import install

    frappe.set_user("Administrator")
    install("United States")
    frappe.db.commit()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(RuntimeAcceptance)
    scenario_names = [test.id() for test in suite]
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    evidence = {
        "commit": os.environ.get("GITHUB_SHA"), "site": frappe.local.site,
        "installed_apps": frappe.get_installed_apps(), "tests_run": result.testsRun,
        "scenarios": scenario_names,
        "failures": [(str(test), trace) for test, trace in result.failures],
        "errors": [(str(test), trace) for test, trace in result.errors],
        "skipped": [(str(test), reason) for test, reason in result.skipped],
        "passed": result.wasSuccessful() and not result.skipped,
    }
    Path(os.environ["POSA_RUNTIME_REPORT"]).write_text(frappe.as_json(evidence), encoding="utf-8")
    if not evidence["passed"]:
        raise RuntimeError("Runtime acceptance failed; inspect the uploaded evidence and test log")
    return evidence
