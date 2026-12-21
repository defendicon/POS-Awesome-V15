"""Portable journal checks. Real trigger installation requires a disposable MariaDB site."""
import hashlib
import importlib.util
from pathlib import Path
import sqlite3
import sys
import types
import unittest
from unittest.mock import Mock, patch


BASE = "posawesome.posawesome.api."
SYNC = BASE + "offline_sync."


def load(name):
    spec = importlib.util.spec_from_file_location(
        SYNC + name, Path(__file__).parent / "offline_sync" / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TestJournal(unittest.TestCase):
    def setUp(self):
        db = self.db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("CREATE TABLE posa_terminal_changes "
                   "(id INTEGER PRIMARY KEY,batch INTEGER,kind TEXT,identity_key TEXT,related TEXT)")
        db.execute("INSERT INTO posa_terminal_changes VALUES(1,0,'epoch','db',NULL)")

        def sql(query, values=()):
            query = query.replace(" FOR UPDATE", "").replace("%s", "?")
            if " IN ?" in query:
                query = query.replace(" IN ?", " IN (" + ",".join("?" for _ in values[1]) + ")")
                values = (values[0], *values[1])
            if "DELETE " in query:
                query = query.replace(" LIMIT 4000", "")
            return db.execute(query, values).fetchall()

        self.frappe = types.SimpleNamespace(whitelist=lambda **kw: lambda fn: fn,
                                            db=types.SimpleNamespace(sql=sql), get_all=Mock(return_value=[]))
        modules = {"frappe": self.frappe}
        with patch.dict(sys.modules, modules):
            self.journal = load("terminal_journal")
        modules.update({
            SYNC[:-1]: types.SimpleNamespace(terminal_journal=self.journal),
            SYNC+"terminal_delta": types.SimpleNamespace(authorized=Mock()),
            SYNC+"stock": types.SimpleNamespace(_resolve_warehouses=lambda p: ["WH"]),
            BASE+"terminal_cutover": types.SimpleNamespace(require=self.assertTrue),
            BASE+"customers": types.SimpleNamespace(customer_rows=Mock(return_value=[]),
                                                   get_customer_groups=lambda p: ["Allowed"]),
            SYNC+"item_prices": types.SimpleNamespace(ITEM_PRICE_FIELDS=["name"],
                                                      _profile_price_lists=lambda p: (["Retail"], None)),
        })
        self.modules = modules
        mocked = patch.dict(sys.modules, modules)
        mocked.start()
        self.addCleanup(mocked.stop)
        self.api = load("terminal_changes")

    def insert(self, identity):
        self.db.execute("INSERT INTO posa_terminal_changes VALUES(?,NULL,'customers','C',NULL)", (identity,))

    def test_migration_is_idempotent_and_reports_missing_privileges(self):
        self.frappe.conf = {"db_type": "mariadb"}
        self.frappe.log_error = Mock()
        self.frappe.get_traceback = Mock(return_value="trigger permission denied")
        with patch.object(self.journal, "installed", return_value=True), patch.object(
            self.journal, "uninstall"
        ) as uninstall:
            self.journal.ensure_installed()
            uninstall.assert_not_called()
        with patch.object(self.journal, "install", side_effect=PermissionError):
            self.journal.ensure_installed()
            self.frappe.log_error.assert_called_once()

    def test_idle_poll_out_of_order_commit_and_rollback(self):
        self.assertEqual(self.journal.checkpoint_state()["batch"], 0)
        self.insert(9)
        self.assertEqual(self.journal.checkpoint_state()["batch"], 1)
        self.db.commit()
        self.insert(7)
        self.db.rollback()
        self.assertEqual(self.journal.checkpoint_state()["batch"], 1)
        self.insert(5)
        self.assertEqual(self.journal.checkpoint_state()["batch"], 2)
        self.assertEqual(self.journal.window("db", 1, 2, [1, 0]), [(2, 5, "customers", "C", None)])
        self.assertIsNone(self.journal.window("old", 0, 2, [0, 0]))

    def test_pagination_and_retention(self):
        for i in range(2, 104):
            self.insert(i)
        self.journal.checkpoint_state()
        first = self.api.changes("o", "p", "db", 0, 1, [0, 0])
        self.assertEqual(first["next"], [1, 101])
        self.assertEqual(len(self.journal.window("db", 0, 1, first["next"])), 2)
        self.db.execute("UPDATE posa_terminal_changes SET batch=256 WHERE id=1")
        self.insert(105)
        self.journal.checkpoint_state()
        self.assertTrue(self.api.changes("o", "p", "db", 0, 1, [0, 0])["reset"])

    def test_disabled_customer_warehouse_filter_and_deduplication(self):
        result = self.api.project({}, [(1, 3, "customers", "C", None), (1, 4, "customers", "C", None),
                                       (1, 5, "stock", "I", "Other")])
        self.modules[BASE+"customers"].customer_rows.assert_called_once_with(
            {"disabled": 0, "name": ["in", ["C"]], "customer_group": ["in", ["Allowed"]]}, 1)
        self.assertEqual(result["removed"]["customers"], [hashlib.sha256(b"C").hexdigest()])
        self.assertEqual(result["removed"]["stock"], [])
        self.assertEqual(self.frappe.get_all.call_args.kwargs["or_filters"], {"customer": ["in", ["C"]]})

    def test_changed_bin_uses_only_changed_item_and_warehouse(self):
        stock = self.modules[SYNC+"stock"]
        stock._collect_stock_rows = Mock(return_value=[])
        stock.stock_changes = Mock(return_value=[])
        search = Mock(return_value=[{"item_code": "A"}])
        with patch.dict(sys.modules, {
            BASE+"item_processing.search": types.SimpleNamespace(terminal_items=search),
            SYNC+"items": types.SimpleNamespace(checkout_rows=lambda r: r),
            SYNC+"common": types.SimpleNamespace(_serialize_profile=lambda p: p),
        }):
            self.api.project({"warehouse": "WH"}, [(1, 2, "stock", "A", "WH")])
        self.assertEqual(search.call_args.args[1], ["A"])
        self.assertEqual(stock._collect_stock_rows.call_args.args[1:], (None, None, 1, ["A"]))
        self.frappe.get_all.assert_not_called()

    def test_scope_reset_and_trigger_coverage(self):
        self.db.execute("INSERT INTO posa_terminal_changes VALUES(2,NULL,'reset','W',NULL)")
        self.journal.checkpoint_state()
        self.assertEqual(self.api.changes("o", "p", "db", 0, 1, [0, 0]), {"reset": True})
        triggers = dict(self.journal.triggers())
        self.assertEqual(len(triggers), len(self.journal.SOURCES) * 3)
        self.assertIn("OLD.`item_code`", triggers["posa_sync_bin_update"])
        self.assertIn("NEW.`item_code`", triggers["posa_sync_bin_update"])
        self.assertIn("OLD.`name`", triggers["posa_sync_customer_delete"])


if __name__ == "__main__":
    unittest.main()
