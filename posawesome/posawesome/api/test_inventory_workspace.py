import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class TestInventoryWorkspace(unittest.TestCase):
    def setUp(self):
        self.frappe = Mock()
        self.frappe._ = str
        self.frappe.PermissionError = PermissionError
        self.frappe.throw.side_effect = PermissionError
        self.frappe.whitelist.return_value = lambda fn: fn
        self.frappe.has_permission.return_value = True
        spec = importlib.util.spec_from_file_location(
            "_inventory_workspace", Path(__file__).with_name("inventory_workspace.py"),
        )
        self.module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.utils": SimpleNamespace(cint=int),
            "posawesome.posawesome.api.pos_access": SimpleNamespace(get_authenticated_pos_user=lambda: "store"),
        }):
            spec.loader.exec_module(self.module)

    def test_cross_company_warehouse_is_rejected_before_loading_stock(self):
        self.frappe.get_doc.side_effect = [Mock(), Mock(company="Other Company", disabled=0, is_group=0)]
        with self.assertRaises(PermissionError):
            self.module.list_stock("Company A", "Warehouse B")
        self.frappe.get_list.assert_not_called()

    def test_stock_query_only_reads_bins_for_visible_items_on_page(self):
        class Row(dict):
            __getattr__ = dict.__getitem__

        self.frappe.get_doc.side_effect = [Mock(), Mock(company="Company A", disabled=0, is_group=0)]
        self.frappe.get_list.side_effect = [
            [Row(name="ITEM-A"), Row(name="ITEM-B")],
            [Row(item_code="ITEM-A", actual_qty=3)],
        ]
        with patch.object(self.module, "PAGE_SIZE", 1):
            result = self.module.list_stock("Company A", "Warehouse A")
        self.assertEqual(result, {"items": [{"name": "ITEM-A", "stock": {"item_code": "ITEM-A", "actual_qty": 3}}],
                                  "next_start": 1})
        self.assertEqual(self.frappe.get_list.call_args.kwargs["filters"], {
            "warehouse": "Warehouse A", "item_code": ("in", ["ITEM-A"]),
        })

    def test_item_detail_does_not_query_optional_denied_sources(self):
        item = Mock(is_stock_item=1, has_serial_no=1, has_batch_no=1)
        item.get.side_effect = {
            "reorder_levels": [
                SimpleNamespace(warehouse="Warehouse A", warehouse_group=None, warehouse_reorder_level=5,
                                warehouse_reorder_qty=10),
                SimpleNamespace(warehouse="Warehouse B", warehouse_group=None, warehouse_reorder_level=99,
                                warehouse_reorder_qty=99),
            ],
            "barcodes": [],
        }.get
        self.frappe.get_doc.side_effect = [Mock(), Mock(company="Company A", disabled=0, is_group=0), item]
        self.frappe.has_permission.side_effect = lambda doctype, *args, **kwargs: doctype in ("Warehouse", "Item", "Bin")
        result = self.module.get_item_stock_detail("Company A", "Warehouse A", "ITEM-A")
        item.check_permission.assert_called_once_with("read")
        item.apply_fieldlevel_read_permissions.assert_called_once()
        self.assertEqual(result["reorder"], [{"warehouse": "Warehouse A", "level": 5, "quantity": 10}])
        for field in ("prices", "batches", "serials"):
            self.assertIsNone(result[field])
        self.frappe.get_list.assert_not_called()
