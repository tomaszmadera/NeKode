# Feature contracts

One directory per feature, each with the feature's behavioral contract at `<slug>/spec.md`. The [public project contract](../development/project-contract.md) owns the source map that names the canonical owner of every concern and defines how a specification ranks in the authority order.

A specification records its own scope and accepted decisions. Its existence alone does not prove that the feature is delivered: the status line of each specification, reflected in the table below, states the delivery state.

## Specification metadata

Every `spec.md` opens with the title, a `Status:` line, and a `Path:` line:

```markdown
# Feature title

Status: Delivered (one-line statement of the delivery state).
Path: `docs/features/<slug>/spec.md`.

... the rest of the document
```

Keep the status line and the table row in sync: when a delivery state changes, update both in the same edit and name the parts that are still open.

## Status values

- `Delivered`: the surface the contract describes exists in the application.
- `Delivered in part`: the named parts are live and the row lists what is still open.
- `Not delivered`: the file contracts later work; nothing from it is in the application yet.

## Contracts

| Feature | Title | Status |
|---|---|---|
| [action-bar-layout](action-bar-layout/spec.md) | Action bar layout: configurable template for the action row | Specified (NEKODE-239) |
| [ai-profiles](ai-profiles/spec.md) | AI profiles: usage modes and selection by consumers | Not delivered (NEKODE-241) |
| [attention-alert-settings](attention-alert-settings/spec.md) | Attention alert settings | Delivered |
| [bottom-auxiliary-terminal](bottom-auxiliary-terminal/spec.md) | Bottom auxiliary terminal | Delivered |
| [center-layout-tabs-actions](center-layout-tabs-actions/spec.md) | Center Layout: Tab Strip, Action Row, and Status Bar | Delivered |
| [chat-attention-badge](chat-attention-badge/spec.md) | Chat attention badge | Delivered |
| [chat-terminal-activity](chat-terminal-activity/spec.md) | Chat terminal activity | Delivered |
| [ci-pipeline](ci-pipeline/spec.md) | CI: automatic verification on GitHub Actions | Delivered |
| [dictation-provider-architecture](dictation-provider-architecture/spec.md) | Dictation provider architecture | Not delivered (parent contract); the OpenWhispr specialization ships desktop V1 |
| [file-preview-window](file-preview-window/spec.md) | File preview window | Delivered in part (read-only window from the file tree, NEKODE-149; opening at a source line is not delivered, NEKODE-289) |
| [global-agent-profiles](global-agent-profiles/spec.md) | Global agent profiles and project opt-in | Delivered |
| [handoff-resume-flow](handoff-resume-flow/spec.md) | Handoff/Resume flow | Delivered |
| [in-app-update](in-app-update/spec.md) | In-app update | Delivered (quiet Windows update from App Settings) |
| [kanban-adapter-interface](kanban-adapter-interface/spec.md) | Kanban adapter interface | Delivered (adapter-backed board); drag-and-drop and the UX-UI 26-30 visual design remain later work |
| [local-task-workflow](local-task-workflow/spec.md) | Local work items and work records | Delivered in part (local board and work record workflow; the optional integration's board backend still requires upstream work) |
| [local-verification](local-verification/spec.md) | Local verification resource limits | Not delivered |
| [markdown-mermaid-diagrams](markdown-mermaid-diagrams/spec.md) | Markdown preview: Mermaid diagrams | Delivered |
| [mvp-core-shell](mvp-core-shell/spec.md) | NeKode MVP Core Shell - first vertical slice | Delivered |
| [new-chat-agent-menu](new-chat-agent-menu/spec.md) | New chat agent profile menu | Delivered |
| [notifications](notifications/spec.md) | Notifications: toasts, session notification center and plugin API 4 | Delivered (NEKODE-248) |
| [openwhispr-dictation](openwhispr-dictation/spec.md) | OpenWhispr dictation integration | Delivered for desktop V1; the public Cloud API stays deferred (backlog item NEKODE-37) |
| [plugin-system](plugin-system/spec.md) | Plugin system with a bundled Docker plugin | Delivered (NEKODE-195; Windows/WSL behavior covered by unit tests only) |
| [project-actions-file](project-actions-file/spec.md) | Project actions file | Delivered (NEKODE-227) |
| [project-environments](project-environments/spec.md) | Project environments: opening WSL projects | Delivered (WSL opening and the add-project UI extension) |
| [project-files-view](project-files-view/spec.md) | Project Files: File Tree and Read-Only Preview | Delivered |
| [project-home](project-home/spec.md) | Project home: Tasks tab, local file, and agent skill | Delivered (work item skill file only; the separate work record tab and skill are owned by [work-items-work-record-separation](work-items-work-record-separation/spec.md); no per-agent skill folders) |
| [project-shell-selection](project-shell-selection/spec.md) | Per-project terminal shell selection with system shell detection | Delivered |
| [public-documentation-contract](public-documentation-contract/spec.md) | Public documentation contract independent of the local harness | Delivered |
| [quick-notes](quick-notes/spec.md) | Quick notes | Delivered (multiple notes and in-app dictation) |
| [renderer-interaction-correctness](renderer-interaction-correctness/spec.md) | Renderer interaction correctness | Not delivered |
| [session-labels](session-labels/spec.md) | Session labels and app names | Delivered |
| [session-titles](session-titles/spec.md) | Session titles: terminal title and manual rename | Delivered (NEKODE-215) |
| [ssh-session-tile-format](ssh-session-tile-format/spec.md) | SSH session tile format: configurable second line | Delivered (NEKODE-221) |
| [ssh-session-cwd](ssh-session-cwd/spec.md) | Session working directory reporting for SSH, local and WSL chats (OSC 7 shell hook) | Draft |
| [ssh-terminal-image-paste](ssh-terminal-image-paste/spec.md) | SSH terminal image paste: upload a clipboard image and paste its remote path | Draft (NEKODE-251) |
| [ssh-projects](ssh-projects/spec.md) | SSH projects: opening a project on a remote host | Delivered (registration, terminals, agent launches, remote files, read-only Git and typed errors; transport ADR: [ssh-project-transport](../architecture/ssh-project-transport.md)) |
| [task-progress-adapters](task-progress-adapters/spec.md) | Step progress przez adaptery | Delivered (NEKODE-81; bundled adapters and vocabulary amended by NEKODE-192) |
| [terminal-file-links](terminal-file-links/spec.md) | Terminal file links | Not delivered (NEKODE-289) |
| [terminal-font-settings](terminal-font-settings/spec.md) | Terminal font settings | Delivered |
| [test-suite-simplification](test-suite-simplification/spec.md) | Test suite audit and simplification | Delivered |
| [themes](themes/spec.md) | Themes | Delivered |
| [usage-quota](usage-quota/spec.md) | Usage quota | Delivered (Stages 1-3 implemented, reviewed and fully verified; live provider reads not run) |
| [window-screenshot-terminal-clipboard](window-screenshot-terminal-clipboard/spec.md) | Window screenshot and terminal clipboard buttons | Draft (NEKODE-238) |
| [work-items-work-record-separation](work-items-work-record-separation/spec.md) | Work items and work record: separate settings and agent skills | Delivered (separate `Work items` and `Work record` tabs and two independent skill files; existing projects re-teach explicitly) |
| [work-record-progress](work-record-progress/spec.md) | Work record progress and bundled progress adapters | Delivered (NEKODE-192) |
| [workspace-layout](workspace-layout/spec.md) | Workspace layout modes | Delivered |

## Analyses

An analysis recommends a direction. It is not a behavioral contract and it is not a row in the table above. It does not outrank a specification until the recommendation is accepted and written into that specification.

| Path | Subject |
|---|---|
| [project-home/analysis.md](project-home/analysis.md) | How a project opens: the home tab, the chat welcome, and a local task file (NEKODE-127) |
