from html import escape
from pathlib import Path
import json
import re
import sys

root, output, fixture_path = map(Path, sys.argv[1:4])
app_version = escape(sys.argv[4])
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
version = re.search(r'<button[^>]+id="app-version"[^>]+>(v[^<]+)</button>', nav)
paired_nav = nav.replace(version[0], version[0].replace(version[1], f"v{app_version}"))
status = re.search(r'<footer class="statusbar"[\s\S]+?</footer>', index)[0]
tabs_template = re.search(r'<div class="main__tabs">[\s\S]+?(?=\n\s*<section class="panel")', index)[0]
session_panel = re.search(r'<section class="panel" role="tabpanel" id="panel-session"[\s\S]+?\n      </section>', index)[0]
welcome_cat = (root / "nekode/assets/welcome-cat.svg").resolve(strict=True).as_uri()
session_panel = session_panel.replace('src="assets/welcome-cat.svg"', f'src="{welcome_cat}"')
profile_menu = re.search(r'<div class="context-menu" id="new-chat-menu"[\s\S]+?\n  </div>', index)[0]
profile_menu = profile_menu.replace('AI profile" hidden>', 'AI profile">', 1)
empty_profile_menu = re.sub(
    r'(?:\n    <button[^>]+data-profile="[^"]+"[\s\S]*?</button>)+',
    '\n    <div class="context-menu__item" role="menuitem" aria-disabled="true">No AI profiles selected</div>',
    profile_menu,
)

def svg(icon, cls=""):
    return f'<svg aria-hidden="true" class="{cls}"><use href="#{icon}"/></svg>'

def mark(state, cls=""):
    return f'<span class="state-mark {cls}" data-state="{state}"></span>'

def tag(project):
    kind = project.get("tag")
    return f'<span class="tag" data-tag="{kind}"></span>' if kind else ""

def session_state(session, sample):
    baseline = "working" if session.get("selected") else "idle"
    return session.get("sampleState", "idle") if sample else session.get("state", baseline)

def counters(sessions, sample):
    states = [session_state(s, sample) for s in sessions]
    return "".join(f'<span class="project__count" data-state="{state}" data-count="{states.count(state)}" aria-hidden="true">{mark(state)}</span>' for state in ("working", "waiting", "failed", "idle") if states.count(state))

def card(project, session, in_project, sample):
    name = escape(session["name"])
    app = {"Claude Code": "Claude", None: "Terminal"}.get(session["agent"], session["agent"])
    state = session_state(session, sample)
    current = ' aria-current="true"' if session.get("selected") else ""
    hide = svg("i-eye-off", "session-card__hidden") if session.get("hidden") and in_project else ""
    where = f'<span class="session-card__meta">{app}</span><span class="session-card__app">{app}</span>' if in_project else f'<span class="session-card__parts">{tag(project)}<span class="session-card__project">{escape(project["name"])}</span><span class="session-card__runs"><span class="session-card__agent">{app}</span></span></span>'
    icon = {None:"i-terminal", "Claude Code":"i-claude", "Codex":"i-codex", "Grok":"i-grok"}[session["agent"]]
    badge = f'<span class="session-card__badge" aria-hidden="true"><span class="badge badge--agent">{svg(icon)}</span>{mark(state,"session-card__dot")}</span>'
    if session.get("renaming"):
        key = ("p-" if in_project else "s-") + session["id"]
        return f'''<li class="session-item">
    <div class="session-card is-renaming" data-ui="session-tile">
      {badge}
      <input class="session-card__input" type="text" data-rename data-key="{key}" aria-label="Rename session {name}" value="{name}" autocomplete="off" spellcheck="false">
      <span class="session-card__where">{where}</span>
    </div>
    </li>'''
    return f'''<li class="session-item">
    <button type="button" class="session-card" data-ui="session-tile" data-session="{session["id"]}"{current} aria-label="{name}" aria-keyshortcuts="Delete">
      {badge}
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
    initials = project.get("sampleInitials", project["initials"]) if sample else project["initials"]
    local_branch = project.get("branch")
    branches = project.get("worktrees") or ([local_branch] if local_branch else [])
    if sample and pid == "four":
        branches = ["docs/orders-api", "feat/order-filters", "chore/dependencies"]
    branch_more = f'<span class="project__branch-more" data-text="+{len(branches)-1}"></span>' if len(branches) > 1 else ""
    branch = f'<span class="project__branch" aria-hidden="true">{svg("i-branch")}<span class="project__branch-name" data-text="{escape(branches[0])}"></span>{branch_more}</span>' if branches else ""
    branch_class = " has-branch" if branches else ""
    content = "".join(card(project, s, True, sample) for s in sessions) if sessions else '<li class="project__empty">No open sessions</li>'
    hidden = "" if expanded else " hidden"
    return f'''<li class="project">
    <div data-ui="project-row" class="project__row{current}{branch_class}" data-project-name="{name}">
      <button type="button" class="project__toggle" aria-expanded="{str(expanded).lower()}" aria-controls="{pid}" aria-label="{name}">
        {svg("i-chevron-right", "project__chevron")}<span class="badge" data-hue="{project["hue"]}" data-initials="{initials}" aria-hidden="true"></span>
        <span class="project__name">{name}</span>{tag(project)}{counters(sessions, sample)}{branch}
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

def workspace_tabs(project, session):
    project_name = escape(project["name"])
    session_name = escape(session["name"])
    return (tabs_template
            .replace('id="tab-project-name"></span>', f'id="tab-project-name">{project_name}</span>')
            .replace('id="tab-session-name"></span>', f'id="tab-session-name">{session_name}</span>')
            .replace('id="tab-session"', f'id="tab-session" title="{session_name}"'))

def selected_workspace(project_list, include_panel=False):
    project, session = next((p, s) for p in project_list for s in p["sessions"] if s.get("selected"))
    tabs = workspace_tabs(project, session)
    if not include_panel:
        return tabs
    title = escape(f'{session["name"]} session in {project["name"]}')
    return tabs + session_panel.replace('id="session-title"></h1>', f'id="session-title">{title}</h1>')

def page(project_list, view, grouping="line", hidden_open=False, sample=False, empty_only=False, workspace=""):
    live = nav if sample else paired_nav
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
    main = f'<main class="main" id="main">{workspace}</main>'
    return head + sprite + '<div class="app">' + title + '<div class="workspace">' + live + main + '</div>' + status + '</div></body></html>'

for name, view, grouping, reveal, sample, empty in (
    ("projects", "projects", "line", False, False, False),
    ("projects-source-example", "projects", "line", False, True, False),
    ("sessions", "sessions", "line", False, False, False),
    ("sessions-hidden", "sessions", "line", True, False, False),
    ("sessions-empty", "sessions", "line",False, False, True),
):
    (output / (name + ".html")).write_text(page(projects, view, grouping, reveal, sample, empty), encoding="utf-8")

# The live prototype fills these menus from app.js and focuses their first action.
if "--settings" in sys.argv:
    from settings_reference import write_settings
    write_settings(root / "nekode", output, index, (output / "projects.html").read_text(encoding="utf-8"), svg, projects, app_version)

def write_menu(name, menu, view="projects", hidden_open=False):
    source = page(projects, view, hidden_open=hidden_open)
    (output / f"{name}.html").write_text(source.replace("</body>", menu + "</body>"), encoding="utf-8")

def write_profile_menu(name, menu):
    # session.js shows the shell and hides agent controls for a session without an agent.
    project = next(project for project in projects if any(s["id"] == "shell" for s in project["sessions"]))
    shell_session = next(session for session in project["sessions"] if session["id"] == "shell")
    projects_with_shell = [
        {**project, "sessions": [
            {**session, "selected": session["id"] == "shell",
             "state": "working" if session["id"] == "shell" or session.get("selected") else "idle"}
            for session in project["sessions"]
        ]} for project in projects
    ]
    tabs = workspace_tabs(project, shell_session)
    toolbar = re.search(r'<div class="toolbar"[\s\S]+?(?=\n\s*<section class="progress")', index)[0]
    toolbar = toolbar.replace(' data-agent-only>', ' data-agent-only hidden>')
    toolbar = toolbar.replace('id="progress-btn"', 'id="progress-btn" hidden')
    shell = re.search(r'<div class="term-view" id="shell-view"[\s\S]+?(?=\n\s*<div class="term-view" id="term-view")', index)[0]
    shell = shell.replace('id="shell-view" hidden>', 'id="shell-view">')
    shell = shell.replace('id="shell-prompt" aria-hidden="true"></span>',
                          f'id="shell-prompt" aria-hidden="true"><span class="ansi-blue">{escape(project["name"])}</span> <span class="t-prompt">❯</span></span>')
    workspace = tabs + '<section class="panel" role="tabpanel" id="panel-session">' + toolbar + shell + '</section>'
    source = page(projects_with_shell, "projects", workspace=workspace)
    (output / f"{name}.html").write_text(source.replace("</body>", menu + "</body>"), encoding="utf-8")


write_profile_menu("projects-row-menu", empty_profile_menu)
profile_items = {
    name: item for item, name in re.findall(r'(<button[^>]+data-profile="([^"]+)"[\s\S]*?</button>)', profile_menu)
}
selected_profiles = next(project["profiles"] for project in projects if "profiles" in project)
selected_items = "\n    ".join(profile_items[profile["name"]] for profile in selected_profiles)
populated_profile_menu = re.sub(r'(?:\n    <button[^>]+data-profile="[^"]+"[\s\S]*?</button>)+',
                               lambda _: "\n    " + selected_items, profile_menu)
write_profile_menu("projects-row-menu-profiles", populated_profile_menu)
for kind in ("project", "session"):
    menu = re.search(fr'<div class="context-menu" id="{kind}-menu"[\s\S]+?\n  </div>', index)[0].replace(" hidden>", ">", 1)
    write_menu(f"projects-{kind}-menu", menu)
    if kind == "session":
        show_menu = menu.replace('href="#i-eye-off"/></svg>Hide session', 'href="#i-eye"/></svg>Show session')
        write_menu("sessions-hidden-menu", show_menu, "sessions", hidden_open=True)

renaming_projects = [
    {**project, "sessions": [{**session, "renaming": session["id"] == "working"}
                             for session in project["sessions"]]} for project in projects
]
for view in ("projects", "sessions"):
    (output / f"{view}-rename.html").write_text(
        page(renaming_projects, view, hidden_open=view == "sessions"), encoding="utf-8"
    )

long_projects = [
    {**p, "name": p.get("longName", p["name"]), "sessions": [
        {**s, "name": s.get("longName", s["name"])} for s in p["sessions"]
    ]}
    for p in projects
]
hidden_projects = [
    {**p, "sessions": [{**s, "hidden": True} for s in p["sessions"]]} for p in projects
]
branch_projects = [{**p, "branch": p.get("localBranch")} for p in hidden_projects]
live_projects = [
    {**p, "sessions": [{**s, "state": s["liveState"]} if "liveState" in s else s for s in p["sessions"]]}
    for p in projects
]
failed_projects = [
    {**p, "sessions": [{**s, "state": "failed"} if s.get("failToStart") else s for s in p["sessions"]]}
    for p in projects
]
worktree_projects = [
    {**p, "worktrees": p.get("worktreeBranches"), "sessions": [
        {**s, "state": "working"} if s.get("worktree") else s for s in p["sessions"]
    ]}
    for p in projects
]
remote_projects = [
    {**p, "tag": p.get("connection"), "expanded": p["expanded"] and not p.get("connection"),
     "sessions": [*p["sessions"], p["connectionSession"]] if p.get("connectionSession") else p["sessions"]}
    for p in projects
]

for name, html in (
    ("projects-long", page(long_projects, "projects")),
    ("sessions-long-box", page(long_projects, "sessions", "box", hidden_open=True,
                               workspace=selected_workspace(long_projects))),
    ("sessions-all-hidden", page(hidden_projects, "sessions")),
    ("sessions-all-hidden-open", page(hidden_projects, "sessions", hidden_open=True)),
    ("projects-local-branch", page(branch_projects, "projects")),
    ("projects-waiting", page(live_projects, "projects", workspace=selected_workspace(live_projects))),
    ("sessions-waiting", page(live_projects, "sessions", workspace=selected_workspace(live_projects))),
    ("projects-failed", page(failed_projects, "projects")),
    ("sessions-failed", page(failed_projects, "sessions")),
    ("projects-worktrees", page(worktree_projects, "projects")),
    ("projects-tags", page(remote_projects, "projects", workspace=selected_workspace(remote_projects))),
    ("sessions-tags", page(remote_projects, "sessions", workspace=selected_workspace(remote_projects))),
):
    (output / (name + ".html")).write_text(html, encoding="utf-8")

workspace = selected_workspace(projects, include_panel=True)
(output / "projects-close-hover.html").write_text(
    page(projects, "projects", workspace=workspace), encoding="utf-8"
)

# app.js:1008-1015 applies these static attributes after opening the sidebar.
for name, view, reveal in (("projects", "projects", False), ("sessions-hidden", "sessions", True)):
    opened = (page(projects, view, hidden_open=reveal, workspace=workspace)
              .replace('class="sidebar" id="sidebar"', 'class="sidebar is-open" id="sidebar"')
              .replace('id="sidebar-toggle" aria-expanded="false"', 'id="sidebar-toggle" aria-expanded="true"')
              .replace('</nav><main class="main"', '</nav><div class="scrim" id="scrim"></div><main class="main"'))
    (output / f"{name}-drawer.html").write_text(opened, encoding="utf-8")
