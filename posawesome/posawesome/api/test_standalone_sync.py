import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


class MirrorTest(unittest.TestCase):
    def setUp(self):
        self.rows = {}
        self.target = dict(profile="Shop", company="A", currency="PKR", payments=["Cash"])
        self.mapping = dict(cash="Cash", customer="Guest", local=dict(currency="PKR"))
        self.source = "8a167457-3189-4679-801e-dee38bb67990"

        def insert(values):
            uid = values["source_key"]
            self.assertNotIn(uid, self.rows)
            self.rows[uid] = SimpleNamespace(name=uid, **values)

        def update(dt, name, field, value=None, **kwargs):
            self.rows[name].__dict__.update(field if isinstance(field, dict) else {field: value})

        def reject(message):
            raise ValueError(message)

        fake = SimpleNamespace(whitelist=lambda **kwargs: lambda fn: fn, only_for=lambda role: None,
            throw=reject, get_doc=lambda data: SimpleNamespace(insert=lambda **kwargs: insert(data)),
            db=SimpleNamespace(exists=lambda *args: True, set_value=update,
                get_value=lambda dt, filters, fields, **kwargs: self.rows.get(filters["source_key"])))
        spec = importlib.util.spec_from_file_location("bridge", Path(__file__).with_name("standalone_sync.py"))
        self.api = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"frappe": fake}):
            spec.loader.exec_module(self.api)
        self.api.profile_info = lambda profile: self.target

    def send(self, version, *rows):
        return self.api.ingest(self.source, self.target, version, list(rows), self.mapping)

    def test_replay_and_conflict(self):
        sale = dict(kind="Sale", reference="S-22", total=50)
        self.assertEqual(self.send(4, sale)["counts"]["created"], 1)
        self.assertEqual(self.send(4, sale)["counts"]["unchanged"], 1)
        with self.assertRaisesRegex(ValueError, "conflict"):
            self.send(5, dict(sale, total=60))
        self.assertEqual(len(self.rows), 2)

    def test_master_updates_and_restore(self):
        item = dict(kind="Items", code="A", name="Tea")
        self.send(4, item)
        self.assertEqual(self.send(6, dict(item, name="Green Tea"))["counts"]["updated"], 1)
        with self.assertRaisesRegex(ValueError, "predates"):
            self.send(4, item)
        self.target["company"] = "Other"
        with self.assertRaisesRegex(ValueError, "linked"):
            self.send(7, item)

    def test_supplier_scope_and_staff_redaction(self):
        purchase = dict(kind="Purchases", reference="42", supplier="A")
        staff = dict(kind="Staff", id="1", name="Manager", role="admin", enabled=True, pin="SECRET")
        result = self.send(7, purchase, dict(purchase, supplier="B"), staff)
        self.assertEqual(result["counts"]["created"], 3)
        self.assertNotIn("SECRET", str(self.rows))


    def test_mapping_is_idempotent_and_rejects_different_item(self):
        row = SimpleNamespace(record_kind="Items", company="A", linked_name=None)
        self.api.locked_record = lambda name: (row, dict(unit="Kg"))
        doc = SimpleNamespace(doctype="Item", name="ABC", docstatus=0, stock_uom="Each",
                              get=lambda field: None, check_permission=lambda perm: None)
        self.api.frappe.get_doc = lambda *args: doc
        with self.assertRaisesRegex(ValueError, "UOM"):
            self.api.link_existing("example", "ABC")
        doc.stock_uom = "Kg"
        def save(current, linked):
            current.linked_name = linked.name
            return linked.name
        self.api.store_link = save
        self.assertEqual(self.api.link_existing("example", "ABC"), "ABC")
        self.assertEqual(self.api.create_master("example", {}), "ABC")
        with self.assertRaisesRegex(ValueError, "already mapped"):
            self.api.link_existing("example", "XYZ")

    def test_duplicate_customer_is_not_inserted(self):
        row = SimpleNamespace(record_kind="Customers", company="A", linked_name=None)
        self.api.locked_record = lambda name: (row, dict(code="001", name="Local"))
        self.api.frappe.has_permission = lambda *args: True
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.api.create_master("example", {"customer_group": "Local"})

    def test_invoice_maps_net_cash_and_validates_units(self):
        row = SimpleNamespace(record_kind="Sale", company="A", pos_profile="Shop", source_key="key")
        header = dict(target=dict(currency="PKR", priceList="Retail", warehouse="Store"),
                      mapping=dict(customer="Guest", local=dict(cash="Cash"), cash="Notes"))
        self.api.mapped = lambda *args, **kwargs: "ERP-001"
        self.api.frappe.get_doc = lambda *args: SimpleNamespace(stock_uom="Each", uoms=[],
                                                                check_permission=lambda *args: None)
        self.api.frappe.db.get_value = lambda *args: "Till"
        line = dict(item="001", quantity="2", unit="Each", received=2, rate="15")
        data = dict(date="2026-02-01", discount=0, cash=50, due=30, bank=0, cashMethod="Cash", lines=[line])
        invoice = self.api.invoice_fields(row, data, header)
        self.assertEqual(invoice["items"][0]["item_code"], "ERP-001")
        self.assertEqual(invoice["payments"], [dict(mode_of_payment="Notes", account="Till", amount=30)])
        line["received"] = 5
        with self.assertRaisesRegex(ValueError, "conversion"):
            self.api.invoice_fields(row, data, header)

    def test_linked_draft_retry_does_not_insert(self):
        self.api.locked_record = lambda name: (SimpleNamespace(record_kind="Sale", linked_name="INV-22"), {})
        self.assertEqual(self.api.invoice_draft("source"), "INV-22")

    def test_posted_link_replay_and_cancelled_document(self):
        row = SimpleNamespace(record_kind="Sale", linked_name="INV-1", company="A")
        doc = SimpleNamespace(docstatus=1, company="A", name="INV-1", check_permission=lambda p: None)
        self.api.frappe.get_doc = lambda *args: doc
        doc.posting_date, doc.is_return, doc.grand_total = "2026-01-01", 0, 10
        doc.total_taxes_and_charges, doc.discount_amount, doc.paid_amount = 0, 0, 10
        header = dict(target=dict(company="A", currency="PKR"))
        data = dict(date=doc.posting_date, total=10, tax=0, discount=0, due=10, bank=0)
        self.assertEqual(self.api.submit_record(row, data, header), "INV-1")
        doc.paid_amount = 9
        with self.assertRaisesRegex(ValueError, "Payment differs"):
            self.api.submit_record(row, data, header)
        row.record_kind = "Purchases"
        data.update(paid=10, outstanding=0)
        with self.assertRaisesRegex(ValueError, "Supplier payment differs"):
            self.api.submit_record(row, data, header)
        doc.docstatus = 2
        with self.assertRaisesRegex(ValueError, "cancelled"):
            self.api.submit_record(row, {}, {})

    def test_stock_directions_and_opening_guard(self):
        row = SimpleNamespace(record_kind="Adjustments", company="A", source_key="key")
        self.api.mapped = lambda *args, **kwargs: "A"
        product = SimpleNamespace(check_permission=lambda p: None, stock_uom="Each",
            is_stock_item=True, has_batch_no=False, has_serial_no=False, valuation_rate=7)
        self.api.frappe.get_doc = lambda t,n: product if t=="Item" else SimpleNamespace(default_currency="PKR")
        self.api.frappe.db.get_value = lambda *args: 7
        data = dict(item="A", received=3, date="2026-01-01", direction="Out")
        header = dict(target=dict(currency="PKR", warehouse="Shop"))
        fields = self.api.movement_fields(row, data, header)
        self.assertEqual(fields["items"][0]["s_warehouse"], "Shop")
        fields = self.api.movement_fields(row, dict(data, direction="In"), header)
        self.assertEqual(fields["items"][0]["basic_rate"], 7)
        row.record_kind = "Opening"
        with self.assertRaisesRegex(ValueError, "Existing ledger"):
            self.api.movement_fields(row, data, header)

    def test_expense_balances_and_company_guard(self):
        row = SimpleNamespace(record_kind="Expenses", company="A", source_key="key")
        account = SimpleNamespace(name="Rent", company="A", disabled=0, root_type="Expense",
            is_group=0, account_currency="PKR", check_permission=lambda p: None)
        self.api.frappe.get_doc = lambda t,n: account if t=="Account" else SimpleNamespace(default_currency="PKR",cost_center="Main")
        self.api.frappe.db.get_value = lambda t,*args: "Till" if t=="Mode of Payment Account" else "PKR"
        data = dict(amount="20.25", account="Rent", date="2026-01-01", method="Cash")
        header = dict(target=self.target,mapping=dict(local={"cash":"Cash"},cash="Cash"))
        debit, credit = self.api.movement_fields(row, data, header)["accounts"]
        self.assertEqual(debit["debit_in_account_currency"], credit["credit_in_account_currency"])
        self.assertEqual(credit["account"], "Till")
        account.company="Other"
        with self.assertRaisesRegex(ValueError, "expense account"):
            self.api.movement_fields(row, data, header)

    def test_incremental_query_scopes_linked_prices_and_stock_and_pages_ties(self):
        import re
        import sqlite3
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.create_function("GREATEST", 2, max)
        db.create_function("CONCAT", -1, lambda *args: "".join(args))
        db.row_factory = sqlite3.Row
        db.executescript("""
        CREATE TABLE `tabPOS Standalone Record` (name,source_id,record_kind,company,pos_profile,
            reference,linked_name,linked_at,creation);
        CREATE TABLE tabItem(name,item_name,modified,disabled,stock_uom);
        CREATE TABLE tabCustomer(name,customer_name,modified,disabled);
        CREATE TABLE tabSupplier(name,supplier_name,modified,disabled);
        CREATE TABLE tabBin(name,item_code,warehouse,modified,actual_qty);
        CREATE TABLE `tabItem Price` (name,item_code,price_list_rate,uom,modified,price_list,currency,
            selling,customer,batch_no,valid_from,valid_upto,packing_unit);
        INSERT INTO tabBin VALUES ('X','A0','Elsewhere','2026-02-01',999),('Y','A0','Here','2026-02-01',17);
        INSERT INTO `tabItem Price` VALUES ('P','A0',12,'Each','2026-02-01','Retail','PKR',1,NULL,NULL,NULL,NULL,1);
        """)
        for i in range(102):
            code = "A" + str(i)
            db.execute("INSERT INTO tabItem VALUES (?,?,'2026-02-01',0,'Each')", (code,code))
            db.execute("INSERT INTO `tabPOS Standalone Record` VALUES (?,?,'Items','A','Shop',?,?,'2026-01-01','2026-01-01')",
                       (code,self.source,code,code))
        self.target.update(warehouse="Here", priceList="Retail")
        class Row(dict):
            __getattr__ = dict.__getitem__
            __setattr__ = dict.__setitem__
        def sql(query,params,as_dict):
            query = re.sub(r"%\((\w+)\)s", r":\1",query)
            return [Row(x) for x in db.execute(query,params)]
        self.api.frappe.db.sql = sql
        self.api.frappe.has_permission = lambda *args: True
        self.api.frappe.db.get_value = lambda *args: self.api.encode(dict(target=self.target))
        def page(cursor=None):
            return self.api.changes(self.source,self.target,cursor,True)
        first = page()
        self.assertTrue(first["more"])
        second = page(first["cursor"])
        self.assertEqual(len(second["rows"]),4)
        self.assertEqual(second["rows"][-1].value,17)
        self.assertFalse(page(second["cursor"])["rows"])
        db.execute("UPDATE tabItem SET item_name='Tea',modified='2026-03-01' WHERE name='A1'")
        self.assertEqual([x.value for x in page(second["cursor"])["rows"]],["Tea"])

    def test_accounting_review_handles_refunds_cancel_and_partial_payment(self):
        check = self.api.accounting_difference
        data = dict(date="2026-02-01", total=15, tax=1, discount=2, due=10, bank=5)
        doc = SimpleNamespace(docstatus=1, posting_date=data["date"], is_return=1, grand_total=-15,
                              discount_amount=-2, total_taxes_and_charges=-1, paid_amount=-15)
        self.assertEqual(check("Return", data, doc), "Matched")
        doc.paid_amount = -10
        self.assertEqual(check("Return", data, doc), "Payment differs")
        doc.docstatus = 2
        self.assertEqual(check("Return", data, doc), "Cancelled")
        doc = SimpleNamespace(docstatus=1, posting_date=data["date"], is_return=0, grand_total=15,
                              company="A", name="P1", outstanding_amount=5)
        data.update(paid=10, outstanding=5)
        self.assertEqual(check("Purchases", data, doc), "Supplier payment differs")
        payment = SimpleNamespace(company="A", docstatus=1, paid_amount=10, references=[
            SimpleNamespace(reference_doctype="Purchase Invoice", reference_name="P1", allocated_amount=10)])
        self.assertEqual(check("Purchases", data, doc, payment), "Matched")
        doc.outstanding_amount = 0
        self.assertEqual(check("Purchases", data, doc, payment), "Outstanding changed")

    def test_active_gl_and_supplier_party(self):
        doc = SimpleNamespace(doctype="Payment Entry", name="PE1", company="A", posting_date="2026-01-01",
            paid_from="Bank", paid_to="Payable", base_paid_amount=10, base_received_amount=10,
            party_type="Supplier", party="S")
        rows = []
        def fetch(doctype, filters, **kwargs):
            self.assertEqual(doctype, "GL Entry")
            self.assertEqual(filters, dict(company="A", voucher_type="Payment Entry", voucher_no="PE1", is_cancelled=0))
            return rows
        self.api.frappe.get_list = fetch
        check = self.api.ledger_difference
        self.assertIn("Missing", check(doc))
        rows.append(SimpleNamespace(account="Bank", posting_date=doc.posting_date, debit=0, credit=10,
                                    party=None, party_type=None))
        self.assertEqual(check(doc), "Unbalanced GL")
        rows.append(SimpleNamespace(account="Payable", posting_date=doc.posting_date, debit=10, credit=0,
                                    party="S", party_type="Supplier"))
        self.assertEqual(check(doc), "Matched")
        rows[1].party = "Other"
        self.assertIn("party differs", check(doc))
        rows[0].posting_date = "2025-01-01"
        self.assertIn("date differs", check(doc))

    def test_return_gl_sign_and_account(self):
        doc = SimpleNamespace(doctype="Sales Invoice", name="R", company="A", posting_date="2026-01-01",
            debit_to="Debtors", customer="C", base_grand_total=-10, base_paid_amount=-10,
            payments=[SimpleNamespace(account="Cash", base_amount=-10)],
            items=[SimpleNamespace(income_account="Income", base_net_amount=-9)],
            taxes=[SimpleNamespace(account_head="Tax", base_tax_amount_after_discount_amount=-1)])
        rows = [SimpleNamespace(account=k, debit=d, credit=c, party_type=None, party=None,
            posting_date=doc.posting_date) for k,d,c in [("Cash",0,10),("Income",9,0),("Tax",1,0)]]
        self.api.frappe.get_list = lambda *args, **kwargs: rows
        self.assertEqual(self.api.ledger_difference(doc), "Matched")
        rows[0].account = "Bank"
        self.assertIn("Cash", self.api.ledger_difference(doc))

    def test_outgoing_stock_reconciles_with_gl(self):
        doc = SimpleNamespace(name="S", company="A", posting_date="2026-01-01", docstatus=1, doctype="Stock Entry")
        row = SimpleNamespace(item_code="I", warehouse="WH", posting_date=doc.posting_date,
                               actual_qty=-2, stock_value_difference=-20)
        data = dict(date=doc.posting_date, received=2, direction="Out")
        self.api.frappe.get_cached_value = lambda *args: True
        gl = [SimpleNamespace(account=k, debit=d, credit=c, party_type=None, party=None,
            posting_date=doc.posting_date) for k,d,c in [("Stock",0,20),("Expense",20,0)]]
        self.api.frappe.get_list = lambda kind, **kwargs: gl if kind == "GL Entry" else [row]
        def check():
            return self.api.stock_difference(doc, data, dict(company="A", warehouse="WH"), "I")
        self.assertEqual(check(), "Matched")
        row.stock_value_difference = -18
        self.assertEqual(check(), "Stock GL value differs")
        row.actual_qty = 2
        self.assertEqual(check(), "Stock quantity differs")
        row.warehouse = "Other"
        self.assertIn("warehouse", check())

    def test_invoice_stock_aggregates_units_and_excludes_services(self):
        self.api.linked_item = lambda source, target, code: code
        self.api.frappe.get_cached_value = lambda dt, item, field: item != "Service"
        doc = SimpleNamespace(company="A", doctype="Sales Invoice", name="INV")
        lines = [dict(item="A", received=2), dict(item="A", received=0.5), dict(item="Service", received=1)]
        data = dict(kind="Sale", date="2026-01-01", lines=lines)
        row = SimpleNamespace(warehouse="WH", item_code="A", posting_date=data["date"], actual_qty=-2.5)
        self.api.frappe.get_list = lambda *args, **kwargs: [row]
        def check():
            return self.api.invoice_stock_difference(doc, data, dict(warehouse="WH"), self.source)
        self.assertEqual(check(), "Matched")
        data["kind"] = "Return"
        self.assertIn("quantity differs", check())
        row.actual_qty = 2.5
        self.assertEqual(check(), "Matched")
        row.warehouse = "Other"
        self.assertIn("warehouse", check())

    def test_trial_balance_signed_openings_and_crossovers(self):
        totals = self.api.trial_totals
        self.assertFalse(totals([])["balanced"])
        result = totals([("Bank", "1.25", 0, "2.30"), ("Income", "-1.25", "2.30", 0)])
        self.assertTrue(result["balanced"])
        self.assertEqual(result["totals"], ["1.25", "1.25", "2.30", "2.30", "1.05", "1.05"])
        self.assertFalse(totals([("Bank", 1, 0, 1)])["balanced"])

    def test_company_trial_blocks_restrictions_and_offsetting_errors(self):
        api = self.api
        api.frappe.session = SimpleNamespace(user="tester")
        api.frappe.has_permission = lambda *args: True
        with self.assertRaisesRegex(ValueError, "Unrestricted"):
            api.trial_balance("Shop", "2026-01-01", "2026-01-31")
        api.frappe.db.exists = lambda *args: False
        api.frappe.get_cached_value = lambda *args: "PKR"
        with self.assertRaisesRegex(ValueError, "period"):
            api.trial_balance("Shop", "2026-02-01", "2026-01-31")
        def query(sql, args):
            self.assertEqual(args["company"], "A")
            self.assertIn("is_cancelled=0", sql)
            self.assertIn("posting_date <= %(end)s", sql)
            if "HAVING" in sql:
                return [("Journal Entry", "A", 1), ("Journal Entry", "B", -1)]
            return [("Bank", 0, 1, 0), ("Income", 0, 0, 1)]
        api.frappe.db.sql = query
        result = api.trial_balance("Shop", "2026-01-01", "2026-01-31")
        self.assertFalse(result["balanced"])
        self.assertEqual(len(result["issues"]), 2)

    def test_trial_sql_company_boundaries_dates_and_reversals(self):
        import re
        import sqlite3
        api = self.api
        api.frappe.session = SimpleNamespace(user="tester")
        api.frappe.has_permission = lambda *args: True
        api.frappe.db.exists = lambda *args: False
        api.frappe.get_cached_value = lambda *args: "PKR"
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("""CREATE TABLE `tabGL Entry` (company, posting_date, account,
            debit, credit, is_cancelled, voucher_type, voucher_no)""")
        def insert(company, date, account, debit, credit, cancelled=0):
            db.execute("INSERT INTO `tabGL Entry` VALUES (?,?,?,?,?,?,'Journal Entry',?)",
                       (company, date, account, debit, credit, cancelled, date))
        insert("A", "2025-12-31", "Cash", 20, 0)
        insert("A", "2025-12-31", "Equity", 0, 20)
        for date in ("2026-01-01", "2026-01-31"):
            insert("A", date, "Expense", 4, 0)
            insert("A", date, "Cash", 0, 4)
        insert("Other", "2026-01-01", "Cash", 1, 0)
        insert("A", "2026-02-01", "Cash", 1, 0)
        insert("A", "2026-01-02", "Cash", 1, 0, 1)
        def execute(sql, args):
            return db.execute(re.sub(r"%[(](\w+)[)]s", r":\1", sql), args).fetchall()
        api.frappe.db.sql = execute
        result = api.trial_balance("Shop", "2026-01-01", "2026-01-31")
        self.assertTrue(result["balanced"])
        self.assertEqual(result["totals"], ["20", "20", "8", "8", "20", "20"])
        insert("A", "2026-01-10", "Cash", 1, 0)
        insert("A", "2026-01-11", "Cash", 0, 1)
        result = api.trial_balance("Shop", "2026-01-01", "2026-01-31")
        self.assertFalse(result["balanced"])
        self.assertEqual(len(result["issues"]), 2)

if __name__ == "__main__":
    unittest.main()
