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


if __name__ == "__main__":
    unittest.main()
