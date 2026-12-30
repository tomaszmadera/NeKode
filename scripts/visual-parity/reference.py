from html import escape
from pathlib import Path
import json
import re
import sys

root, output, fixture_path = map(Path, sys.argv[1:])
projects = json.loads(fixture_path.read_text(encoding="utf-8"))
index = (root / "nekode/index.html").read_text(encoding="utf-8")
stylesheets = re.findall(r'<link rel="stylesheet" href="((?:/_system/)?[a-z0-9-]+\.css)">', index)
if "/_system/tokens.css" not in stylesheets or "styles.css" not in stylesheets:
    raise ValueError("The Designs export does not contain the expected static stylesheet references.")
head = '''<!doctype html><html lang="en" data-theme="dark"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src file:; font-src file:; img-src file: data:">
<title>NeKode Projects and Sessions reference</title>'''
for stylesheet in stylesheets:
    css = root / stylesheet[1:] if stylesheet.startswith("/") else root / "nekode" / stylesheet
    head += f'<link rel="stylesheet" href="{css.resolve(strict=True).as_uri()}">'
head += '</head><body>'
sprite = re.search(r'<svg class="sprite"[\s\S]+?\n</svg>', index)[0]
title = re.search(r'<header class="titlebar">[\s\S]+?</header>', index)[0]
title = title.replace('src="assets/nekode-mark.svg"', f'src="{(root / "nekode/assets/nekode-mark.svg").as_uri()}"')
nav = re.search(r'<nav class="sidebar"[\s\S]+?</nav>', index)[0]
status = re.search(r'<footer class="statusbar"[\s\S]+?</footer>', index)[0]

def svg(icon, cls=""):
    return f'<svg aria-hidden="true" class="{cls}"><use href="#{icon}"/></svg>'

def mark(state, cls=""):
    return f'<span class="state-mark {cls}" data-state="{state}"></span>'

def counters(sessions, sample):
    states = [s.get("sampleState", "idle") if sample else ("working" if s.get("selected") else "idle") for s in sessions]
    return "".join(f'<span class="project__count" data-state="{state}" data-count="{states.count(state)}" aria-hidden="true">{mark(state)}</span>' for state in ("working", "waiting", "failed", "idle") if states.count(state))

def card(project, session, in_project, sample):
    name = escape(session["name"])
    app = {"Claude Code": "Claude", None: "Terminal"}.get(session["agent"], session["agent"])
    state = session.get("sampleState", "idle") if sample else ("working" if session.get("selected") else "idle")
    current = ' aria-current="true"' if session.get("selected") else ""
    hide = svg("i-eye-off", "session-card__hidden") if session.get("hidden") and in_project else ""
    where = f'<span class="session-card__meta">{app}</span><span class="session-card__app">{app}</span>' if in_project else f'<span class="session-card__parts"><span class="session-card__project">{escape(project["name"])}</span><span class="session-card__runs"><span class="session-card__agent">{app}</span></span></span>'
    icon = {None:"i-terminal", "Claude Code":"i-claude", "Codex":"i-codex", "Grok":"i-grok"}[session["agent"]]
    return f'''<li class="session-item">
    <button type="button" class="session-card" data-ui="session-tile" data-session="{session["id"]}"{current} aria-label="{name}" aria-keyshortcuts="Delete">
      <span class="session-card__badge" aria-hidden="true"><span class="badge badge--agent">{svg(icon)}</span>{mark(state,"session-card__dot")}</span>
      <span class="session-card__title"><span class="session-card__name">{name}</span>{hide}</span>
      <span class="session-card__where">{where}</span>
    </button>
    <button type="button" class="row-btn session-close" aria-label="Close session {name}">{svg("i-close")}</button>
    </li>'''

def project_row(project, sample, empty_only):
    name = escape(project["name"])
    pid = project["id"]
    sessions = [] if empty_only else project["sessions"]
    current = "" if empty_only else (" is-current" if pid == "four" else "")
    expanded = project["expanded"]
    branches = ["docs/orders-api", "feat/order-filters", "chore/dependencies"] if sample and pid == "four" else []
    branch = f'<span class="project__branch" aria-hidden="true">{svg("i-branch")}<span class="project__branch-name" data-text="{branches[0]}"></span><span class="project__branch-more" data-text="+{len(branches)-1}"></span></span>' if branches else ""
    branch_class = " has-branch" if branches else ""
    content = "".join(card(project, s, True, sample) for s in sessions) if sessions else '<li class="project__empty">No open sessions</li>'
    hidden = "" if expanded else " hidden"
    return f'''<li class="project">
    <div data-ui="project-row" class="project__row{current}{branch_class}" data-project-name="{name}">
      <button type="button" class="project__toggle" aria-expanded="{str(expanded).lower()}" aria-controls="{pid}" aria-label="{name}">
        {svg("i-chevron-right", "project__chevron")}<span class="badge" data-hue="{project["hue"]}" data-initials="{project["initials"]}" aria-hidden="true"></span>
        <span class="project__name">{name}</span>{counters(sessions, sample)}{branch}
      </button>
      <button type="button" class="row-btn" aria-label="New session in {name}" data-new-session="{pid}">{svg("i-msg-plus")}</button>
      <button type="button" class="row-btn" aria-label="Open file tree of {name}">{svg("i-arrow-right")}</button>
    </div>
    <ul class="project__sessions" id="{pid}" aria-label="{name} sessions"{hidden}>{content}</ul>
    </li>'''

def section(title, members, sample, empty_only):
    return f'''<li class="project-section">
    <button type="button" class="project-section__head" data-section="{title}" aria-expanded="true">{svg("i-chevron-right", "project__chevron")}<span>{title}</span> <span class="project-section__count">{len(members)}<span class="visually-hidden"> projects</span></span></button>
    <ul class="project-list" role="list" aria-label="{title}">{"".join(project_row(p, sample, empty_only) for p in members)}</ul>
    </li>'''

def groups(project_list, hidden, sample):
    out = []
    for project in project_list:
        sessions = [s for s in project["sessions"] if bool(s.get("hidden")) == hidden]
        if sessions:
            out.append(f'<li class="session-group" data-ui="session-groups" data-hue="{project["hue"]}"><ul class="session-group__list" role="list" aria-label="{project["name"]}">{"".join(card(project, s, False, sample) for s in sessions)}</ul></li>')
    return "".join(out)

def page(project_list, view, grouping="line", hidden_open=False, sample=False, empty_only=False):
    live = nav
    shown = [s for p in project_list for s in p["sessions"] if not s.get("hidden")]
    hidden = [s for p in project_list for s in p["sessions"] if s.get("hidden")]
    region = "".join(section(title, [p for p in project_list if p["favorite"] == favorite], sample, empty_only) for title, favorite in (("Favorites", True), ("Other projects", False)))
    live = live.replace('id="project-list" aria-describedby="project-list-keys"></ul>', f'id="project-list" aria-describedby="project-list-keys">{region}</ul>')
    live = live.replace('id="session-count"></span>', f'id="session-count">{0 if empty_only else len(shown)}</span>')
    if view == "sessions":
        live = live.replace('id="side-tab-projects" aria-selected="true"', 'id="side-tab-projects" aria-selected="false" tabindex="-1"')
        live = live.replace('id="side-tab-sessions" aria-selected="false" aria-controls="side-panel-sessions" tabindex="-1"', 'id="side-tab-sessions" aria-selected="true" aria-controls="side-panel-sessions"')
        live = live.replace('aria-labelledby="side-tab-projects">', 'aria-labelledby="side-tab-projects" hidden>')
        live = live.replace('aria-labelledby="side-tab-sessions" hidden>', 'aria-labelledby="side-tab-sessions">')
        live = live.replace('id="collapse-projects" aria-label', 'id="collapse-projects" hidden aria-label')
    hide = "" if hidden_open else " hidden"
    opened = str(hidden_open).lower()
    holds_open = not hidden_open and any(s.get("selected") for s in hidden)
    hidden_class = " is-current" if holds_open else ""
    hidden_section = f'''<li class="hidden-sessions" data-ui="hidden-sessions"><button class="project-section__head{hidden_class}" data-section="Hidden" aria-expanded="{opened}" aria-controls="hidden-list">{svg("i-chevron-right", "project__chevron")}<span>Hidden</span> <span class="project-section__count">{len(hidden)}</span>{counters(hidden, sample)}</button></li>
    <li class="hidden-sessions__body"{hide}><ul class="session-list" id="hidden-list" role="list" aria-label="Hidden sessions"{hide}>{groups(project_list, True, sample)}</ul></li>'''
    empty_message = "All sessions are hidden" if hidden and not empty_only else "No open sessions"
    sessions = groups(project_list, False, sample) if shown and not empty_only else f'<li class="project__empty">{empty_message}</li>'
    if hidden and not empty_only:
        sessions += hidden_section
    live = live.replace('id="session-list"></ul>', f'id="session-list" data-groups="{grouping}">{sessions}</ul>')
    live = live.replace('id="docker-left" data-plugin-slot', 'id="docker-left" hidden data-plugin-slot')
    return head + sprite + '<div class="app">' + title + '<div class="workspace">' + live + '<main class="main" id="main"></main></div>' + status + '</div></body></html>'

for name, view, grouping, reveal, sample, empty in (
    ("projects", "projects", "line", False, False, False),
    ("projects-source-example", "projects", "line", False, True, False),
    ("sessions", "sessions", "line", False, False, False),
    ("sessions-hidden", "sessions", "line", True, False, False),
    ("sessions-empty", "sessions", "line",False, False, True),
):
    (output / (name + ".html")).write_text(page(projects, view, grouping, reveal, sample, empty), encoding="utf-8")

long_projects = [
    {**p, "name": p.get("longName", p["name"]), "sessions": [
        {**s, "name": s.get("longName", s["name"])} for s in p["sessions"]
    ]}
    for p in projects
]
hidden_projects = [
    {**p, "sessions": [{**s, "hidden": True} for s in p["sessions"]]} for p in projects
]

for name, html in (
    ("projects-long", page(long_projects, "projects")),
    ("sessions-long-box", page(long_projects, "sessions", "box", hidden_open=True)),
    ("sessions-all-hidden", page(hidden_projects, "sessions")),
    ("sessions-all-hidden-open", page(hidden_projects, "sessions", hidden_open=True)),
):
    (output / (name + ".html")).write_text(html, encoding="utf-8")

# app.js:1008-1015 applies these static attributes after opening the sidebar.
for name in ('projects', 'sessions-hidden'):
    original = output / (name + '.html')
    opened = original.read_text(encoding='utf-8').replace('class="sidebar" id="sidebar"', 'class="sidebar is-open" id="sidebar"').replace('id="sidebar-toggle" aria-expanded="false"', 'id="sidebar-toggle" aria-expanded="true"').replace('</nav><main class="main"', '</nav><div class="scrim" id="scrim"></div><main class="main"')
    (output / (name + '-drawer.html')).write_text(opened, encoding='utf-8')
