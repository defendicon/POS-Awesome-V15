import importlib.util
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch


def deny(*args):
    raise PermissionError(*args)


class TestCutover(unittest.TestCase):
    def setUp(self):
        self.frappe = types.SimpleNamespace(
            throw=deny, PermissionError=PermissionError,
            whitelist=lambda **kwargs: lambda fn: fn,
            session=types.SimpleNamespace(user="t"), flags=types.SimpleNamespace(),
            db=types.SimpleNamespace(exists=lambda *args: True, get_value=lambda *args, **kwargs: None),
        )
        spec = importlib.util.spec_from_file_location("cutover", Path(__file__).with_name("terminal_cutover.py"))
        self.api = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"frappe": self.frappe}):
            spec.loader.exec_module(self.api)
        self.opening = types.SimpleNamespace(status="Open", docstatus=1, pos_closing_shift=None,
                                             user="t", pos_profile="P", posa_register_session=None)
        self.frappe.db.get_value = lambda table, key, fields, **kw: (
            self.opening if table == "POS Opening Shift" and isinstance(fields, list) else None)
        self.key = "k" * 36
        self.report = dict.fromkeys(self.api.ZERO, 0)
        self.report["hasCart"] = False

    def test_cashier_count_checks_owner_and_deduplicates_after_lost_response(self):
        from unittest.mock import Mock
        shift = types.SimpleNamespace(name="O", user="t", pos_profile="P", company="Co", posa_register_session=None)
        self.api._context = lambda *_: shift
        self.api._read = lambda *_: types.SimpleNamespace(
            state="Native", terminal_user="t", pos_profile="P", terminal=self.api._device_id(self.key))
        self.frappe.get_cached_doc = lambda *_: types.SimpleNamespace(
            currency="PKR", payments=[types.SimpleNamespace(mode_of_payment="Till")])
        add = Mock()
        self.frappe.get_doc = lambda *_: types.SimpleNamespace(add_comment=add)
        self.frappe.db.get_value = lambda table, *args, **kw: (
            self.opening if table == "POS Opening Shift" else add.call_args.args[1] if add.called else None)
        self.frappe.get_meta = lambda kind: types.SimpleNamespace(
            get_field=lambda field: types.SimpleNamespace(options="Sales Invoice Payment"))
        def rows(kind, filters, **kwargs):
            if kind == "Sales Invoice Payment":
                return [types.SimpleNamespace(mode_of_payment="Till", amount=n) for n in (12.125, -2.125)]
            self.assertEqual(filters["currency"], "PKR")
            self.assertEqual(filters["posa_pos_opening_shift"], "O")
            return [types.SimpleNamespace(name=n, posa_device_register=None) for n in filters["name"][1]]
        self.frappe.get_all = rows
        report = {"id": "shift-0123456789", "openToken": "private", "closeToken": "private",
                  "opened": "2026-01-02T12:00:00Z", "closed": "2026-01-02T13:00:00Z",
                  "count": 1, "documents": [["Sales Invoice", "S1"]],
                  "balances": [{"mode": "Till", "opening": 5, "expected": 15, "counted": 14, "difference": -1}]}
        grants = types.SimpleNamespace(validate_offline_cashier=lambda *_: "cashier")
        with patch.dict(sys.modules, {"posawesome.posawesome.api.offline_cashier": grants}):
            with self.assertRaises(PermissionError):
                self.api.shift_report("O", "x" * 36, report)
            with self.assertRaisesRegex(Exception, "totals differ"):
                self.api.shift_report("O", self.key, dict(report, balances=[
                    dict(report["balances"][0], expected=14, difference=0)]))
            with self.assertRaises(PermissionError):
                self.api.shift_report("O", self.key, dict(report, count=2, documents=report["documents"] * 2))
            for _ in range(2):
                self.assertEqual(self.api.shift_report("O", self.key, report)["id"], report["id"])
            with self.assertRaises(PermissionError):
                self.api.shift_report("O", self.key, dict(report, documents=[["Sales Invoice", "S2"]]))
            add.assert_called_once()
            self.assertNotIn("private", add.call_args.args[1])
            report["balances"][0]["difference"] = 0
            with self.assertRaises(PermissionError):
                self.api.shift_report("O", self.key, report)

    def test_delta_compares_contents_and_omits_deleted_rows(self):
        spec = importlib.util.spec_from_file_location("delta", Path(__file__).parent / "offline_sync" / "terminal_delta.py")
        delta = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"frappe": self.frappe}):
            spec.loader.exec_module(delta)
        initial = {"changes": [{"key": k, "data": {"qty": 5}} for k in ("A", "B", "C")]}
        full = delta.compact_page(initial, [])
        known = [r["digest"] for r in full["changes"]]
        self.assertEqual(delta.compact_page(initial, [], full["page_digest"])["changes"], [])
        current = {"changes": [initial["changes"][1], {"key": "C", "data": {"qty": 6}}]}
        self.assertTrue(delta.compact_page(current, [], full["page_digest"])["compare_rows"])
        updated = delta.compact_page(current, known)["changes"]
        self.assertEqual(updated[0], {"digest": known[1]})
        self.assertEqual(updated[1]["data"], {"qty": 6})
        self.assertEqual(len(updated), 2)

    def test_catalog_page_uses_server_profile_and_rejects_scope_changes(self):
        from unittest.mock import Mock
        package = "posawesome.posawesome.api."
        path = package + "offline_sync."
        spec = importlib.util.spec_from_file_location(path + "terminal_delta", Path(__file__).parent / "offline_sync" / "terminal_delta.py")
        delta = importlib.util.module_from_spec(spec)
        shift = types.SimpleNamespace(name="OPEN", pos_profile="Shop", company="Co")
        get = Mock(return_value={"changes": []})
        modules = {"frappe": self.frappe, package+"terminal_cutover": self.api,
                   package+"shifts": types.SimpleNamespace(_open_vouchers=lambda user, opening: [shift]),
                   package+"pos_access": types.SimpleNamespace(get_authenticated_pos_user=lambda: "t",
                       get_authorized_pos_profile=lambda *a, **kw: {"selling_price_list":"Retail","customer":"C"})}
        for module, method in (("items","sync_items"), ("customers","sync_customers"),
                               ("item_prices","sync_item_prices"), ("stock","sync_stock"),
                               ("payment_methods","sync_payment_method_currencies"),
                               ("pricing_rules","sync_pricing_rules"), ("currencies","sync_currency_scope")):
            modules[path+module] = types.SimpleNamespace(**{method:get})
        with patch.dict(sys.modules, modules):
            spec.loader.exec_module(delta)
            params = {"pos_profile":"Shop", "price_list":"Other", "customer":"Other", "limit":9000}
            with self.assertRaises(PermissionError):
                delta.page("Other", "items", params, [])
            with self.assertRaises(PermissionError):
                delta.page("OPEN", "items", {"pos_profile":"Other"}, [])
            get.assert_not_called()
            delta.page("OPEN", "items", params, [])
            get.assert_called_once_with(pos_profile="Shop", schema_version=None, limit=200,
                                        price_list="Retail", customer="C", include_checkout=1)

    def test_customer_desk_uses_original_profile_and_enforces_allowed_groups(self):
        from unittest.mock import Mock
        from posawesome.posawesome import api
        shift = types.SimpleNamespace(name="O", user="t", pos_profile="P", company="Co")
        self.api._context = lambda *_: shift
        self.api._read = lambda *_: None
        self.api._writer = Mock()
        self.frappe.has_permission = lambda *args: True
        self.frappe.get_cached_doc = lambda *_: {"customer_groups": ["G"]}
        self.frappe.get_list = lambda kind, **kw: ["G"] if kind == "Customer Group" else ["T"]
        customers = Mock()
        customers.get_customer_groups.return_value = ["G"]
        customers.create_customer.return_value = types.SimpleNamespace(name="C1")
        fields = dict(customer_name="Test", customer_group="G", territory="T", customer_type="Company",
                      mobile_no="123456", company="Other")
        with patch.object(api, "customers", customers, create=True):
            with self.assertRaises(PermissionError):
                self.api.customer_desk("O", self.key, "create", dict(fields, customer_group="Other"))
            self.frappe.db.get_value = lambda *args, **kw: types.SimpleNamespace(
                reference_doctype="Customer", reference_name="C1")
            replay = self.api.customer_desk("O", self.key, "create", dict(fields, request_id="a"*36))
            self.assertEqual(replay["name"], "C1")
            customers.create_customer.assert_not_called()
            self.assertEqual(self.api.customer_desk("O", self.key, "create", fields)["name"], "C1")
            self.assertEqual(customers.create_customer.call_args.kwargs["company"], "Co")
            self.assertEqual(customers.create_customer.call_args.kwargs["pos_profile_doc"], "P")

    def test_credit_uses_register_scope_and_honors_restricted_summary(self):
        from unittest.mock import Mock
        from posawesome.posawesome import api
        self.api._context = lambda *_: types.SimpleNamespace(user="t", pos_profile="P", company="Co")
        self.api._read = lambda *_: None
        self.api._writer = Mock()
        self.frappe.get_list = Mock(return_value=[])
        customers = Mock()
        with patch.object(api, "customers", customers, create=True):
            for amounts in (None, {"PKR": 100}):
                customers.get_customer_credit_summary.return_value = {"outstanding": amounts, "as_of": "2026-01-01"}
                result = self.api.customer_desk("O", self.key, "credit", {"customer": "C", "company": "Other"})
                self.assertEqual(result["customer"], "C")
                customers.get_customer_credit_summary.assert_called_with("C", "P", company="Co")
                if amounts is None:
                    self.frappe.get_list.assert_not_called()
            self.assertEqual(self.frappe.get_list.call_args.kwargs["filters"]["company"], "Co")

    def test_terminal_rewards_require_current_balance_currency_and_single_source(self):
        self.api.reward_balance = lambda *a: dict(program="P", points=10, factor=2, currency="PKR")
        self.api.card_balance = lambda *a, **kw: dict(balance=20, currency="PKR")
        self.frappe.db.get_single_value = lambda *a: 2
        sale = dict(doctype="Sales Invoice", pos_profile="Shop", customer="C", currency="PKR", grand_total=55)
        loyalty = dict(sale, loyalty_program="P", redeem_loyalty_points=1, loyalty_points=10, loyalty_amount=20)
        gift = {"gift_card_redemptions": [{"gift_card_code": "TEST", "amount": 20}]}
        with patch.dict(sys.modules, {"frappe.utils": types.SimpleNamespace(flt=round)}):
            self.api.validate_reward(loyalty, {})
            self.api.validate_reward(sale, gift)
            self.api.validate_reward(dict(sale, grand_total=20), gift)
            self.api.validate_reward(dict(loyalty, grand_total=20), {})
            with self.assertRaises(PermissionError):
                self.api.validate_reward(dict(sale, grand_total=19), gift)
            for invoice, data in [(dict(loyalty, loyalty_amount=21), {}), (loyalty, gift),
                                  (dict(sale, currency="USD"), gift),
                                  (sale, {"gift_card_redemptions": [{"amount": 21}]})]:
                with self.assertRaises(PermissionError):
                    self.api.validate_reward(invoice, data)

    def test_resolve_pending_customer_before_submission(self):
        self.api.customer_desk = lambda *args: {"name": "C1"}
        self.frappe.get_doc = lambda *args: types.SimpleNamespace(check_permission=lambda *_: None,
            name="C1", customer_name="Verified", customer_group="G", territory="T", disabled=0,
            tax_category=None, default_price_list=None)
        invoice = {"customer": "local-id", "posa_pos_opening_shift": "O"}
        fields = {"request_id": "id", "customer_group": "G", "territory": "T"}
        with self.assertRaises(PermissionError):
            self.api.resolve_local_customer(invoice, self.key, dict(fields, request_id="other"))
        self.api.resolve_local_customer(invoice, self.key, fields)
        self.assertEqual(invoice["customer"], "C1")

    def test_device_cash_funding_excludes_non_funding_transactions(self):
        from unittest.mock import Mock
        from posawesome.posawesome.doctype.pos_closing_shift.closing_processing.funding import gift_cash
        self.frappe.get_all = Mock(return_value=[{"amount": 15, "offline_request": "A"},
                                                 {"amount": 5, "offline_request": "B"}, {"amount": 40}])
        self.assertEqual(gift_cash(self.frappe, "O"), 20)
        filters = self.frappe.get_all.call_args.kwargs["filters"]
        self.assertEqual(filters["reference_name"], "O")
        self.assertEqual(filters["transaction_type"], ["in", ["Issue", "Top Up"]])

    def test_card_funding_replay_checks_grant_and_identity(self):
        from datetime import datetime, timezone
        from unittest.mock import Mock
        from types import SimpleNamespace as Obj
        spec = importlib.util.spec_from_file_location("rewards", Path(__file__).with_name("terminal_rewards.py"))
        api = importlib.util.module_from_spec(spec)
        self.api._context = lambda *_: Obj(company="Co", pos_profile="P", user="U", posa_register_session="R",
                                           period_start_date=datetime(2026, 1, 1))
        self.api._writer = lambda *_: "R"
        self.api._read = lambda *_: None
        self.frappe.get_cached_doc = lambda *args: Obj(currency="PKR")
        self.frappe.db.get_value = Mock(return_value=None)
        validate = Mock(return_value="Boss")
        cards = Mock()
        from posawesome.posawesome import api as package
        with patch.dict(sys.modules, {"frappe":self.frappe,
                "frappe.utils":Obj(get_system_timezone=lambda:"UTC",get_datetime=lambda v:v,getdate=lambda v:v),
                "posawesome.posawesome.api.terminal_cutover":self.api,
                "posawesome.posawesome.api.reward_reservations":Obj(authorize=Mock()),
                "posawesome.posawesome.api.offline_cashier":Obj(validate_offline_cashier=validate),
                "posawesome.posawesome.api.pos_access":Obj(user_can_manage_pos=lambda name:name=="Boss")}), \
                patch.object(package,"gift_cards",cards,create=True), patch("zoneinfo.ZoneInfo",return_value=timezone.utc):
            spec.loader.exec_module(api)
            policy = {"mode":"Cash"}
            api.funding_policy = lambda _: policy
            code = "GC-"+"A"*32
            args = ["O",self.key,"token","2026-01-02T00:00:00Z","A"*36,"Issue",code,5,policy]
            api.fund(*args)
            validate.assert_called_once_with("token","P",args[3],require_supervisor=True)
            self.frappe.db.get_value.return_value = Obj(parent=code,transaction_type="Issue",amount=5,
                                                        reference_name="O",cashier="Boss")
            api.fund(*args)
            cards._issue.assert_called_once()
            args[7]=6
            with self.assertRaises(PermissionError):
                api.fund(*args)
            validate.return_value="Other"
            args[7]=5
            with self.assertRaises(PermissionError):
                api.fund(*args)

    def test_reward_preparation_scopes_balances_and_hides_codes(self):
        import hashlib
        from unittest.mock import Mock
        from types import SimpleNamespace as Obj
        spec = importlib.util.spec_from_file_location("rewards", Path(__file__).with_name("terminal_rewards.py"))
        api = importlib.util.module_from_spec(spec)
        profile = Obj(currency="PKR", customer="Walk-in", get=lambda key: True)
        self.frappe.get_cached_doc = lambda *args: profile
        self.frappe.get_cached_value = lambda *args: "PKR"
        self.frappe.has_permission = lambda *args: True
        self.frappe.get_list = Mock(return_value=[Obj(gift_card_code="SECRET", expiry_date=None, current_balance=11)])
        self.api._context = lambda *_: Obj(company="Co",pos_profile="Shop",user="U",posa_register_session="M")
        self.api._writer = lambda *_: "M"
        self.api._read = lambda *_: None
        from posawesome.posawesome import api as package
        reservations = Obj(holder=lambda m:m,key=lambda kind,c:c,claim=lambda owner,keys:keys)
        self.api.reward_balance = lambda *args: dict(points=10, factor=1, program="Club")
        with patch.dict(sys.modules, {"frappe":self.frappe,"frappe.utils":Obj(nowdate=lambda:"2026-01-01"),
                "posawesome.posawesome.api.terminal_cutover":self.api,
                "posawesome.posawesome.api.customers":Obj(get_customer_groups=lambda p:["Retail"])}), patch.object(package,"reward_reservations",reservations,create=True):
            spec.loader.exec_module(api)
            salt = "s"*32
            result = api.balances("O","gift",salt)
            self.assertNotIn("SECRET",str(result))
            self.assertEqual(result["rows"][0]["key"],hashlib.sha256((salt+"SECRET").encode()).hexdigest())
            self.assertEqual(self.frappe.get_list.call_args.kwargs["filters"]["company"],"Co")
            self.frappe.get_list.return_value = ["Walk-in","C"]
            self.assertEqual(api.balances("O","loyalty",salt)["rows"][0]["key"],"C")
            self.assertEqual(self.frappe.get_list.call_args.kwargs["filters"]["customer_group"],["in",["Retail"]])

    def test_device_cash_uses_verified_shift_and_returns_cumulative_outflow(self):
        from unittest.mock import Mock
        shift = types.SimpleNamespace(name="O", user="t", pos_profile="P", company="Co", posa_register_session="R")
        self.api._context = lambda *_: shift
        self.api._read = lambda *_: None
        self.api._writer = lambda *_: "R"
        self.frappe.has_permission = lambda *args: True
        self.frappe.get_cached_value = lambda *args: "PKR"
        self.frappe.get_all = lambda *args, **kw: [10, 15]
        service = Mock()
        service.get_cash_movement_context.return_value = dict(enable_cash_movement=True, currency="PKR",
            cash_mode_of_payment="Till", allowed_expense_accounts=["Fuel"], back_office_cash_account="Office")
        self.frappe.db.get_value = lambda *args, **kw: types.SimpleNamespace(
            name="M", pos_opening_shift="O", company="Co", docstatus=1)
        modules = {"posawesome.posawesome.api.cash_movement": types.SimpleNamespace(service=service),
                   "posawesome.posawesome.api.offline_cashier": types.SimpleNamespace(validate_offline_cashier=lambda *_:"C")}
        with patch.dict(sys.modules, modules):
            request = "native-" + "a"*36
            fields = dict(kind="Expense", account="Fuel", amount=15, remarks="Travel")
            with self.assertRaises(PermissionError):
                self.api.register_cash("O", self.key, "token", "post", request, dict(fields, account="Other"))
            self.api.register_cash("O", self.key, "token", "post", request, fields)
            result = self.api.register_cash("O", self.key, "token", "check", request)
            service.create_pos_expense.assert_called_once()
            self.assertEqual(result["total"], 25)
            self.assertEqual(service.create_pos_expense.call_args.args[0]["pos_opening_shift"], "O")
            from datetime import datetime, timezone
            shift.period_start_date = datetime(2026, 1, 1)
            service.get_cash_movement_context.return_value["default_source_account"] = "Drawer"
            saved = dict(fields, mode="Till", source="Drawer")
            utils = types.SimpleNamespace(get_system_timezone=lambda: "UTC", get_datetime=lambda value: value)
            with patch.dict(sys.modules, {"frappe.utils": utils}), patch("zoneinfo.ZoneInfo", return_value=timezone.utc):
                with self.assertRaises(PermissionError):
                    self.api.register_cash("O", self.key, "token", "post", request, saved, "2025-12-31T23:59:00Z")
                self.api.register_cash("O", self.key, "token", "post", request, saved, "2026-01-02T01:00:00Z")
                self.assertEqual(service.create_pos_expense.call_args.args[0]["posting_date"], "2026-01-02")

    def test_closed_device_status_never_falls_back_to_web_opening(self):
        self.api._register = lambda marker: types.SimpleNamespace(opening="O", terminal_user="t", pos_profile="P")
        with patch.dict(sys.modules, {"frappe.sessions": types.SimpleNamespace(get_csrf_token=lambda: "token")}):
            self.opening.docstatus = 2
            self.assertEqual(self.api.status(self.key), dict(opening="O", marker=self.key,
                user="t", profile="P", state="Closed"))

    def test_live_lookup_checks_assignment_profile_and_public_fields(self):
        from unittest.mock import Mock
        self.api._context = lambda *_: types.SimpleNamespace(name="O", user="t", pos_profile="P", company="Co")
        self.api._read = lambda *_: types.SimpleNamespace(
            state="Native", terminal_user="t", pos_profile="P", terminal=self.api._device_id(self.key))
        profile = dict(warehouse="WH", selling_price_list="Retail", customer_groups=[{"customer_group": "A"}])
        items = Mock(return_value=[dict(item_code="ABC", item_name="Soap", stock_uom="Box", buying_rate=999)])
        customers = Mock(return_value=[dict(name="C1")])
        self.frappe.get_list = customers
        modules = {
            "posawesome.posawesome.api.pos_access": types.SimpleNamespace(get_authorized_pos_profile=lambda *a, **k: profile),
            "posawesome.posawesome.api.items": types.SimpleNamespace(get_items=items),
            "posawesome.posawesome.api.item_processing.stock": types.SimpleNamespace(
                get_bulk_stock_availability=lambda rows: {("ABC", "WH", ""): 7}),
            "posawesome.posawesome.api.customers": types.SimpleNamespace(get_customer_groups=lambda p: ["A"]),
            "posawesome.posawesome.api.offline_sync.common": types.SimpleNamespace(_serialize_profile=lambda p: "{}"),
        }
        with patch.dict(sys.modules, modules):
            for opening, terminal in [("Other", self.key), ("O", "y"*36)]:
                with self.assertRaises(PermissionError):
                    self.api.lookup(opening, terminal, "items", "ABC")
            items.assert_not_called()
            row = self.api.lookup("O", self.key, "items", "ABC")["rows"][0]
            self.assertEqual(row, dict(item_code="ABC", item_name="Soap", stock_uom="Box", actual_qty=7))
            self.assertEqual(items.call_args.kwargs["price_list"], "Retail")
            self.assertEqual(self.api.lookup("O", self.key, "customers", "C1")["rows"], [{"name":"C1"}])
            self.assertEqual(customers.call_args.kwargs["filters"], {"disabled":0,"customer_group":["in",["A"]]})

    def test_direct_start_and_recovery_are_explicit(self):
        change = self.api.transition
        self.assertEqual(change(None, "start", self.key, {"web_closed": True}), "Native")
        native = {"state": "Native"}
        self.assertEqual(change(native, "recover", "", {"device_retired": True}), "Web")
        for previous, action, report in [(native, "start", {"web_closed": True}), (None, "start", {}),
                                         (native, "recover", {}), (None, "recover", {"device_retired": True})]:
            with self.assertRaises(PermissionError):
                change(previous, action, self.key, report)

    def test_fresh_report_required(self):
        transition = self.api.transition
        self.assertEqual(transition(None, "freeze", "", self.report), "Ready")
        for field in self.report:
            with self.assertRaises(PermissionError):
                transition(None, "freeze", "", {**self.report, field: 1})
        for value in (None, {}, {"hasCart": False}):
            with self.assertRaises(PermissionError):
                transition(None, "freeze", "", value)

    def test_api_sequence_and_expired_preflight(self):
        from unittest.mock import Mock

        class Row(dict):
            __getattr__ = dict.get

        shift = Row(name="OPEN", user="t", pos_profile="Shop", status="Open", docstatus=1)
        row = Row()
        self.api._context = lambda *_: shift
        self.api._read = lambda *_: row or None
        self.frappe.db.get_value = lambda table, *_args, **_kw: shift if table == "POS Opening Shift" else 0
        self.frappe.db.set_value = lambda table, opening, fields: row.update(fields)
        self.frappe.get_doc = lambda fields: types.SimpleNamespace(insert=lambda **kwargs: row.update(fields))
        elapsed = Mock(return_value=901)
        utils = types.SimpleNamespace(now_datetime=lambda: 1, time_diff_in_seconds=elapsed)
        with patch.dict(sys.modules, {"frappe.utils": utils}):
            frozen = self.api.change("freeze", "OPEN", report=self.report)
            self.assertEqual(frozen["state"], "Ready")
            with self.assertRaises(PermissionError):
                self.api.change("activate", "OPEN", frozen["marker"], self.key)
            elapsed.return_value = 10
            result = self.api.change("activate", "OPEN", frozen["marker"], self.key)
            self.assertEqual(result["state"], "Native")
            self.assertNotIn("terminal", result)
            self.assertNotEqual(row.terminal, self.key)
            result = self.api.change("release", "OPEN", frozen["marker"], self.key)
            self.assertEqual(result["state"], "Web")
            audit = Mock()
            self.frappe.get_doc = lambda *_: audit
            marker = "m" * 36
            self.api.change("start", "OPEN", marker, self.key, {"web_closed": True})
            report = {"device_retired": True, "confirm": "OPEN", "reason": "PC permanently retired"}
            with self.assertRaises(PermissionError):
                self.api.change("recover", "OPEN", "old-marker", report=report)
            result = self.api.change("recover", "OPEN", marker, report=report)
            self.assertEqual(result["state"], "Web")
            self.assertNotEqual(result["marker"], marker)
            audit.add_comment.assert_called_once()
            shift.status = "Closed"
            with self.assertRaises(PermissionError):
                self.api.change("freeze", "OPEN", report=self.report)

    def test_one_writer_and_idempotent_recovery(self):
        transition = self.api.transition
        ready = {"state": "Ready"}
        native = {"state": "Native", "terminal": self.api._device_id(self.key)}
        self.assertEqual(transition(ready, "activate", self.key, None), "Native")
        self.assertEqual(transition(native, "activate", self.key, None), "Native")
        for action in ("activate", "release", "freeze", "cancel"):
            with self.assertRaises(PermissionError):
                transition(native, action, "other" * 8, self.report)
        self.assertEqual(transition(native, "release", self.key, None), "Web")
        self.assertEqual(transition(ready, "cancel", "", None), "Web")

    def test_legacy_upgrade_requires_owner_and_admin_retirement_is_audited(self):
        from unittest.mock import Mock

        marker = "m" * 36
        row = types.SimpleNamespace(state="Native", marker=marker, terminal=self.api._device_id(self.key))
        shift = types.SimpleNamespace(name="S", user="t", pos_profile="P")
        self.api._register = Mock(return_value=None)
        self.frappe.db.set_value = Mock()
        self.frappe.get_doc = Mock()
        report = {"device": "d" * 36}
        with self.assertRaises(PermissionError):
            self.api._change_register(shift, row, "register", "x"*36, marker, report)
        self.frappe.db.set_value.assert_not_called()
        self.api._change_register(shift, row, "register", self.key, marker, report)
        self.frappe.db.set_value.assert_called_once_with(self.api.TABLE, "S",
            {"state": "Web", "terminal": "", "marker": ""})
        self.assertEqual(self.frappe.get_doc.call_args.args[0]["terminal"], row.terminal)
        self.api._register.return_value = types.SimpleNamespace(state="Active", opening="S")
        self.api._read = Mock()
        self.frappe.only_for = Mock(side_effect=PermissionError)
        with self.assertRaises(PermissionError):
            self.api.retire_register(marker, marker, "missing PC")
        self.frappe.only_for.assert_called_once_with("System Manager")
        self.frappe.only_for.side_effect = None
        with self.assertRaises(PermissionError):
            self.api.retire_register(marker, "different", "missing PC")
        self.api.retire_register(marker, marker, "missing PC")
        self.frappe.db.set_value.assert_called_with(self.api.REGISTERS, marker,
            {"state": "Retired", "reason": "missing PC"})
        self.frappe.get_doc.return_value.add_comment.assert_called_once()

    def test_independent_registers_coexist_and_finish_separately(self):
        class Row(dict):
            __getattr__ = dict.get

        shift = Row(name="S", user="t", pos_profile="P", status="Open", docstatus=1)
        self.api._context = lambda *_: shift
        self.api._read = lambda *_: None
        devices = {}

        def get_value(table, filters, fields, **kwargs):
            if table == "POS Opening Shift":
                return shift.get(fields) if isinstance(fields, str) else shift
            if isinstance(filters, str):
                return devices.get(filters)
            row = next((d for d in devices.values() if all(d[k] == v for k, v in filters.items())), None)
            return row.name if row and fields == "name" else row

        self.frappe.db.get_value = get_value
        self.frappe.db.set_value = lambda table, name, field, value: devices[name].update({field: value})
        self.frappe.get_doc = lambda data: types.SimpleNamespace(
            insert=lambda **kwargs: devices.update({data["marker"]: Row(data, name=data["marker"])}))
        doc = dict(posa_pos_opening_shift="S", pos_opening_shift="S", pos_profile="P")
        for letter in ("a", "b"):
            key = letter * 35 + "x"
            marker = letter * 36
            for _ in range(2):
                self.api.change("register", "S", marker, key, {"device": letter * 35 + "d"})
            self.frappe.flags.pos_writer = key
            self.api.check_writer(doc)
            self.assertEqual(doc["posa_device_register"], marker)
        self.assertEqual(len(devices), 2)
        with patch.dict(sys.modules, {"frappe.sessions": types.SimpleNamespace(get_csrf_token=lambda: "csrf")}):
            self.assertEqual(self.api.status()["state"], "Web")
            self.assertEqual(self.api.status("a"*36)["state"], "Native")
            self.assertEqual(self.api.status("z"*36)["state"], "Web")
            self.assertNotIn("terminal", self.api.status("a"*36))
        self.frappe.session.user = "other"
        with self.assertRaises(PermissionError):
            self.api.check_writer(doc)
        self.frappe.session.user = "t"
        self.frappe.flags.pos_writer = None
        self.api.check_writer(doc)
        self.assertEqual(doc["posa_device_register"], "Web")
        with self.assertRaises(PermissionError):
            self.api.change("start", "S", "c"*36, self.key, {"web_closed": True})
        with self.assertRaises(PermissionError):
            self.api.change("finish", "S", "a"*36, "b"*35 + "x")
        for letter in ("a", "b"):
            with self.assertRaises(PermissionError):
                self.api.require_web_opening(doc)
            key = letter * 35 + "x"
            for _ in range(2):
                self.api.change("finish", "S", letter*36, key)
            self.frappe.flags.pos_writer = key
            with self.assertRaises(PermissionError):
                self.api.check_writer(doc)
            with self.assertRaises(PermissionError):
                self.api.change("register", "S", letter*36, key, {"device": letter*35 + "d"})
        self.api.require_web_opening(doc)

    def test_duplicate_closing_rows_blocked(self):
        self.api._read = lambda *_: None
        self.api._active = lambda *_: None
        self.frappe.get_all = lambda *a, **kw: ["INV"]
        for field in ("sales_invoice", "pos_invoice"):
            with self.assertRaises(PermissionError):
                self.api.require_web_opening(dict(pos_opening_shift="S", pos_transactions=[{field: "INV"}] * 2))

    def test_submission_and_closing_obey_ownership(self):
        doc = dict(posa_pos_opening_shift="S", pos_opening_shift="S", pos_profile="P")
        row = types.SimpleNamespace(state="Native", terminal_user="t", pos_profile="P",
                                    terminal=self.api._device_id(self.key))
        self.api._read = lambda *_: row
        with self.assertRaises(PermissionError):
            self.api.check_writer(doc)
        with self.assertRaises(PermissionError):
            self.api.require_web_opening(doc)
        self.frappe.flags.pos_writer = self.key
        self.api.check_writer(doc)
        self.opening.pos_closing_shift = "CLOSED"
        with self.assertRaises(PermissionError):
            self.api.check_writer(doc)
        self.opening.pos_closing_shift = None
        self.frappe.session.user = "another"
        with self.assertRaises(PermissionError):
            self.api.check_writer(doc)
        row.state = "Web"
        with self.assertRaises(PermissionError):
            self.api.check_writer(doc)
        self.frappe.flags.pos_writer = None
        self.api.check_writer(doc)
        self.api.require_web_opening(doc)


if __name__ == "__main__":
    unittest.main()
