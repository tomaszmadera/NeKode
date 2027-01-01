"""Parent mapping of the standalone Plane adapter (NEKODE-212 rules 9-10).

Plane HTTP is replaced by a fake `api_request`, so no network is used.
"""

import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "plane_adapter", ROOT / "plugins/plane/plane_adapter.py"
)
ADAPTER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ADAPTER)

CFG = {"workspace": "ws", "project": "proj", "base_url": ""}
STATES = [{"id": "s1", "name": "Todo", "group": "unstarted", "sequence": 1}]


def issue(issue_id, sequence, parent):
    return {"id": issue_id, "sequence_id": sequence, "name": f"Item {sequence}",
            "state": "s1", "parent": parent}


class FakePlane:
    """Answers the Plane endpoints the actions call and records each write."""

    def __init__(self, items):
        self.items = items
        self.writes = []

    def __call__(self, cfg, method, path, payload=None, params=None):
        if path.endswith("/states/"):
            return 200, {"results": STATES}
        if path == "/workspaces/ws/projects/proj/":
            return 200, {"identifier": "NK"}
        if path == "/workspaces/ws/members-lite/":
            return 200, {"results": []}
        if path == "/workspaces/ws/projects/proj/work-items/" and method == "GET":
            return 200, {"results": self.items}
        if path.startswith("/workspaces/ws/work-items/NK-"):
            sequence = int(path.rstrip("/").rpartition("-")[2])
            return 200, next(i for i in self.items if i["sequence_id"] == sequence)
        if method in ("POST", "PATCH"):
            self.writes.append((method, path, payload))
            return 200, issue("new", 9, payload.get("parent"))
        raise AssertionError(f"unexpected {method} {path}")


class ParentMappingTests(unittest.TestCase):
    def run_action(self, action, params, items=()):
        fake = FakePlane(list(items))
        ADAPTER._REQUEST.cache = {}
        with patch.object(ADAPTER, "api_request", fake):
            return action(CFG, params), fake

    def test_list_and_get_map_parent_to_parent_id_and_omit_it_without_parent(self):
        items = [issue("p-1", 1, None), issue("c-2", 2, "p-1"), issue("c-3", 3, {"id": "p-1"})]
        listed, _ = self.run_action(ADAPTER.action_list_items, {}, items)
        self.assertNotIn("parentId", listed[0])
        self.assertEqual(listed[1]["parentId"], "p-1")
        self.assertEqual(listed[2]["parentId"], "p-1")
        got, _ = self.run_action(ADAPTER.action_get_item, {"ref": "NK-2"}, items)
        self.assertEqual(got["parentId"], "p-1")

    def test_create_sends_parent_only_when_given(self):
        created, fake = self.run_action(
            ADAPTER.action_create_item, {"title": "Child", "parentId": "p-1"}
        )
        self.assertEqual(fake.writes[0][2], {"name": "Child", "parent": "p-1"})
        self.assertEqual(created["parentId"], "p-1")
        plain, fake = self.run_action(ADAPTER.action_create_item, {"title": "Plain"})
        self.assertEqual(fake.writes[0][2], {"name": "Plain"})
        self.assertNotIn("parentId", plain)

    def test_update_sets_parent_and_null_clears_it_while_omitted_leaves_it(self):
        items = [issue("c-2", 2, "p-1")]
        _, fake = self.run_action(
            ADAPTER.action_update_item, {"ref": "NK-2", "parentId": "p-9"}, items
        )
        self.assertEqual(fake.writes[0][2], {"parent": "p-9"})
        cleared, fake = self.run_action(
            ADAPTER.action_update_item, {"ref": "NK-2", "parentId": None}, items
        )
        self.assertEqual(fake.writes[0][2], {"parent": None})
        self.assertNotIn("parentId", cleared)
        _, fake = self.run_action(ADAPTER.action_update_item, {"ref": "NK-2", "title": "T"}, items)
        self.assertEqual(fake.writes[0][2], {"name": "T"})


if __name__ == "__main__":
    unittest.main()
