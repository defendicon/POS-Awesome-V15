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
from unittest.mock import patch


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
            db.thread.db.close()
