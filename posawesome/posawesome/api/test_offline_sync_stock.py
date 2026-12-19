import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import MagicMock, call, patch

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(
    0,
    str(REPO_ROOT / "posawesome" / "posawesome" / "api" / "test_support"),
)

from offline_sync_harness import (
    install_offline_sync_package_stubs,
    load_offline_sync_common,
)


class AttrDict(dict):
    __getattr__ = dict.get

    def as_dict(self):
        return dict(self)


def _install_stubs():
    install_offline_sync_package_stubs()

    frappe_module = types.ModuleType("frappe")
    frappe_module._ = lambda text: text
    frappe_module.throw = lambda message: (_ for _ in ()).throw(Exception(message))
    frappe_module.whitelist = lambda *args, **kwargs: (lambda fn: fn)
    frappe_module.get_cached_doc = lambda doctype, name: AttrDict(
        {
            "name": name,
            "warehouse": "Stores - TC",
            "modified": "2026-04-09T10:01:00",
        }
    )

    builder = types.ModuleType("frappe.query_builder")
    functions = types.ModuleType("frappe.query_builder.functions")
    builder.DocType = MagicMock()
    functions.Max = MagicMock()
    sys.modules["frappe.query_builder"] = builder
    sys.modules["frappe.query_builder.functions"] = functions
    frappe_module.qb = MagicMock()
    frappe_module.db = types.SimpleNamespace(
        get_value=lambda doctype, name, field: 0,
        get_descendants=lambda doctype, warehouse: [],
    )
    sys.modules["frappe"] = frappe_module

    api_utils_module = types.ModuleType("posawesome.posawesome.api.utils")
    api_utils_module.get_active_pos_profile = lambda user=None: {
        "name": "POS-TEST",
        "warehouse": "Stores - TC",
        "modified": "2026-04-09T10:01:00",
    }
    sys.modules["posawesome.posawesome.api.utils"] = api_utils_module

    stock_module = types.ModuleType("posawesome.posawesome.api.item_processing.stock")
    stock_module.get_bulk_stock_availability = lambda rows: {
        (row["item_code"], row["warehouse"], ""): index + 5 for index, row in enumerate(rows)
    }
    sys.modules["posawesome.posawesome.api.item_processing.stock"] = stock_module
    sys.modules["posawesome.posawesome.api.offline_sync.common"] = load_offline_sync_common()


def _load_module():
    module_name = "test_offline_sync_stock_target"
    file_path = REPO_ROOT / "posawesome" / "posawesome" / "api" / "offline_sync" / "stock.py"
    spec = importlib.util.spec_from_file_location(module_name, file_path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


class TestOfflineSyncStock(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with patch.dict(sys.modules):
            _install_stubs()
            cls.module = _load_module()

    def setUp(self):
        self.bins = self.module.DocType.return_value
        self.bins.modified.__gt__.return_value = "modified_filter"
        self.bins.item_code.__gt__.return_value = "cursor_filter"
        self.query = MagicMock()
        self.module.frappe.qb.from_.return_value = self.query
        for method in ("select", "where", "groupby", "orderby", "limit"):
            getattr(self.query, method).return_value = self.query
        self.query.run.return_value = [
            {"item_code": "ITEM-001", "modified": "2026-04-09T10:02:00"},
            {"item_code": "ITEM-002", "modified": "2026-04-09T10:03:00"},
            {"item_code": "ITEM-003", "modified": "2026-04-09T10:04:00"},
        ]

    def test_group_warehouse_delta_uses_builder_aggregate_and_cursor(self):
        db = self.module.frappe.db
        watermark = "2026-04-09T10:01:00"
        self.query.run.return_value = self.query.run.return_value[2:]
        with patch.object(db, "get_value", return_value=1), patch.object(
            db, "get_descendants", return_value=["East", "West"]
        ):
            result = self.module.sync_stock(
                pos_profile="POS-TEST", watermark=watermark, start_after="ITEM-002", limit=2
            )

        self.module.DocType.assert_called_with("Bin")
        self.module.Max.assert_called_with(self.bins.modified)
        self.module.Max.return_value.as_.assert_called_with("modified")
        self.query.select.assert_called_once_with(
            self.bins.item_code, self.module.Max.return_value.as_.return_value
        )
        self.bins.warehouse.isin.assert_called_with(["East", "West"])
        self.bins.modified.__gt__.assert_called_with(watermark)
        self.bins.item_code.__gt__.assert_called_with("ITEM-002")
        self.query.assert_has_calls([
            call.where(self.bins.warehouse.isin.return_value),
            call.where("modified_filter"),
            call.where("cursor_filter"),
            call.groupby(self.bins.item_code),
            call.orderby(self.bins.item_code),
            call.limit(3),
            call.run(as_dict=True),
        ])
        self.assertFalse(result["has_more"])
        self.assertEqual(result["next_watermark"], "2026-04-09T10:04:00")

    def test_sync_stock_returns_scoped_actual_qty_changes(self):
        response = self.module.sync_stock(
            pos_profile="POS-TEST",
            watermark="2026-04-09T09:59:00",
            limit=5,
        )

        self.assertEqual(
            [item["key"] for item in response["changes"]],
            ["stock::ITEM-001", "stock::ITEM-002", "stock::ITEM-003"],
        )
        self.assertEqual(response["changes"][0]["data"]["actual_qty"], 5)
        self.assertEqual(response["changes"][1]["data"]["warehouse"], "Stores - TC")
        self.assertEqual(response["deleted"], [])
        self.assertEqual(response["next_watermark"], "2026-04-09T10:04:00")
        self.assertEqual(response["schema_version"], self.module.SYNC_SCHEMA_VERSION)
        self.assertIn("next_watermark", response)
        self.assertIn("has_more", response)

    def test_sync_stock_supports_initial_pagination_without_watermark(self):
        response = self.module.sync_stock(
            pos_profile="POS-TEST",
            watermark=None,
            limit=2,
        )

        self.assertEqual(
            [item["key"] for item in response["changes"]],
            ["stock::ITEM-001", "stock::ITEM-002"],
        )
        self.assertTrue(response["has_more"])
        self.assertEqual(response["next_watermark"], "2026-04-09T10:03:00")
        self.assertEqual(response["schema_version"], self.module.SYNC_SCHEMA_VERSION)
        self.assertIn("next_watermark", response)
        self.assertIn("has_more", response)


if __name__ == "__main__":
    unittest.main()
