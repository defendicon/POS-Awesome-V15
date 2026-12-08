import datetime
import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import Mock, patch

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]


def _install_stubs():
    posawesome_pkg = types.ModuleType("posawesome")
    posawesome_pkg.__path__ = [str(REPO_ROOT / "posawesome")]
    sys.modules.setdefault("posawesome", posawesome_pkg)

    posawesome_inner_pkg = types.ModuleType("posawesome.posawesome")
    posawesome_inner_pkg.__path__ = [str(REPO_ROOT / "posawesome" / "posawesome")]
    sys.modules.setdefault("posawesome.posawesome", posawesome_inner_pkg)

    posawesome_api_pkg = types.ModuleType("posawesome.posawesome.api")
    posawesome_api_pkg.__path__ = [str(REPO_ROOT / "posawesome" / "posawesome" / "api")]
    sys.modules.setdefault("posawesome.posawesome.api", posawesome_api_pkg)

    frappe_module = types.ModuleType("frappe")
    frappe_module._ = lambda text: text
    frappe_module.throw = lambda message: (_ for _ in ()).throw(Exception(message))
    frappe_module.whitelist = lambda *args, **kwargs: (lambda fn: fn)
    frappe_module.get_doc = lambda *args, **kwargs: types.SimpleNamespace(check_permission=lambda permission: None)
    frappe_module.has_permission = lambda *args: True
    frappe_module.flags = types.SimpleNamespace(ignore_account_permission=False)

    class _Db:
        def __init__(self):
            self.sql_calls = []

        def get_single_value(self, doctype, fieldname):
            if doctype == "Buying Settings" and fieldname == "buying_price_list":
                return "Standard Buying"
            return None

        def get_value(self, doctype, filters, fieldname=None):
            if doctype == "Price List" and filters == "Standard Buying" and fieldname == "currency":
                return "PKR"
            if doctype == "Price List" and isinstance(filters, dict) and fieldname == "name":
                return None
            if doctype == "Supplier" and fieldname == "default_price_list":
                return None
            if doctype == "Price List" and fieldname == "buying":
                return 1
            return None

        def exists(self, doctype, name):
            return doctype == "Supplier" and name == "SUP-001"

        def sql(self, query, params=None, as_dict=False):
            self.sql_calls.append((query, params, as_dict))
            if "FROM `tabPurchase Invoice Item`" not in query:
                return []
            if params and len(params) > 1 and params[-1] == "SUP-001":
                return [
                    {
                        "item_code": "ITEM-001",
                        "rate": 44,
                        "uom": "Nos",
                        "currency": "PKR",
                        "invoice": "PINV-SUP-1",
                        "posting_date": "2026-04-17",
                        "supplier": "SUP-001",
                    }
                ]
            return [
                {
                    "item_code": "ITEM-001",
                    "rate": 41,
                    "uom": "Nos",
                    "currency": "PKR",
                    "invoice": "PINV-ANY-1",
                    "posting_date": "2026-04-16",
                    "supplier": "SUP-XYZ",
                }
            ]

    def fake_get_all(doctype, filters=None, fields=None, **kwargs):
        if doctype == "Item Price":
            raise AssertionError("Item Price lookups should use frappe.get_list")
        return []

    def fake_get_list(doctype, filters=None, fields=None, **kwargs):
        if doctype == "Item Price":
            return []
        return []

    frappe_module.db = _Db()
    frappe_module.get_all = fake_get_all
    frappe_module.get_list = fake_get_list
    sys.modules["frappe"] = frappe_module
    sys.modules["frappe.desk.reportview"] = types.SimpleNamespace(get_match_cond=lambda doctype: "")
    sys.modules["posawesome.posawesome.api.pos_access"] = types.SimpleNamespace(
        get_authorized_pos_profile=lambda *args, **kwargs: {"company": "Test Co", "posa_allow_purchase_order": 1}
    )

    frappe_utils = types.ModuleType("frappe.utils")
    frappe_utils.cint = int
    frappe_utils.flt = lambda value=0, *args, **kwargs: float(value or 0)
    frappe_utils.nowdate = lambda: "2026-04-17"
    def fake_getdate(value=None):
        if value is None:
            return datetime.date(2026, 4, 17)
        if isinstance(value, datetime.date):
            return value
        if isinstance(value, str):
            year, month, day = value.strip().split("-")
            return datetime.date(int(year), int(month), int(day))
        return value

    frappe_utils.getdate = fake_getdate
    sys.modules["frappe.utils"] = frappe_utils

    sys.modules["erpnext.accounts.doctype.account.account"] = types.SimpleNamespace(
        get_account_currency=lambda account: "PKR"
    )

    erpnext_accounts_party = types.ModuleType("erpnext.accounts.party")
    erpnext_accounts_party.get_party_account = lambda *args, **kwargs: "Creditors - TC"
    sys.modules["erpnext.accounts.party"] = erpnext_accounts_party

    utils_module = types.ModuleType("posawesome.posawesome.api.utils")
    utils_module.get_active_pos_profile = lambda: {
        "name": "POS-TEST",
        "warehouse": "Stores - TC",
        "company": "Test Co",
    }
    utils_module.get_default_warehouse = lambda company=None: "Stores - TC"
    sys.modules["posawesome.posawesome.api.utils"] = utils_module


def _load_module():
    module_name = "posawesome.posawesome.api.purchase_orders"
    file_path = REPO_ROOT / "posawesome" / "posawesome" / "api" / "purchase_orders.py"
    spec = importlib.util.spec_from_file_location(module_name, file_path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


class AttrDict(dict):
    def __getattribute__(self, key):
        if not key.startswith("__") and dict.__contains__(self, key):
            return dict.__getitem__(self, key)
        return super().__getattribute__(key)

    def __getattr__(self, key):
        try:
            return self[key]
        except KeyError as exc:
            raise AttributeError(key) from exc

    def __setattr__(self, key, value):
        self[key] = value


class FakeDoc(AttrDict):
    def __init__(self, data=None):
        super().__init__(data or {})
        self.setdefault("items", [])
        self.setdefault("references", [])
        self.flags = types.SimpleNamespace(ignore_permissions=False)
        self.inserted = False
        self.submitted = False

    def append(self, table, row):
        self.setdefault(table, []).append(AttrDict(row))

    def insert(self):
        self.inserted = True

    def submit(self):
        self.submitted = True


class TestPurchaseOrdersApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.orig_sys_modules = sys.modules.copy()
        _install_stubs()
        cls.module = _load_module()

    @classmethod
    def tearDownClass(cls):
        cls.module = None
        sys.modules.clear()
        sys.modules.update(cls.orig_sys_modules)

    def test_purchase_lookups_use_permission_aware_bounded_lists(self):
        with patch.object(self.module.frappe, "get_list", return_value=[]) as get_list:
            self.module.search_suppliers("supplier", limit=500)
            self.module.search_items("item", limit=500)
        self.assertEqual([call.args[0] for call in get_list.call_args_list], ["Supplier", "Item"])
        for call in get_list.call_args_list:
            self.assertEqual(call.kwargs["limit_page_length"], 100)
            self.assertEqual(call.kwargs["filters"], {"disabled": 0})

    def test_purchase_writes_use_server_profile_flags_before_document_lookup(self):
        supplied = {"name": "POS-TEST", "company": "Other Co", "posa_allow_purchase_order": 1}
        resolver = sys.modules["posawesome.posawesome.api.pos_access"]
        with (
            patch.object(resolver, "get_authorized_pos_profile", return_value={
                "name": "POS-TEST", "company": "Test Co", "posa_allow_purchase_order": 0
            }) as authorize,
            patch.object(self.module.frappe, "get_doc") as get_doc,
        ):
            with self.assertRaisesRegex(Exception, "disabled"):
                self.module.process_purchase_management_action({
                    "pos_profile": supplied, "company": "Other Co", "action": "receipt", "name": "PO-1",
                })

        authorize.assert_called_once_with(supplied, company="Other Co")
        get_doc.assert_not_called()

    def test_updating_a_purchase_draft_requires_document_write_permission(self):
        draft = types.SimpleNamespace(
            docstatus=0, company="Test Co", check_permission=Mock(side_effect=PermissionError)
        )
        with (
            patch.object(self.module.frappe.db, "exists", return_value=True),
            patch.object(self.module.frappe, "get_doc", return_value=draft),
        ):
            with self.assertRaises(PermissionError):
                self.module._get_purchase_order_doc({"purchase_order": "PO-1"}, "Test Co")
        draft.check_permission.assert_called_once_with("write")

    def test_return_preparation_uses_native_mapper_and_returns_unsaved_draft(self):
        source = types.SimpleNamespace(
            name="PR-1", company="Test Co", get={"docstatus": 1, "is_return": 0}.get,
            check_permission=lambda permission: self.assertEqual(permission, "read"),
        )
        draft = {"docstatus": 0, "items": [{"qty": -1}]}
        mapper = Mock(return_value=draft)
        args = {"source_doctype": "Purchase Receipt", "pos_profile": "POS-TEST"}
        with patch.object(self.module.frappe, "flags", {"args": args}):
            with patch.object(self.module.frappe, "get_doc", return_value=source):
                with patch.dict(sys.modules, {
                    "erpnext.controllers.sales_and_purchase_return": types.SimpleNamespace(make_return_doc=mapper)
                }):
                    self.assertIs(self.module.map_purchase_management_return("PR-1"), draft)
        mapper.assert_called_once_with("Purchase Receipt", "PR-1")

    def test_return_preparation_rejects_a_source_that_is_already_a_return(self):
        source = types.SimpleNamespace(
            name="PI-RETURN", company="Test Co", get={"docstatus": 1, "is_return": 1}.get,
            check_permission=lambda permission: None,
        )
        args = {"source_doctype": "Purchase Invoice", "pos_profile": "POS-TEST"}
        with patch.object(self.module.frappe, "flags", {"args": args}):
            with patch.object(self.module.frappe, "get_doc", return_value=source):
                with self.assertRaisesRegex(Exception, "not already a return"):
                    self.module.map_purchase_management_return("PI-RETURN")

    def test_purchase_history_queries_canonical_company_with_user_permissions(self):
        with patch.object(self.module, "_purchase_history_scope", return_value="Company A") as scope:
            with patch.object(self.module.frappe, "get_list", return_value=[], create=True) as get_list:
                self.assertEqual(
                    self.module.search_purchase_management_orders("Profile A", "Company A"), []
                )

        scope.assert_called_once_with("Profile A", "Company A")
        self.assertEqual(get_list.call_args.args, ("Purchase Order",))
        self.assertEqual(get_list.call_args.kwargs["filters"]["company"], "Company A")

    def test_pending_receipt_page_filters_before_limit_and_keeps_next_page(self):
        candidates = [
            {"name": "PO-51", "per_received": 60, "per_billed": 0},
            {"name": "PO-52", "per_received": 90, "per_billed": 0},
        ]
        with (
            patch.object(self.module.frappe, "get_list", return_value=candidates) as get_list,
            patch.object(self.module, "_get_purchase_order_management_row", return_value={"needs_receipt": True}),
        ):
            result = self.module.search_purchase_management_orders(
                pos_profile="POS-TEST", status_filter="to_receive", start=50, limit=1,
            )
        self.assertEqual(result, {"rows": [{"needs_receipt": True}], "has_more": True})
        self.assertEqual(get_list.call_args.kwargs["filters"]["per_received"], ["<", 99.999])
        self.assertEqual(get_list.call_args.kwargs["limit_start"], 50)
        self.assertEqual(get_list.call_args.kwargs["limit_page_length"], 2)

    def test_payable_is_unavailable_with_restricted_financial_records(self):
        reportview = types.SimpleNamespace(
            get_match_cond=lambda doctype: " and (supplier is null)" if doctype == "Purchase Invoice" else ""
        )
        with patch.dict(sys.modules, {"frappe.desk.reportview": reportview}):
            with patch.object(self.module.frappe, "has_permission", return_value=True, create=True):
                show_payable = self.module._can_summarize_purchase_payables("Company A")
        row = self.module._get_purchase_order_management_row(
            {"name": "PO-1", "grand_total": 100}, {}, {"PO-1": {"invoice_count": 0}}, {}, show_payable
        )
        self.assertIsNone(row["payable_amount"])
        self.assertFalse(row["needs_payment"])

    def test_pending_receipts_use_scoped_open_order_lines_in_stock_units(self):
        warehouse = types.SimpleNamespace(company="Test Co", check_permission=Mock())
        with (
            patch.object(self.module.frappe, "get_doc", return_value=warehouse),
            patch.object(self.module.frappe.db, "sql", return_value=[
                {"item_code": "ITEM-001", "stock_uom": "Nos", "pending_qty": 12},
            ]) as query,
        ):
            result = self.module.get_pending_purchase_receipt_quantities(
                ["ITEM-001", "ITEM-002"], "Stores - TC", "POS-TEST"
            )

        warehouse.check_permission.assert_called_once_with("read")
        sql, params = query.call_args.args
        self.assertIn("poi.conversion_factor", sql)
        self.assertIn("poi.delivered_by_supplier", sql)
        self.assertEqual(params, (("ITEM-001", "ITEM-002"), "Stores - TC", "Test Co"))
        self.assertEqual(result, {"ITEM-001": [{"qty": 12, "uom": "Nos"}], "ITEM-002": []})

    def test_supplier_comparison_uses_readable_invoice_rates_per_supplier_currency_and_uom(self):
        self.module.frappe.db.sql_calls.clear()
        with patch.object(self.module.frappe, "get_doc") as get_doc:
            get_doc.return_value.name = "ITEM-001"
            rows = self.module.get_purchase_supplier_comparison("ITEM-001", "POS-TEST")
        get_doc.return_value.check_permission.assert_called_once_with("read")
        self.assertEqual(rows[0]["invoice"], "PINV-ANY-1")
        sql, params, _ = self.module.frappe.db.sql_calls[-1]
        self.assertIn("PARTITION BY pii.item_code, `tabPurchase Invoice`.supplier, pii.uom, `tabPurchase Invoice`.currency", sql)
        self.assertIn("`tabPurchase Invoice`.is_return = 0", sql)
        self.assertEqual(params, (("ITEM-001",), "Test Co"))

    def test_get_last_buying_rate_works_without_supplier(self):
        result = self.module.get_last_buying_rate(None, ["ITEM-001"])

        self.assertEqual(result["ITEM-001"]["rate"], 41)
        self.assertEqual(result["ITEM-001"]["source"], "last_invoice")
        self.assertEqual(result["ITEM-001"]["invoice"], "PINV-ANY-1")
        self.assertEqual(result["ITEM-001"]["supplier"], "SUP-XYZ")

    def test_buying_history_does_not_query_invoices_without_read_permission(self):
        self.module.frappe.db.sql_calls.clear()
        with patch.object(self.module.frappe, "has_permission", return_value=False):
            self.assertEqual(self.module.get_last_buying_rate(None, ["ITEM-001"]), {})
        self.assertEqual(self.module.frappe.db.sql_calls, [])

    def test_get_last_buying_rate_prefers_supplier_specific_history(self):
        self.module.frappe.db.sql_calls.clear()

        result = self.module.get_last_buying_rate("SUP-001", ["ITEM-001"])

        self.assertEqual(result["ITEM-001"]["rate"], 44)
        self.assertEqual(result["ITEM-001"]["invoice"], "PINV-SUP-1")
        self.assertEqual(result["ITEM-001"]["supplier"], "SUP-001")
        purchase_invoice_sql = next(
            call for call in self.module.frappe.db.sql_calls if "FROM `tabPurchase Invoice Item`" in call[0]
        )
        self.assertIn("ROW_NUMBER() OVER", purchase_invoice_sql[0])
        self.assertEqual(purchase_invoice_sql[1], (("ITEM-001",), "Test Co", "SUP-001"))

    def test_get_last_buying_rate_wraps_json_scalar_item_code_before_tuple_lookup(self):
        self.module.frappe.db.sql_calls.clear()

        result = self.module.get_last_buying_rate(None, '"ITEM-001"')

        self.assertEqual(result["ITEM-001"]["rate"], 41)
        purchase_invoice_sql = next(
            call for call in self.module.frappe.db.sql_calls if "FROM `tabPurchase Invoice Item`" in call[0]
        )
        self.assertEqual(purchase_invoice_sql[1][0], ("ITEM-001",))

    def test_get_last_buying_rate_ignores_invalid_decoded_item_code_shapes(self):
        self.module.frappe.db.sql_calls.clear()

        result = self.module.get_last_buying_rate(None, '{"bad": "shape"}')

        self.assertEqual(result, {})
        self.assertFalse(
            any("FROM `tabPurchase Invoice Item`" in call[0] for call in self.module.frappe.db.sql_calls)
        )

    def test_normalize_date_for_backend_accepts_purchase_order_display_dates(self):
        self.assertEqual(self.module._normalize_date_for_backend("29-06-2026"), "2026-06-29")
        self.assertEqual(self.module._normalize_date_for_backend("29/06/2026"), "2026-06-29")
        self.assertEqual(self.module._normalize_date_for_backend("2026-6-29"), "2026-06-29")

    def test_normalize_date_for_backend_uses_fallback_for_invalid_dates(self):
        fallback = "2026-04-17"

        self.assertEqual(self.module._normalize_date_for_backend("invalid date", fallback), fallback)
        self.assertEqual(self.module._normalize_date_for_backend("2026-02-30", fallback), fallback)

    def test_create_purchase_receipt_defaults_missing_payload_row(self):
        po_doc = AttrDict(
            {
                "name": "PO-001",
                "supplier": "SUP-001",
                "company": "Test Co",
                "currency": "PKR",
                "items": [
                    AttrDict(
                        {
                            "name": "POI-001",
                            "item_code": "ITEM-001",
                            "item_name": "Item One",
                            "qty": 2,
                            "received_qty": 0,
                            "uom": "Nos",
                            "stock_uom": "Nos",
                            "conversion_factor": 1,
                            "rate": 10,
                            "warehouse": "Stores - TC",
                            "schedule_date": "2026-04-17",
                        }
                    )
                ],
            }
        )
        receipt_doc = FakeDoc({"doctype": "Purchase Receipt", "name": "PREC-001"})
        original_get_doc = self.module.frappe.get_doc
        original_resolver = self.module._resolve_po_input_row
        self.module.frappe.get_doc = lambda data, *args, **kwargs: receipt_doc if isinstance(data, dict) else None
        self.module._resolve_po_input_row = lambda *_args: None

        try:
            receipt_name = self.module._create_purchase_receipt(
                po_doc,
                {"receive": 1, "posting_date": "2026-04-17"},
                "Stores - TC",
                "2026-04-17",
            )
        finally:
            self.module.frappe.get_doc = original_get_doc
            self.module._resolve_po_input_row = original_resolver

        self.assertEqual(receipt_name, "PREC-001")
        self.assertEqual(receipt_doc.items[0].qty, 2)
        self.assertTrue(receipt_doc.inserted)
        self.assertTrue(receipt_doc.submitted)

    def test_create_purchase_invoice_defaults_missing_payload_row(self):
        po_doc = AttrDict(
            {
                "name": "PO-001",
                "supplier": "SUP-001",
                "company": "Test Co",
                "currency": "PKR",
                "items": [
                    AttrDict(
                        {
                            "name": "POI-001",
                            "item_code": "ITEM-001",
                            "item_name": "Item One",
                            "qty": 3,
                            "uom": "Nos",
                            "stock_uom": "Nos",
                            "conversion_factor": 1,
                            "rate": 10,
                            "warehouse": "Stores - TC",
                            "schedule_date": "2026-04-17",
                        }
                    )
                ],
            }
        )
        invoice_doc = FakeDoc({"doctype": "Purchase Invoice", "name": "PINV-001"})
        original_get_doc = self.module.frappe.get_doc
        original_resolver = self.module._resolve_po_input_row
        original_billed = self.module._get_billed_qty_by_po_item
        self.module.frappe.get_doc = lambda data, *args, **kwargs: invoice_doc if isinstance(data, dict) else None
        self.module._resolve_po_input_row = lambda *_args: None
        self.module._get_billed_qty_by_po_item = lambda _po_doc, *, for_update=False: {}

        try:
            invoice_name = self.module._create_purchase_invoice(
                po_doc,
                {"invoice_date": "2026-04-17"},
                "Stores - TC",
                "2026-04-17",
            )
        finally:
            self.module.frappe.get_doc = original_get_doc
            self.module._resolve_po_input_row = original_resolver
            self.module._get_billed_qty_by_po_item = original_billed

        self.assertEqual(invoice_name, "PINV-001")
        self.assertEqual(invoice_doc.items[0].qty, 3)
        self.assertTrue(invoice_doc.inserted)
        self.assertTrue(invoice_doc.submitted)

    def test_settled_purchase_invoice_does_not_fall_back_to_an_order_advance(self):
        order = types.SimpleNamespace(name="PO-1", company="Test Co", supplier="SUP-001")
        with (
            patch.object(self.module.frappe.db, "sql", return_value=[
                {"name": "PINV-PAID", "outstanding_amount": 0},
            ]) as query,
            patch.object(self.module.frappe, "get_doc") as get_doc,
        ):
            self.assertEqual(self.module._get_payment_references_for_purchase_order(order), [])

        self.assertEqual(query.call_args.args[1], ("PO-1", "Test Co", "SUP-001"))
        get_doc.assert_not_called()

    def test_unbilled_purchase_order_keeps_its_advance_reference(self):
        order = types.SimpleNamespace(name="PO-1", company="Test Co", supplier="SUP-001")
        with patch.object(self.module.frappe.db, "sql", return_value=[]):
            self.assertEqual(self.module._get_payment_references_for_purchase_order(order), [order])

    def test_purchase_tenders_require_a_configured_profile_payment_method(self):
        profile = {"payments": [{"mode_of_payment": "Cash"}]}
        self.module._validate_purchase_tenders(profile, [{"mode_of_payment": "Cash", "amount": 25}])
        with self.assertRaisesRegex(Exception, "configured for this POS Profile"):
            self.module._validate_purchase_tenders(profile, [{"mode_of_payment": "Other Bank", "amount": 25}])

    def test_invoice_followup_reads_current_billed_line_quantities(self):
        order = types.SimpleNamespace(items=[types.SimpleNamespace(name="ROW-1")])
        with patch.object(self.module.frappe.db, "sql", return_value=[
            {"po_detail": "ROW-1", "billed_qty": 2}, {"po_detail": "ROW-1", "billed_qty": 3},
        ]) as query:
            self.assertEqual(self.module._get_billed_qty_by_po_item(order, for_update=True), {"ROW-1": 5})
        sql, params = query.call_args.args
        self.assertIn("for update", sql)
        self.assertEqual(params, (("ROW-1",),))

    def test_settlement_rechecks_order_status_after_locking(self):
        original = AttrDict({"name": "PO-1"})
        locked = AttrDict({"name": "PO-1", "docstatus": 1, "company": "Test Co", "status": "On Hold"})
        with (
            patch.object(self.module.frappe, "get_doc", return_value=locked),
            patch.object(self.module, "_get_payment_references_for_purchase_order") as references,
        ):
            with self.assertRaisesRegex(Exception, "on hold"):
                self.module._settle_purchase_order(original, [{"amount": 10}], "Test Co", "2026-04-17")
        references.assert_not_called()

    def test_shared_purchase_settlement_caps_tenders_after_existing_advances(self):
        order = AttrDict({
            "doctype": "Purchase Order", "name": "PO-1", "grand_total": 100,
            "docstatus": 1, "company": "Test Co",
        })
        payments = [{"mode_of_payment": "Cash", "amount": 50}, {"mode_of_payment": "Bank", "amount": 40}]
        with (
            patch.object(self.module.frappe, "get_doc", return_value=order) as lock_order,
            patch.object(self.module, "_get_payment_references_for_purchase_order", return_value=[order]),
            patch.object(self.module, "_get_purchase_order_advance_paid_by_names", return_value={"PO-1": 40}) as advances,
            patch.object(self.module, "_create_payment_entry", return_value=["PE-1"]) as create,
        ):
            self.assertEqual(
                self.module._settle_purchase_order(order, payments, "Test Co", "2026-04-17"),
                (["PE-1"], [order]),
            )
        lock_order.assert_called_once_with("Purchase Order", "PO-1", for_update=True)
        advances.assert_called_once_with(["PO-1"], for_update=True)
        create.assert_called_once_with(
            [order], [{"mode_of_payment": "Cash", "amount": 50}, {"mode_of_payment": "Bank", "amount": 10}],
            "Test Co", "2026-04-17",
        )

    def test_purchase_payment_checks_all_currencies_before_inserting(self):
        invoice = AttrDict({
            "doctype": "Purchase Invoice", "name": "PI-1", "supplier": "SUP-001",
            "currency": "PKR", "credit_to": "Invoice Payable - TC", "outstanding_amount": 50,
        })
        with (
            patch.object(self.module, "_get_mode_of_payment_account", side_effect=lambda mode, _: mode),
            patch.object(self.module.frappe, "new_doc", create=True) as new_doc,
            patch.dict(sys.modules, {
                "erpnext.accounts.doctype.account.account": types.SimpleNamespace(
                    get_account_currency=lambda account: "USD" if account == "Foreign Bank" else "PKR"
                )
            }),
        ):
            with self.assertRaisesRegex(Exception, "different currencies"):
                self.module._create_payment_entry(invoice, [
                    {"mode_of_payment": "Cash", "amount": 25},
                    {"mode_of_payment": "Foreign Bank", "amount": 25},
                ], "Test Co", "2026-04-17")
        new_doc.assert_not_called()

    def test_create_payment_entry_allocates_across_purchase_invoices(self):
        invoices = [
            AttrDict(
                {
                    "doctype": "Purchase Invoice",
                    "name": "PINV-001",
                    "supplier": "SUP-001",
                    "currency": "PKR", "credit_to": "Invoice Payable - TC",
                    "outstanding_amount": 70,
                }
            ),
            AttrDict(
                {
                    "doctype": "Purchase Invoice",
                    "name": "PINV-002",
                    "supplier": "SUP-001",
                    "currency": "PKR", "credit_to": "Invoice Payable - TC",
                    "outstanding_amount": 80,
                }
            ),
        ]
        payment_doc = FakeDoc({"doctype": "Payment Entry", "name": "PE-001"})
        original_new_doc = getattr(self.module.frappe, "new_doc", None)
        original_mop_account = self.module._get_mode_of_payment_account
        self.module.frappe.new_doc = lambda doctype: payment_doc
        self.module._get_mode_of_payment_account = lambda _mode, _company: "Cash - TC"

        try:
            created = self.module._create_payment_entry(
                invoices,
                [{"mode_of_payment": "Cash", "amount": 120}],
                "Test Co",
                "2026-04-17",
            )
        finally:
            if original_new_doc is None:
                delattr(self.module.frappe, "new_doc")
            else:
                self.module.frappe.new_doc = original_new_doc
            self.module._get_mode_of_payment_account = original_mop_account

        self.assertEqual(created, ["PE-001"])
        self.assertEqual(payment_doc.paid_to, "Invoice Payable - TC")
        self.assertEqual(
            [
                (row.reference_doctype, row.reference_name, row.allocated_amount)
                for row in payment_doc.references
            ],
            [
                ("Purchase Invoice", "PINV-001", 70),
                ("Purchase Invoice", "PINV-002", 50),
            ],
        )


    def test_held_order_has_no_workspace_followup_actions(self):
        row = {"name": "PO-1", "status": "On Hold", "grand_total": 100}
        invoice_summary = {"PO-1": {"invoice_count": 0}}
        result = self.module._get_purchase_order_management_row(row, {}, invoice_summary, {})
        self.assertFalse(result["needs_receipt"])
        self.assertFalse(result["needs_invoice"])
        self.assertFalse(result["needs_payment"])

    def test_purchase_payable_does_not_label_mixed_invoice_amounts_as_order_currency(self):
        row = {"name": "PO-1", "currency": "USD"}
        invoices = {"PO-1": {"invoice_count": 2, "currency_count": 2, "invoice_currency": "EUR", "outstanding_amount": 50}}
        result = self.module._get_purchase_order_management_row(row, {}, invoices, {})
        self.assertIsNone(result["payable_amount"])
        self.assertIsNone(result["outstanding_amount"])
        self.assertFalse(result["needs_payment"])


if __name__ == "__main__":
    unittest.main()
