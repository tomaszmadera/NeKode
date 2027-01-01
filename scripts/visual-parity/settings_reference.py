"""Static settings fixtures. Read prototype markup as data only."""
from html import escape
import re


def group(title, body):
    return f'<section class="set-group"><h3>{title}</h3><div class="set-box">{body}</div></section>'


def button(label, kind="secondary", disabled=False):
    state = " disabled" if disabled else ""
    return f'<button type="button" class="button button--{kind}"{state}>{label}</button>'


def foot(actions, status="", status_id=""):
    identity = f' id="{status_id}"' if status_id else ""
    return f'<div class="set-foot"><span class="set-status"{identity}>{status}</span>{actions}</div>'


def field(label, text, control):
    note = f'<span class="switch__description">{text}</span>' if text else ""
    return f'''<div class="set-row set-row--field"><div class="switch__text">
    <label class="set-label">{label}</label>{note}</div>{control}</div>'''


def toggle(label, text, checked=False):
    state = " checked" if checked else ""
    description = f'<span class="switch__description">{text}</span>' if text else ""
    return f'''<label class="switch set-row"><span class="switch__text"><span class="set-label">{label}</span>{description}</span><input class="switch__input" type="checkbox" role="switch"{state}></label>'''


def write_settings(source, output, index, background, svg, projects, version):
    script = (source / "settings.js").read_text(encoding="utf-8")
    frame = re.search(r'<dialog class="settings"[^>]*>.*?</dialog>', index, re.S)[0]
    pages = re.findall(r'^    \["([\w-]+)", "([^"]+)", "(i-[\w-]+)"', script.split("const APP = [")[1].split("const PROJECT = [")[0], re.M)
    if len(pages) != 10:
        raise ValueError("Unexpected App Settings navigation")
    project_pages = re.findall(r'^    \["([\w-]+)", "([^"]+)", "(i-[\w-]+)"', script.split("const PROJECT = [")[1].split("];")[0], re.M)
    if len(project_pages) != 7:
        raise ValueError("Unexpected Project Settings navigation")

    def select(value, extra="", disabled=False):
        state = " disabled" if disabled else ""
        return f'<span class="set-select {extra}"><select class="select"{state}><option>{escape(value)}</option></select>{svg("i-chevron-down")}</span>'

    def read(name):
        return (source / f"{name}.js").read_text(encoding="utf-8")

    def render(key, body, project=False, module=None, suffix=""):
        items = project_pages if project else pages
        label = next(name for page, name, _ in items if page == key)
        tabs = "".join(
            f'<button class="set-tab" role="tab" aria-selected="{str(page == key).lower()}">{svg(icon)}<span>{escape(name)}</span></button>'
            for page, name, icon in items
        )
        data = read(module) if module else script
        description = re.search(r'intro\("' + re.escape(label) + r'", "([^"]+)"\)', data)[1]
        content = f'<div class="set-page"><header class="set-intro"><h2>{label}</h2><p>{description}</p></header>{body}</div>'
        name, mark = "App Settings", svg("i-gear")
        dialog = frame
        if project:
            selected = next(p for p in projects if any(s.get("selected") for s in p["sessions"]))
            name = escape(selected["name"])
            mark = f'<span class="badge set-badge" data-hue="{escape(selected["hue"])}" data-initials="{escape(selected["initials"])}"></span>'
        else:
            dialog = dialog.replace('id="settings-kind"', 'id="settings-kind" hidden')
        for part, html in (("mark", mark), ("name", name), ("page", label), ("nav", tabs), ("panel", content)):
            dialog = re.sub(f'(id="settings-{part}"[^>]*>)', lambda m: m[1] + html, dialog)
        prefix = "project" if project else "settings"
        (output / f"{prefix}-{key}{suffix}.html").write_text(background.replace("</body>", dialog + "</body>"), encoding="utf-8")
    fields = ""
    for label, text, value in (
        ("Theme", "Colours for the whole app.", "NeKode Midnight"),
        ("Session groups", "How the Sessions view joins sessions of one project.", "Line"),
    ):
        fields += f'''<div class="set-row set-row--field">
        <div class="switch__text"><label class="set-label">{label}</label><span class="switch__description">{text}</span></div>
        <span class="set-select"><select class="select"><option>{value}</option></select>{svg("i-chevron-down")}</span></div>'''
    for label, text in (
        ("Quick theme switcher in the status bar", ""),
        ("Session context usage (beta)", "Show token counts on session tiles. Counts may be inaccurate."),
    ):
        note = f'<span class="switch__description">{text}</span>' if text else ""
        fields += f'''<label class="switch set-row"><span class="switch__text"><span class="set-label">{label}</span>{note}</span>
        <input class="switch__input" type="checkbox" role="switch"></label>'''
    branches = re.search(r'mainBranches: \{.*?text: "([^"]+)"', script, re.S)[1]
    panel = f'''<section class="set-group"><h3>Appearance</h3><div class="set-box">{fields}</div></section>
    <section class="set-group"><h3>Git branches</h3><div class="set-box"><form>
    <div class="set-stack"><label class="set-label">Main branches</label><p>{escape(branches)}</p>
    <input class="input mono" value="main, master, develop"><p class="field__error" role="alert"></p></div>
    <div class="set-foot"><span class="set-status"></span><button class="button button--ghost">Restore default</button>
    <button class="button button--primary">Save</button></div></form></div></section>'''
    def general_switches(title):
        body = script.split(f'group("{title}", ', 1)[1].split('))', 1)[0] + ')'
        rows = ""
        for key, label, description in re.findall(r'toggle\("(\w+)", "([^"]+)"(?:, "([^"]+)")?\)', body):
            rows += toggle(escape(label), escape(description), key != "copyAll").replace(
                '<span class="switch__description"></span>', '')
        return group(title, rows)

    def general_template(key):
        data = script.split(f'    {key}: {{', 1)[1].split('      check(value)', 1)[0]
        def prop(name):
            return escape(re.search(name + r': "([^"]+)"', data)[1])
        terms = ""
        for token, description in re.findall(r'\["([^"]+)", "([^"]+)"\]', data):
            name = token if token in ("space", "|") else "{" + token + "}"
            terms += f'<div><dt>{escape(name)}</dt><dd>{escape(description)}</dd></div>'
        actions = button("Restore default", "ghost") + button("Save", "primary")
        return group(prop("title"), f'''<form><div class="set-stack"><label class="set-label">{prop("label")}</label>
            <p>{prop("text")}</p><input class="input mono" value="{prop("initial")}">
            <p class="field__error" role="alert"></p><dl class="set-legend">{terms}</dl></div>{foot(actions)}</form>''')

    panel += general_switches("Terminal") + general_switches("Keyboard")
    panel += general_template("sshTile") + general_template("actionBar") + general_switches("Attention")
    render("general", panel)

    shortcuts = ""
    for title, rows in re.findall(r'shortcuts\("([^"]+)", \[(.*?)\]\)', script, re.S):
        entries = ""
        for chord, text in re.findall(r'\["([^"]+)", "([^"]+)"\]', rows):
            combos = ['<span>' + ''.join(f'<kbd>{escape(k)}</kbd>' for k in combo.split("+")) + '</span>' for combo in chord.split(" / ")]
            keys = '<span class="set-or">or</span>'.join(combos)
            entries += f'<li class="set-shortcut"><span>{escape(text)}</span><span class="set-keys">{keys}</span></li>'
        shortcuts += group(escape(title), f'<ul role="list">{entries}</ul>')
    render("shortcuts", shortcuts)

    preview_icon = re.search(r"const WINDOWS = '([^']+)'", read("settings-fonts"))[1]
    preview_icons = " ".join([preview_icon, svg("i-folder"), svg("i-branch"), svg("i-clock")])
    for invalid in (False, True):
        rows = ""
        for title, text, value in (
            ("Text font", "One family name, up to 100 characters.", "Recursive Mono Casual"),
            ("Icon font", "Nerd Font family for prompt glyphs and icons.", "Symbols Nerd Font Mono"),
        ):
            error = invalid and title == "Text font"
            message = "Enter a valid single font family name." if error else ""
            rows += field(title, text, f'''<div class="set-select set-field">
            <input class="input mono" aria-invalid="{str(error).lower()}" value="{"A,B" if error else value}">
            <p class="field__error">{message}</p></div>''')
        rows += f'''<div class="set-row"><div class="switch__text"><span class="set-label">Font size</span><span class="switch__description">Default size.</span></div>
        <div class="font-size">{button(svg("i-minus"), "ghost button--icon")}<span class="font-size__value">12.48 px</span>{button(svg("i-plus"), "ghost button--icon")}</div></div>
        <div class="set-stack"><span class="set-label">Preview</span><div class="font-preview"><p>NeKode ~/project main 12:34</p>
        <p><span class="font-preview__glyphs">{preview_icons}</span> AaBb 0123456789</p></div><p>Missing fonts fall back to bundled symbols, Consolas, Courier New and monospace.</p></div>'''
        rows += foot(button("Restore defaults") + button("Apply", "primary"),
                     "Applied: Recursive Mono Casual; icons: Symbols Nerd Font Mono", "terminal-font-status")
        render("fonts", '<form>' + group("Terminal", rows) + '</form>', module="settings-fonts", suffix="-invalid" if invalid else "")

    render("update", group("Version", f'''<div class="set-row set-row--field"><div class="switch__text update">
        <span class="set-label mono">v{version}</span><p class="set-help">Update from this screen is only for an installed Windows build.</p></div></div>'''), module="settings-update")

    environment = "".join(f'<div class="set-line"><span class="set-label">{k}</span><span>{v}</span></div>' for k, v in (
        ("Location", "Local folder on this computer"), ("Runs in", "Terminals and agents run on this computer.")))
    shell = field("Shell for new terminals", "Applies to chats and bottom terminals created after the change.", select("PowerShell"))
    shell += f'''<p class="set-note">{svg("i-info")}<span>A shell that is later uninstalled falls back to the default for Local projects. WSL uses its distribution default for old host choices; an unavailable Linux shell shows an error.</span></p>
    <form class="set-stack set-split"><label class="set-label">Add a shell by absolute path</label>
    <span class="set-inline"><input class="input mono" placeholder="C:\\tools\\nu.exe">{button("Add", disabled=True)}</span>
    <p>The shell is added to the list above and selected.</p></form>'''
    colors = re.findall(r'\["(\w+)", "(\w+)"\]', re.search(r'const COLORS = (.*);', script)[1])
    swatches = '<label><input type="radio" checked><span class="set-auto">Auto</span></label>'
    swatches += "".join(f'<label><input type="radio" aria-label="{label}"><span class="set-swatch badge" data-hue="{hue}"></span></label>' for hue, label in colors)
    appearance = f'''<div class="set-row set-row--colors"><div class="switch__text"><span class="set-label">Project colour</span>
        <span class="switch__description">Icon and highlight colour. Auto picks one from the project order.</span></div>
        <div class="set-colors" role="radiogroup">{swatches}</div></div>'''
    project_branches = '''<div class="set-stack"><label class="set-label">Main branches of this project</label>
        <p>The Projects list shows the branch of this project when it is not on this list. Separate names with commas. Leave empty to use the App Settings list: main, master, develop.</p>
        <input class="input mono"></div>''' + foot(button("Use App Settings list", "ghost") + button("Save", "primary"))
    render("shell", group("Environment", environment) + group("Shell", shell + foot(button("Save", "primary", True)))
           + group("Appearance", appearance) + group("Git branches", project_branches), True)
    render("actions", f'''<section class="set-group"><div class="pa-bar"><h3>Toolbar actions · 0</h3>{button(svg("i-plus") + "Add action")}</div>
    <p class="set-help">No actions. Add one to get a button in the toolbar.</p><div class="set-actions">{button("Create .nekode/actions.json")}</div></section>''', True, "project-actions")

    save = button("Save", "primary")
    items = field("Source", "Reads and writes board items.", select("(none)"))
    items += foot(button("Use a local task list") + button("Test connection", disabled=True) + save, "Not tested yet")
    render("work-items", group("Work items", items), True, "project-work")
    records = field("Work record source", "Configures where Resume finds the record of work on a work item. The Resume instruction is set in Application settings, Instructions.",
                    '<div class="work-control">' + select("None (Unconfigured)") + button("Manage sources") + '</div>')
    render("work-record", group("Work record", records + foot(save)), True, "project-work")
    adapter = field("Progress adapter", "Adapters are plugins. Bundled adapters are included with NeKode; install external ones in App Settings &gt; Plugins.", select("None"))
    adapter += f'<div class="set-foot work-foot">{button("Copy from project")}<div class="work-result"></div>{button("Test", disabled=True)}{save}</div>'
    last = '<div class="set-stack"><p>Not read. Step progress is read while the project has a saved adapter and is selected or expanded in the navigation.</p></div>'
    render("progress", group("Adapter", adapter) + group("Last read", last), True, "project-progress")
    profiles = f'''<section class="set-group"><h3>Chat and task profiles</h3><div class="project-profiles">
    <div class="profile-bar"><h4 class="set-label">Available · 0 of 0</h4>{button("Manage AI profiles" + svg("i-external"))}</div>
    <div class="set-box"><p class="set-note">No AI profiles yet. Use Manage AI profiles to add one.</p>
    {field("Default task profile", "Pre-selected in Start and Resume.", select("None (choose at launch)"))}
    {foot(button("Cancel", "ghost") + save)}</div></div></section>'''
    defaults = field("Default headless AI profile", "Used by features and plugins without their own AI profile in this project.", select("Use app default (none)"))
    consumer = re.search(r'label: "AI Dictation", text: "([^"]+)"', read("ai-profiles"))[1]
    off = re.search(r'"(Off: no AI profile applies\.[^"]+)"', read("project-profiles"))[1]
    override = field("AI Dictation", escape(consumer), f'<div class="plug__control">{select("Use default (none)")}<p class="set-help">{escape(off)}</p></div>')
    render("agents", profiles + f'<section class="set-group"><h3>Headless overrides</h3><p class="set-help">Changes here apply at once, without Save.</p><div class="set-box">{defaults}</div><div class="set-box">{override}</div></section>', True, "project-profiles")
    def override(label, text, control):
        return field(label, text, f'<div class="plug__control">{control}</div>')

    overrides = override("Enabled in this project", "Off hides the plugin's views while this project is selected. The plugin keeps running.", select("Inherit (Off)"))
    overrides += f'''<p class="set-note">{svg("i-info")}<span>Example is off in App Settings, so no project shows it.</span></p>'''
    overrides += override("Greeting", "Shown in the notice and the summary tooltip.", '<input class="input" placeholder="Inherit (Hello from the example plugin)">')
    overrides += override("Compact", "Hide item subtitles.", select("Inherit (Off)"))
    overrides += override("Summary tone", "", select("Inherit (ok)"))
    overrides += override("AI profile", "Answers the Ask AI action. Use default takes the project or app Default AI profile.", select("Use default (none)"))
    render("plugins", group("Example", overrides + foot(button("Save project settings", "primary"))), True, "project-plugins")

    default = field("Default AI profile", "Used by app features and plugins that have no AI profile of their own. Only profiles with headless mode can be selected.", select("None"))
    render("agents", f'''<section class="set-group"><div class="set-box">{default}</div></section>
    <section class="set-group"><div class="profile-bar"><h3>0 AI profiles</h3>{button(svg("i-plus") + "Add AI profile")}</div>
    <p class="set-help">No AI profiles. Add one from a template or a custom command.</p></section>''', module="settings-profiles")
    sources = f'''<section class="set-group"><div class="set-box"><div class="set-stack">
        <label class="set-label">Saved source</label><div class="source-line">{select("Choose a source", "source-select")}{button("New source")}</div>
        </div></div></section>'''
    test = f'''<div class="set-stack"><label class="set-label">Test project</label>{select("Choose a registered project", "source-select")}
        <div class="set-actions">{button("Test saved source", disabled=True)}</div></div>'''
    render("records", sources + group("Test", test), module="settings-records")
    render("usage", f'''<section class="set-group"><div class="usage-bar-row"><h3>Sources</h3>{button(svg("i-plus") + "Add source")}</div>
    <p class="set-help">Each source reads quota limits through an adapter and shows them in the title bar. One source can report one account or, like a hub, several subscriptions.</p>
    <p class="set-help">No sources yet.</p></section>
    <section class="set-group"><h3>JSON export</h3>
    <p class="set-help">Other programs on this computer, such as dashboards or sync scripts, can read this file. It contains no secrets. Use a separate file from every input. Turning this off keeps the last file.</p>
    <form class="set-box">{toggle("Write usage to a JSON file", "")}
    <div class="set-stack"><label class="set-label">Output file</label><span class="set-inline"><input class="input mono" disabled>{button("Choose")}</span></div>
    {toggle("Replace an existing file at the selected output", "").replace('role="switch"', 'role="switch" disabled')}{foot(save)}</form></section>
    <section class="set-group"><h3><button class="usage-fold">{svg("i-chevron-right")}Adapters</button></h3></section>''', module="settings-usage")
    provider = field("Speech-to-text provider", "", select("OpenWhispr (Local)"))
    provider += f'<div class="dictation-slot"><p class="set-note">{svg("i-info")}<span>Local bridge integration using OpenWhispr desktop daemon</span></p></div>'
    connection = field("Model", 'Selected OpenWhispr model or "default"', f'<div class="dictation-control"><input class="input" value="default">{button("Discover Models")}</div>')
    connection += field("Language", 'Language code or "default" to follow OpenWhispr daemon setting', '<div class="dictation-control"><input class="input" value="default"></div>')
    connection += field("Timeout (Seconds)", "Maximum waiting time for local transcription", '<div class="dictation-control"><input class="input" type="number" value="30"></div>')
    post = field("Mode", "Format, punctuate, and clean up transcripts with deterministic safety guardrails.", select("Disabled"))
    post += field("Correction level", "Turn post-processing on to choose a level.", select("Light (Punctuation & Glossary)", disabled=True))
    reset = foot(button("Reset to default", "ghost") + button("Save instruction", "primary"))
    default_text = "\n".join(re.findall(r'"([^"]+)"', read("settings-dictation").split("const DEFAULT = [")[1].split("].join")[0]))
    profile_note = re.search(r'"(No AI profile applies, so AI Dictation is off\.[^"]+)"', read("settings-dictation"))[1]
    ai = field("AI profile", "", f'''<div class="dictation-control">{select("Use default (none)")}
       <p class="set-help" role="status">{escape(profile_note)}</p></div>''')
    ai += f'''<div class="set-stack"><label class="set-label">Instruction</label><textarea class="textarea" rows="7">{escape(default_text)}</textarea>
        <p>Tells the AI how to write the title and description of a new Kanban task. NeKode adds the current fields, the transcript and the answer format.</p></div>'''
    dictionary = f'''<section class="set-group"><div class="dictation-head"><h3>Dictionary</h3>{button(svg("i-plus") + "Add term")}</div>
        <p class="set-help">Shared technical dictionary and phonetic aliases. Terms defined in Project scope take precedence over matching Global terms.</p>
        <div class="set-box"><div class="dictation-bar"><div class="dictation-scopes"><button aria-pressed="true">Global</button><button>Project</button></div>
        <span class="dictation-count">0 entries</span>{button(svg("i-refresh"), "ghost button--icon")}</div>
        <div class="dictation-slot"><div class="dictation-empty">{svg("i-book")}<p>No dictionary entries in this scope.</p></div></div></div>
        <div class="set-actions"><span class="set-status"></span></div></section>'''
    render("dictation", group("Provider", provider) + group("Connection", connection + foot(button("Test connection") + save))
           + group("Post-processing", post + foot(save, "Applies to new transcriptions.")) + group("AI Dictation", ai + reset) + dictionary, module="settings-dictation")
    names = ", ".join(escape(p["name"]) for p in projects)
    instructions = f'<p class="set-help">Applies to all projects ({len(projects)}): {names}</p>'
    instructions += group("Delivery", toggle("Auto-send after Handoff and Resume", "Sends the Handoff and Resume instructions without waiting for Enter."))
    editors = read("settings-instructions")
    plain = re.search(r'const PLAIN = "([^"]+)"', editors)[1]
    for action in ("Start", "Resume", "Handoff", "Continue"):
        editor = editors.split(f'title: "{action}",')[1].split(" },")[0]
        initial_source = editor.split("purpose:")[0].split("].join")[0]
        initial = "\n\n".join(re.findall(r'"([^"]+)"', initial_source))
        purpose = re.search(r'purpose: "([^"]+)"', editor)[1]
        note = plain if "note: PLAIN" in editor else editor.split("note: ")[1].split(",\n")[0][1:-1]
        sends = ("the text is pasted into the active chat console and you press Enter." if "pasted()" in editor
                 else re.search(r'sends: \(\) => "([^"]+)"', editor)[1])
        manage = button("Manage work record sources", "ghost button--sm") if action == "Resume" else ""
        legacy = f'<div class="set-actions">{button("Import legacy template", "secondary button--sm")}<p class="set-help">Fills the editor from settings.json; Save stores it.</p></div>' if manage else ""
        instructions += f'''<section class="set-group"><div class="instruction-head"><h3>{action}</h3>{manage}</div>
            <form class="set-box"><div class="set-stack"><label class="set-label">{action} instruction</label><p>{escape(purpose)}</p>
            <textarea class="textarea" rows="6">{escape(initial)}</textarea><p>{escape(note)}</p>
            <div class="set-preview"><p>Sends: {escape(sends)}</p><p class="set-code">{escape(initial)}</p></div>{legacy}</div>{reset}</form></section>'''
    instructions += group("Stop", f'<p class="set-note">{svg("i-info")}<span>Stop sends Ctrl+C to the active chat. It is not configurable, creates no work record and does not close a work item.</span></p>')
    instructions += '<p class="set-help">A saved change applies only to the action you saved, in every project.</p>'
    render("instructions", instructions, module="settings-instructions")
    actions = button("Check for updates") + button("Reload plugins") + button("Install plugin…")
    # The module group follows docs/features/usage-quota/spec.md (NEKODE-316), not the prototype.
    module = toggle("Usage Quota", "Show Usage in the toolbar and settings. Turning it off pauses all reads and exports and keeps your sources and pin.", True)
    listing = '<ul class="set-box" role="list">'
    plugins = f'''<section class="set-group"><div class="plug-bar"><h3>Usage Quota</h3><div class="set-actions">{button("Configure")}</div></div>
    <div class="set-box">{module}</div><div class="plug-bar"><h3>Usage adapters</h3></div>{listing}'''
    installed = f'</ul></section><section class="set-group"><div class="plug-bar"><h3>Installed plugins</h3><div class="set-actions">{actions}</div></div>{listing}'
    for name, origin in (("Usage Quota", "Bundled - Usage"), ("Docker", "Bundled"), ("Quick notes", "Bundled"), ("NeKode work record", "Bundled - Task progress"),
                         ("Agent Harness", "Bundled - Task progress"), ("Plane (CE)", "Bundled - Kanban"), ("Example", "User")):
        plugins += f'''<li class="plug"><div class="plug__head">{button(svg("i-chevron-right"), "ghost plug__toggle")}
        <div class="plug__text"><p><span class="set-label">{name}</span> <span class="plug__about">1.0.0 - {origin}</span></p>
        <p class="plugin-status" data-tone="neutral"><span class="plugin-dot" data-tone="neutral"></span>Disabled</p></div>
        {button(svg("i-refresh") + "<span>Restart</span>", "secondary plug__restart", True)}
        <label class="switch plug__switch"><input class="switch__input" type="checkbox" role="switch"></label></div></li>'''
        if origin == "Bundled - Usage":
            plugins += installed
    render("plugins", plugins + "</ul></section>", module="settings-plugins")
