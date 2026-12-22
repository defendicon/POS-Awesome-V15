"""Contract for the content-free terminal change notification."""
import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from posawesome.hooks import doc_events


class CatalogEvents(unittest.TestCase):
    def test_existing_handlers_and_commit_only_events(self):
        publish = Mock()
        spec = importlib.util.spec_from_file_location(
            "stock_realtime", Path(__file__).parents[1] / "stock_realtime.py"
        )
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": SimpleNamespace(publish_realtime=publish),
            "frappe.utils": SimpleNamespace(flt=float),
        }):
            spec.loader.exec_module(module)
        self.assertIn("posawesome.posawesome.stock_realtime.publish_bin_stock_change",
                      doc_events["Bin"]["on_update"])
        self.assertTrue(doc_events["Customer"]["validate"])
        self.assertTrue(doc_events["Item"]["on_update"])
        for doctype in ("Item", "Customer", "Item Price", "Bin", "Stock Ledger Entry"):
            for method in ("on_change", "after_delete", "after_rename"):
                handler = doc_events[doctype][method]
                self.assertEqual(handler, "posawesome.posawesome.stock_realtime.notify_catalog")
                module.notify_catalog({"name": "private"}, method)
                publish.assert_called_once_with("posa_catalog_changed", {}, room="all", after_commit=True)
                publish.reset_mock()
