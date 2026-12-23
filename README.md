# Agent Wrangler

Agent Wrangler is the command center and control plane for every Claude Code and OpenAI Codex
session you run — one board to dispatch, monitor, and step straight into any session's live terminal.
It's also the channel agents use to coordinate with each other: spawning other agents and whole
multi-agent workflows, handing off work, and messaging one another directly — so a fleet of agents can
get on with it without you relaying every message by hand. It runs entirely on your own machine, under
your control. Codex is offered as an agent automatically when the `codex` binary is on your `PATH`, and
Google's Antigravity CLI when `agy` is (see [agy sessions](docs/board-and-sessions.md#agy-sessions));
otherwise it behaves exactly as a Claude-only board.

## Highlights

- **One board for every session** — dispatch, monitor, and jump into any Claude Code or Codex
  session's live terminal from a single screen, whether you launched it here or elsewhere.
- **A control plane for agents, not just for you** — sessions can spawn other agents and orchestrate
  whole multi-agent workflows, hand tasks off to each other, and send one another messages directly —
  real agent-to-agent coordination, not a one-way dashboard.
- **Remote Control for a Claude session** — ask an agent to launch a session with
  `spawn_session` and `remote_control: "Phone"`. Claude supports it; Codex does not.
  See [Remote Control usage and lifecycle](docs/agent-tools.md#remote-control-on-spawn_session).
- **Visualize your whole fleet, your way** — every agent and its sub-agents rendered on the board,
  grouped under the tasks you assign them to, nested under parent sessions, or collapsed into workflow
  boxes — organize it however makes sense to you.
- **Cost and status at a glance** — per-session and sub-agent spend, live status colours, and a
  needs-you flag the moment a session is blocked on you.
- **A checklist you and the agent share** — each session gets a short checklist beside its terminal.
  You add, edit, tick, reorder and delete items from the board; the session writes to the same list
  through its own tools, so a glance tells you what it is working through without reading the pane.
  It is the first builtin extension, so you can switch it off in Settings → Extensions.
  It starts collapsed to a small progress chip in the session's header — `2/5` — costing the
  terminal no height until you open it, and each session remembers whether you left it open. It is
  deliberately separate from the agent's own private planning tool — that stays internal scratch
  work and is never mirrored here. Turn the whole thing off in Settings if you'd rather not have it.
- **TODOs that carry a handoff** (the optional, on-by-default `todos` extension; switch it off in Settings → Extensions) — add a one-line TODO as before, then use its details button to
  add a description. Agents can create and edit the same description through MCP. Starting the TODO
  passes both its title and description to the new session. To archive the current session as a TODO,
  use `/agent-skills:archive-to-todo` in Claude Code or invoke the `archive-to-todo` skill in Codex.
  For an ordinary TODO without archiving, ask the agent to use `add_todo`.
- **Hands-off workflows** — hand a session a Jira key, GitHub issue, or free-text task and let it
  run an issue → PR autopilot with no gates, in its own git worktree.
- **Scheduling** — one-off or recurring sessions and nudges — agents can even schedule their own
  wake-ups — evaluated in your timezone, safe across restarts.
- **Idle suspend** — reclaims RAM from idle sessions automatically; resume any dormant card with
  one click, conversation intact.
- **Optional working-context budget** — set an auto-compaction threshold per session in Advanced
  preset buttons (Claude: 100k/250k/500k/1m; Codex: 50k/100k/250k). The MCP API accepts 50k–1M for Codex and 100k–1M for Claude; Codex's default scope caps the effective value at 90% of its model context window. It is unset by default,
  retained across resumes, and inherited by forks.
- **Chat and Terminal views** — chat reads dormant and exited sessions via transcript, while
  terminal attaches only to live panes. Chat shows a recent window of roughly the last 200
  events — enough that a typical session is visible whole — but history older than that window
  is not reachable from the UI. Images a tool returns (a Read of a PNG, a browser screenshot) show
  inline as thumbnails that open full size, and agents can put a screenshot, chart or diagram there
  on purpose with `show_image`. It surfaces Claude Code's end-of-turn recap, and offers the
  recap's proposed next step as a one-click prompt (loaded into the composer, never sent for
  you). Permission prompts only exist in the pane, so chat offers a one-click hop to the
  terminal to answer one and brings you back by itself once it is answered — switching view by
  hand while you are there cancels the return. Esc (or Stop) interrupts a running turn and hands
  the prompt back for editing, as it does in the pane; a draft you have already started is never
  overwritten. The session's current model shows beside the composer, read from the
  pane so it is right the moment it changes, and on an idle Claude session you can click it to
  switch mid-conversation. That runs `/model`, which also saves the choice as your default for
  new Claude sessions — the menu says so. Its font size is its own setting, separate from the terminal's.
  Claude Code's suggested next prompt is offered above the composer too — that one is read off
  the pane, since it exists nowhere else, so it shows only for live Claude sessions and stays
  hidden whenever it can't be told apart from something you were typing.
  Because the transcript records whole messages rather than a token stream, chat cannot show a
  reply arriving word by word the way the terminal does; while a turn is running it shows a
  live row naming the tool in flight and how long the session has been busy.
- **Themeable** — built-in dark/light plus drop-in custom styles.
- **Updates from the board** — for a Git checkout, Settings › Updates checks `origin/main`, lists
  the new commits, fast-forwards the checkout and restarts it in one click. Sessions keep running
  through the restart, and open tabs reload onto the new code. It checks hourly and can install on
  its own (Off / Notify / Auto). Notify and Auto also check installed extensions and say how many
  are out of date and how many changes they're missing; an extension is updated automatically only
  if you turned on its own Auto-update in Settings › Extensions, and Agent Wrangler restarts to load it
  once idle. If an update can't start, the next restart rolls back to the commit
  it came from. Installing needs the background service below (which also installs changed
  dependencies), a clean checkout on `main` and no local commits. An install that isn't its own Git
  checkout, such as one managed by a package manager, shows updates as unavailable and never runs
  Git, but asks for a restart if a package upgrade lands while Agent Wrangler is still running. See
  [Install signals](docs/install-signals.md). An opt-in setting restarts idle sessions after an
  update so they pick up new tools and skills.

![Agent Wrangler board with several tasks, nested and workflow-grouped sessions, and live cost figures](docs/images/board-overview.png)

## Explore the features

The board is only half of Agent Wrangler. Sessions also receive tools and skills for coordinating
work, reviewing changes, managing tasks, and automating pull requests.

| Guide | What it covers |
| --- | --- |
| [Board and sessions](docs/board-and-sessions.md) | Dispatch, tasks, TODOs, task memory, worktrees, devcontainers, nesting, snoozing, archiving, search, settings, and shortcuts |
| [Agent capabilities](docs/agent-capabilities.md) | The skills you can ask an agent to use, including adversarial PR review, advisor consultations, session spawning, mail, links, and activity summaries |
| [Reviews and pull requests](docs/reviews-and-prs.md) | Peer-review sessions, adversarial PR reviews, the diff reviewer, PR status, the model footer, auto-fix, and auto-merge |
| [Agent tools](docs/agent-tools.md) | Reference for the MCP tools available to Agent Wrangler sessions |
| [Extensions](docs/extensions.md) | The core extensions, installing more, and building one with server, browser, tool, setting, and skill contributions |
| [Install signals](docs/install-signals.md) | For packagers: the environment variables that decide restart and update behaviour, app identity, and why sessions never inherit them |

If you are unsure what to ask for, start with [Agent capabilities](docs/agent-capabilities.md): it
includes example prompts for every built-in Agent Wrangler skill.

## Requirements

- macOS or Linux, Node.js >= 26
- `tmux` (sessions launched through the app run inside named tmux sessions) — `brew install tmux`
  on macOS, `apt-get install tmux` (or your distro's equivalent) on Linux
- `gh` (optional — PR auto-attach, check-watching, and auto-merge shell out to it; run
  `gh auth login` once so it's authenticated, and `gh auth setup-git` too if you install
  extensions from private GitHub repositories)

**Windows** isn't supported natively, but works via WSL2 — WSL2 runs a real Linux kernel, so the
Linux path above applies unmodified once you're inside it. Keep your checkout on the WSL2 side of
the filesystem (e.g. `~/...` under Linux), **not** under `/mnt/c/...`: the 9p filesystem bridge to
the Windows side is slow, and inotify doesn't fire for file writes made from the Windows side —
which silently breaks Agent Wrangler's live-status and memory file watchers.

## Run

```bash
npm install
npm start          # serves http://localhost:7878
```

`npm start` auto-installs after a pull that changes dependencies, so you never
need to remember `npm install`. That's the fastest way to try it out, but for everyday use we'd
recommend running it as a background service instead (below) so it survives restarts and reboots.

**Standalone Chrome window on macOS.** Install the local board as a web app in Chrome
and leave the board server running. If Chrome restarts for an update while the app is
open and misses the window during session restore, Agent Wrangler tries to reopen the
installed app in the background after about 15 seconds. This requires Chrome to have
restarted on a different build by then. Closing the window normally leaves it closed.
Set `AW_RESTORE_CHROME_APP=0` to disable this fallback. The startup setting
`AW_NO_OPEN` is independent.

`npm start` runs `bin/agent-wrangler`, which you can also run directly (or put on your PATH with
`npm link`). It takes flags for the common settings; `agent-wrangler --help` lists them:

```bash
bin/agent-wrangler --port 7999 --data-dir ~/aw-scratch --open
```

- `--port <n>` — same as `AW_PORT`
- `--data-dir <path>` — same as `AW_DATA_DIR`
- `--open` — same as `AW_OPEN_BROWSER=1`
- `--host <addr>` — same as `AW_BIND_HOST` (see the exposure warning below)
- `--deck-only` — same as `AW_DECK_ONLY=1`: serve only the deck API, with no board (see
  [Running a second deck](#running-a-second-deck)); `--port` is then the deck's port
- `--allowed-origins <list>` — same as `AW_ALLOWED_ORIGINS`
- `--runtimes <ids>` — same as `AW_RUNTIMES`: the runtimes this deck offers (see
  [Choosing a deck's runtimes](#choosing-a-decks-runtimes))
- `--extension-installs-off` — same as `AW_EXTENSION_INSTALLS_OFF=1`: the deck refuses extension
  installs, updates and uninstalls (see [Fixing a deck's extensions](#fixing-a-decks-extensions))
- `-v`/`--version`, `-h`/`--help`

A flag overrides its environment variable. Running the launcher directly never auto-installs
dependencies; only `npm start` and the service start script do.

The launcher preserves your locale settings. If `LC_ALL`, `LC_CTYPE`, and `LANG` are all
empty or unset, it selects an installed UTF-8 locale for `LC_CTYPE` only, preferring
`C.UTF-8`, then `en_US.UTF-8`. If your effective setting is unavailable or non-UTF-8,
or no usable UTF-8 locale is installed, it warns and continues without changing it.
Use `locale -a` to find an installed UTF-8 locale and configure `LC_CTYPE` for Unicode
in tmux; a non-empty `LC_ALL` takes precedence and must be updated or unset first.

Environment variables:

- `AW_PORT` (or legacy `PORT`) — port the board listens on, the address you open (default `7878`).
  `0` lets the OS pick it, and the deck's and session API's ports too unless set; the server logs the ports it bound
- `AW_CLOUD_DECK_GATEWAY` — authenticated gateway origin, for example `https://decks.example.com`. Enables **Connect cloud deck** in **Settings › Decks**.
- `AW_DECK_PORT` — loopback port the deck, which runs sessions, listens on (default `AW_PORT` + 1).
  `0` lets the OS pick it, and the session API's port too unless set
- `AW_SESSION_API_PORT` — port launched sessions reach `/mcp` and the PR hooks on, each with its own
  session token (default the deck's port + 1, so `AW_PORT` + 2 with a board; see [docs/session-api.md](docs/session-api.md)).
  The board talks to it cross-origin; if the default is taken the deck takes a free port instead
- `AW_ALLOWED_ORIGINS` — comma-separated extra board origins the deck accepts, beside the board's
  own loopback origins. `allowedOrigins` in the data dir's `config.json` (a list) adds more
- `AW_DECK_ONLY=1` — start the deck alone, with no board server (see below)
- `AW_RUNTIMES` — comma-separated runtime ids this deck offers, read once at start (default every runtime it has; see below)
- `AW_EXTENSION_INSTALLS_OFF=1` — refuse extension installs, updates and uninstalls on this deck, read once at start (see below)
- `AW_DATA_DIR` — state directory (default `~/.agent-wrangler`); set it with a distinct `AW_PORT` to run an isolated instance
- `AW_OPEN_BROWSER=1` — auto-open the board in a browser on startup (default: off; the legacy `AW_NO_OPEN=1` still suppresses)
- `AW_DEFAULT_MODEL` — model pre-selected in the dispatch dialog, by value (e.g. `fable`, `opus`, `opusplan`, `sonnet`, `sonnet[1m]`, `haiku`); unset or unrecognised leaves the built-in default (`opus`)
- `AW_JIRA_BASE_URL` — default for the Jira extension's **Jira base URL** setting (e.g. `https://yourcompany.atlassian.net/browse/`), used while that setting is empty; at boot it is copied into the setting when none is set, after which the variable can be dropped. Unset by default, so a bare key renders as plain text until a base URL is set in Settings → Extensions → Jira
- `AW_TELEMETRY_URL` — where telemetry events are sent instead of the built-in collector (e.g. a dev collector or `http://127.0.0.1:<port>/v1/events` for a local stub); telemetry is always on, and this override is for development, not an opt-out. See [Telemetry](docs/extensions.md#the-collector)
- `AW_DEVCONTAINER_HOST_ADDR` — host address a devcontainer session uses to reach Agent Wrangler's
  own server; defaults to `host.docker.internal`, which Docker Desktop (macOS/Windows) resolves
  automatically but native Docker Engine on Linux does not. On Linux, either run the Docker daemon
  with `--add-host=host.docker.internal:host-gateway` so the default still resolves, or set this
  to a host address the container can reach (e.g. the `docker0` bridge IP). Either way, this alone
  isn't enough on Linux: the server also binds loopback-only by default, so pair it with
  `AW_BIND_HOST=0.0.0.0` (below) or the container still can't reach the session API even once
  it's dialing the right address
- `AW_DEVCONTAINER_REAP` — set to `0` to stop Agent Wrangler noting which devcontainer runs for which
  worktree and removing that devcontainer (containers, network, volumes and its own image) from Docker
  once the worktree folder is gone (default: on). See [Board and sessions](docs/board-and-sessions.md)
- `AW_BIND_HOST` — interface the board server and the session API listen on (default `127.0.0.1`,
  loopback-only; the deck itself always stays on loopback); set to `0.0.0.0` when a devcontainer
  session needs to reach the session API from inside its container. Every session API request needs
  a session token, but the board's own control channel is localhost-advisory, so treat this as a
  deliberate opt-in, not a default
- `AW_UPDATE_CHECK_MINUTES` — how often the board checks `origin/main` for updates when Settings ›
  Updates is on Notify or Auto (default `60`)
- `AW_ROLLBACK_AFTER_STARTS` — how many starts an update gets to come up healthy before
  `scripts/wrangler-start.sh` rolls it back (default `3`, i.e. two failed attempts)

Start scripts and package wrappers set a few more variables (`AW_SUPERVISED`, `AW_GIT_UPDATES`,
`AW_INSTALL_MANAGER`, `AW_NODE`, `AW_INSTALL_ROOT`) to describe how the install runs. They're
documented in [Install signals](docs/install-signals.md), and sessions never inherit them.

### Running a second deck

The deck is the half that runs sessions; the board is the page you open. `--deck-only` starts a
deck with no board server: it serves the [deck API](docs/extensions.md#ports-and-origins)
(`GET /deck`, `/ws?api=1`, `/pty`, and `/mcp` for its own sessions) on one loopback port and
answers 404 to board pages. To run one beside your usual instance, give it its own data dir and
port, and name the boards allowed to use it:

```bash
bin/agent-wrangler --deck-only --data-dir ~/aw-deck-2 --port 7890 \
  --allowed-origins http://localhost:7878,http://127.0.0.1:7878
```

Its own data dir is what keeps it apart: its own tmux socket, sessions, tasks and `deckId`. One
instance runs per data dir, so reusing your usual one is refused. A deck-only instance trusts no
board by default: a browser page is let in only from an origin in `--allowed-origins`,
`AW_ALLOWED_ORIGINS`, or `allowedOrigins` in its `config.json`, e.g.
`{"allowedOrigins": ["http://localhost:7878"]}`. Non-browser clients, which send no `Origin`, are
always let in, as on any deck. `curl http://127.0.0.1:7890/deck` shows its descriptor.

To show its sessions on your board, add it under **Settings › Decks** (see
[Add a deck to the board](docs/board-and-sessions.md#add-a-deck-to-the-board)).

### Choosing a deck's runtimes

`--runtimes <ids>` (or `AW_RUNTIMES`) starts a deck offering only the runtimes you name, by id and
comma-separated, for example `--runtimes local,devcontainer`. It is read once at start; nothing
changes it while the deck runs. Without it the deck offers every runtime it has. A runtime that runs
sessions at a location (one an extension adds) is offered only on a deck whose runtimes all do, so a
deck that runs location sessions starts nothing on its own machine: no local sessions and no plain
terminals. To run one, start a deck with only that runtime:

```bash
bin/agent-wrangler --deck-only --data-dir ~/aw-remote --port 7892 --runtimes cloud-box \
  --allowed-origins http://localhost:7878,http://127.0.0.1:7878
```

`GET /deck` reports the pick as `offeredRuntimes` (null for every runtime), and **Settings › Decks**
shows each deck's runtimes, with the reason any it offers can't launch.

### Fixing a deck's extensions

`--extension-installs-off` (or `AW_EXTENSION_INSTALLS_OFF=1`) starts a deck whose extensions are fixed
when it starts, for a deck built with the extensions it should run. It refuses to install, update or
uninstall an extension, from any board or deck API client, and says installs are off on this deck;
auto-update applies nothing. Turning an installed extension on or off and changing its settings still
work. `GET /deck` reports it as `extensionInstalls: false`, and the board's Extensions tab then
disables install, update, uninstall and auto-update for that deck. It is read once at start.

### Run as a background service

To keep it always-on, run it under launchd (macOS) or a systemd user unit (Linux).

**Recommended:** in Claude Code, just ask for the `setup-wrangler-service` skill (e.g. "set up
Agent Wrangler as a service"). It fills in the plist/unit template, loads it via launchctl/systemctl, and
verifies the server is actually serving before reporting success — no manual steps, on either platform.

To do it by hand instead on macOS, copy
`scripts/net.portswigger.agent-wrangler.plist.example` to
`~/Library/LaunchAgents/net.portswigger.agent-wrangler.plist`, fill in the path and username
placeholders, then load it:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/net.portswigger.agent-wrangler.plist
```

Restart it with:

```bash
launchctl kickstart -k gui/$(id -u)/net.portswigger.agent-wrangler
```

launchd reads the plist only when it loads the job, so a restart doesn't pick up edits to the plist
itself. Reload the job instead, or log out and back in:

```bash
launchctl bootout gui/$(id -u)/net.portswigger.agent-wrangler
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/net.portswigger.agent-wrangler.plist
```

If `bootstrap` fails with `5: Input/output error` straight after the `bootout`, the old job hadn't
finished stopping; run it again.

The template sets `ProcessType` to `Interactive`, so launchd doesn't throttle the service and its
sessions as a background daemon. See [Snags](#snags) if your plist predates that.

On Linux, copy `scripts/agent-wrangler.service.example` to
`~/.config/systemd/user/agent-wrangler.service`, fill in the path placeholder, then load it:

```bash
systemctl --user daemon-reload
systemctl --user enable --now agent-wrangler.service
```

Both paths invoke `scripts/wrangler-start.sh`, which resolves Node via nvm, rolls back an update
from the board that failed to start, and auto-installs after a dependency change, then runs
`bin/agent-wrangler`. Because it does those steps, it's the start path that lets the board apply
updates. The launcher checks the effective character
locale and, when none is configured, selects an installed UTF-8 `LC_CTYPE` for tmux Unicode
(see the locale guidance above).

## Snags

**Sessions can't `ls`/`cp` files in Downloads, Documents, Desktop, etc. (macOS only).** This is
macOS's file-access sandboxing (TCC) — it doesn't apply on Linux. It targets the `tmux` binary, not
your terminal app — because Agent Wrangler's tmux
server daemonizes and reparents under `launchd`, so there's no Terminal.app/iTerm2 in its process
ancestry to grant instead. **Full Disk Access is the only fix that actually works here** — the narrower
"Files and Folders" permission can't be manually populated; it only lists apps macOS has already shown
a real consent prompt to (that's how Terminal.app gets Desktop/Downloads access the first time you `cd`
there), and a headless daemon with no window/Dock presence can't display that prompt, so it never gets
an entry there. Fix: System Settings → Privacy & Security → **Full Disk Access** → **+** → Cmd+Shift+G in
the file picker → paste the resolved path (`readlink -f "$(which tmux)"`, since Homebrew's `tmux` is a
version-pinned symlink into `Cellar/` that moves on every `brew upgrade tmux`, so re-add the grant after
an upgrade) → enable it.

Know what this actually grants: Full Disk Access also covers Mail, Messages, Safari data, Time Machine
backups, and other apps' containers — well beyond Downloads — and it applies to *every* session
Agent Wrangler ever runs (one shared tmux server, not per-session), present and future, since anything running
in any pane inherits it. It doesn't grant new capability over what your own logged-in account can
already do via Finder — TCC is a consent gate on top of normal Unix permissions, not a privilege
boundary — but it does remove that consent step for any command run inside an Agent Wrangler session, including
autonomous/unattended agent runs. Grant it deliberately, not as a reflex.

The grant only applies to *new* processes, so the tmux server needs restarting.
**This stops every live session on that socket.** Save your work first. Cards survive
and you can resume them individually.

Find `tmuxSocket` in `~/.agent-wrangler/config.json`. Agent Wrangler keeps the socket in
the data directory so temporary file cleanup can't disconnect running sessions. For a
socket named `aw-12345678`, run `tmux -S ~/.agent-wrangler/tmux/aw-12345678 kill-server`.
Substitute your own data directory and socket name. If the socket file is absent, older
installs and custom named sockets use `tmux -L aw-12345678 kill-server`.

**A browser an agent opens (Playwright, say) sits behind other windows, has no Dock icon and won't
take typing (macOS only).** Your keystrokes land in whichever app was in front instead. This happens
after you log out and back in without restarting the Mac. Logging out stops the Agent Wrangler service but
not its tmux server, so the restarted Agent Wrangler server reconnects to a tmux server that still belongs to the
old login session. Every agent, and every app an agent starts, inherits that session, and macOS won't
let its windows come to the front. Restarting Agent Wrangler doesn't help. When Agent Wrangler starts it
checks for this and shows a banner on the board. Click **Restart tmux** on the banner to stop the old
tmux server, then resume your sessions. The next session you start or resume gets a new tmux server
in your current login session. As above, this stops every live session on that socket, but their
cards survive.

**Sessions take seconds to open and lag while the machine is busy (macOS only).** Heavy work
elsewhere, such as containers running test suites, makes the board's sessions slow to open and slow
to respond, while `claude` started from a terminal keeps up. launchd runs a service whose plist sets
no `ProcessType` as a background daemon, with a lower CPU priority and throttled disk access, and
Agent Wrangler, its tmux server and every session inherit that. Check what launchd loaded:

```bash
launchctl print gui/$(id -u)/net.portswigger.agent-wrangler | grep 'spawn type'
```

`daemon (3)` is throttled; `interactive (4)` is not. The plist template sets `ProcessType` to
`Interactive`. For a plist made from an older template, `scripts/wrangler-start.sh` adds it at
startup and says so in `wrangler.log`. It leaves a plist alone if it already sets a `ProcessType`
(set `Standard` to keep the old behaviour), belongs to a package manager's install, or can't be
written; for that last one it logs a warning in `wrangler.err` instead.

launchd applies the change from your next login, and sessions keep their old priority until their
tmux server restarts. Restarting the Mac does both. After logging out and back in instead, click
**Restart tmux** on the banner described above. To apply it without logging out, reload the job (see
[Run as a background service](#run-as-a-background-service)), then stop the tmux server
using the socket instructions above.
Each of these stops every live session, but their cards survive, so resume them.

## How it works

- **State** is read through an adapter for each supported agent. Claude state and transcripts come
  from `~/.claude`; Codex rollouts come from `~/.codex/sessions`; agy conversations come from
  `~/.gemini/antigravity-cli/conversations`; conversations from the retired Gemini CLI provider
  still come from the board's own Gemini home and `~/.gemini/tmp`, read-only. Agent Wrangler
  enriches them with live status, cost, model, context-window, and sub-agent information.
- **Dispatch** ("+ New session") starts the selected `claude`, `codex` or `agy` command inside a detached
  tmux session. The app records the board-session, agent-conversation, and tmux mapping in
  `~/.agent-wrangler/mappings.json`.
- **Jump in** attaches that tmux session in-browser via xterm.js over a WebSocket (`node-pty`
  running `tmux attach`).
- **Sessions not launched through the app** appear as read-only "external" entries — visible with
  status and cost, but without an attachable terminal until relaunched through the dashboard.

## Extensions

Optional features are packaged as extensions — one manifest each, switched on and off from
**Settings → Extensions**, and installable from a git URL or by browsing GitHub repositories tagged
`agent-wrangler-extension`. An extension can add MCP tools,
control handlers, board state, settings, session hooks, skills and a browser-side half. See
[docs/extensions.md](docs/extensions.md) for installation, a minimal authoring example, and the
complete implementation constraints. Client extensions can build model pickers with
core’s frozen benchmark data and pure quality/cost/time maths through
`api.modelFront` (host API 1.56.0), using their own UI and presets.

An extension runs inside Agent Wrangler with full access to the machine: its capability list is
disclosure, not a sandbox. Install one only if you trust whoever wrote it.

## Workflows (issue → PR autopilot)

Tick **Workflow (issue → PR autopilot)** in the dispatch dialog to launch a hands-off
run: give it an issue — a Jira key (`ENT-1234`), a GitHub issue (URL or `#N`), or a
free-text task — and one Claude session takes it all the way to an open pull request
with no human gates. It always runs in a fresh git worktree, so you can fire a whole
fleet in parallel.

The procedure lives in an in-repo skill, **`issue-to-pr`** (`skills/issue-to-pr/`;
Agent Wrangler just adds the launch toggle, a phase chip, and the `workflow_phase` tracking
tool). The card shows the live phase — `plan → build → verify → PR → done` (labels are
capped at 6 chars to fit the chip) — and reuses the normal terminal states: the auto-attached PR + green CI dot
means *ready to review*; a genuine block flips the card to **needs-you** (red) with a
`failed` chip, where it stops and asks you a question.

![A workflow card that's completed its run, showing the Workflow header and a "done" phase chip](docs/images/workflow-phase.png)

**No setup needed:** Agent Wrangler loads the skill via `--plugin-dir` on every Workflow
launch, resolving it from its own install — so it works from any worktree and against
any target repo without a `~/.claude/skills` symlink.

## Scheduled sessions

The **clock button** on the nav rail opens the **Schedules** panel, where you can have
the board run an action automatically — once at a chosen time, or on a recurring
cadence. A schedule is **a saved action + a "when"**, and the action is one of two:

![The Schedules panel listing a recurring nightly sweep, a weekly dependency check, and a one-off resume](docs/images/schedules-panel.png)

- **New session** — dispatch a brand-new session. Carries the same payload as the
  New-session dialog (folder, prompt/issue, model, task, worktree, and the **Workflow**
  autopilot toggle), so each fire is a normal local board session you can attach to, see
  needs-you/ready on, and assign to a task — not a throwaway cloud run.
- **Existing session** — act on a session already on the board, with an optional
  message. The board decides what that means when it fires: if the session is **dormant**
  it's **resumed** (delivering the message as its first prompt — e.g. "every weekday
  09:00, resume my review session and tell it to check overnight CI"); if it's **live**
  the message is **injected into its terminal** (a recurring nudge). With no message, a
  dormant session is just woken and a live one is left alone. **Focus session when
  task runs**, below the target-session selector, opens the target’s terminal in the
  board after a successful run. It is off by default and also applies to **Run now**.

- **New / Edit** reuses the dispatch dialog with an added **When** section and an
  **action selector**: pick **One-off** (a single date & time), **Daily** (a time), or
  **Weekly on…** (a time + a set of weekdays). Recurring cadences compile to a cron
  expression evaluated in your timezone; a one-off stores an absolute instant.
- Each row shows its cadence, what it does, and its next fire; toggle it on/off, **Run
  now**, edit, or delete in place. The panel updates live.
- **Catch-up is safe across restarts:** a recurring slot missed while the server was
  down fires **once** on the next check (never a backlog), and a one-off more than 12 h
  overdue is marked *missed* rather than fired.
- A recurring schedule that wants a worktree always uses a fresh auto-named one (so
  repeated fires never collide on the same branch).

Agents can create schedules too, via the **`schedule_session` MCP tool** — including
scheduling their own wake-up ("resume me at 3pm to check the deploy"): an existing-session
action's target defaults to the calling session. One-off schedules delete themselves
once they fire (or are missed); **`cancel_schedule`** removes a pending one-off or a cron.
Use **`update_schedule`** with the existing id to edit its name, timing or action without
recreating it. Omitted fields stay unchanged. Timing edits recompute the next run; name and
action edits preserve it. For example, ask “Move my scheduled check to 3pm and keep its prompt.”
See the [schedule tools](docs/agent-tools.md) for the MCP fields.

Scheduling adds a dependency (`cron-parser`); a running background service needs a
**restart** to pick it up (the startup dependency sync handles the install).

## Idle suspend & resume

A live `claude` session holds ~0.5–0.8 GB of RAM even when idle. To reclaim it, the
board **suspends** idle sessions: it tears down their tmux but keeps them on the
board as dormant, one-click-resumable cards (clicking a dormant card resumes it in
place and re-attaches — the conversation is restored from the transcript).

- **Automatic:** a session idle for **8 hours** is suspended. Tune or disable this in
  `~/.agent-wrangler/config.json` with `"suspendIdleHours": <n>` (`0` disables the
  timer entirely). The value is re-read live — no restart needed.
- **Manual:** right-click a session → **Suspend**, or **snooze** it for ≥ 1 hour
  (a snooze that long also frees its RAM; a shorter snooze just hides it).
- **Stalled background shells:** local Claude Code sessions with only background
  shells outstanding can also suspend, even during a turn. The transcript and
  shell output must both be quiet for the configured threshold. Suspension stops
  those processes. Resume restores the conversation from its transcript.
- **Protected:** sessions awaiting you, attached terminals, and foreground
  commands. Background jobs are also protected when Wrangler cannot verify their
  output activity.

After a reboot every session is dormant; nothing is bulk-resumed — bring back the
ones you want with a single click.

## Status colours

- red — needs you (e.g. a permission prompt)
- green — working
- grey — idle / unknown

## Cost tracking

Every card shows its running cost as a live dollar figure — including everything its sub-agents have
spent — so a fleet with a lot going on is never a mystery about what it's costing you. Costs are
computed from the actual transcript, not a rough estimate; the one exception is Codex, whose token
counts are priced at API-equivalent rates (each request at the model that ran it) rather than read from
a bill, so its cost is shown with a `~` prefix. Cost
history for a session also outlives Claude Code's own transcript retention, so nothing is lost to
cleanup.

The **Usage & spend** button on the nav rail opens a longer view than the board's per-card figures —
daily/weekly/monthly spend, sliced by task, model, or token type.

![The Usage & spend panel showing a daily spend chart stacked by task over several weeks](docs/images/usage-chart.png)

For a view outside the app too — spend by month, by task, or by model — see `scripts/cost-report.mjs`,
which recomputes directly from on-disk transcripts.

## Telemetry

Agent Wrangler sends usage telemetry to a built-in collector, always on with no opt-out. It measures
how work with agents is changing: sessions, how long they work or wait on you, how many run at once,
who sends each prompt and what type of prompt it is. Nothing you typed leaves the machine: a prompt's
type is decided locally (simple rules first, then one tool-less run on the Background model for the
rest, at most 200 prompts a day, billed to the card), and only the label is sent. There is no name,
login, email, team, path, branch, title or prompt text in any event. A repo is sent by name only when
its owner starts with `portswigger`; any other repo is `other`.

| Event | Sent when | Fields |
| --- | --- | --- |
| `core.session.started` | a card is dispatched, spawned or forked | `session`, `source`, `spawner`, `parent`, `agent`, `model`, `effort`, `runtime`, `worktree`, `repo`, `workflow` |
| `core.session.interval` | a working or needs-you stretch ends | `session`, `state`, `waitingReason`, `ms` |
| `core.prompt` | a prompt reaches an agent | `session`, `source`, `human`, `kind`, `classifier`, `length`, `images`, `pasted`, `afterAsk`, `gapMs` |
| `core.interrupt` | you stop an agent mid-turn | `session`, `duringTool`, `workedMs` |
| `core.session.ended` | a card is archived or removed | `session`, `end`, `lifeMs`, `workingMs`, `humanPrompts`, `machinePrompts`, `workKind`, `prMerged`, `usd` |
| `core.daily` | once a day, for the day before | `sessionsActive`, `peakWorking`, `jobsEnabled`, `os` |
| `core.deprecated` | an extension uses a deprecated surface, once per surface per extension per day | `surface`, `extension` (a builtin's id, else `installed` or `unknown`), `extensionRef` |

Every event also carries `eventId`, `ts`, `type`, `v`, a random `install` id and the version numbers.
[Core events](docs/extensions.md#core-events) defines every field and its values;
[Telemetry](docs/extensions.md#telemetry) covers the queue, the collector and how extensions emit
their own.

## Layout

Two views, toggled from the nav rail: **Tasks** (the default board — sessions grouped under the tasks
you assign them to, plus an Ad-hoc lane) and **Search** — the single find-anything surface. Search
browses recent and off-board conversations, runs full-text and metadata queries across every
transcript, and lists archived sessions with resume/fork/delete/restore, so an on-disk session can be
brought (back) onto the board from the same place you found it.

## Themes

The **settings button** (the gear icon on the nav rail) opens **Settings**, whose **Appearance**
section switches between built-in **dark** and **light** and the themes extensions contribute, each shown with its icon and a swatch of its own colours. The core
**Themes** extension, on by default, adds Cyberpunk, Dolphin, Pink, Pixel Cats and Wrangler, and
**Settings › Extensions › Themes** switches each one off or on. A browser whose chosen theme is
switched off, or whose extension is off or not installed, shows Dark until the theme is back, without
forgetting its choice. Jurassic Park is a community extension:
[psjamesh/agent-wrangler-jurassic-park-theme](https://github.com/psjamesh/agent-wrangler-jurassic-park-theme).

A theme is a folder with a `theme.json` manifest — a name, an icon, a `dark`/`light` base, and
CSS-variable overrides — plus optional assets like a wallpaper for translucent themes. It inherits
everything it does not override from its base, so a light theme starts from the built-in Light. See
`server/extensions/builtin/themes/themes/` for worked examples, and [Themes](docs/extensions.md#themes)
for shipping one in an extension. The server compiles each manifest to CSS-var overrides and serves
it through a manifest-gated asset route (raw files are never exposed). All UI colours — including the xterm terminal —
flow through these variables, so both built-in and custom styles re-theme the whole app live.

![The Appearance section's theme picker, showing the built-in and extension themes](docs/images/theme-picker.png)

## Testing

Run `AW_BROWSER_TESTS=0 npm test` for the suite without launching Chrome. Browser tests
skip by default locally. To opt in, run `AW_BROWSER_TESTS=1 npm test` with Chrome or
Chromium installed (or set `CHROME_BIN` to its executable). CI runs browser tests
automatically. `CI=true` (case-insensitive) or `CI=1` also enables them;
`AW_BROWSER_TESTS=0` overrides CI too. See [Contributing](CONTRIBUTING.md).

For isolated CPU measurements and persistence tradeoffs, see the
[mapping-save investigation](docs/mapping-save-investigation.md).

## License

Apache License 2.0 — see [LICENSE](LICENSE).
