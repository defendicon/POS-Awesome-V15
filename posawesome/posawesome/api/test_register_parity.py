from copy import deepcopy
import unittest

from .register_parity import compare


class RegisterParity(unittest.TestCase):
    def setUp(self):
        self.web = ({"update_stock": 1, "items": [{"qty": 1}], "payments": [{"amount": 5}]},
                    [{"account": "A", "debit": 5}, {"account": "B", "credit": 5}],
                    [{"item_code": "I", "actual_qty": -1}])

    def test_order_and_decimal_representation(self):
        other = deepcopy(self.web)
        other[1].reverse()
        other[0]["payments"][0]["amount"] = "5.000"
        self.assertTrue(compare(self.web, other)["matched"])

    def test_missing_ledgers_never_match(self):
        empty = (self.web[0], [], [])
        self.assertFalse(compare(empty, empty)["matched"])

    def test_detect_wrong_tender_stock_and_gl(self):
        other = deepcopy(self.web)
        other[0]["payments"][0]["mode_of_payment"] = "Bank"
        other[2][0]["actual_qty"] = -2
        other[1][0]["debit"] = 7
        self.assertCountEqual(compare(self.web, other)["review"],
            ["payments", "stock_ledger", "general_ledger", "native_missing_or_unbalanced_gl"])
