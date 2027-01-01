#!/usr/bin/env python3
"""Plane (Community Edition) Kanban plugin for NeKode (plugin host API 3).

One long-lived process speaking JSON-RPC 2.0, one UTF-8 message per line on
stdin and stdout (docs/features/kanban-adapter-interface/spec.md, section
"Kanban adapters as plugins (NEKODE-210)"). NeKode sends `kanban/<action>`
requests with `{config, project, params}`; each runs on its own thread, so
`kanban/listStates` and `kanban/listItems` are answered concurrently. A failure
is a JSON-RPC error whose `data.code` includes `rate_limited` for HTTP 429.
Diagnostics go to stderr, which NeKode shows as plugin output and never parses.
All configuration arrives in the request `config` object -- nothing is read
from argv or the environment.

Endpoints, state-group handling and alias semantics mirror the harness
`.agents/skills/kanban/scripts/kanban_cli.py` reference. Standard library only
(urllib). No third-party imports.
"""

from __future__ import annotations

import hashlib
import html
import json
import re
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from html.parser import HTMLParser
from typing import Any

API_VERSION = 3
HTTP_TIMEOUT = 20
ACTION_TIMEOUT = 29  # Leave time for the reply before the host's 30-second deadline.
MAX_ACTIVE_REQUESTS = 2  # Allow the board's parallel reads for one credential.
PER_PAGE = 100

# spec KanbanStateGroup enum. Plane additionally exposes the `triage` group,
# which is not part of the normalized enum; it folds into `backlog` (documented
# in README.md). Any other unknown group also folds to `backlog` with a stderr
# warning, so a response can never carry a group outside the enum.
STATE_GROUPS = ("backlog", "unstarted", "started", "completed", "cancelled")
PLANE_GROUP_FOLD = {"triage": "backlog"}

# stateRef group aliases (spec Behaviour 4), same set the harness CLI accepts.
GROUP_ALIASES = {
    "backlog": "backlog",
    "todo": "unstarted",
    "unstarted": "unstarted",
    "in progress": "started",
    "in_progress": "started",
    "started": "started",
    "done": "completed",
    "complete": "completed",
    "completed": "completed",
    "cancelled": "cancelled",
    "canceled": "cancelled",
}

# spec WorkItem.priority enum (Plane's `none` normalizes to null).
PRIORITIES = ("urgent", "high", "medium", "low")

DEFAULT_BASE_URL = "http://localhost"

PLANE_URL_PATTERN = re.compile(
    r"^(?P<base>https?://[^/]+)/(?P<ws>[^/]+)/projects/(?P<project>[0-9a-fA-F-]+)(?:/.*)?$"
)

# Per-request memo (states, identifiers, members). Each request runs on its own
# thread and starts with an empty memo, so Plane data is never shared across
# requests or configurations in the long-lived process.
_REQUEST = threading.local()


def _request_cache() -> dict[str, Any]:
    cache = getattr(_REQUEST, "cache", None)
    if cache is None:
        cache = {}
        _REQUEST.cache = cache
    return cache


# Protocol stream encodings, pinned to UTF-8 once at startup (see
# pin_utf8_streams). stdout must carry the exact UTF-8 bytes of each JSON-RPC
# message, and a stderr diagnostic must never raise on a character the locale code page
# cannot encode. `ensure_ascii=False` stays, so the stdout bytes are real
# UTF-8 rather than \uXXXX escapes.
_STDOUT_UTF8 = False
_STDERR_UTF8 = False


def _reconfigure_utf8(stream: Any) -> bool:
    reconfigure = getattr(stream, "reconfigure", None)
    if reconfigure is None:
        return False
    try:
        reconfigure(encoding="utf-8", errors="strict")
        return True
    except (ValueError, OSError):
        return False


def pin_utf8_streams() -> None:
    """Pin sys.stdout and sys.stderr to UTF-8 once, before any output."""
    global _STDOUT_UTF8, _STDERR_UTF8
    _STDOUT_UTF8 = _reconfigure_utf8(sys.stdout)
    _STDERR_UTF8 = _reconfigure_utf8(sys.stderr)


def _write_text(stream: Any, text: str, pinned: bool) -> None:
    if pinned:
        stream.write(text)
        stream.flush()
        return
    # reconfigure unavailable: write real UTF-8 bytes to the binary buffer.
    buffer = getattr(stream, "buffer", None)
    if buffer is not None:
        buffer.write(text.encode("utf-8"))
        buffer.flush()
        return
    stream.write(text)
    stream.flush()


def eprint(*args: Any) -> None:
    try:
        _write_text(sys.stderr, " ".join(str(arg) for arg in args) + "\n", _STDERR_UTF8)
    except Exception:  # noqa: BLE001 - diagnostics must never break the protocol
        pass


class AdapterError(Exception):
    """Adapter-reported failure carrying one of the protocol's error codes."""

    def __init__(self, code: str, message: str, retry_at: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retry_at = retry_at


# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------


def load_config(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise AdapterError("config", "request config must be an object")

    def get(key: str) -> str:
        value = raw.get(key)
        return value.strip() if isinstance(value, str) else ""

    base_url = get("PLANE_BASE_URL") or DEFAULT_BASE_URL
    workspace = get("PLANE_WORKSPACE_SLUG")
    project = get("PLANE_PROJECT_ID")
    api_key = get("PLANE_API_KEY")

    # Convenience parity with the harness CLI: PROJECT_ID may be a Plane web
    # URL, which also supplies base URL and workspace.
    if project:
        match = PLANE_URL_PATTERN.match(project)
        if match:
            base_url = match.group("base")
            workspace = workspace or match.group("ws")
            project = match.group("project")

    missing = [
        name
        for name, value in (
            ("PLANE_API_KEY", api_key),
            ("PLANE_WORKSPACE_SLUG", workspace),
            ("PLANE_PROJECT_ID", project),
        )
        if not value
    ]
    if missing:
        raise AdapterError(
            "config",
            "missing required config: " + ", ".join(missing),
        )

    base_url = base_url.rstrip("/")
    return {
        "base_url": base_url,
        "api_base": base_url + "/api/v1",
        "api_key": api_key,
        "workspace": workspace,
        "project": project,
    }


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------


def rate_limited(retry_at: int | None) -> AdapterError:
    return AdapterError("rate_limited", "Plane's API request limit was reached.", retry_at)


def reset_time(headers: Any) -> int | None:
    raw = headers.get("X-RateLimit-Reset", "").strip() if headers is not None else ""
    if not re.fullmatch(r"[0-9]{1,12}", raw):
        return None
    seconds = int(raw)
    return seconds if time.time() < seconds <= 253402300799 else None


class RequestCancelled(Exception):
    """The host stopped waiting for this action."""


class PendingAction:
    def __init__(self) -> None:
        self.deadline = time.monotonic() + ACTION_TIMEOUT
        self.cancelled = threading.Event()
        self.budget: RequestBudget | None = None

    def check_cancelled(self) -> None:
        if self.cancelled.is_set():
            raise RequestCancelled()


class ActionCancellationHandler(urllib.request.BaseHandler):
    def default_open(self, request: urllib.request.Request) -> None:
        # urllib runs this hook for the initial request and each redirect.
        pending: PendingAction | None = getattr(_REQUEST, "pending", None)
        if pending is not None:
            pending.check_cancelled()


_HTTP_OPENER = urllib.request.build_opener(ActionCancellationHandler())


class RequestBudget:
    def __init__(self) -> None:
        self.ready = threading.Condition()
        self.active = 0
        self.retry_at: int | None = None
        self.waiting: list[tuple[int, object]] = []

    def acquire(
        self, priority: int, deadline: float, pending: PendingAction | None = None
    ) -> None:
        entry = (priority, object())
        with self.ready:
            self.waiting.append(entry)
            try:
                while True:
                    if pending is not None:
                        pending.check_cancelled()
                    if self.retry_at is not None and time.time() < self.retry_at:
                        raise rate_limited(self.retry_at)
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise AdapterError("network", "Timed out waiting to contact Plane.")
                    first = min(self.waiting, key=lambda waiting: waiting[0])
                    if self.active < MAX_ACTIVE_REQUESTS and first == entry:
                        self.active += 1
                        return
                    self.ready.wait(remaining)
            finally:
                self.waiting.remove(entry)
                self.ready.notify_all()

    def limit_until(self, retry_at: int | None) -> None:
        if retry_at is None:
            return
        with self.ready:
            self.retry_at = max(self.retry_at or 0, retry_at)
            self.ready.notify_all()

    def release(self) -> None:
        with self.ready:
            self.active -= 1
            self.ready.notify_all()


_BUDGETS_LOCK = threading.Lock()
_BUDGETS: dict[tuple[str, str | None, int | None, str, bytes], RequestBudget] = {}


def request_budget(cfg: dict[str, Any]) -> RequestBudget:
    url = urllib.parse.urlsplit(cfg["api_base"])
    port = url.port or {"https": 443, "http": 80}.get(url.scheme)
    credential = hashlib.sha256(cfg["api_key"].encode()).digest()
    key = (url.scheme, url.hostname, port, url.path, credential)
    with _BUDGETS_LOCK:
        budget = _BUDGETS.get(key)
        if budget is None:
            budget = RequestBudget()
            _BUDGETS[key] = budget
        return budget


def _http_error(exc: urllib.error.HTTPError) -> AdapterError:
    detail = ""
    try:
        raw = exc.read()
        data = json.loads(raw.decode("utf-8")) if raw else None
        if isinstance(data, dict):
            detail = str(data.get("detail") or data.get("error") or "")
            if not detail:
                detail = json.dumps(data, ensure_ascii=False)[:300]
        elif data is not None:
            detail = json.dumps(data, ensure_ascii=False)[:300]
    except (OSError, ValueError, UnicodeDecodeError):
        detail = ""
    suffix = f": {detail}" if detail else ""

    code = exc.code
    if code == 401:
        return AdapterError("auth", f"Plane rejected the API key (401){suffix}")
    if code == 403:
        return AdapterError(
            "auth",
            "Plane denied access (403)"
            f"{suffix} - check the API key and workspace/project membership",
        )
    if code == 404:
        return AdapterError(
            "notFound",
            "Plane resource not found (404)"
            f"{suffix} - check PLANE_WORKSPACE_SLUG and PLANE_PROJECT_ID",
        )
    return AdapterError("internal", f"Plane API error {code}{suffix}")


def api_request(
    cfg: dict[str, Any],
    method: str,
    path: str,
    payload: dict[str, Any] | None = None,
    params: dict[str, Any] | None = None,
) -> tuple[int, Any]:
    url = cfg["api_base"] + path
    if params:
        query = [(k, str(v)) for k, v in params.items() if v is not None]
        if query:
            url += "?" + urllib.parse.urlencode(query)

    body: bytes | None = None
    headers = {
        "X-API-Key": cfg["api_key"],
        "Accept": "application/json",
        "User-Agent": "nekode-plane-adapter/1",
    }
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"

    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    pending: PendingAction | None = getattr(_REQUEST, "pending", None)
    deadline = pending.deadline if pending is not None else time.monotonic() + ACTION_TIMEOUT
    budget = (pending.budget if pending is not None else None) or request_budget(cfg)
    budget.acquire(cfg.get("priority", 1), deadline, pending)
    try:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise AdapterError("network", "Timed out waiting to contact Plane.")
        with _HTTP_OPENER.open(request, timeout=min(HTTP_TIMEOUT, remaining)) as response:
            if response.headers.get("X-RateLimit-Remaining") == "0":
                budget.limit_until(reset_time(response.headers))
            raw = response.read()
            if not raw:
                return response.status, None
            return response.status, json.loads(raw.decode("utf-8"))
    except urllib.error.HTTPError as exc:
        with exc:
            exhausted = exc.headers is not None and exc.headers.get("X-RateLimit-Remaining") == "0"
            retry_at = reset_time(exc.headers) if exc.code == 429 or exhausted else None
            budget.limit_until(retry_at)
            if exc.code == 429:
                raise rate_limited(retry_at) from None
            raise _http_error(exc) from None
    except TimeoutError:
        raise AdapterError(
            "network", f"request to Plane timed out after {HTTP_TIMEOUT}s"
        ) from None
    except urllib.error.URLError as exc:
        reason = exc.reason
        if isinstance(reason, TimeoutError) or "timed out" in str(reason).lower():
            raise AdapterError(
                "network", f"request to Plane timed out after {HTTP_TIMEOUT}s"
            ) from None
        raise AdapterError(
            "network", f"cannot reach Plane at {cfg['base_url']}: {reason}"
        ) from None
    except (ValueError, UnicodeDecodeError) as exc:
        raise AdapterError("internal", f"invalid JSON from Plane: {exc}") from None
    finally:
        budget.release()


def _results(data: Any) -> list[dict[str, Any]]:
    if isinstance(data, list):
        return [entry for entry in data if isinstance(entry, dict)]
    if isinstance(data, dict):
        return [entry for entry in (data.get("results") or []) if isinstance(entry, dict)]
    return []


# ---------------------------------------------------------------------------
# Normalization helpers
# ---------------------------------------------------------------------------


def plane_group(value: Any) -> str:
    group = str(value or "").strip().lower()
    group = PLANE_GROUP_FOLD.get(group, group)
    if group not in STATE_GROUPS:
        eprint(f"warning: folding unknown Plane state group {value!r} to 'backlog'")
        return "backlog"
    return group


def normalize_priority(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    low = value.strip().lower()
    return low if low in PRIORITIES else None


def to_plane_priority(value: Any) -> str:
    low = str(value).strip().lower() if value is not None else "none"
    if low in PRIORITIES:
        return low
    if low in ("none", "", "null"):
        return "none"
    raise AdapterError(
        "config",
        f"invalid priority {value!r} (expected urgent|high|medium|low|null)",
    )


def _num(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def normalize_updated_at(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        stamp = datetime.fromisoformat(text)
    except ValueError:
        return None
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return stamp.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def text_to_html(text: str) -> str:
    parts = []
    for paragraph in text.strip().split("\n\n"):
        clean = html.escape(paragraph.strip()).replace("\n", "<br/>")
        if clean:
            parts.append(f"<p>{clean}</p>")
    return "".join(parts)


# Kept in sync with the harness CLI, which ships independently.
class _DescriptionParser(HTMLParser):
    """Readable text from Plane rich text; no HTML is rendered or executed."""

    BLOCKS = {"p", "div", "section", "article", "blockquote", "pre",
              "h1", "h2", "h3", "h4", "h5", "h6", "tr"}
    HIDDEN = {"script", "style", "template"}
    VOID = {"br", "hr", "img", "input", "meta", "link", "wbr", "source"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.breaks = 0
        self.lists: list[list[Any]] = []
        self.links: list[tuple[str, int]] = []
        self.hidden: list[str] = []
        self.pre = False
        self.item_start = False

    def _break(self, count: int) -> None:
        if self.parts:
            self.parts[-1] = self.parts[-1].rstrip(" \t")
            self.breaks = max(self.breaks, count)

    def _append(self, value: str) -> None:
        if self.breaks:
            self.parts.append("\n" * self.breaks)
            self.breaks = 0
        self.parts.append(value)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if self.hidden or tag in self.HIDDEN:
            if tag not in self.VOID:
                self.hidden.append(tag)
            return
        if tag in {"ul", "ol"}:
            self._break(1 if self.lists else 2)
            start = values.get("start") or "1"
            self.lists.append([tag, int(start) if re.fullmatch(r"-?\d+", start) else 1])
        elif tag == "li":
            self._break(1)
            marker = "- "
            if self.lists and self.lists[-1][0] == "ol":
                marker = f"{self.lists[-1][1]}. "
                self.lists[-1][1] += 1
            self._append("  " * max(0, len(self.lists) - 1) + marker)
            self.item_start = True
        elif tag in self.BLOCKS:
            if not self.item_start:
                self._break(1 if self.lists else 2)
            if tag == "pre":
                self.pre = True
        elif tag in {"br", "hr"}:
            self._break(1 if tag == "br" else 2)
        elif tag == "a":
            self.links.append((values.get("href") or "", len(self.parts)))
        elif tag == "img" and values.get("alt"):
            self._append(values["alt"])

    def handle_endtag(self, tag: str) -> None:
        if self.hidden:
            if tag == self.hidden[-1]:
                self.hidden.pop()
            return
        if tag in {"ul", "ol"}:
            if self.lists:
                self.lists.pop()
            self._break(1 if self.lists else 2)
        elif tag == "li" or tag in self.BLOCKS:
            self._break(1 if self.lists else 2)
            self.item_start = False
            if tag == "pre":
                self.pre = False
        elif tag == "a" and self.links:
            href, start = self.links.pop()
            label = "".join(self.parts[start:]).strip()
            if href and href != label:
                self._append(f" ({href})" if label else href)
        elif tag in {"td", "th"}:
            self._append(" | ")

    def handle_data(self, data: str) -> None:
        if self.hidden:
            return
        value = data if self.pre else re.sub(r"\s+", " ", data)
        if not self.pre and (self.breaks or not self.parts or self.parts[-1].endswith(" ")):
            value = value.lstrip(" ")
        if value:
            self._append(value)
            if value.strip():
                self.item_start = False


def html_to_plain_text(markup: str) -> str:
    if not isinstance(markup, str) or not markup.strip():
        return ""
    parser = _DescriptionParser()
    parser.feed(markup)
    parser.close()
    return "".join(parser.parts).strip("\n").rstrip()


def description_of(issue: dict[str, Any]) -> str | None:
    """Prefer rich text so paragraphs and link destinations survive conversion."""
    markup = issue.get("description_html")
    if isinstance(markup, str) and markup.strip():
        text = html_to_plain_text(markup)
        return text if text.strip() else None
    for key in ("description_stripped", "description"):
        value = issue.get(key)
        if isinstance(value, str) and value.strip():
            return value
    return None


def comment_text_of(comment: dict[str, Any]) -> str:
    markup = comment.get("comment_html")
    if isinstance(markup, str) and markup.strip():
        return html_to_plain_text(markup)
    for key in ("comment_stripped", "comment_json", "comment"):
        value = comment.get(key)
        if isinstance(value, str) and value.strip():
            return value
    return ""


def _looks_like_uuid(value: str) -> bool:
    return len(value) == 36 and value.count("-") == 4


def issue_url(cfg: dict[str, Any], project_id: str, issue_id: Any) -> str | None:
    if not cfg["base_url"] or not cfg["workspace"] or not project_id or not issue_id:
        return None
    return f"{cfg['base_url']}/{cfg['workspace']}/projects/{project_id}/issues/{issue_id}/"


# ---------------------------------------------------------------------------
# Plane reads (cached per request)
# ---------------------------------------------------------------------------


def states_for(cfg: dict[str, Any], project_id: str) -> list[dict[str, Any]]:
    cache = _request_cache().setdefault("states", {})
    if project_id not in cache:
        _, data = api_request(
            cfg,
            "GET",
            f"/workspaces/{cfg['workspace']}/projects/{project_id}/states/",
        )
        states = _results(data)
        states.sort(key=lambda s: (_num(s.get("sequence")), str(s.get("name") or "")))
        cache[project_id] = states
    return cache[project_id]


def identifier_for(cfg: dict[str, Any], project_id: str) -> str:
    cache = _request_cache().setdefault("identifiers", {})
    if project_id not in cache:
        identifier = ""
        try:
            _, data = api_request(
                cfg, "GET", f"/workspaces/{cfg['workspace']}/projects/{project_id}/"
            )
            if isinstance(data, dict) and data.get("identifier"):
                identifier = str(data["identifier"])
        except AdapterError as exc:
            if exc.code == "rate_limited":
                raise
            eprint(f"warning: could not read project identifier: {exc.message}")
        cache[project_id] = identifier
    return cache[project_id]


def member_map(cfg: dict[str, Any]) -> dict[str, str]:
    cache = _request_cache()
    if "members" not in cache:
        mapping: dict[str, str] = {}
        try:
            _, data = api_request(
                cfg, "GET", f"/workspaces/{cfg['workspace']}/members-lite/"
            )
            for member in _results(data):
                if member.get("id"):
                    mapping[str(member["id"])] = str(
                        member.get("display_name") or member.get("email") or member["id"]
                    )
        except AdapterError as exc:
            if exc.code == "rate_limited":
                raise
            eprint(f"warning: could not read workspace members: {exc.message}")
        cache["members"] = mapping
    return cache["members"]


def fetch_items(cfg: dict[str, Any], project_id: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    cursor: str | None = None
    while True:
        params: dict[str, Any] = {"per_page": PER_PAGE}
        if cursor:
            params["cursor"] = cursor
        _, data = api_request(
            cfg,
            "GET",
            f"/workspaces/{cfg['workspace']}/projects/{project_id}/work-items/",
            params=params,
        )
        if isinstance(data, list):
            items.extend(entry for entry in data if isinstance(entry, dict))
            break
        if not isinstance(data, dict):
            break
        items.extend(_results(data))
        next_cursor = data.get("next_cursor")
        if data.get("next_page_results") and next_cursor:
            cursor = str(next_cursor)
        else:
            break
    return items


def resolve_issue_identity(
    cfg: dict[str, Any], ref: str
) -> tuple[str, str, dict[str, Any] | None]:
    """Resolve a ref (UUID or PREFIX-<n>) to (uuid, project_id, raw_issue|None)."""
    ref = ref.strip()
    if "-" in ref and not _looks_like_uuid(ref):
        prefix, _, seq = ref.rpartition("-")
        if not seq.isdigit():
            raise AdapterError(
                "notFound",
                f"invalid work item reference {ref!r} (expected a UUID or PREFIX-<n>)",
            )
        _, data = api_request(
            cfg, "GET", f"/workspaces/{cfg['workspace']}/work-items/{prefix.upper()}-{seq}/"
        )
        if not isinstance(data, dict) or not data.get("id"):
            raise AdapterError("notFound", f"work item {ref!r} not found")
        return str(data["id"]), str(data.get("project") or cfg["project"]), data
    return ref, str(cfg["project"]), None


# ---------------------------------------------------------------------------
# Mapping to the protocol shapes
# ---------------------------------------------------------------------------


def map_state(state: dict[str, Any], order: int) -> dict[str, Any]:
    return {
        "id": str(state.get("id") or ""),
        "name": str(state.get("name") or ""),
        "group": plane_group(state.get("group")),
        "order": int(order),
    }


def map_issue(
    cfg: dict[str, Any],
    issue: dict[str, Any],
    states_by_id: dict[str, dict[str, Any]],
    project_id: str,
) -> dict[str, Any]:
    state_id = str(issue.get("state") or "")
    state = states_by_id.get(state_id)
    sequence = issue.get("sequence_id")
    identifier = identifier_for(cfg, project_id)
    if identifier and sequence is not None:
        ref = f"{identifier}-{sequence}"
    elif sequence is not None:
        ref = str(sequence)
    else:
        ref = str(issue.get("id") or "")

    assignees = issue.get("assignees") or []
    assignee: str | None = None
    if assignees:
        first = str(assignees[0])
        assignee = member_map(cfg).get(first, first) or None

    mapped: dict[str, Any] = {
        "ref": ref,
        "id": str(issue.get("id") or ""),
        "title": str(issue.get("name") or ""),
        "description": description_of(issue),
        "stateId": state_id or "unassigned",
        "stateName": str(state.get("name") or "") if state else "Unassigned",
        "stateGroup": plane_group(state.get("group")) if state else "backlog",
        "priority": normalize_priority(issue.get("priority")),
        "assignee": assignee,
        "url": issue_url(cfg, project_id, issue.get("id")),
        "updatedAt": normalize_updated_at(issue.get("updated_at")),
    }
    parent = parent_id_of(issue)
    if parent is not None:
        mapped["parentId"] = parent
    return mapped


def parent_id_of(issue: dict[str, Any]) -> str | None:
    """Plane `parent`: a work item id, or an expanded object with an `id`; None when absent."""
    parent = issue.get("parent")
    if isinstance(parent, dict):
        parent = parent.get("id")
    if parent is None or parent == "":
        return None
    return str(parent)


def map_single_issue(cfg: dict[str, Any], issue: Any, project_id: str) -> dict[str, Any]:
    if not isinstance(issue, dict) or not issue.get("id"):
        raise AdapterError("internal", "Plane did not return a work item object")
    states = states_for(cfg, project_id)
    states_by_id = {str(state.get("id")): state for state in states}
    return map_issue(cfg, issue, states_by_id, project_id)


def prepare_write_result(cfg: dict[str, Any], project_id: str) -> None:
    # Fill the action's memo so mapping a successful write needs no API quota.
    states_for(cfg, project_id)
    identifier_for(cfg, project_id)
    member_map(cfg)


# ---------------------------------------------------------------------------
# stateRef resolution
# ---------------------------------------------------------------------------


def resolve_state_ref(cfg: dict[str, Any], project_id: str, ref: str) -> str:
    states = states_for(cfg, project_id)
    # The renderer sends the state id of the selected status option.
    for state in states:
        if str(state.get("id") or "") == ref.strip():
            return str(state["id"])
    low = ref.strip().lower()
    group = GROUP_ALIASES.get(low, low)
    if group in STATE_GROUPS:
        candidates = [s for s in states if plane_group(s.get("group")) == group]
        if not candidates:
            raise AdapterError("notFound", f"no state in group {group!r}")
        for state in candidates:
            if state.get("default"):
                return str(state["id"])
        return str(candidates[0]["id"])
    for state in states:
        if str(state.get("name") or "").lower() == low:
            return str(state["id"])
    known = ", ".join(str(state.get("name")) for state in states) or "(none)"
    raise AdapterError("notFound", f"state {ref!r} not found; known states: {known}")


def normalize_group_param(value: Any) -> str:
    low = str(value).strip().lower()
    group = GROUP_ALIASES.get(low, low)
    if group not in STATE_GROUPS:
        raise AdapterError(
            "config",
            f"unknown stateGroup {value!r} (expected backlog|unstarted|started|completed|cancelled)",
        )
    return group


# ---------------------------------------------------------------------------
# Actions
# ---------------------------------------------------------------------------


def action_test(cfg: dict[str, Any], params: dict[str, Any]) -> dict[str, Any]:
    _, me = api_request(cfg, "GET", "/users/me/")
    states = states_for(cfg, cfg["project"])
    user = ""
    if isinstance(me, dict):
        user = str(me.get("display_name") or me.get("email") or me.get("id") or "")
    return {
        "connected": True,
        "user": user,
        "workspace": cfg["workspace"],
        "projectId": cfg["project"],
        "stateCount": len(states),
    }


def action_list_states(cfg: dict[str, Any], params: dict[str, Any]) -> list[dict[str, Any]]:
    states = states_for(cfg, cfg["project"])
    return [map_state(state, index) for index, state in enumerate(states)]


def action_list_items(cfg: dict[str, Any], params: dict[str, Any]) -> list[dict[str, Any]]:
    project_id = cfg["project"]
    states = states_for(cfg, project_id)
    states_by_id = {str(state.get("id")): state for state in states}
    items = fetch_items(cfg, project_id)

    state_id = params.get("stateId")
    state_group = params.get("stateGroup")
    if state_id:
        items = [item for item in items if str(item.get("state")) == str(state_id)]
    elif state_group:
        wanted = normalize_group_param(state_group)
        allowed = {
            sid
            for sid, state in states_by_id.items()
            if plane_group(state.get("group")) == wanted
        }
        items = [item for item in items if str(item.get("state")) in allowed]

    return [map_issue(cfg, item, states_by_id, project_id) for item in items]


def read_issue(cfg: dict[str, Any], params: dict[str, Any]) -> tuple[str, str, dict[str, Any]]:
    ref = str(params.get("ref") or "").strip()
    if not ref:
        raise AdapterError("config", "A work item ref is required.")
    uuid, project_id, raw = resolve_issue_identity(cfg, ref)
    if raw is None:
        _, raw = api_request(
            cfg,
            "GET",
            f"/workspaces/{cfg['workspace']}/projects/{project_id}/work-items/{uuid}/",
        )
    if not isinstance(raw, dict) or not raw.get("id"):
        raise AdapterError("internal", "Plane did not return a work item object")
    return ref, project_id, raw


def action_get_item(cfg: dict[str, Any], params: dict[str, Any]) -> dict[str, Any]:
    _, project_id, raw = read_issue(cfg, params)
    return map_single_issue(cfg, raw, project_id)


def action_get_launch_item(cfg: dict[str, Any], params: dict[str, Any]) -> dict[str, Any]:
    ref, project_id, raw = read_issue(cfg, params)
    prefix, _, _ = ref.rpartition("-")
    sequence = raw.get("sequence_id")
    return {
        "id": str(raw["id"]),
        "ref": f"{prefix.upper()}-{sequence}" if prefix and not _looks_like_uuid(ref) else str(raw["id"]),
        "title": str(raw.get("name") or ""),
        "description": description_of(raw),
        "url": issue_url(cfg, str(raw.get("project") or project_id), raw["id"]),
    }


def action_create_item(cfg: dict[str, Any], params: dict[str, Any]) -> dict[str, Any]:
    title = str(params.get("title") or "").strip()
    if not title:
        raise AdapterError("config", "createItem requires a non-empty title")

    payload: dict[str, Any] = {"name": title}
    if params.get("description") is not None:
        payload["description_html"] = text_to_html(str(params["description"]))
    if params.get("stateRef") is not None:
        payload["state"] = resolve_state_ref(cfg, cfg["project"], str(params["stateRef"]))
    if params.get("priority") is not None:
        payload["priority"] = to_plane_priority(params["priority"])
    if params.get("parentId") is not None:
        payload["parent"] = str(params["parentId"])

    path = f"/workspaces/{cfg['workspace']}/projects/{cfg['project']}/work-items/"
    prepare_write_result(cfg, cfg["project"])
    _, data = api_request(cfg, "POST", path, payload=payload)
    return map_single_issue(cfg, data, cfg["project"])


def action_update_item(cfg: dict[str, Any], params: dict[str, Any]) -> dict[str, Any]:
    ref = str(params.get("ref") or "").strip()
    if not ref:
        raise AdapterError("config", "updateItem requires a ref")

    uuid, project_id, _ = resolve_issue_identity(cfg, ref)

    payload: dict[str, Any] = {}
    if params.get("title") is not None:
        payload["name"] = str(params["title"])
    if params.get("description") is not None:
        payload["description_html"] = text_to_html(str(params["description"]))
    if params.get("stateRef") is not None:
        payload["state"] = resolve_state_ref(cfg, project_id, str(params["stateRef"]))
    # A present null clears priority. An omitted key leaves it unchanged.
    # params.get cannot tell those apart, so the key itself is the signal.
    if "priority" in params:
        payload["priority"] = to_plane_priority(params.get("priority"))
    # Same rule for the parent: a present null clears it.
    if "parentId" in params:
        parent = params.get("parentId")
        payload["parent"] = None if parent is None else str(parent)
    if not payload:
        raise AdapterError("config", "updateItem requires at least one field to change")

    path = f"/workspaces/{cfg['workspace']}/projects/{project_id}/work-items/{uuid}/"
    if params.get("dryRun") is True:
        return {"dryRun": True, "method": "PATCH", "path": path, "payload": payload}
    prepare_write_result(cfg, project_id)
    _, data = api_request(cfg, "PATCH", path, payload=payload)
    return map_single_issue(cfg, data, project_id)


def action_list_comments(cfg: dict[str, Any], params: dict[str, Any]) -> list[dict[str, Any]]:
    ref = str(params.get("ref") or "").strip()
    if not ref:
        raise AdapterError("config", "listComments requires a ref")
    uuid, project_id, _ = resolve_issue_identity(cfg, ref)
    path = f"/workspaces/{cfg['workspace']}/projects/{project_id}/work-items/{uuid}/comments/"
    _, data = api_request(cfg, "GET", path)
    results = _results(data)
    members = member_map(cfg)
    comments = []
    for item in results:
        if not isinstance(item, dict):
            continue
        cid = str(item.get("id") or "")
        if not cid:
            continue
        actor_id = str(item.get("actor") or item.get("created_by") or "")
        author = members.get(actor_id) if actor_id else None
        text = comment_text_of(item)
        created_at = normalize_updated_at(item.get("created_at"))
        comments.append({
            "id": cid,
            "author": author,
            "text": text,
            "createdAt": created_at,
        })
    return comments


ACTIONS = {
    "test": action_test,
    "listStates": action_list_states,
    "listItems": action_list_items,
    "getItem": action_get_item,
    "getLaunchItem": action_get_launch_item,
    "createItem": action_create_item,
    "updateItem": action_update_item,
    "listComments": action_list_comments,
}


# ---------------------------------------------------------------------------
# JSON-RPC 2.0 over stdio (plugin host API 3)
# ---------------------------------------------------------------------------

METHOD_PREFIX = "kanban/"
PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
DOMAIN_FAILURE = -32000

# One whole line per message: concurrent request threads never interleave.
_STDOUT_LOCK = threading.Lock()
_ACTIONS_LOCK = threading.Lock()
_ACTIVE_ACTIONS: dict[str | int | float | None, PendingAction] = {}


def send(message: dict[str, Any]) -> None:
    line = json.dumps({"jsonrpc": "2.0", **message}, ensure_ascii=False) + "\n"
    with _STDOUT_LOCK:
        _write_text(sys.stdout, line, _STDOUT_UTF8)


def send_error(request_id: Any, code: int, message: str, data: Any = None) -> None:
    error: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        error["data"] = data
    send({"id": request_id, "error": error})


def run_action(action: str, params: Any, pending: PendingAction) -> Any:
    """Runs one Kanban action from `{config, project, params}`."""
    if not isinstance(params, dict):
        raise AdapterError("config", "request params must be an object")
    action_params = params.get("params")
    if action_params is None:
        action_params = {}
    if not isinstance(action_params, dict):
        raise AdapterError("config", "request params.params must be an object")
    cfg = load_config(params.get("config"))
    budget = request_budget(cfg)
    with _ACTIONS_LOCK:
        pending.budget = budget
    # Keep launch and other interactive calls ahead of queued board refreshes.
    cfg["priority"] = 1 if action in ("listStates", "listItems") else 0
    return ACTIONS[action](cfg, action_params)


def handle_action(request_id: Any, action: str, params: Any, pending: PendingAction) -> None:
    """Thread body of one `kanban/<action>` request."""
    _REQUEST.cache = {}
    _REQUEST.pending = pending
    try:
        result = run_action(action, params, pending)
        # Encode here so an unserializable result is an `internal` error, not a
        # missing answer that NeKode can only report as a timeout.
        json.dumps(result, ensure_ascii=False)
    except RequestCancelled:
        return
    except AdapterError as exc:
        eprint(f"error: {action}: {exc.message}")
        data: dict[str, Any] = {"code": exc.code}
        if exc.retry_at is not None:
            data["retryAt"] = exc.retry_at
        send_error(request_id, DOMAIN_FAILURE, exc.message, data)
        return
    except Exception as exc:  # noqa: BLE001 - last-resort typed internal error
        eprint(traceback.format_exc())
        send_error(
            request_id, DOMAIN_FAILURE, f"unexpected adapter error: {exc}", {"code": "internal"}
        )
        return
    else:
        send({"id": request_id, "result": result})
    finally:
        del _REQUEST.pending
        with _ACTIONS_LOCK:
            if _ACTIVE_ACTIONS.get(request_id) is pending:
                del _ACTIVE_ACTIONS[request_id]


def cancel_action(request_id: str | int) -> None:
    with _ACTIONS_LOCK:
        pending = _ACTIVE_ACTIONS.get(request_id)
        if pending is None:
            return
        pending.cancelled.set()
        budget = pending.budget
    if budget is not None:
        with budget.ready:
            budget.ready.notify_all()


def handle_message(message: Any) -> bool:
    """Handles one parsed message; returns False when the process must exit."""
    if not isinstance(message, dict):
        send_error(None, INVALID_REQUEST, "message must be a JSON object")
        return True
    method = message.get("method")
    if not isinstance(method, str):
        # A response to a request this plugin never sends: nothing to do.
        return True
    params = message.get("params")
    if "id" not in message:
        if method == "$/cancelRequest" and isinstance(params, dict):
            cancelled_id = params.get("id")
            if isinstance(cancelled_id, (str, int)):
                cancel_action(cancelled_id)
        return method != "exit"
    request_id = message["id"]
    if request_id is not None and not isinstance(request_id, (str, int, float)):
        send_error(None, INVALID_REQUEST, "request id must be a string, number or null")
        return True
    if method == "initialize":
        version = params.get("apiVersion") if isinstance(params, dict) else None
        if version != API_VERSION:
            send_error(request_id, INVALID_PARAMS, f"Unsupported API version {version!r}.")
        else:
            send({"id": request_id, "result": {"apiVersion": API_VERSION}})
        return True
    if method == "shutdown":
        send({"id": request_id, "result": {}})
        return True
    action = method[len(METHOD_PREFIX):] if method.startswith(METHOD_PREFIX) else None
    if action not in ACTIONS:
        send_error(request_id, METHOD_NOT_FOUND, f"Unknown method {method}")
        return True
    pending = PendingAction()
    with _ACTIONS_LOCK:
        _ACTIVE_ACTIONS[request_id] = pending
    threading.Thread(
        target=handle_action, args=(request_id, action, params, pending), daemon=True
    ).start()
    return True


def main() -> int:
    pin_utf8_streams()
    for raw in sys.stdin.buffer:
        try:
            text = raw.decode("utf-8").strip()
        except UnicodeDecodeError as exc:
            send_error(None, PARSE_ERROR, f"message is not valid UTF-8 ({exc})")
            continue
        if not text:
            continue
        try:
            message = json.loads(text)
        except ValueError as exc:
            send_error(None, PARSE_ERROR, f"message is not valid JSON ({exc})")
            continue
        if not handle_message(message):
            break
    # `exit` or the end of stdin: daemon request threads end with the process.
    return 0


if __name__ == "__main__":
    sys.exit(main())
