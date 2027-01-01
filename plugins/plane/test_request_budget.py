"""Concurrency and cooldown behavior of the Plane request budget."""

import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import MagicMock, patch

from plane_adapter import (
    AdapterError,
    RequestBudget,
    api_request,
    handle_action,
    handle_message,
    load_config,
    request_budget,
)


def plane_config(key: str) -> dict[str, str]:
    return {
        "PLANE_API_KEY": key,
        "PLANE_BASE_URL": "http://127.0.0.1",
        "PLANE_WORKSPACE_SLUG": "ws",
        "PLANE_PROJECT_ID": "project",
    }


class ObservedCondition(threading.Condition):
    def __init__(self) -> None:
        super().__init__()
        self.queued = threading.Semaphore(0)
        self.observed = set()

    def wait(self, timeout=None):
        thread = threading.get_ident()
        if thread not in self.observed:
            self.observed.add(thread)
            self.queued.release()
        return super().wait(timeout)


class RequestBudgetTests(unittest.TestCase):
    def test_publishes_cooldown_before_reading_the_response_body(self) -> None:
        cfg = load_config(plane_config("held-response"))
        body_started = threading.Event()
        finish_body = threading.Event()
        reset_at = int(time.time()) + 60
        response = MagicMock(
            status=200,
            headers={
                "X-RateLimit-Remaining": "0",
                "X-RateLimit-Reset": str(reset_at),
            },
        )
        response.__enter__.return_value = response

        def read_body():
            body_started.set()
            self.assertTrue(finish_body.wait(5))
            return b"{}"

        response.read.side_effect = read_body
        with patch(
            "plane_adapter._HTTP_OPENER.open",
            side_effect=[response, AssertionError("request admitted during cooldown")],
        ) as urlopen:
            with ThreadPoolExecutor(max_workers=1) as threads:
                first = threads.submit(api_request, cfg, "GET", "/first/")
                try:
                    self.assertTrue(body_started.wait(2))
                    with self.assertRaises(AdapterError) as rejected:
                        api_request(cfg, "GET", "/next/")
                    self.assertEqual(rejected.exception.code, "rate_limited")
                    self.assertEqual(rejected.exception.retry_at, reset_at)
                    urlopen.assert_called_once()
                finally:
                    finish_body.set()
                self.assertEqual(first.result(timeout=3), (200, {}))

    def test_cancel_notification_removes_a_queued_write_without_waiting_for_a_slot(self) -> None:
        config = plane_config("queued-write")
        budget = request_budget(load_config(config))
        condition = ObservedCondition()
        budget.ready = condition
        deadline = time.monotonic() + 5
        budget.acquire(0, deadline)
        budget.acquire(0, deadline)
        finished = threading.Event()

        def observe_worker(*args):
            try:
                handle_action(*args)
            finally:
                finished.set()

        with (
            patch("plane_adapter.handle_action", side_effect=observe_worker),
            patch(
                "plane_adapter._HTTP_OPENER.open",
                side_effect=AssertionError("cancelled request reached Plane"),
            ) as urlopen,
            patch("plane_adapter.send"),
        ):
            try:
                handle_message({
                    "id": 13,
                    "method": "kanban/createItem",
                    "params": {"config": config, "params": {"title": "Queued write"}},
                })
                self.assertTrue(condition.queued.acquire(timeout=2))
                handle_message({"method": "$/cancelRequest", "params": {"id": 13}})
                self.assertTrue(finished.wait(2), "cancelled request stayed queued")
                urlopen.assert_not_called()
            finally:
                budget.release()
                budget.release()
                self.assertTrue(finished.wait(3))

    def test_only_an_uncancelled_action_follows_a_redirect_from_a_held_response(self) -> None:
        initial_path = "/api/v1/workspaces/ws/work-items/DEMO-1/"
        redirect_path = "/redirected/"

        for cancel in (False, True):
            with self.subTest(cancel=cancel):
                requested_paths = []
                first_request = threading.Event()
                release_redirect = threading.Event()
                finished = threading.Event()

                class PlaneHandler(BaseHTTPRequestHandler):
                    def do_GET(self):
                        requested_paths.append(self.path)
                        if self.path == initial_path:
                            first_request.set()
                            if not release_redirect.wait(5):
                                self.send_error(504)
                                return
                            self.send_response(302)
                            self.send_header("Location", redirect_path)
                            self.end_headers()
                        elif self.path == redirect_path:
                            self.send_response(200)
                            self.end_headers()
                            self.wfile.write(b'{"id":"item-1","name":"Title","sequence_id":1}')
                        else:
                            self.send_error(404)

                    def log_message(self, format, *args):
                        pass

                def observe_worker(*args):
                    try:
                        handle_action(*args)
                    finally:
                        finished.set()

                with ThreadingHTTPServer(("127.0.0.1", 0), PlaneHandler) as server:
                    server_thread = threading.Thread(target=server.serve_forever)
                    server_thread.start()
                    config = plane_config("redirect")
                    config["PLANE_BASE_URL"] = f"http://127.0.0.1:{server.server_port}"
                    try:
                        with (
                            patch("plane_adapter.handle_action", side_effect=observe_worker),
                            patch("plane_adapter.send") as send,
                        ):
                            handle_message({
                                "id": 14,
                                "method": "kanban/getLaunchItem",
                                "params": {"config": config, "params": {"ref": "DEMO-1"}},
                            })
                            self.assertTrue(first_request.wait(2))
                            if cancel:
                                handle_message({"method": "$/cancelRequest", "params": {"id": 14}})
                            release_redirect.set()
                            self.assertTrue(finished.wait(2))
                            if cancel:
                                self.assertEqual(requested_paths, [initial_path])
                            else:
                                self.assertEqual(requested_paths, [initial_path, redirect_path])
                                self.assertEqual(send.call_args.args[0]["result"]["ref"], "DEMO-1")
                    finally:
                        release_redirect.set()
                        server.shutdown()
                        server_thread.join()

    def test_prefers_waiting_launch_to_earlier_board_read(self) -> None:
        budget = RequestBudget()
        condition = ObservedCondition()
        budget.ready = condition
        deadline = time.monotonic() + 5
        budget.acquire(0, deadline)
        budget.acquire(0, deadline)
        release_read = threading.Event()
        admitted = []

        def read(name, priority):
            budget.acquire(priority, deadline)
            try:
                admitted.append(name)
                release_read.wait(5)
            finally:
                budget.release()

        with ThreadPoolExecutor(max_workers=2) as threads:
            try:
                board = threads.submit(read, "board", 1)
                self.assertTrue(condition.queued.acquire(timeout=2))
                start = threads.submit(read, "start", 0)
                self.assertTrue(condition.queued.acquire(timeout=2))
                budget.release()
                release_read.set()
                start.result(timeout=3)
                board.result(timeout=3)
                self.assertEqual(admitted, ["start", "board"])
            finally:
                release_read.set()
                budget.release()

    def test_rejects_during_cooldown_and_allows_requests_at_reset(self) -> None:
        budget = RequestBudget()
        deadline = time.monotonic() + 5
        with patch("plane_adapter.time.time", return_value=100):
            budget.acquire(0, deadline)
            budget.limit_until(102)
            budget.release()
            with self.assertRaises(AdapterError) as failure:
                budget.acquire(1, deadline)
            self.assertEqual(failure.exception.code, "rate_limited")
            self.assertEqual(failure.exception.retry_at, 102)
        with patch("plane_adapter.time.time", return_value=102):
            budget.acquire(0, deadline)
            budget.release()
