# Board and sessions

This is the operational reference for controls that are easy to miss. See the README for installation
and product concepts.

## API errors

A live Claude session whose latest transcript message is a terminal API error shows **ERROR**
on its board card and chat header. The chat notice carries the error text. Connection failures
allow another message to retry; blocking errors such as an expired login keep the composer disabled
and offer **Terminal →** to resolve the cause. Ordinary permission prompts show **REPLY**.
Claude Code's timed auto-mode safety check ("Claude Code will automatically block this request
in …") shows **CHECK**: it still needs you, but Claude Code denies the request by itself when the
countdown runs out.
A new user turn or a successful assistant response clears the transcript error signal.

This detection uses Claude's structured `isApiErrorMessage` flag, including errors followed by
system bookkeeping. Codex's current rollout reader has no equivalent terminal API-error signal;
API-error wording in an ordinary reply does not trigger this label. Codex continues to use its
pane and turn markers for status.

## Dispatch a session

Choose **New session**, then select a task, folder, agent, and model. Leave the folder blank for a
scratch session; a new path is created at launch. The folder starts filled in from the task's
existing sessions, or from **Settings → Sessions → Default folder for new sessions** when the task
has none.

The dialog places task controls on the left and the model picker on the right, stacking them on
narrow screens. **Intent / first prompt** starts at twelve rows and can be resized vertically. **Copy prompt** beside it copies what you have typed. If the server refuses a launch after the dialog has closed, the error toast offers **Copy prompt** so the prompt is never lost.
**Schedule a session** uses the same layout, with timing and action controls on the task side.
Choose **Existing session** to show the target session and optional message instead of launch controls.
To copy something off the board mid-draft, click **Minimise** (the − at the dialog's top right). The
dialog collapses to a small card in the bottom left showing its title, the chosen task and the start
of the prompt, and the board stays usable. Click the card, or **New session** again for the same task
or no task, to reopen the draft exactly as you left it; the card's × discards it. Opening the dialog
for a different task, or from a review or extension, starts a fresh draft instead.
When a schedule starts, its notification shows the schedule name. For an unnamed schedule, it shows
the target session's title, falling back to its short session id if no title is available.
Schedules wait a minute after the computer wakes or the server starts, so a launch doesn't race the
network coming back. If a scheduled new session still exits during startup, the same card is
relaunched up to twice, 15 and then 45 seconds later. If every attempt fails, the schedule reports an
error with the agent's last output. **Run now** never waits, but its launch is retried the same way.

The selected model, effort and Quality, Cost and Time bars stay above three collapsible sections.
**Recommended models** opens by default on first use: drag its slider or use the arrow keys to
choose a recommended setting, cheapest to best. **Cost & quality graph** plots measured quality
([Wrangler-bench](agent-tools.md#wrangler-bench)) against cost per task on a log scale; click an available point to select it. Both views include
settings recommended for their speed as well as their quality and cost. **All models** holds the
full agent/model and effort dropdowns, including settings outside the recommendations.

Opening a section does not change the selection. The dialog remembers the last section you opened
in this browser, including across page reloads. Settings outside the recommended set show a notice
without highlighting a slider stop or graph point. Their known measurements remain visible. When
no benchmark data is available, a message overlays empty metric tracks; partially measured settings
show their known values and mark individual missing estimates **Unavailable**. The verdict beside
the model name compares quality, cost and time against settings your installed agents offer; hover
a truncated name or verdict to read it in full.

Dots and slider stops share stable colours for each provider/model, named in the key below the
chart. Hover or focus a dot or stop to read its model and effort without selecting it; activate it
to select. Selection has an outer ring; unavailable settings are grey and clicking one explains
what is missing without changing the selection.

The dialog remembers your last explicit agent, model and effort in this browser, including
**Auto**, when you use the slider, chart, **All models** or a quick-launch button. Cancelling,
closing and reloading keep that choice. Saved schedules and values supplied by extensions take
precedence without replacing your preference; forks inherit their source session's settings.
If a remembered agent or model is unavailable, the dialog uses a live default. Unsupported
remembered effort falls back to **Auto**.

**Auto** uses the effort reported by the agent; without a reported effort or benchmark row, the
pick is unscored. The chart's **ⓘ** button opens its benchmark sources. Sections expand and scroll
into view when opened, respecting reduced-motion settings. **Advanced options** starts collapsed
and holds auto-compaction and runtime controls.

Optional launch controls include:

- **Additional folders:** use the square **+** button beside the main folder to grant a local Claude or Codex session access to more existing folders. Browse or type each path, and remove rows you no longer need. Grants persist across resume and fork and are saved with scheduled launches. The main folder remains the working directory. Devcontainer and extension runtimes disable these extra host folder controls; switching back to Local restores your selections.
- **Git worktree:** create or adopt a worktree with an explicit or generated branch name.
- **Effort:** select a provider-supported reasoning level.
- **Auto-compaction threshold:** set the working-context budget.
- **Runtime:** launch Claude locally, inside the project's devcontainer, or on a runtime an enabled extension adds. Codex currently runs on the
  host. **Settings → Sessions → Default runtime for new sessions** picks which one is pre-selected; a runtime that is
  no longer offered or can't run the chosen agent falls back to Local. The deck's
  `--runtimes` startup option limits the list to the runtime ids it was started with (see
  [Choosing a deck's runtimes](../README.md#choosing-a-decks-runtimes)); **Settings → Decks** shows each deck's. A
  runtime that runs sessions at a location is offered only when every runtime the deck offers does: beside Local or
  Devcontainer it shows as unavailable with the reason, and a deck of location runtimes starts nothing on its own
  machine, not even a plain terminal.
- **Codex sandbox and approvals:** for a Codex model only, pick the sandbox (read-only, workspace-write or
  danger-full-access), the approval policy (on-request, the default, which shows the card as needs-you while Codex
  waits for your answer; or never, which lets Codex carry on without asking), **Approve for me** (Codex's automatic review,
  which implies workspace-write and on-request) or **Bypass sandbox and approvals** (no sandbox, no approvals; the
  dialog warns when it is ticked). The controls start from **Settings → Sessions**' Codex defaults, which is also
  what a launch without the dialog (`spawn_session`, an extension) gets. A session keeps its choice across resume
  and fork, and a scheduled launch saves it. An extension that answers `codexPolicy` (see
  [extensions](extensions.md)) overrides it for the sessions it answers for. This replaces the separate
  `aw-codex-policy` extension, which Agent Wrangler no longer loads: uninstall it from Settings → Extensions.
- **Workflow:** run the issue-to-PR autopilot in a fresh worktree.
- **Quick launch:** use a model button or `Command+1` through `Command+3`. An extension can replace these with its own quick launches (see [extensions](extensions.md)); its buttons and shortcuts then take their place.

Discoverable sessions launched elsewhere also appear. They can be searched and adopted, but gain an
attachable terminal only after being resumed through the board.

### Gemini CLI sessions

agy replaced Google's Gemini CLI as the board's Gemini agent, so **Gemini CLI** is no longer in the agent
picker, the Background model list or the agents a session can spawn. Sessions it ran before stay readable:
their cards keep their Chat tab, model and estimated cost, and their conversations (in
`~/.agent-wrangler/gemini/home` and `~/.gemini/tmp`) still show in search and usage. They can't be
resumed, forked or adopted; start an agy session to carry the work on.

### agy sessions

When Google's `agy` command (Antigravity CLI 1.5.13 or later) is on your `PATH`, **agy** joins the agent
picker. The board's sessions use agy's own sign-in and your `modelProvider` setting as they are.

> [!NOTE]
> Google's [Antigravity terms](https://antigravity.google/terms) (Additional Terms, item 6) and
> [FAQ](https://antigravity.google/docs/faq) allow another app to drive the unmodified agy this way. The
> board launches the real agy and never reads or uses its Google sign-in.

With `"modelProvider": "gemini"` agy needs `GEMINI_API_KEY` in its environment. A `GEMINI_API_KEY` in the
environment the board runs in (for the background service, its launchd or systemd unit) is used as it is.
Without one, on macOS the board reads the key Gemini CLI saved in the Keychain (`gemini-cli-api-key`) and
hands it to agy sessions only, outside the visible launch command; if that lookup fails, agy says the key is
missing. Models are Gemini 4 Neon, Hydrogen, Carbon
and Argon, Gemini 3.8 Flash and Gemini 3.1 Pro, each with the efforts agy offers it (Low to Extra high),
or **agy default** to use the model you picked in agy. An agy model can also be the **Background
model**.

- **Permission mode:** Auto runs agy's own auto mode, whose reviewer approves safe commands. Manual,
  Accept edits and Plan map to agy's default, accept-edits and plan modes, and Bypass to
  `--dangerously-skip-permissions`.
- **Where it runs:** each launch adds the board's plugin folder (`~/.agent-wrangler/agy/root`) as a
  workspace, which gives the session the board's MCP tools and its hooks. The launch folder is
  trusted, and the board's tools allowed, for that session only; your `~/.gemini` is never written.
- **Board tools:** agy starts a plugin's MCP server only when something first needs it, and a turn
  gets only the tools connected when it starts. Left alone, the first turn of every launch and every
  resume would run with no board tools. So when an agy pane starts, the board opens agy's `/mcp`
  panel, waits for `agent-wrangler_agent-wrangler` to show ✓, closes the panel, and only then types
  the card's first prompt. Anything else the board sends (mail, PR notices, chat) waits for this
  too. The model sees each board tool as a function named
  `mcp_agent-wrangler_agent-wrangler_<tool>`, and its instructions say so. If the server shows ✗ or
  doesn't connect within 15 seconds, the board logs `the board's MCP server did not connect` with
  agy's error and sends the prompt anyway. That session then has no board tools.
- **History:** agy keeps conversations as SQLite files. The board keeps a JSONL copy of each under
  `~/.agent-wrangler/agy/transcripts` for the Chat tab, search and usage. A dormant agy card resumes its
  conversation with `agy --conversation`.
- **Cost** is an API-equivalent estimate at Google's list prices (shown with `~`).

What agy sessions do not have yet: Fork (agy's own `/fork` switches the running session to the copy, so
the board offers no Fork for agy cards), phone Remote Control, `disallowedTools`, switching model
mid-conversation, a context-window figure, mail during a running turn, the PR-attach hook, or sub-agent
detail. Status comes from the terminal screen, from the plugin's hooks, which record when each model
call starts and ends and when the turn stops, and from the last step in agy's conversation database, so a
custom status line (`/statusline`) in place of agy's footer still shows a card busy while it works and
done when it finishes. On the screen, agy's spinner row above the prompt box says a turn runs whatever its
text, with or without a timer after it, and with a tip or a queued message under it. Between spinner
frames, and through long thinking or tool steps, the hooks keep the card busy until the turn ends. Esc
and a declined permission prompt end a turn without the Stop hook, so the board also takes it as over
when agy shows `Interrupted · What should Antigravity CLI do instead?` or `User declined the tool call`
as the last line, when agy's own footer reads `? for shortcuts`, when the database's last step was
cancelled, failed or finished the turn, or after 15 minutes with neither the hooks nor the database
changing. When the hooks say a turn is still running but the card reads idle, it must read idle twice in
a row before it shows done, so one odd frame cannot flash done mid-turn. agy moves a command still running
after 10 seconds to the background and ends its turn, and a turn that hands work to a subagent ends while
the subagent runs. agy picks the turn back up when the command or the subagent reports, so the card stays
busy while that task or subagent still shows under the prompt box, and shows done once agy's last turn
ends. A daemon agy starts, such as a dev server, does not keep the card busy: the card shows done, then
**JOB** for as long as the daemon runs, and is not suspended for being idle meanwhile. The board's
instructions and skill catalogue reach agy as a system message when a conversation starts.

## Organise work with tasks

Tasks are board columns for related sessions. Drag cards between tasks; moving a parent also moves its
nested descendants.

The board divides its visible task area into five fixed-height rows. Tasks use as many rows as their
visible content needs, normally up to four, with excess content scrolling inside the task. A large
task can use a spare fifth row when this keeps every other task within the visible board. Short
tasks stay short. When the tasks need more space, the board scrolls vertically; neighbouring tasks
keep their own row allocations. These limits also apply when the board narrows to one column.
Focus mode gives the selected task the full available height.

While you drag a session, each card and child row it can nest under shows a **Nest** zone on its
right-hand side. Its own descendants never do.
Drop on the zone to make the session that card's child. Dropping anywhere else reorders cards as usual.
The dashed placeholder shows the shape the board will take: a child row under the target while you hover
its Nest zone, or a full card when a child is about to become a top-level session.

When a task shows its cards in more than one column (focus mode), the dragged card stays in place,
dimmed, and a blue line shows where it will land. The left or right half of the card under the cursor
picks the side, and the Nest zone sits in the middle of the card.

Child rows can be dragged too: up or down among their siblings to reorder them, into another
top-level parent's children or onto any row's or card's Nest zone to move them there, or out among the
top-level cards to promote them. A dragged row takes its own children with it.
Workflow workers can be reordered but stay with their run. A workflow run nested under another session
keeps its violet box and workflow symbol.

Each task also has:

- **TODOs:** add, complete, reorder, and collapse task-level work items. TODOs are an optional builtin extension (`todos`, on by default); turning it off in Settings → Extensions removes the zone, tools, and skill without deleting stored TODOs.
- **Task memory:** shared Markdown that humans and agents can update across sessions or repositories. It is the built-in `task-memory` extension (Settings > Extensions); turning it off removes the memory button, the `AW_TASK_MEMORY` variable, the extra directory grant and the skill, and keeps the notes on disk.
- **Links:** Jira issues and pull requests shared by the task.
- **Focus, minimise, and activity sort:** controls for a busy board. Minimise is in both the header menu and the tile's right-click menu.
- **Clear statuses:** in both task menus, including Unassigned, when something in the task is flashing. It quiets every session in the task, nested ones included: done and unread alarms clear, woken snoozes are dismissed, and needs-you cards stop flashing but keep their red stripe. Sessions still snoozed are left asleep.
- **Archive task:** removes the task and live sessions while preserving resumable history.

Use task memory for durable decisions, the checklist for session progress, and `AGENTS.md` or
`CLAUDE.md` for repository instructions.

Minimised tasks appear as pills in the bottom tray. Click one to restore it, Shift-click one to
focus it, or choose **Restore all**. Core keeps at least one task visible, and newly created tasks
join the visible board.

An enabled extension can own this strip and replace **Minimise** in both task menus, including
Unassigned, and add an action beside **New task** in the blank task-view right-click menu.
Its strip stays visible even when every task is shown; **Focus** remains available.
Enabling a tray extension preserves tasks you already minimised. Disabling it returns the core tray
and **Minimise** entries with the current view intact. If a tray contribution fails, core falls back
to another registered tray or its own controls.

## Read a session card

Cards show status, model, cost, context budget, links, PR/CI state, checklist progress, and native
sub-agents. Nested children are compact rows unless **Full view** is enabled. Nesting has no depth
limit: a child's own children sit indented beneath it on the same spine, stepping in a level each
until the indent stops growing after four. Attaching a session moves its children with it.

A Codex card's working or idle status comes from Codex's own turn-end notification plus its session log,
with the terminal screen as a tie-breaker. Agent Wrangler sets `notify` when it launches Codex and forwards the
event to any `notify` command already in `~/.codex/config.toml`. The latest turn end for each thread is
kept under `~/.agent-wrangler/codex-turns/`.

The **parent** controls board nesting and can change; the **spawner** records who launched the session
and cannot. **Attach to…** and **Promote to full session** change nesting, not launch lineage.

## Status notices to spawners

A session can subscribe to sessions it launches with `spawn_session` or `spawn_workflow`:
`notify_status: true` opts in, and `nest: true` implies it. Plain spawns and board dispatches
have no subscription. The subscriber hears when a child needs a person, is idle for one minute
after working, goes quiet for 15 minutes while working, or exits or is archived.
The quiet timer starts from the latest launch, transcript activity or observed return to working.
Returning from an approval wait or idle starts a fresh 15-minute interval.
Idle notices start only after the child has worked; background shells keep an idle child out
of the hold. Child mail does not suppress the notice: it mentions mail from the preceding
working period or idle hold, including mail the subscriber already read. Approval pauses and
process relaunches preserve that mail window; leaving idle for a known non-idle status starts
a new window. After a server restart, mail attribution starts at the first observation. Unknown
status readings preserve the previous notification episode until a different known status is observed.

The `[Agent Wrangler] Status notice` is an observation of the board, not peer mail or a report
that the child finished. It never appears in `read_mail`. Each rebuild coalesces the subscriber's
child events into one notice. Idle lines include the child's unread mail count and the first
200 characters of its last assistant message when its transcript is readable.

Live Claude subscribers receive notices over the messaging socket when available. Terminal
fallback waits for a clear composer and no dialog; Codex can receive a notice during a turn,
while Claude's terminal fallback waits until idle. A notice held for two minutes shows a
**Status notice waiting** tag on the card. Dormant subscribers wake with the notice only when
**Let mail and status notices wake dormant sessions** is enabled (off by default). With it off,
dormant status notices are skipped, not saved for later delivery; mail remains unread. Mail
sent with `type: "info"` never wakes a dormant session, even with the setting on. This
setting does not affect live delivery. Snoozed and archived subscribers receive nothing;
notices skipped during snooze are discarded rather than delivered when the snooze ends.
Subscriptions survive resume, are not inherited by forks, and end when the child exits, the
subscriber is archived or missing, or the subscriber calls `stop_status_notices` for that child. A server restart seeds observations without sending notices.

## Notifications on the board

Short notifications and persistent ones share a stack about 12px from the
top-right corner. Messages stay at the viewport corner when dialogs open or close and
can cover board or dialog controls. **Settings → Appearance → Notification position** switches
between **Top right** (the default) and **Bottom right**, immediately and for this browser.
Newest messages sit nearest the chosen edge. With two or more messages, **Snooze all** and
**Clear all** appear beside that edge; **Clear all** dismisses the whole stack
without running actions, answering requests or marking anything read. Persistent notifications
stay until acted on or dismissed and are never evicted to make room for another message.
All messages use the theme’s default surface and text colours. A stripe across the top shows
severity. On timed messages, the stripe drains in the severity colour over a tinted track; messages
without a timer have a solid stripe. Both shades follow the active theme’s severity colours:
information uses `accent`, success `green`, warning `warn`, and error `red`. A theme inherits
any colour it does not set from its light or dark base.

Up to three transient messages appear at once. How long one stays depends on its kind: a success
3 seconds, information 5, a warning 8, and an error until you close it with **×**. Hovering over
the stack or focusing its buttons with the keyboard pauses every timer.
A long message shows its first three lines with **Details** for the rest; opening Details keeps that
message up until you close it. When a fourth arrives, the oldest plain message makes room before one
with an action (such as **Resume** after an archive) or an error. Several launch warnings from
extensions arrive as one warning with the list under Details.

Every message with **×** also has a clock beside it, except brief feedback on something you just
did, such as **Copied**. The clock hides that message for the length set in **Settings →
Appearance → Notification snooze length** (5, 10 or 30 minutes; 10 by default), and **Snooze
all** hides every message with a clock at once, holding new persistent notifications and
needs-you and PR notifications until it ends. A snoozed needs-you or PR notification comes back
only if it still applies: the session still needs you, or the PR is still in that state. Any
other snoozed message comes back if it is still there: a persistent notification that has not
been withdrawn, or a message that has not been replaced or taken down meanwhile. A transient
message comes back with what was left of its time. Snoozes of needs-you and PR notifications
survive a reload; other snoozed messages do not.

## Session actions

Right-click a card or open **Actions** to find:

- **Rename** the board label.
- **Fork** into a separate card, optionally with a divergent first prompt.
- **Peer review session…**, using an available different provider, preferring Claude before Codex.
- **View diff** for uncommitted, branch, and PR review.
- **Copy reference** to paste a session into another agent's chat; the agent reads it with `read_session_transcript`.
- **Copy prompt** to copy the first prompt the session was launched with, for when the agent lost it (a CLI update menu swallowed it, say). Hidden when the session has none, such as a fork or resume launched without one.
- **Open terminal** for a separate shell in the session directory.
- **Snooze** until a preset or custom time, optionally with a wake-up note.
- **Mark read / unread** to manage attention.
- **Auto-fix PR checks** and **Auto-merge when checks pass**.
- **Restart** while retaining the conversation.
- **Attach**, **promote**, or toggle **Full view** for child sessions.
- **Archive** the session.

Extensions may add more actions to this menu.

For a remote session, name any repository the agent should work on in the initial prompt. The credentials available at its runtime determine what it can access.

## Chat, terminal, and files

The side pane switches between transcript-backed Chat and the live terminal. Chat supports multiline
prompts, images, Markdown previews, drafts, model switching for idle Claude sessions,
interrupt-and-edit, context display, and suggested prompts. Use Terminal for permission prompts,
streaming output, or direct TUI control.

Rendered Markdown never loads a remote image by itself: an image an agent writes is shown as a link
to it, so opening a message or file sends nothing to that site until you click.

An image a tool returns shows in Chat as a thumbnail: a Read of a PNG, a browser screenshot from
Claude in Chrome or Playwright, or any MCP tool that answers with an image. While a run of tool calls is
collapsed, its images sit under the run's chip. Expanded, each image sits under its own tool's row.
Click a thumbnail to see it full size, then click the image to switch between fitted and actual
size. Escape or Close closes it. Claude tool results and Codex tool outputs both show images. Chat
reads the image from the conversation's own transcript, and only when its thumbnail scrolls into
view, so it never fetches a URL or opens a file. PNG, JPEG, GIF and WebP are shown, up to 8 MB each.
A larger image is listed as not shown.

Agents can also show you an image on purpose: a screenshot of what they changed, a chart, a diagram
or rendered output. Claude and Codex sessions are told about the [`show_image`](agent-tools.md#show-an-image)
tool at launch (the `show-image` skill), so you can ask "show me a screenshot of the page you
changed" and the picture lands in Chat. agy's Chat does not show tool images yet, so agy sessions are
not told about it.

In Chat and the new-session prompt, pasting 8,000 characters or more attaches a UTF-8
`.txt` file and leaves your draft untouched. The **Paste** button works the same way.
Remove the file with × or send it alone or with instructions. Local sessions accept up to
eight attachments per prompt and 10 MB per paste. In the agent terminal, a large paste
inserts the file path at the cursor. Shell terminals still paste the text directly.

Paste or drop an image into the Chat composer, the agent terminal, or the new-session dialog's
**Intent / first prompt** box (local launches; the session starts and then receives the images with
its first prompt): screenshots, Copy Image from a
browser or Slack, image files copied in Finder, a selection containing images, or a `data:` image
URL. BMP and other formats the browser can draw are converted to PNG before upload; HEIC and TIFF are
converted to PNG by the server, which needs macOS. An image on another site is fetched by your browser
only if that site allows it; otherwise use Copy Image instead.
In the new-session dialog, each attached image's chip shows a thumbnail; hover over it or focus it
for a larger preview. While a preview is open, Escape closes the preview rather than the dialog.

When a message resumes a dormant Codex session, Agent Wrangler waits for its terminal
input to be ready, including during an active turn. If a draft, dialog or unreadable
terminal prevents delivery, the chat reports the uncertainty and keeps your message
available to retry.

Automated terminal notifications (mail and PR/check nudges) wait while the composer holds an unsent
draft, including multiline text. Once it is clear, Agent Wrangler submits the notification automatically.
Claude mail delivered through its messaging socket does not touch the terminal composer.
Newly launched terminal agents get up to 15 seconds to connect to MCP before notifications can
proceed through the composer and dialog checks. After five minutes of waiting behind unsent text,
the card shows a blocked-notification warning, the spawning and parent sessions receive mail,
and extensions receive a `session-notification:blocked` event. The draft stays untouched.

Agent terminals set `GIT_TERMINAL_PROMPT=0`. When no `SSH_ASKPASS` helper is configured,
they default to `SSH_ASKPASS=/usr/bin/false` and `SSH_ASKPASS_REQUIRE=force`. OpenSSH 8.4 or
newer then fails unavailable credentials and host-key confirmations through that helper instead
of placing a prompt on the agent's terminal, including during background plugin-marketplace
Git fetches. User-provided askpass helpers and requirements are retained. Git's SSH command,
identity and variant selection remain unchanged, including per-repository `core.sshCommand`.

**Open terminal** creates an independent shell; it does not replace or interrupt the agent terminal.

## Add a deck to the board

A board can show sessions from more than one deck, for example a second laptop's. The deck is the
half that runs sessions; each card's actions, terminal and file reads go to the deck the card is on,
and decks never talk to each other.

1. Start the other deck so it lets this board in: its `--allowed-origins` (or `AW_ALLOWED_ORIGINS`,
   or `allowedOrigins` in its `config.json`) must name the origin you open the board on, for example
   `--allowed-origins http://localhost:7878,http://127.0.0.1:7878`. See
   [Running a second deck](../README.md#running-a-second-deck) to start one with no board of its own.
2. Open **Settings › Decks**, enter the deck's URL (for example `http://127.0.0.1:7890`) and an
   optional name, and press **Add deck**.

For a managed cloud deck, start the board with `AW_CLOUD_DECK_GATEWAY` set to the gateway
origin. The gateway must allow credentialed requests and WebSocket connections from the board's
exact origin. Sign in to the gateway in the same browser, then choose **Settings › Decks →
Connect cloud deck**. The gateway checks access and prepares the signed-in developer's namespace.
Settings shows provisioning progress, then adds the ready deck to the board. **Retry cloud deck**
checks access again after a refusal or service interruption. Reconnecting reuses the saved row,
including its name and colour.

The deck list is kept by the board server, so every browser on this board shows the same decks.
The board's own deck is always first: you can rename and recolour it, but not remove it. Each row
shows its connection: **Connecting**, **Ready**, **Incompatible** (its deck API version is one this
board does not speak, or the URL reaches a deck already on the board) or **Unreachable** (the board
cannot reach `GET /deck` there, often because the deck does not allow this board's origin).
Under each deck's name, its **Runtimes** line lists the runtimes it offers, read-only: those named by
its `--runtimes` startup option, or every runtime it has. A runtime it offers but won't launch on (a
location runtime beside one that runs on the deck's machine) is struck through, with the reason on
hover.

With more than one deck on the board, each card shows its deck's name and colour. A card whose deck
is unreachable stays on the board, greyed out and disabled, until the deck is back.

Tasks and schedules belong to a deck too. With more than one deck, each task tile names its deck
ahead of the task, in the deck's colour, and each deck's tasks sit together, this board's own first.
Renaming, reordering, archiving or dragging a session into a task goes to that task's deck; a session
or task cannot move onto another deck's, and **Unassigned** holds every deck's unassigned sessions.
**Schedules** lists each deck's schedules under its name, and enabling, running or deleting one goes
to its deck. Another deck's schedule is edited from that deck's own board. An unreachable deck's
tasks and schedules stay listed, greyed out, until it is back.

New tasks and schedules can start on any connected deck too. With more than one deck, **New task**
(the rail button, or the blank task-view right-click menu) first asks which deck the task goes on,
and **New schedule** has the same **Deck** picker as the new-session dialog: the tasks, runtimes,
agents and existing sessions it offers are the picked deck's, and the schedule is saved on that
deck and listed under its name. A deck that is not connected is listed in both but cannot be
picked. With only this board's own deck, neither asks for a deck.

New sessions can start on any connected deck. With more than one deck, the new-session dialog has a
**Deck** picker listing every deck on the board, this board's own first and picked by default. The
tasks, runtimes and agents it offers are the picked deck's: its runtimes come from the deck's
`GET /deck`, and a folder left blank becomes a new scratch folder on that deck. On another deck the
agents offered are those the picked runtime runs there: for its local runtime, the agent CLIs that
deck has installed (re-checked every few seconds, so one installed later shows up without a
restart). When there are none, the dialog says no agent is installed on that deck and Launch stays
disabled. A deck that is not
connected is listed but cannot be picked. Another deck's task tile has its own new-session button,
and each of its TODOs a start button; either opens the dialog on that deck, in that task, and a TODO
started this way is used up on that deck once the session launches. While that deck is unreachable
its tiles offer neither. With only this board's own deck, the dialog has no picker.

**Remove** takes a deck off the board; its sessions keep running on it.

### Settings for each deck

With more than one deck, **Settings** splits into **Board** tabs and **Deck** tabs. The Board tabs
are this board's own: Appearance, the per-browser session view defaults and **Hide PR notifications the
session already got** (under **Board**), the deck list, and Shortcuts. The Deck tabs (Sessions,
Automation, Extensions and Updates) belong to the deck chosen in the picker beside them, this board's
own deck by default. Each value is read from that deck and saved in that deck's own `config.json`,
so changing another deck's default runtime, PR auto-fix default or an extension's switch changes
nothing on this board's deck. Its **Default runtime** row offers the runtimes that deck reports.

On another deck, **Extensions** turns each of its extensions on or off and edits their settings;
installing, updating and removing extensions stays with the board on that deck's own machine.
**Updates** checks that deck for updates, and offers **Restart** when that deck can restart itself. A restart waits up to 30 seconds for admitted requests and writes. If they remain busy, a restart you asked for goes ahead anyway and the log names what was still running. An automatic update restart instead shows **Restart pending** with each operation still running and its age, and the deck continues serving until it can be retried.
**Sessions** also lists the deck's **Startup choices**, read-only: any option its `GET /deck` reports
beyond the deck API's own fields, such as the runtimes it was started to offer.

A deck that is not connected shows as unavailable in every Deck tab, never with the values it last
sent, until the board reaches it again. With only this board's own deck, Settings has its usual tabs
and no picker.

Extensions load once, from the board's own install. A card's checklist is the one its own deck
keeps, and ticking an item changes it on that deck alone. Another deck's task tile shows that deck's
TODOs, and its **Task memory** opens that deck's memory; edits go to that deck alone. TODOs move only
between tasks on the same deck. An extension with a view of its own may
show one section for each deck that runs it; a deck running a version of it whose board API does not
match this board's is shown there as **Incompatible** and is sent nothing.

## Snooze, suspend, archive, and search

- **Snooze** hides a session until a chosen time. When automatic suspension is enabled, snoozes of at
  least one hour mark the process for suspension once work is idle, terminals are detached, and
  background shells have exited.
- **Suspend** removes the tmux process but keeps the card resumable. Idle sessions suspend after the
  configured interval.
- **Archive** stops the session and removes it from the board, but keeps it searchable and resumable.
- **Search** covers board, archived, and off-board conversations. Filter by speaker, provider, task,
  status, or age, then resume, fork, restore, or delete.

Worktree and devcontainer cleanup is withheld while another session uses the directory or container.

A worktree's devcontainer leaves Docker with it. Removing a worktree from the board takes its
containers down first, and an extension that removes a worktree may clean Docker up itself before it
does. Whatever is still there once the folder is gone, however it went (the board, an extension that
finished a step, `git worktree remove` in a terminal), Agent Wrangler removes within about a minute:
containers, the compose project's network, its `<project>_…` volumes and the image compose built for
it. A minute after each start it does the same for worktrees that went while it was not running.

It removes a compose project only on proof that the project was that worktree's:

- While a worktree a session was started in is on disk, Agent Wrangler notes once a minute which
  compose project each devcontainer in Docker is running for which folder (one `docker ps`), whoever
  started it: the devcontainer runtime, or an agent in a local session. The note is kept in
  `devcontainer-projects.json` in the data directory, so it outlasts the container and a restart.
- Proof is a devcontainer container of that folder still in Docker, or that note. A folder's name is
  never proof: a checkout with the same folder name somewhere else gets the same project name. So a
  worktree that never ran Docker loses nothing, and neither does one whose devcontainer came and went
  before Agent Wrangler could note it, such as leftovers from before this existed that have no
  container left. Those stay until removed by hand.
- A project is left whole when it is not the worktree's alone: another folder has containers in it,
  another folder was ever noted running it, the compose file names it itself (`name:`, shared by every
  checkout, so only the removed worktree's own containers leave it), or one of its volumes, networks or
  images was made after the worktree's devcontainer was last seen.
- A devcontainer for a folder that still exists is never touched, and neither is any other container,
  volume or image: a compose stack started from inside the worktree, shared base images and the build
  cache all stay.
- Docker being down or slow never blocks or fails a worktree removal; the leftovers are tried again
  later. Each removal is one line in the server log, starting `[devcontainer-reaper]`, and so is each
  project left alone, with the reason.
- Set `AW_DEVCONTAINER_REAP=0` to turn the noting and the background removal off.

## Settings worth knowing about

**Settings** has Appearance, Decks, Sessions, Automation, Extensions, Shortcuts and Updates tabs, covering:

- Theme, terminal side, notification position, terminal font size, and chat font size.
- **Card chips**: one checkbox per chip on a board session card (age, cost, model, tokens and the
  rest, plus pills extensions add), beside a live sample card. An unticked chip is hidden from every
  board card in this browser; the session panel and task tiles still show every chip.
- The decks this board shows, with each one's name, colour and connection (see
  [Add a deck to the board](#add-a-deck-to-the-board)).
- Child-card and Chat defaults, the default folder for new sessions, and the Codex sandbox and approval
  defaults a new Codex session starts from (workspace-write and never unless you change them).
- PR auto-fix, Codex and Claude folder trust, and the **Background model**: the agent and model
  (Claude Haiku by default) for small tool-less one-shot jobs that name no model of their own, such
  as the archive memory review. Any installed agent that can run headless is offered, agy
  included (`agy --output-format json`, with every tool denied).
  Codex folder trust uses the resolved directory path, so a symlink and its target share one trust
  entry. If the directory cannot be resolved or trust cannot be saved, the launch reports an error.
  Claude folder trust covers scratch sessions and worktrees of a repo you already trust in Claude: the
  worktree inherits the repo's trust (just that worktree, never its parent folder), so a job or
  auto-session in a worktree doesn't stall on "Do you trust this folder?". A worktree of an untrusted
  repo still asks.
- **Outside MCP clients** (Automation): name a program on this machine that is not a session, such
  as a bot built on an agent SDK, pick the scopes extensions offer and an expiry (30 days by
  default), and mint its token. The token is shown once; each client shows its last use and has a
  one-click **Revoke**. It is offered only its scopes' extension tools, never session tools, and only
  while the session API is on loopback (see [Outside MCP clients](session-api.md#outside-mcp-clients)).
- Extension installation, enablement, updates, and extension-specific settings. Task memory offers
  optional extraction of archive learnings under Settings > Extensions > Task memory (off by default).
  Sounds offers
  shared audio cues, uploaded audio files, and previews. The per-session checklist is a builtin
  extension, so its on/off switch lives here (an older `checklistEnabled: false` is carried over
  automatically).
- Board-navigation axis preference and the complete keyboard-shortcut reference.

## Keyboard shortcuts

The complete list is under **Settings → Shortcuts**. Common shortcuts are:

| Shortcut | Action |
| --- | --- |
| `Control+Command+N` | New session |
| `Control+Command+T` | Toggle a plain shell terminal |
| `Control+Command+B` | Fork the selected session |
| `Control+Command+P` | Launch a peer-review session |
| `Control+Command+G` | Toggle the diff panel |
| `Control+Command+S` | Snooze or unsnooze |
| `Control+Command+A` | Label cards for keyboard jump |
| `Control+Command+,` | Open Settings |
| `/` | Open Search and focus its input |
| `Command+Enter` (dispatch dialog) | Launch the session |
| `Command+1`–`3` (dispatch dialog) | Quick-launch with the first, second or third model |

Shortcuts added by enabled extensions are listed under each extension's name in
**Settings → Shortcuts**.
