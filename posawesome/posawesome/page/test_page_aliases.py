import json
from pathlib import Path
import unittest


class TestPosPageAliases(unittest.TestCase):
    def test_operational_home_has_a_separate_page_and_desk_shortcut(self):
        page_dir = Path(__file__).resolve().parent
        operations = json.loads((page_dir / "posa_workspace" / "posa_workspace.json").read_text())
        billing = json.loads((page_dir / "posapp" / "posapp.json").read_text())
        desk = json.loads(
            (page_dir.parent / "workspace" / "pos_awesome" / "pos_awesome.json").read_text()
        )
        operational_roles = {"Purchase User", "Stock User"}
        self.assertTrue(operational_roles <= {row["role"] for row in operations["roles"]})
        self.assertTrue(operational_roles.isdisjoint(row["role"] for row in billing["roles"]))
        shortcut = next(row for row in desk["shortcuts"] if row["label"] == "Workspace Home")
        self.assertEqual((shortcut["type"], shortcut["link_to"]), ("Page", operations["name"]))
        self.assertTrue(
            any(
                block["type"] == "shortcut" and block["data"]["shortcut_name"] == shortcut["label"]
                for block in json.loads(desk["content"])
            )
        )

    def test_pos_page_alias_redirects_to_canonical_posapp_route(self):
        page_dir = Path(__file__).resolve().parent
        alias_dir = page_dir / "pos"
        self.assertTrue(alias_dir.exists(), "expected Desk page alias 'pos' to exist")

        page_definition_path = alias_dir / "pos.json"
        self.assertTrue(
            page_definition_path.exists(),
            "expected Desk page alias definition at pos/pos.json",
        )
        page_definition = json.loads(page_definition_path.read_text(encoding="utf-8"))
        self.assertEqual(page_definition.get("name"), "pos")
        self.assertEqual(page_definition.get("page_name"), "pos")

        page_script_path = alias_dir / "pos.js"
        self.assertTrue(
            page_script_path.exists(),
            "expected Desk page alias bootstrap at pos/pos.js",
        )
        page_script = page_script_path.read_text(encoding="utf-8")
        self.assertIn("/app/posapp", page_script)
        self.assertIn('frappe.pages["pos"]', page_script)


if __name__ == "__main__":
    unittest.main()
