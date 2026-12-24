"""Exercise competing registers against a real unique key in an isolated SQL database."""
import importlib.util
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
from threading import Barrier, local
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


class Database:
    def __init__(self):
        self.thread = local()
        self.barrier = None

    def bulk_insert(self, table, fields, values, ignore_duplicates):
        assert table == "POS Reward Reservation" and fields == ["name", "holder"] and ignore_duplicates
        if self.barrier:
            self.barrier.wait(timeout=5)
        self.thread.db.executemany("INSERT OR IGNORE INTO `tabPOS Reward Reservation` VALUES (?,?)", values)

    def sql(self, query, params):
        keys = params.get("keys", ())
        query = query.replace(" FOR UPDATE", "").replace("%(keys)s", "(" + ",".join("?" for _ in keys) + ")")
        if "token" in params:
            return self.thread.db.execute(query.replace("%(token)s", "?").replace("%(owner)s", "?"),
                                          (params["token"], params["owner"]))
        args = (params["owner"], *keys) if "owner" in params else keys
        return self.thread.db.execute(query.replace("%(owner)s", "?"), args).fetchall()


class TestRewardReservations(unittest.TestCase):
    def test_two_registers_race_for_the_same_balances_and_transfer_after_finish(self):
        db = Database()
        spec = importlib.util.spec_from_file_location("rewards", Path(__file__).with_name("reward_reservations.py"))
        api = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"frappe": SimpleNamespace(db=db, throw=self.fail)}):
            spec.loader.exec_module(api)
        api.holder = lambda marker: marker
        api.frappe.flags = SimpleNamespace()
        api.frappe.session = SimpleNamespace(user="cashier")
        keys = [api.key("gift", "GC-123"), api.key("loyalty", "C1")]
        self.assertEqual(keys[0], api.key("gift", " gc-123 "))
        self.assertNotEqual(keys[0], api.key("loyalty", "GC-123"))
        with TemporaryDirectory() as folder:
            path = Path(folder) / "test.db"
            db.thread.db = sqlite3.connect(path)
            db.thread.db.execute("CREATE TABLE `tabPOS Reward Reservation`(name TEXT PRIMARY KEY,holder TEXT)")
            def claim(owner):
                conn = db.thread.db = sqlite3.connect(path)
                try:
                    with conn:
                        return api.claim(owner, keys)
                finally:
                    conn.close()

            db.barrier = Barrier(2)
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(claim, ["A", "B"]))
            db.barrier = None
            self.assertEqual(sorted(map(len, results)), [0, 2])
            first, second = ("A", "B") if results[0] else ("B", "A")
            with db.thread.db:
                self.assertEqual(api.claim(first, keys), set(keys))
                self.assertEqual(api.claim(second, keys), set())
                api.release(second)
                self.assertEqual(api.claim(second, keys), set())
                api.release(first)
                self.assertEqual(api.claim(second, keys), set(keys))
                self.assertEqual(api.claim(first, keys), set())
            doc = dict(customer="C1", pos_profile="Store", posa_client_request_id="WEB1", loyalty_amount=10)
            card = {"gift_card_redemptions": [{"gift_card_code": "gc-123", "amount": 10}]}
            with db.thread.db:
                with self.assertRaisesRegex(AssertionError, "reserved"):
                    api.guard_web(doc)
                with self.assertRaisesRegex(AssertionError, "reserved"):
                    api.guard_web(dict(doc, loyalty_amount=0), card)
                api.release(second)
                web = api.web_owner("Store", "C1", "WEB1")
                self.assertEqual(api.claim(web, [keys[1]]), {keys[1]})
                api.guard_web(dict(doc, loyalty_amount=0), card)
                self.assertEqual(api.claim(first, [keys[1]]), set())
                with self.assertRaisesRegex(AssertionError, "reserved"):
                    api.guard_web(dict(doc, posa_client_request_id="WEB2"))
                db.thread.db.commit()
                with patch.object(api.frappe.session, "user", "other"):
                    with self.assertRaisesRegex(AssertionError, "reserved"):
                        with db.thread.db:  # rollback any partial acquisition on conflict
                            api.guard_web(doc, card)
                api.guard_web(doc, card)
                self.assertEqual(api.claim(first, keys), set(keys))
                api.frappe.flags.pos_writer = "validated-terminal"
                api.guard_web(doc, card)
            db.thread.db.close()

    def test_web_reserve_check_and_release_use_the_authorized_profile(self):
        import posawesome.posawesome.api as package
        shift = SimpleNamespace(pos_profile="Store", posa_register_session=None)
        context = SimpleNamespace(
            _context=lambda opening: shift, require=self.assertTrue,
            reward_balance=lambda profile, fields: dict(fields, points=10, factor=2),
        )
        framework = SimpleNamespace(
            whitelist=lambda **kwargs: lambda fn: fn, throw=self.fail,
            db=SimpleNamespace(get_value=Mock(return_value="native-device")),
        )
        api = SimpleNamespace(
            TABLE="POS Reward Reservation", web_owner=Mock(return_value="web-1"),
            key=lambda kind, code: (kind, code), claim=Mock(side_effect=lambda owner, keys: keys),
            release_owner=Mock(),
        )
        spec = importlib.util.spec_from_file_location("web_rewards", Path(__file__).with_name("web_rewards.py"))
        web = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"frappe": framework, "posawesome.posawesome.api.terminal_cutover": context}), \
                patch.object(package, "reward_reservations", api, create=True):
            spec.loader.exec_module(web)
        args = ("opening", "customer", "request-for-web-123")
        with self.assertRaisesRegex(AssertionError, "reserved"):
            web.check(*args, cards='["GC"]')
        self.assertEqual(web.reserve(*args)["points"], 10)
        api.claim.assert_called_once_with("web-1", [("loyalty", "customer")])
        framework.db.get_value.return_value = "web-1"
        self.assertTrue(web.check(*args, loyalty="1", cards="[]")["available"])
        self.assertTrue(web.reserve(*args, operation="release")["released"])
        api.release_owner.assert_called_once_with("web-1")
        shift.posa_register_session = "device"
        with self.assertRaises(AssertionError):
            web.reserve(*args)
