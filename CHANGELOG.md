# Changelog

All notable changes to SparkMan are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). Before 1.0, a minor version (0.x.0) may change behaviour or stored data;
anything that does says so under **Changed**.

Every change that a user or operator can see gets a line under **Unreleased** in the same commit that makes it. At
release, **Unreleased** becomes the new version heading with its date, `version` in `package.json` is bumped to
match, and the commit is tagged `v<version>`.

## [Unreleased]

### Added

- Deployments: a launcher can have a **title**, a **build** and a **maker**. For a model people use, the title ("DeepSeek
  V4.1 Flash") takes the place of the launcher's name on the pages, and the build ("EXL3, 4-bit") stands small under it. All
  three can be changed while the model runs. A launcher without a title, such as one for a test, looks as before.
- A launcher can say its **version** ("v1.7.2"). It stands beside the build under the model's name, and first in the Setup
  box of a deployment's page; it can be changed while the model runs.
- The **gateway lists a model under its title**: `DeepSeek-V4.1-Flash` instead of the engine's long name. The engine's own name
  still answers, always with that build, so scripts, saved settings and keys limited to it go on working. Two different
  builds never share a name: the one that started first has it. `/v1/models` also says each model's `name`, `build` and, as `root`,
  the engine's own name. Restart `sparkman-gateway` once after the update; until then both names are in the list.
- Deployments shows the **logo of who made a model**, told from its library folder or its name, or set on the launcher.
- On a phone's Home Screen, **drag down from the top to load SparkMan anew**. When the host can't be reached, it says so, and
  the page stays.
- Settings > Gateway: **how long request logs are kept**, 7, 14, 30 or 90 days. Fewer days ask before they delete anything.
  The gateway deletes old logs itself: restart `sparkman-gateway` once after the update, or it goes on deleting after 30
  days. API: `PUT /api/gateway/keep`.
- Settings > Notifications lists the **phones and tablets** that get them, and can remove one. A phone that signed up before
  has its name there after SparkMan was opened on it once.
- The theme can be **Automatic**: light or dark as the device is.
- **SparkCode**, one page for all coding agents, takes the place of the pages Claude, Codex, omp and Antigravity. All their
  sessions are in one list, **by project, by host or by time**, and the logos at the top leave only the agents you want to
  see. Conversations of different agents can stand **side by side**. Everything the four pages could do is there, and links
  to them lead to the same conversation as before.
- SparkCode: **other machines**. `pnpm hosts:add <ssh target>` installs a helper on another machine, and its coding agents
  are in the same list, with all they can do on the SparkMan host: sessions in tmux and here, approvals, files, attachments,
  subagents and notifications. Rows and conversations say which machine they are on, the list can show one machine only, a
  **Hosts** button says what goes on where, and *New session* has the folders of all of them. Each machine keeps its own
  logins and history. The helper has no network port: SparkMan reaches it through ssh. A machine that can't be reached is
  gray until it is back; its sessions in tmux go on. New: `/etc/sparkman/hosts.json`, `GET /api/hosts` and
  `/api/hosts/<id>/…`, which has the API of each agent there.
- SparkCode: **saved views** are tabs at the top of the page. `+` saves what is on the screen: the sessions, where they stand
  and how large they are. A click on a tab, or its key, brings all of that back: `⌘1` to `⌘9` in the Mac app, `Ctrl+1` to
  `Ctrl+9` in a browser. A dot says when somebody is needed in a tab, something is new or at work there, and pointing at a
  tab shows what is in it. A click on a session that isn't in the view opens that one on its own, outside the tab. What you
  drag into a view or split there is only saved with *Update*; a click on the tab's name goes back. Only sizes are kept by
  themselves. Right-click to rename, move or remove one, drag to reorder them. The tabs are the same on every device; phones
  don't show them. A session in tmux stays in its tab when `/clear` starts another conversation there. API: `GET` and `POST /api/views`, `PUT` and `DELETE /api/views/:id`.
- **Notifications on phones and tablets**, also while SparkMan is closed there. On an iPhone, put SparkMan on the Home Screen
  first (Safari > Share > Add to Home Screen), open it from there, and switch them on under Settings > Notifications. They go
  through Apple's, Google's or Mozilla's push service, so the host needs a way to the internet; what they say is encrypted
  for the phone. A phone doesn't ring for a conversation somebody is reading elsewhere. New: `push.json` in the data folder;
  API: `GET`, `POST` and `DELETE /api/notices/push`.
- SparkCode in the Mac app (2.1.3 or later): the message about a finished download has *Open* and *Show in Finder*. Scripts,
  apps and anything else that isn't a plain document can only be shown.
- SparkCode: **shell commands**. A message that begins with `!` runs in the shell of the machine the session is on, in the
  session's folder. What it prints is there while it still runs, with links to click, so that a sign-in that shows a code
  works. It has a *Stop* button, and the agent sees the output once the command is done. In tmux, Claude Code's own shell
  mode runs it; for all other sessions, of every agent, SparkMan does. Before, such a message was only text. API:
  `shell: true` with a message, and `POST /api/<agent>/shell/<id>/stop`.
- SparkCode: **what auto mode blocks** in Claude is a line below the conversation that opens: the whole command, the rule it
  broke, and whether Claude or one of its subagents wanted it. It goes away with your next message, or with *Hide*. *Allow a retry* lets Claude run exactly that once more, without a trip
  to `/permissions`; auto mode still checks it, and the card says when it was blocked again. API:
  `POST /api/claude/blocked/<session>/<call>/retry`.
- SparkCode: `/permissions` of a Claude session in tmux has tabs, one row per blocked command, and the whole command of the
  marked one below the list. Its buttons say what they do: closing it carries out what is ticked, so that button
  reads *Close and approve 1*. Before, the command was missing, and only the first nine rows could be reached.
- SparkCode: a question Claude asks in tmux is there, too, when a half-written message stands in its message box. The answer
  leaves that message alone. Questions with a time limit no longer refuse an answer because their clock went on.
- Settings → **SparkCode hosts**: which version of SparkMan's helper runs on each machine, whether it needs an update, and
  the versions of the coding agents there. **Update** brings a helper up to date with one click, and asks first when that
  would stop a reply. The *Hosts* list in SparkCode says *Update needed*, too. API: `POST /api/hosts/<id>/update`,
  `GET /api/host/agents`.
- Settings → **SparkCode hosts**: **updates of the coding agents** on every machine, one by one or all at once, only when
  somebody clicks. It shows the old and the new version, or why an update didn't work, and asks first when an update of Codex
  would stop a reply. API: `GET /api/host/agents/updates`, `POST /api/host/agents/<agent>/update`.
- SparkCode: a session in tmux that still runs an older version of its agent says that **a new one is ready**. A click closes
  it and opens the same conversation in the same window, now or as soon as it is done, and keeps what stood unsent in its
  message box. *Not now* hides it until the next version. API: `POST /api/<agent>/restart/<id>`.
- SparkCode: every heading in the list **folds up** with a click: projects, hosts, *Needs you* and *Working*. It then says how
  many sessions are in it, and a dot that something is new. *Collapse all* and *Expand all* are in the menu that sorts the list.
- SparkCode: **pinned** sessions are at the top, above those at work, and stay there while they work. One at work can be
  pinned as well.
- SparkCode: a new **New session** window. It starts with your **first message**, finds **any folder** of the host by name or
  path, and lets you set agent, login, model, thinking and permissions before the start, for Claude and Codex as well.
  **Ask several at once** gives one task to several agents, side by side. In tmux, Claude gets the message as soon as it is
  up. API: `GET /api/folders?like=`, `POST /api/folders/there`, `GET /api/claude/models?profile=`, `GET /api/codex/models`,
  `model` and `first` in `POST /api/claude/terminals`.
- SparkCode: **Kimi**, Moonshot AI's coding agent, run by Kimi Code on the host with the login it has there. Approvals (once or
  for the session), questions, edits as diffs, plans with ways to pick from, its modes Always ask, Ask when needed, Plan and
  Never ask, its models with how hard they think, `/compact`, `/goal` and your skills in the `/` menu, subagents, commands in the
  background, forking, MCP servers, plugins, and what is used of the plan. Sessions can start or go on in tmux, and those that
  somebody started with `kimi` in a terminal are in the list by themselves. `pnpm kimi:tools on` lets Kimi look things up in
  SparkMan. Settings: `SPARKMAN_KIMI`, `SPARKMAN_KIMI_BIN`.
- SparkCode: **Grok**, xAI's coding agent, run by Grok Build on the host with the login it has there. Approvals, questions, edits
  as diffs, plans, its modes Always ask, Ask when needed, Plan, Only answer and Never ask, its models with how hard they think,
  `/compact`, `/goal` and your skills in the `/` menu, messages while it works, subagents, commands in the background, forking,
  MCP servers, SparkMan's five lookups, and what is used of the plan. Sessions can start or go on in tmux, and those that
  somebody started with `grok` in a terminal are in the list by themselves. Settings: `SPARKMAN_GROK`, `SPARKMAN_GROK_BIN`.
- **Antigravity**, a page for Google's coding agent beside Claude, Codex and omp, run by its own CLI (`agy`) with the
  login it has on the host: approvals, questions, edits as diffs, the modes Default, Accept edits and Plan, the models of
  your Google plan with how hard they think, its commands and your skills in the `/` menu, pictures and files, and what is
  used of the plan at the top. A message written while it works is taken up after the step it is at.
- Claude: a **new session can start in tmux**. *New session* asks where it runs, SparkMan or tmux, with a name for the tmux
  session. It opens on the page at once, can be used there and in a terminal on the host at the same time, and goes on when
  SparkMan restarts. What Claude Code asks before it is up, such as whether to trust the folder, stands on the page with its
  answers as buttons. tmux has to be running already. API: `POST /api/claude/terminals`.
- Codex: a session can be **open in tmux and on the page at the same time**. *New session* asks for it, and **Open in tmux**
  does it for a session that is there already. Both show the same conversation, and messages, approvals, the model and the
  mode can come from either. For this Codex runs as a service of its own, `sparkman-codex`, which `deploy/install.sh` sets up
  (`SPARKMAN_CODEX_SOCKET`). With it, **Codex goes on when SparkMan restarts**, and the page adds what it missed. Without
  it, everything stays as it was. API: `tmux` in `POST /api/codex/sessions`, and `POST /api/codex/sessions/<id>/window`.
- Antigravity: a session can be **open in tmux and on the page at the same time**, too. *New session* asks for it, and
  **Open in tmux** moves any other there once it is done, with everything said so far. Messages, questions, approvals, Stop
  and the mode work from either side, and what is said there stands on the page one finished step at a time. In tmux an
  approval can also say **Don't ask again** for a command, until the session is closed there. The model is changed in the
  window, because Antigravity keeps it for all new sessions as well. What SparkMan doesn't know on the screen is left to
  the window. API: `tmux` in `POST /api/antigravity/sessions`, and `POST /api/antigravity/sessions/<id>/window`.
- Codex: **sessions that weren't started in SparkMan are in the list by themselves**. A plain `codex` in any terminal of the
  host now shares Codex's service with the page: messages and approvals work from both sides. One that works without the
  service can be read along with and **taken over**. Earlier sessions can be read and go on here or in tmux, and
  **subagents** can be opened. API: `/api/codex/terminals`, `/transcripts` and `/past`. The service has to listen in
  Codex's own folder for this: run `deploy/install.sh` again, or change the unit and `SPARKMAN_CODEX_SOCKET` as
  `deploy/sparkman-codex.service` has it.
- Codex: **fork** from the end of a turn, the **plan ring** in the header, and SparkMan's **lookups** in every session.
- omp: **sessions that weren't started in SparkMan are in the list by themselves**. They can be read along with and **taken
  over**, and earlier ones go on here or in tmux. After `pnpm omp:share on`, which puts a small extension into omp's own
  folder, every omp started in a terminal of the host can also be written to and answered from both sides; `off` takes it out
  again. **Subagents** can be opened. API: `/api/omp/terminals`, `/transcripts` and `/past`.
- omp: **fork** from the end of a turn, **Stop** for a subagent, and SparkMan's **lookups** in every session.
- Antigravity: **sessions that weren't started in SparkMan are in the list by themselves**, as Claude's are. One started with
  `agy` in tmux can be read, answered and written to from both sides, and the page goes along when `/clear` or `/resume`
  opens another conversation in its window. One in a terminal outside tmux can be read along with and **taken over**.
  Earlier ones can be read and go on here or in tmux. Their **subagents** can be opened. API: `/api/antigravity/terminals`,
  `/transcripts` and `/past`.
- Antigravity: sessions that run in SparkMan can **look things up in SparkMan** without asking: Sparks, models, jobs,
  temperatures and logs. The lookups only read. `SPARKMAN_CLAUDE_TOOLS=0` turns them off here, too.
- The menu heading above Claude, Codex, omp and Antigravity is **Agents** now, not Host.
- Codex: a **`/` menu**, as on the other pages. `/compact` summarizes the conversation to make room, `/review` looks through the
  changes that aren't committed yet, or what you describe after it, and `/goal` lets Codex work, one turn after the other,
  until what you wrote is reached (`/goal pause`, `resume` and `clear` change it, and **Stop** holds it). Your Codex skills are
  in the menu, too.
- omp: a new **model picker**, also when you start a session. The models are listed under SparkMan and Ollama, each with a short
  name and, below it, the one a program asks the gateway for; a field finds one by name. *Thinking* below the list shows how hard
  the model thinks (High unless you pick another level), and models that don't think have no such choice.
- omp: a session can be **open in tmux and on the page at the same time**, too. *New session* asks for it, and **Open in tmux**
  does it for a session that is there already. Messages, questions, approvals, the model and the mode can come from either
  side, and omp goes on when SparkMan restarts. Nothing has to be set up for it. What omp wants to do in a protected folder can
  only be allowed in the window. API: `tmux` in `POST /api/omp/sessions`, and `POST /api/omp/sessions/<id>/window`.
- **omp** (oh-my-pi) has a page next to Claude and Codex, for **your own models only**: those the gateway serves right now,
  and those of an Ollama server (`SPARKMAN_OMP_OLLAMA`). Pick the model when you start a session and change it, or how hard it
  thinks, at any time. Answers, commands, changes to files, plans, questions and pictures look and work as with the other two,
  and so do the list, side by side, notifications and saved prompts. It asks before it does more than read, unless you choose
  *Accept edits*; *Never ask* needs `SPARKMAN_ALLOW_BYPASS=1`. The page works once `omp` is installed on the host. API:
  `/api/omp`, with the models under `GET /api/omp/models`.
- Claude and Codex: a **half-written message stays** when you go to another page of SparkMan, reload, or close the window by
  accident. Each conversation has its own, also for the ones side by side, and it is gone once you send it. Attached files stay
  while you go from page to page, but not after a reload. The text is only in your browser, for 30 days or until you sign out.
- Claude and Codex: the menu leads back to **what was open**: the same conversations, side by side as you left them, with the
  one you were in. On a phone the arrow at the top still leads to the list.
- Claude and Codex: a new **list of sessions**. It goes by what the sessions do, wherever they run: on top those that need
  you, then those at work, then the rest. Below each name stands what it asks, what it does right now, or how its last answer
  begins. A green dot and a bold name mean there is an answer you haven't seen yet. A field on top finds sessions by name,
  text, folder, login or tmux session.
- Claude and Codex: a right click on a session (on a phone: hold it) can **rename, pin and hide** it, too. A new name also
  counts in the terminal, as with `/rename`. A hidden session comes back as soon as something happens in it, and one in which
  nothing was ever said is hidden after a day. Names, pins and what you have seen are the same on every device.
- Claude: **plan usage** at the top of the page, for the login of the open conversation: a ring with its fullest limit, orange
  from 75% and red from 90%. A click shows the 5-hour and the weekly limit of every login, and when each starts over. API:
  `GET /api/claude/plans`.
- Claude, Codex and omp: **up to six conversations at once, arranged as you like.** Drag a session from the list to an edge of
  a conversation to split it there, or to its middle to open it in its place. Drag a conversation by its title to move it;
  dropped in the middle of another one, the two change places. What you see while dragging is where it goes, and Escape leaves
  everything as it was. The title has buttons to split to the right or down, with another session or a new one, to give one all
  the room and back, and to close it; Open beside in the list still picks a place by itself. **Layout** at the top has seven
  ready-made ones, equal parts, and an undo. Drag the lines between conversations to change sizes, double-click one for equal
  parts. The one used last is marked, and the list, the prompts and the bell are about that one; where one is below another,
  the message boxes of the others are down to one line until you click in them. The address has the whole layout, so a reload,
  a bookmark or the browser's Back brings it back. A smaller window shows those used last, and one narrower than 1280 pixels
  shows one.
- The page tells the Mac app which conversations are on screen, so that an app that asks doesn't notify you about one you
  are looking at, however many are open.
- Claude and Codex: every message says **when it was sent**, in your time zone; point at the time for the date and the
  seconds. A line shows where another day begins. On a phone, the end of each answer has the time instead.
- Claude and Codex: a button next to the page's name hides the **list of sessions**, for more room.
- Claude and Codex: a **right click** in the chat offers what can be done there. On a message: Reply, Copy message and Save as
  prompt; on selected text: Reply and Copy; on the name of a file: Open, Download and Copy path. A reply to a long message
  quotes its beginning. The message box, web links and the rest of the page keep the browser's own menu, and Shift with a
  right click always opens that one.
- Claude and Codex: **reply to a part of the conversation.** Select text in the chat, and a Reply button next to it puts that
  into your message as a quote, below what is there already, with room for your answer. One message can quote several
  passages. Numbers of lists come along, and in the chat a quote looks like one. Works in terminals in tmux, too.
- Claude and Codex: **files open from the chat.** The name of a file on this host is a link, in what Claude says and in steps
  like "Read notes.md", and opens it on top of the page: Markdown as a document, code with line numbers and at the line
  that was named, and PDFs, pictures and HTML pages as they look. From there you can copy it, copy its path, or download it.
  Files that came with a message open the same way. Only files that came up in that conversation can be opened, never places
  for keys and logins, and nothing is changed. An HTML page runs in a frame that can't reach SparkMan or, but for Google's
  fonts, the internet. API: `POST …/sessions/:id/files/find`, `GET …/sessions/:id/file` and `…/file/raw`.
- Claude and Codex: **copy buttons** in the chat, for a whole message, a table, a box, and what a command was and said. They
  show when you point at one of them; on a phone they are always there. A table and an answer keep their looks in Excel,
  Word or Mail, and are Markdown wherever only text goes.
- **Notifications.** SparkMan calls you when Claude or Codex has answered your message (and once more when everything it
  started for that is done), when one needs you, when one stops with an error, and when a critical incident opens; several
  that open within two minutes ring once. That covers sessions in terminals, too. Nothing rings for what you are looking at,
  or for what Claude does by itself. A click opens the conversation or the incident. Browsers show them while SparkMan is
  open in a tab, once they are switched on under **Settings > Notifications**, where each kind can also be switched off;
  warnings are off at first. The bell at the top of a conversation silences just that one. For other programs:
  `GET /api/notices/stream` (server-sent events), `GET` and `PUT /api/notices/settings`, `POST /api/notices/test`.
- Alerts: an open incident has an **address of its own** (`/alerts?incident=…`), so it can be linked to, and Back closes it.
- Alerts: **Explain** on every incident, in the list and in its details. Claude looks up the logs, jobs, temperatures and
  other incidents from that time and says in a few lines what happened, how sure that is, and what to do. This opens a
  session on the Claude page, where you can ask on. It has SparkMan's five lookups and nothing else: no commands, no files,
  no other MCP servers, and none of the host's Claude settings. API: `lookupOnly` in the options of
  `POST /api/claude/sessions`.
- Claude: sessions in **terminals** on the host can look things up in SparkMan, too, with the same five tools that only read.
  `pnpm claude:tools on` sets this up for every Claude login there, `off` undoes it. The tools are answered at `/mcp`, on
  `127.0.0.1` only and with a key only SparkMan's own user can read.
- Claude and Codex: **Your last message**. When it is further up than the screen shows, a button at the top of the chat leads
  back to it, to read everything since from there. **Latest** leads to the end again, as before.
- Claude and Codex: **Prompts**. Texts you write often are a click away at the top of the page, or a key: `⌥P` (`Alt+P`)
  opens the list, `⌥1` to `⌥9` put one of the first nine into the message box, where the cursor is. Nothing is sent until
  you send it. API: `GET` and `POST /api/prompts`, `PUT` and `DELETE /api/prompts/:id`.
- Claude and Codex: **arrow up** in the empty message box brings back what you sent before. With Claude, messages it hasn't
  read yet come back first, with their files, so they can be changed; **Edit** below them does the same. This also works for
  sessions in tmux. API: `POST /api/claude/sessions/:id/take-back` and `/terminals/:id/take-back`.
- Claude: sessions started in SparkMan can **look things up in SparkMan**: the Sparks, the models being served, launchers and
  the models library, jobs, temperatures and fans, logs and incidents. Five tools that only read, so they run without asking,
  also in the sandbox. They leave out keys, launcher scripts and command lines, and mask keys and passwords in logs and job
  output. A session's MCP tab switches them off for good in that session; `SPARKMAN_CLAUDE_TOOLS=0` does for all.
- Claude and Codex: a click on a **picture in the chat** shows it in full on top of the page, with the others next to it an
  arrow key away. Before, it opened in a new tab; that still works with Ctrl or Cmd.
- Claude: **earlier sessions**. Below the sessions that are open, the page lists the ones that ended, from Claude Code's
  own history on the host, whichever login they ran as. They can be read, and go on here or in a new tmux window. API:
  `GET /api/claude/past`, `POST /api/claude/past/:id/resume` and `/terminal`.
- Claude: **Don't ask again** on permission requests. It allows what Claude Code suggests, like in the terminal, and the
  card says exactly what that is and how long it lasts: a command or website in this folder from now on, or all edits
  until the session ends.
- Claude: **To background** on a command or subagent that takes longer than a few seconds: it goes on by itself and the
  conversation goes on beside it. **Stop** ends the current turn and leaves work in the background alone, and a subagent
  there can still ask for permission. Running subagents say in a few words what they are doing. API:
  `POST /api/claude/sessions/:id/tools/:toolUseId/background`.
- Claude: when an **MCP server asks for something** in the middle of its work, a form or a page to sign in on, it shows up
  in the chat. Before, SparkMan declined it without a word.
- Claude: new sessions can have a **fallback model** for when their own is overloaded, a **token budget** Claude tries to
  get by with, and a **sandbox** for the commands it runs (off by default; needs `bwrap` and `socat` on Linux). Where the
  host can't run it, the page says why; [how to set it up on Ubuntu](docs/claude-sandbox.md). It also says so when a copy of
  `bwrap` made for it is no longer the installed one. A command that wants a website asks with the site's name.
- Claude: the chat says when the conversation is being summarized to make room, and a turn somebody stopped no longer ends
  with an error message.
- Claude: **sessions in terminals**. The page finds the Claude Code sessions people run in terminals on the host and shows
  what is said in them as it happens. One in **tmux** can be used from both sides: messages, files, answers to its
  questions and **Stop** go into its tmux window, so the same Claude serves the terminal and the page, and nothing ends or
  restarts. A session outside tmux can be taken over: it ends in its terminal, now or as soon as Claude is done, and goes
  on here. **To tmux** moves a session from here into a tmux window. API: `GET /api/claude/terminals`,
  `GET /api/claude/terminals/:id/screen`, `POST /api/claude/terminals/:id/messages`, `/answer`, `/stop` and `/take`,
  `POST /api/claude/sessions/:id/terminal`.
- Claude: a session in a terminal shows its **model, effort, permission mode and how full its context is** below the
  message box; clicking the ring gives the tokens. Model, effort and context are those of Claude's last answer, the mode
  of a session in tmux is the one its window shows. API: `GET /api/claude/terminals/:id/context-window`.
- Claude: **change model and effort** from one menu, also while Claude works. For a session in tmux SparkMan picks them in
  the list `/model` opens in its window, for that session only: the default for new sessions stays as it is. API:
  `GET /api/claude/terminals/:id/models`, `POST /api/claude/terminals/:id/model`, `POST /api/claude/sessions/:id/effort`.
- Claude: **change the permission mode of a session in tmux** from the row below the message box, also while Claude works:
  Manual, Accept edits, Plan or Auto, whichever its window offers. Bypass can only be set in the terminal, and nothing is
  changed while Claude waits for an answer. API: `POST /api/claude/terminals/:id/mode`.
- Claude: the **pictures Claude looked at** are in the chat, small, below what it did; a click opens the whole picture. The
  pictures of messages in a terminal are shown, too, instead of just how many there were.
- Claude: the **commands and skills of a session in tmux** show up after a `/` in the message box, as Claude Code lists them
  for its login and folder, plus those only a terminal has, such as `/plan` and `/rewind`. What `/btw` answers beside the
  chat is shown on the page, too. API: `GET /api/claude/terminals/:id/commands`.
- Claude and Codex: a **new message box**, one rounded field with the attach button, Stop and Send inside. Login,
  permission mode, finished subagents, model, effort and context are in a row below it instead of a bar above the chat,
  and **Show thinking** is in the model menu. Where a session in a terminal runs, and the command that attaches to its
  tmux window, are behind the first button of that row.
- Claude: sessions here run **the Claude Code installed on the host**, the one its terminals use, instead of the older copy
  inside the Agent SDK, so they know the same models and context sizes. `SPARKMAN_CLAUDE_BIN` names another one.
- Claude: **subagents**. Those at work are named above the chat, in the session list as a count, and each can be opened to
  read its task and everything it says. A permission request says which subagent asks, and one subagent can be stopped
  without stopping the others.
- Claude and Codex: **attach any file**, up to 10 per message and 25 MB each: pick them, paste them, or drop them on the
  chat. They are kept in the data folder of the host, and the agent gets their paths. Photos that are too large are made
  smaller instead of refused, and sent pictures show in the chat.
- Claude: **choose the login**. A host with several Claude Code logins (`~/.claude` and any `~/.claude-<name>`) offers them
  when you start a session, each with its plan, organization and address, and the session list says which one a session
  uses. An open session can move to another login and goes on with the same conversation, when both keep their history in
  the same folder; it can't while Claude is working. API: `GET /api/claude/profiles`,
  `POST /api/claude/sessions/:id/profile`.
- Cooling: **the GPU temperature of every node side by side**, shelf by shelf, over 15m, 1h, 6h, 24h or 7d. The charts share
  one scale, and each has the average of all nodes as a gray line with the part above it shaded, so a node that runs
  hotter than the rest stands out. Each shows its reading now, and its average, highest reading and average GPU power
  over the range; pointing at one chart reads all of them at that moment. API: `GET /api/fleet/temperatures?range=`.
- **Storage page**: the hosts in the site config's new `storage` list, read-only over SSH. Each ZFS pool with its state,
  free space, last scrub or running rebuild and whether the host's NFS server answers, and every drive with its errors,
  temperature, SMART result and time powered on. The NFS check never touches a mount, so it can't hang on a storage
  host that is gone. Five new alerts: storage not answering, a pool that isn't healthy, one that fills up, a drive with
  errors and a hot drive. API: `GET /api/fleet/storage`. Needs OpenZFS 2.3 or newer there; see the README.
- Jobs: **progress and time left**. A job that writes one file per finished item says which files to count
  (`pnpm job run --progress '/evals/atlas/*/result.json' --total 89 …`), and the page shows "38 of 89", a bar, when the
  last result came in and how long is left. The time left is a range around the pace so far, from 5 results on; replayed
  over 44 finished benchmark runs, the real end was inside it 80% of the time. It turns amber when no result has come for
  over twice the longest wait before it. `pnpm job set <id> …` adds or changes this for a job that is already running,
  `--step` says what it is doing now, and `pnpm job list` shows the progress too. Result files and logs can be on a
  network mount: if it goes away, the page says so and the rest of SparkMan goes on as before.
- Jobs: each job has its own page, with its progress, its log and its command. The log is the one the command writes itself
  (`--log`, or found in the command line), with a switch to what the command printed; before, a job whose output went to
  a file of its own showed an empty page.
- Deployments: a page for each deployment, opened from its name (or a launcher's, running or not) and from the node page.
  Tiles and charts over 1 h, 6 h, 24 h and 7 d for tokens per second, requests running and waiting, KV cache in use,
  prompt cache hits, drafts kept (speculative decoding) and time to first token, and a list of failures: requests
  failed, refused, dropped by the client and preempted, with when they happened. It comes from the engine's own
  metrics (vLLM, SGLang and TensorFold), read every 15 s and kept for 30 days from this version on, so traffic that
  skips the gateway counts too; a value an engine doesn't report shows a dash or no chart, not 0. API:
  `GET /api/fleet/deployments/:id/metrics?range=`.
- Alerts: the numbers in every rule can be changed with **Edit** on its row (temperatures in °C or °F, whichever you use):
  the GPU, NVMe, disk and memory limits, how long a condition must last, missed switch polls, fan stall duty and the
  quiet time that clears an Xid. A changed rule shows its default beside it, open incidents and the activity feed
  record the change, and **Use defaults** puts it back. A node shows as degraded from the GPU rule's temperature on.
  The limits time alerts only: how the fans react to heat, a lost probe or a silent controller stays as it was. API:
  `POST /api/fleet/rules/:id` also takes `limits`.
- Alerts: two rules for RDMA errors on the ConnectX-7 ports, which the link and traffic readings never showed. **RoCE
  packet loss** opens when a port's loss counters (sequence errors, skipped ACKs, ACK timeouts, bad checksums, transfers
  given up) rise by 10 within 10 min; **RoCE receiver not ready** when messages without a receive buffer and the
  retries they cause rise by 100. The incident names the port and the counters. Read from the driver every 30 s.
- Network: the node table has each node's **RDMA errors since boot** by port, 0 when there are none and a dash when the
  node doesn't report the counters.
- Benchmarks: a second decode speed, **prose at temperature 1**, beside code at temperature 0. The speed suite measures it
  at 1, 2 and 4 streams after everything it already ran (75 rounds instead of 66), and the leaderboard's Speed tab, a
  build's page, Compare and the site table show it. Code at 0 is where drafted tokens are easiest to guess, so prose at 1
  says more about chat on an engine that drafts. Ranks still go by code. Builds show a dash until their speed suite runs
  again.
- Benchmarks: Quick benches' Decode takes a **temperature** (0 to 2) and **thinking** on or off; both were fixed at 0 and
  off, which stay the defaults. Results, history and the copied text name them.
- Benchmarks: **Showcase**, a live demo of one model under load. It streams up to 32 prompts at once (prose,
  structured output, code, a mix, or your own) and shows each in its own card as it arrives, with that stream's tok/s,
  token count and time to first token. Above the cards: all streams' tok/s now and over the run, the peak, total
  tokens and median time to first token. Requests go straight to the engine (with its engine key) or through the
  gateway with SparkMan's benchmark key. Options: max tokens per stream, temperature, thinking, and **Run every stream
  to max tokens** (`min_tokens` and `ignore_eos`, dropped once if the engine refuses them). A run nobody watches for
  20 s stops; the last 10 runs stay viewable until SparkMan restarts. API: `GET/POST /api/fleet/showcase`,
  `POST /api/fleet/showcase/:id/cancel`, `GET /api/fleet/showcase/:id/stream` (SSE).
- Logs: click a line's level, service or host to filter to it, or Shift-click to hide it. The detail pane's fields and
  attributes have the same filter and hide buttons, and the chart legend's levels toggle a level filter.
- Logs: a filter sidebar (a **Filters** sheet on narrow screens) counts lines per level, host, service and source for
  the current search. Each field's counts ignore that field's own filter, so other values stay visible. Click a value to
  show only it, Shift-click or its minus button to hide it.
- Logs: drag across the chart to zoom to that span, with **Zoom out** and **Clear**; **Custom** takes any start and end
  time. The span is kept in the address (`from`, `to`), so it can be shared.
- Logs: **Load older lines** pages back past the first 200, and pauses Live while you do.
- Logs: the search box suggests field names as you type, then that field's known values after `key:`. Arrow keys
  pick a suggestion; Tab or Enter inserts it.
- Logs: saved searches. **Saved** names the current search and range, and lists saved ones to apply or delete. They
  are stored on the server and shared by everyone who signs in.
- Logs: **Visualize** marks message patterns not seen in the 24 hours before the window as **new**, with a **New
  only** toggle.
- Logs: windows older than the stored week are read from the log archive (`SPARKMAN_LOG_ARCHIVE`), at most 7 days of
  it per search, with a note saying which span and how many files were read. A slow or hung archive is skipped after
  10 s.
- Logs: the chart's **Incidents** count opens a list of those incidents (severity, node, start and end, open or
  resolved). Picking one, or clicking its shaded band on the chart, shows the logs from five minutes before it started
  to two minutes after it ended, filtered to its node when it has one, with a **Details** button for its timeline and
  **Clear** to go back. Hovering the chart names the incidents under the pointer. An incident's **View related logs**
  on the Alerts page now opens that same window.
- Launchers: engine API keys, for engines that refuse to listen beyond loopback without one. With **Engine API key**
  on, SparkMan makes one key per launcher (kept in a 0600 file in the secrets folder, `SPARKMAN_SECRETS_DIR`, default
  `secrets/` beside the site config), writes it 0600 on the head at each start over SSH stdin, and passes its path
  to the start script as `SPARKMAN_ENGINE_KEY_FILE`. Status polls, the token-counter scrape, the gateway, the quick
  benches and the full suite send it (tool-eval and Tier 2 get it through the environment, never as an argument);
  the full suite's AIPerf load step is skipped for such a launcher. The key never appears in the databases, the route
  table, API responses, the activity feed or logs; the launcher shows only whether it has one. **New engine key…**
  replaces it while the launcher is stopped. Clients still use gateway keys; their credentials are never passed on.
- Gateway: the OpenAI Responses API (`POST /v1/responses`), for Codex, which no longer speaks Chat Completions. Same keys,
  model scopes and failover as the other routes; usage and time to first token are recorded. Chaining on a stored
  response (`previous_response_id`) is not supported. The Codex snippet now uses `wire_api = "responses"`.
- Benchmarks is now a historic leaderboard of every build measured: ranks shared when 95% intervals overlap (as
  arena.ai ranks), tabs for Overall, Coding, Reasoning, Tool use and Speed, filters (base model, engine, Spark count,
  Spark group, ours or community), Ran and Sparks columns, organization logos, a score-vs-speed chart with its
  frontier, a page per build (scorecard with intervals, when and where each test ran, speed with settings, history)
  and a Compare view (deltas, exact sign tests, no winner named without shared tests). A Tier 2 lead is marked only at
  p < 0.006 against the next build, a speed lead only at 3% or more. Every number names its source file or stored
  result on hover. Historic builds come from a seed file in the fleet database folder (`bench/seed.json`, with
  `bench/site-hosts.json` for which nodes ran what); logos are cached in `logo-cache/` and the page never calls
  Hugging Face. The existing benches are under Quick benches, and links that name a node or bench kind still open them.
- Compare › Copy as site table: the comparison as an MDX table in the form the research site's papers use
  (`<Tbl>` with a caption that carries the suite, sampling, builds and speed settings; numbers right-aligned; only tests
  every build ran; `<Best>` only where a lead passes the same rules as the page).
- On phones, a build page's speed settings read left-aligned under their label.
- Benchmarks › Run suite: "Run full suite" on a launcher with a library model. SparkMan copies and checks the model,
  starts every idle replica (launchers with the same library model, script and folder), checks they give the same
  greedy reply, runs the speed suite (the engine playbook's: decode at 1/2/4 streams × temperature 0 and 0.7 × prose,
  code and count, cold prefill 2K/8K/32K), the exact, reuse and needle gates, quick quality, tool eval, a load sweep
  with AIPerf, and Tier 2 spread over the replicas and paired with a chosen build, then stops what it started. A
  failed gate keeps Tier 2 from starting. The live view shows each stage's progress, hosts and an ETA from past runs;
  the run is also on the Jobs page, results land on the leaderboard with their settings, and a run cut off by a
  restart can be resumed. Tier 2 needs `SPARKMAN_EVALS_DIR` and `SPARKMAN_EVAL_USER`, the load step
  `SPARKMAN_AIPERF_BIN`; without them those stages say why and are skipped. The demo mode simulates a run.
- The install and eval playbooks point at Benchmarks › Run suite and say how to use it.
- A °C/°F toggle for every temperature on screen: in Settings › Appearance beside the theme, in the Cooling page
  header, and in the command menu. It is a display preference kept in this browser (like the theme) and switches the
  page live; the server, API, database, alert rules and fan curves stay in °C. Node cards, node charts, the rack
  picture, the fan and rack fan cards, the cooling charts, status lines and switch health all follow it. The fan curve
  and rack-air curve editors show and step in the chosen unit and save exact °C; points you don't move keep their °C.

- Cooling: fan history is kept in the fleet database like node metrics (2 s samples for a day, minute averages for 30
  days), so the charts carry on across a restart: each fan's speed and RPM, the hottest box and which box it was, and
  the rack fan's speed, RPM and rack air. The cooling charts offer 15m, 1h, 6h, 24h and 7d. A failing database write
  is logged and never holds up fan control.

- Cooling: the rack fan on the page as what it is. The rack picture shows its four 120 mm fans on the rack's roof
  (spinning with its RPM, with duty and RPM) apart from the zone fans, and the rack-air probe's reading. The Rack fan
  card shows the hardware, its controls together, and the probe's reading with a 15 min / 1 h rack-air history. The
  bottom chart (now "Fan speed and temperatures", with a legend) adds the rack fan's speed and rack air, and the header
  reads e.g. "Rack fan 37% · rack air 23.9 °C".

- Cooling: the rack fan, a separate channel on the fan Pico (PWM GP14, tach GP15) for fans on the rack's roof, with
  its own card apart from the front fans. It runs at a fixed speed (default 40 %), or on its own rack-air curve once a
  DS18B20 probe (GP13) has reported. In that mode a probe that stops reporting runs it at 100 % and raises a "Rack probe
  lost" alert; a stalled rack fan raises the front fans' stall alert. Pico firmware 0.2.0 adds the channel, the probe
  and the rack fields in its report, keeps `{"duty":[…]}` working, and reads the rack tach from the ends of real lows
  (a splitter ties several tach lines together). With older firmware the card says it needs 0.2. `PUT
  /api/fleet/cooling/rack` sets the mode, fixed speed and curve.

- Install playbook: §3 now places models by giving the launcher a library model (SparkMan copies and checks them);
  a hand copy checks against the entry's hash list; a new step makes the hash list after a download; how to free
  space with `models:clean`.

- `models:clean`: archived launchers no longer keep a folder (archive a launcher to let its copies go); a launcher's
  recipe search now follows the scripts and folders its scripts name (so model paths set in a recipe elsewhere on
  the node, and Hugging Face ids in `${X:-org/name}` defaults, keep their folders); a folder holding only part of a
  library entry is labeled "subset of <entry> (k of n files)" and never counts as a SparkMan copy.
- `pnpm -s models:clean --node <id> [--dry-run | --apply] [--free <GB>]`: lists a node's model folders (`~/models`,
  the Hugging Face cache, the folders its launchers' recipes name; `--scan-home` for the whole home folder) with their
  size, the bytes removing each would really free (hard links counted), the library entry each matches and what uses
  it. A folder is removed only if a full sha256 of every file on the node equals a library hash list, no launcher on
  that node names it (model field or recipe), no running container mounts it, and it holds no `.sparkman-keep` pin.
  `--apply` re-hashes everything first and re-checks each folder right before removing it.
- Launchers can serve a model from a shared models library (`library` in the site config: the library host, its
  sha256 lists, and the read-only mount SparkMan copies from). Pick the entry in the launcher form; each start copies
  what a node lacks (new folders land as `.part` and are renamed after the check), checks every file's sha256 on every
  node, 8 at a time, and only then runs the start script with `SPARKMAN_MODEL_DIR` set. A copy that would leave less
  free space than the floor (`minFreeGB`, default 200 GB; per node in `minFreeGBByNode`) or a file that fails the check
  stops the start and says which node and file. The launcher row shows the copy (bytes, rate, node) and the check;
  **Copy model to nodes** in its menu copies and checks without starting, and repairs files that fail. A launcher
  copying its model holds its nodes; Stop cancels the copy. `GET /api/fleet/library` lists the entries.

- Lenovo ThinkStation PGX nodes, recognised from the DMI vendor and product version (their DGX_PLATFORM is a bare
  machine type), with their own faceplate.
- Deployments → Launchers: a search box (name, notes, folder, node), state and node filters, sortable Launcher,
  Nodes, State and Last started columns (newest first by default), and Archive / Unarchive in each launcher's menu.
  Archived launchers collapse into an Archived section below the table and can still be started. Last started is
  filled in from the activity log for launchers that existed before it.
- API keys can be limited to chosen models, set when the key is created or later from **Edit** on the Keys page.
  A limited key's `/v1/models` and registry list only its models, and any other model answers 404 as if it weren't
  served (recorded in usage as "not in key scope"). Existing keys keep access to every model.

### Changed

- **Settings** are arranged anew: General, Notifications, SparkCode, Gateway, Sparks and About. The list of sections says how
  each one stands, such as how many updates there are. On a phone it is the first thing you see, and a tap leads into a
  section. SparkCode has one card for each machine with its agents, and *Update* also for SparkMan's helper there. Links to
  the sections from before still work.
- SparkCode has a **layout for phones**. One row stands above the list and above a conversation, instead of three, and the
  conversation has the whole width. What an agent asks stands **right above the message box**, with large buttons. The empty
  message box is one line and grows when you tap it. Model, mode, login, context and plan usage open from the bottom edge.
  Prompts, *New session*, tmux, the session's details, its login, *Rename* and the search are behind the three dots at the
  top. On an iPhone the top row, the message box and the row below it stay in view above the keyboard.
- Benchmarks: a full suite no longer waits for GPU load that came from its **own project**. It still wants 15 quiet minutes on
  a node, but time in which launchers of the same project ran there doesn't count, nor does the load of the project's
  finished jobs. All other load counts as before. Launchers have a **Project** for this (`project` in the API; without one,
  only the launcher's own earlier runs are left out), and jobs say which nodes they use with `pnpm job run --node <id>`.
- Gateway: when a model has several copies, a request goes to the **freest one**. The gateway asks each server how busy it is,
  so it also sees requests that went straight to a server; it used to count only its own, and could pick a full copy while
  another had nothing to do. A conversation stays with the copy that has already read it until it would have to wait there.
- Claude and Codex: on a phone or tablet the **keyboard stays away** when a conversation opens, until you tap the message box.
- Claude and Codex: the top of the page says who **needs you**, and a click goes there, instead of counting the sessions in
  SparkMan and in terminals. On a phone, a dot on the way back to the list says that another session needs you.
- Claude and Codex: what the agent did between two things it said is **one gray line** now, such as “Edited 2 files, ran 4
  commands · 1m 14s”, instead of a box per command. A click shows the steps with their times, another one the full command
  and its output. What runs right now stays visible, and commands without a description are named by the programs they run
  and the files they are about.
- Claude and Codex: the list after a `/` has all commands instead of the first eight, and Enter sends a command the list
  doesn’t know as it was typed.
- Claude and Codex: **the chat is faster**. A message shows the moment it is sent, and comes back into the box when it
  can't be delivered. A session in a terminal is followed five times a second instead of once, and when Claude starts to
  work, asks something or gets done, the host says so at once. Long chats open several times faster, because only their end
  is drawn until you scroll back, and a chat you were in before is there right away. The chat stays where you are reading
  when something new arrives, with a button to the latest message.
- Claude and Codex: **more room for the chat**: one low row at the top instead of the large title, on a phone with the
  session's name. Finished subagents no longer take a row of their own. A command shows what Claude says it is for; the
  command itself is one click away.
- The console sends its pages and data compressed, and the browser keeps the files that only change with a new version, so
  every page loads faster over a slow connection, and a new version shows without a hard refresh.
- Claude and Codex: the address in the page header is gone. It was your SparkMan sign-in, but looked like the account Claude
  runs as. It is still under Settings → Claude & Codex.
- **The Claude page is at `/claude`** (it was `/agent`), beside `/codex`, and its API at `/api/claude`. The old addresses are
  gone and don't forward, so `/agent` is free for something else; change your bookmarks. In Settings the section is now
  **Claude & Codex**. When you update, rename these in the settings file: `SPARKMAN_AGENT_CWD` is now
  `SPARKMAN_SESSION_CWD`, `SPARKMAN_AGENT_MODE` `SPARKMAN_CLAUDE_MODE`, and `SPARKMAN_AGENT_MODEL` `SPARKMAN_CLAUDE_MODEL`. The
  server warns at the start when it finds an old name. Sessions are kept in `~/.sparkman/host-sessions` unless
  `SPARKMAN_DATA_DIR` says otherwise: move the old `agent` folder there to keep them.
- **Deployments: a new page with two tabs.** **Running** has every node once, with the model on it and who uses it: people and
  tools by the name of their API key (requests in the last hour, when the last one ended), a job on this host with its
  progress, SparkMan's own benches, or requests that skipped the gateway. Beside that, its speed over the last hour and
  how long it has been up. A model that is being copied, starts, stops, went down or failed says so in its row, with
  **Start again** and **Clean up** after a failure. Nodes without a model are listed as free, busy (memory in use though
  no launcher runs there) or away. **Launchers** has what isn't running: what can start now first, then what needs a node
  that is in use, and by what. Launchers that run the same script on other nodes share a line, and **Start on** picks the
  place. Search looks in names, notes, folders and nodes.
- Deployments: the **Stop** question names who loses the model: the job using it and how far that is, or the API keys that
  called it in the last hour. Starting a launcher on a node that also runs Ollama, or that is busy already, now asks
  first.
- Deployments: a launcher's page shows where it can run, its setup and its notes, whether it runs or not. Deployments that
  SparkMan didn't start have no Stop button; it never worked for them, except for llama-swap, which keeps it. API:
  `GET /api/fleet/deployments/use`, and `stoppable: false` on those deployments.
- Jobs: running jobs are on top with their full names, finished ones below with a search and filters by project and result.
  A job that someone stopped (Ctrl-C, SIGTERM or a hangup) shows as **stopped**, not as failed. `pnpm job list` has the
  new state and a progress column, and puts running jobs first. API: `GET /api/fleet/jobs` returns the running jobs and the
  newest finished ones that match `text`, `project` and `state`, up to `limit`, instead of a list of every job;
  `/jobs/:id` and its stream take `source=log|output`. Old links to a job still work.
- **Quality runs are scored by sparkDash's scoring v5** (was v4; the questions, suite v2, are the same). Reasoning answers
  with two numbers may carry a unit on either ("109 dollars, 31 dollars"), and LaTeX `\(...\)` or `\[...\]` around an
  answer no longer fails it, so a model can score higher than the same replies did before. Each run keeps its scoring
  version, and results name it.
- Updated `hono` (4.13.28) and `@hono/node-server` (2.1.13), which serve the console and the gateway, to releases with
  published security fixes. Two of the problems reached the console, for someone signed in: a `HEAD` request to a live
  stream left it running on the server, and a message sent in very small pieces took far more memory than its size. A
  request whose path holds a raw backslash or an encoded `..` now gets a 400. The console takes the update at its next
  restart, the gateway at its own.
- Updated `body-parser`, `qs` and `undici` to releases with published security fixes. They come with the `shadcn` tool and
  the Claude Agent SDK; SparkMan's own servers don't load them. Run `pnpm install` when you update.
- Alerts: ongoing incidents list first, then the latest resolved ones, 10 rows in all, with **Show all** for the rest, so
  the rules are no longer below hundreds of old incidents. An incident that isn't about one node (a fan, a switch) has a
  dash for its node instead of "gateway".
- Node charts: each line is an average, and a band behind it now runs from the lowest to the highest reading in that
  step, with both in the tooltip, so a short peak no longer disappears on the longer ranges. Minutes keep their lowest
  and highest reading from this version on (the last day's are redone at the first start); older minutes have only
  their average, so the band is narrower that far back. CPU, which is stacked, and disk usage have no band.
- Logs on phones: the search gets its own row and the other controls fit on one row below it (a time-range menu,
  icon buttons for Custom, List, Visualize, Saved and Filters). Tapping a line opens it full width, with the service
  moved out of the crowded header. On touch screens a row's fields open the line rather than filtering (the detail
  pane has the filter buttons), the Filters sheet shows each value's hide button, a finger drag across the chart zooms
  in, and the chart is shorter.
- Benchmarks: the leaderboard, compare view, build pages, run form and suite stages call the benchmark set the **ZR
  Eval Suite** (was "Tier 2"), e.g. "ZR Eval overall" and "ZR Eval Suite 2026.11-2". API and stored kind names
  (`tier2`) are unchanged, so existing results and links keep working.
- Logs: **Visualize** counts patterns over the whole window on the server, not just the 200 lines listed, and shows
  each pattern's service and when it was last seen.
- Launchers: the menu action that copies and checks a launcher's library model without starting it is now **Copy
  model to nodes** (was "Deploy model (copy and check)"). The launcher row shows that state as "copying", and the
  hash-check error, the cancel and restart notes, the toast and the activity lines name the copy the same way. The
  API route (`POST /api/fleet/launchers/:id/deploy`) is unchanged. The launcher menu is wide enough to keep each
  action on one line.
- Deployments: **Add launcher** is now the one way to put a model on the fleet.
- API keys: the rate limit is optional and new keys default to none. It's a number you type (1–100,000 requests
  per minute) instead of a choice of 60–600, and **Edit** changes it on an existing key; the change applies to the
  key's next request. The keys table gains a `models` column, added
  automatically on start. Restart `sparkman` and `sparkman-gateway` together: a gateway that hasn't restarted
  ignores a key's model limit.

### Removed

- Settings: *Default model*, which only changed the examples on the Endpoint page, and the old *Log retention*, which did
  nothing.
- Deployments: the **Deploy model** button and sheet, the built-in five-model catalog behind them, and the path where
  SparkMan started one of those models itself with vLLM on one node (downloading it from Hugging Face). `GET
  /api/fleet/catalog` and `POST /api/fleet/deployments` are gone. Servers found running on nodes and launchers are
  unchanged. The old `managed_deployments` table is no longer read or created; an existing one is left as it is.

### Fixed

- When a Spark gets short of memory and its model is stopped for it, SparkMan says that on the Deployments page and in the
  activity list, with how much was left, instead of "Stopped answering".
- SparkCode: the model list has a group for **OpenAI's models**, which stood under *Others* with the logo of the agent, and
  begins with the agent's own models. The plan table names Grok's plan.
- SparkCode: *Allow a retry* did nothing for a command that auto mode had blocked in a subagent, because Claude Code's own
  list doesn't have those. Claude now gets a message in your name that allows exactly this command. When something is in
  the way, the reason stands next to the button.
- Settings on a phone: a long login no longer runs into *Sign out*.
- A phone no longer rings for an answer in the conversation that is open on it. An iPhone says that its page isn't in use
  until somebody taps it, and SparkMan believed it. It now also tells the host at once when what it hears about is on
  screen. An answer you read on a computer while the agent still had something running in the background rang, too.
  New API: `POST /api/notices/seen`.
- Buttons and toggles show when you point at them and when you press them, on every surface. In the dark theme, buttons in
  dialogs and menus had the color of what was behind them. The pointer is a hand over whatever can be clicked.
- A message in the corner can be clicked while a dialog is open, and the dialog stays open.
- SparkCode: text selected in a conversation or a document **pastes cleanly** into Outlook, Word and other programs: without
  the colors of the page, with room between the paragraphs, and with the numbers of lists. *Copy message* does the same.
- SparkCode: a **download** says how far it is and when it is there, and more clicks on it meanwhile don't download it again.
- SparkCode: what auto mode blocked no longer piles up below a long conversation. Messages sent while Claude was at work
  didn't count as an answer, a busy session showed all its subagents had been refused in the last day, and *Hide* was
  forgotten when the page was loaded again.
- SparkCode: a step without a description is named after the programs it runs. Words of a filter inside a command in quotes,
  such as `"$(ssh … 'docker ps | grep -vE "^(web|mail)"')"`, were taken for programs.
- SparkCode on phones and tablets: **Return starts a new line** in the message box, and the arrow button sends. With a
  keyboard attached, Ctrl or Cmd+Return sends as well. On a computer, Return still sends and Shift+Return is a new line.
- SparkCode on phones and tablets: the on-screen keyboard no longer comes back by itself when you return from another
  app. It opens when you tap the message box.
- SparkCode: a Claude session in tmux that asks for **something to paste**, such as the code of `/login`, has a field for it and a
  button that opens the sign-in page. Only its options and a few keys were there before. API: `field` and `link` in the screen
  of a session in tmux, `key: "write"` in its answer.
- SparkCode: a folder that one agent writes down with a slash at its end is no longer listed twice in *New session* and in
  the list by project.
- omp: the first message in a fork of a session that is open in tmux goes to the fork. It went into the window of the
  conversation the fork comes from.
- **Models from the library start again when the library holds very large checksum lists.** SparkMan read every list whole and
  stopped with "maxBuffer length exceeded"; now only the names of weight files are read.
- Antigravity: **Open in tmux** failed with "command too long" once many approvals were saved in its settings. The settings
  for the start now go through a private file.
- In dark mode the row under the pointer, or picked with the arrow keys, can be seen again in the search, in the saved prompts and
  in omp's list of models: it had the color of the list itself.
- Claude: *To tmux* keeps the permission mode *Default*. The session went on there in the mode of the user's own Claude Code
  settings, which can be one that asks less.
- Claude, Codex and omp: a numbered list in an answer that doesn't begin with 1 keeps its numbers. An answer such as "57."
  stood there as "1.".
- Launchers: the check of the model files before a start no longer leaves them in the Spark's memory. The GPU shares that
  memory, and an engine started right after the check could find too little of it free and stop with an out-of-memory error.
  The engine now reads the files from the disk again, so a start can take longer than one that found them in memory.
- Claude and Codex: in a narrow window, the facts next to the page's name no longer run out of their row; those that don't fit
  are left out.
- Claude and Codex: long lines of plain text in a box go on below instead of running out of it; code and columns keep their
  lines. The first line of a box without a language no longer sits one character too far right.
- Launchers: when the engine key can't be written on a Spark, the start says which folder is in the way and whose it is,
  instead of only "exit 1". Docker leaves such a folder behind when a container mounts a key file that isn't there, for
  example on the second Spark of a launcher: SparkMan writes the key on the first one only.
- Claude: a session in tmux where somebody goes back through earlier messages with the arrow keys can be written to from
  the page. It was shown as if something was open in the window that had to be closed first.
- Claude, Codex: what is typed right after a saved prompt or an earlier message came into the box stays in order. On a
  busy computer the cursor could jump back in the middle of a word.
- Claude: a long session in a terminal always shows at least as much as came after your last message. When Claude had worked
  on it for long, the page could begin after that message, and no scrolling led there.
- Claude: a session no longer says "Working…" for good after Claude read a second message in the middle of its turn. Such a
  message now stands in the chat as waiting until Claude reads it, not as if it had been read at once.
- Codex: **Always allow this session** counts for the whole session. It only approved the one request.
- Claude and Codex: a chat stays at its latest message when the message box grows or shrinks with what is typed.
- Claude: reloading the page, or opening a direct link, in a session in a terminal no longer looks for it among SparkMan's
  own sessions first, which failed before the right one opened.
- Deployments: requests **running, waiting and preempted** count only what clients sent. TensorFold can also queue tasks of
  its own (after each chat reply it prepares the conversation's next turn while idle) and reports them as requests, so a
  server nobody was using could show thousands waiting. They now show apart, as "background".
- Gateway: when an engine dies in the middle of a reply that isn't streamed, the client gets a 502 that says so, and the
  request is recorded as failed. It used to get an empty reply with status 200, which looked like an answer.
- Deployments: after a restart of SparkMan, or one missed reading of an engine, tokens per second shows a dash until it is
  known again. For up to a minute it showed 0 and said the engine had no token counter.
- Quick benches: no empty badge for a deployment whose quantization isn't known.
- Alerts: an open alert about a switch or a fan closes when the problem is over, also after the switch or fan got another
  name in the site config. It used to stay open.
- Benchmarks: **Compare runs** no longer pairs quality runs that had different questions or scoring rules (suite v1 with v2,
  scoring v4 with v5), where item 12 of one isn't item 12 of the other. It says how many runs it left out. Items one run
  couldn't score (a failed request, a reply cut off before its answer) are left out of the pairing and counted; they used
  to count as wrong. Runs from before this version stored them as wrong and still pair that way.
- Alerts: turning a rule on or off moves its switch right away; the page kept showing the old state until it was
  reloaded. On phones the switches no longer draw their knob outside the track.
- Launchers: on a laptop-width screen the table no longer runs past its card, which hid when a launcher was last started
  and its Start, Stop and menu buttons.
- Deployments: a drained node's engine is still read, so its tokens per second and queue can be watched running out.
- Charts: a step with no neighbors shows as a dot; it used to draw nothing.
- Usage: prompt tokens TensorFold served from its prompt cache are counted. SparkMan read them under a name current
  builds don't publish, so their whole prompt showed as prefill, the cache-hit rate read too low and the cloud
  equivalent too high. Usage already stored keeps its old split, so ranges that reach back before this version still
  show it.
- Benchmarks: the Leaderboard / Compare / Run suite / Quick benches / Showcase tabs stay in one place on every view, on
  their own row under the title. Quick benches used to push them from the header down into the page, so the menu
  jumped when switching views. On phones the tabs come right under the title and scroll to keep the current one in
  sight.
- Benchmarks: Quick benches' **Target** picker sits beside the Decode / Prefill / Quality / Tool Eval tabs, above the
  settings it applies to, instead of alone at the top right of the page.
- Page headers: their controls stay within the page on phones (the Benchmarks tabs scroll instead of widening the page).
- Logs: with one incident on the chart, its label no longer runs over the tallest bars.
- Logs: the chart drew each bar centered on its bucket's start, so the first bar hung half a bucket past the chart's
  left edge and outside an incident band covering the whole window. Bars now span their buckets.
- Launchers: a failed start no longer turns "serving" because some other server answers on its port. Editing a failed
  launcher's nodes, scripts or port sets it back to idle, and a launcher can't claim a head and port another launcher
  is already serving from.
- Network: a MikroTik switch's uplink no longer shows another MikroTik on the same fleet switch as its peer; ports
  are named by their LLDP neighbour first.
- Launchers saved before capabilities existed listed without them, which broke their Edit form.

- Updates: a node with only firmware pending (a BIOS, an embedded controller) reads `→ 3 firmware updates`, not
  `→ latest packages`; with both pending it reads `→ latest packages + firmware`.

## [0.2.0] - 2026-11-29

### Changed
- **Quality bench runs on suite v2** (sparkDash v2.91.0, scoring v4). Item selection is seeded differently, so synthetic
  items are new and v2 runs do not pair item by item with v1 runs; v1 runs stay viewable. The reasoning, arithmetic and
  state-tracking categories grow from 40 to 200 items each, QA answers get a 256-token budget, and GSM8K uses the
  Platinum labels (188 items).
- MMLU is no longer on by default (saturated); MMLU-Pro replaces it in the default set.

### Added
- Quality categories **MMLU-Pro** (300), **MATH-500** (500, off by default) and **Tokenizer** (44, off by default).
- Each quality category reports how many items were **unscored**: request errors, disputed references, and replies cut
  off at `max_tokens` before they committed to an answer. These are left out of the percentage, so the count is shown
  beside it. Each quality run records the suite version it used.

## [0.1.0] - 2026-11-14

The first versioned release: the console as it stands after its first week.

### Added
- **Overview, Nodes, Cooling, Network:** the rack drawn from photos, per-node telemetry every 2 s, the Pico-driven fan
  controller with a configurable shelf (`fanShelf`), and both switches read-only (SNMPv3 and RouterOS REST).
- **AI Gateway** (`sparkman-gateway`): one OpenAI- and Anthropic-compatible endpoint routed by model name, keys,
  per-request usage, and traffic that skips the gateway counted from each engine's `/metrics`.
- **Deployments and launchers** for vLLM, SGLang, Ollama, NIM and TensorFold, single-node and ConnectX-7 groups.
- **Benchmarks:** decode, prefill, quality (sparkDash's suite, vendored) and tool-eval, with a McNemar comparison.
- **Logs and alerts:** a log explorer across journald, the gateway, the engines and the kernel; alert rules and
  incidents with timelines; `pnpm logs:rebuild` to repair archived days from the source.
- **Updates:** DGX OS, apt and firmware rollouts ring by ring, as a dry run unless `SPARKMAN_ROLLOUT_APPLY=1`.
- **Jobs:** a live view of long commands started with `pnpm job run`, with history.
- **Claude and Codex** running on the SparkMan host.
- Console accounts with 30-day sessions, and a model-install and a model-evaluation playbook in `docs/playbooks`.
- Licensed under Apache-2.0.

### Fixed
- The log archive no longer loses most of each archived day.
- Quality runs with long-context recall no longer fail at once.
- Cooling no-data handling, the RouterOS certificate pin, parse crashes, session handling and drain (an audit pass).
