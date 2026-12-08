import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch


class TestLabelDataSources(TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location(
            f"{__package__}.label_data_sources", Path(__file__).with_name("label_data_sources.py")
        )
        self.module = importlib.util.module_from_spec(spec)
        self.frappe = SimpleNamespace(
            _=str,
            whitelist=lambda: lambda fn: fn,
            get_list=Mock(),
            get_all=Mock(),
            get_doc=Mock(),
            PermissionError=PermissionError,
            throw=Mock(side_effect=lambda message, exception=ValueError: raise_error(exception(message))),
        )
        self.authorize = Mock(return_value=SimpleNamespace(company="Company A"))
        with patch.dict(sys.modules, {
            "frappe": self.frappe,
            "frappe.model.naming": SimpleNamespace(make_autoname=Mock()),
            "frappe.utils": SimpleNamespace(flt=float),
            f"{__package__}.pos_access": SimpleNamespace(get_authorized_pos_profile=self.authorize),
        }):
            spec.loader.exec_module(self.module)

    def receipt(self, company="Company A"):
        doc = SimpleNamespace(
            name="PR-1", company=company, docstatus=1, is_return=0,
            check_permission=Mock(),
            items=[
                SimpleNamespace(item_code="A", item_name="Item A", uom="Box", qty=2,
                                warehouse="Warehouse A", get=lambda field: "BATCH-1"),
                SimpleNamespace(item_code="A", uom="Box", qty=0),
            ],
        )
        self.frappe.get_doc.return_value = doc
        return doc

    def test_receipt_search_uses_canonical_company_and_list_permissions(self):
        self.frappe.get_list.return_value = []
        self.module.search_label_source_documents("Purchase Receipt", "PR", pos_profile="Register")
        query = self.frappe.get_list.call_args
        self.assertEqual(query.args, ("Purchase Receipt",))
        self.assertEqual(query.kwargs["filters"], {"company": "Company A", "docstatus": 1, "is_return": 0})

    def test_receipt_import_preserves_accepted_quantity_uom_and_origin(self):
        receipt = self.receipt()
        self.frappe.get_list.return_value = [SimpleNamespace(name="A", stock_uom="Nos")]
        self.frappe.get_all.return_value = [
            SimpleNamespace(parent="A", uom=None, barcode="unit"),
            SimpleNamespace(parent="A", uom="Box", barcode="box"),
        ]

        rows = self.module.get_purchase_receipt_items("PR-1", "Register")

        receipt.check_permission.assert_called_once_with("read")
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["barcode"], rows[0]["qty"], rows[0]["uom"]), ("box", 2, "Box"))
        self.assertEqual(rows[0]["reference_docname"], "PR-1")
        self.assertEqual(rows[0]["warehouseLocation"], "Warehouse A")

        self.frappe.get_all.return_value.pop()
        self.assertIsNone(self.module.get_purchase_receipt_items("PR-1", "Register")[0]["barcode"])

    def test_cross_company_receipt_is_rejected_before_item_lookup(self):
        self.receipt("Company B")
        with self.assertRaises(PermissionError):
            self.module.get_purchase_receipt_items("PR-1", "Register")
        self.frappe.get_list.assert_not_called()


def raise_error(error):
    raise error
