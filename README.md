<p align="center">
  <img src="src/assets/brand/sparkman.svg" alt="SparkMan" width="220" />
</p>

<h1 align="center">SparkMan</h1>

<p align="center">
  <strong>Fleet console for the DGX Spark / GB10 rack.</strong><br />
  One front door for AI coding agents, plus telemetry, logs, alerts, staged updates, benchmarks —<br />
  and Claude Code, Codex, omp, Antigravity, Kimi Code and Grok Build running on the host, together on one page.
</p>

<p align="center">
  <img alt="NVIDIA DGX Spark · GB10" src="https://img.shields.io/badge/NVIDIA-DGX%20Spark%20%C2%B7%20GB10-76b900?logo=nvidia&logoColor=white" />
  <img alt="Fabric: ConnectX-7, 200G RDMA" src="https://img.shields.io/badge/fabric-ConnectX--7%20%C2%B7%20200G%20RDMA-76b900?logo=nvidia&logoColor=white" />
  <img alt="Fans: Raspberry Pi Pico" src="https://img.shields.io/badge/fans-Raspberry%20Pi%20Pico-a22846?logo=raspberrypi&logoColor=white" />
  <img alt="Access: Tailscale" src="https://img.shields.io/badge/access-Tailscale-242424?logo=tailscale&logoColor=white" />
  <br />
  <img alt="Node 22+" src="https://img.shields.io/badge/node-22%2B-76b900?logo=nodedotjs&logoColor=white" />
  <img alt="React 19" src="https://img.shields.io/badge/react-19-76b900?logo=react&logoColor=white" />
  <img alt="TypeScript, strict" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white" />
  <img alt="Server: Hono" src="https://img.shields.io/badge/server-Hono-e36002?logo=hono&logoColor=white" />
  <img alt="State: SQLite" src="https://img.shields.io/badge/state-SQLite-003b57?logo=sqlite&logoColor=white" />
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue" /></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png" />
    <img src="docs/screenshots/overview-light.png" alt="Overview: the rack view with live status, stat tiles, alerts and activity" width="900" />
  </picture>
</p>

---

## What's in it

| | |
|---|---|
| **Overview** | The real rack, drawn from photos of the units, with status LEDs, GPU activity and hover stats; or a grid of cards. Live tiles, open alerts and recent activity. |
| **Nodes** | Per-node telemetry every 2 s (GB10 unified memory, GPU, power, thermals, ConnectX-7 traffic including RDMA), processes, inventory, health checks, reboot / drain / diagnostics. |
| **Cooling** | Three 140 mm fans in front of one shelf (the top one unless `fanShelf` in the fleet config names another) on a Raspberry Pi Pico. SparkMan sets each fan from the hottest box in its zone (a drag-to-edit temperature curve plus a load floor that spins up before the heat shows), with manual override, live RPM, history, and a watchdog failsafe on the Pico. Every node's GPU temperature side by side, against the average of them all, shows which one runs hot. A separate rack fan (on the rack's roof) runs at a fixed speed or follows a rack-air probe on its own curve. |
| **Network** | The fleet's switches, read-only: the 10G LAN switch over SNMPv3 and the QSFP fabric switch over RouterOS REST, each drawn from photos of its front panel with every port's live state, and its health, firmware and console cable. Hover a port for its peer, speed, MTU, traffic, errors, drops, pause frames, FEC and module; click it to open the node on the other end. Ports are matched to nodes by the switch's MAC table (LLDP as a fallback), and each node lists its own links, where they land and its RDMA errors. Alerts when a switch stops answering or a node's port runs below speed. |
| **Storage** | The hosts your models and backups live on, read-only: each ZFS pool's state, free space, last scrub or running rebuild, and whether its NFS server answers this host. Every drive with its errors, temperature, SMART result and age. Alerts when a pool isn't healthy, fills up or stops answering, and when a drive has errors or runs hot. |
| **AI Gateway** | One OpenAI- and Anthropic-compatible endpoint routed by model name, deployments (vLLM, Ollama, NIM, SGLang; single-node and ConnectX-7 groups) with who uses each one (people by API key, jobs with their progress, benches) and a page each (queue, KV cache, speed, cache hits, drafts kept, time to first token and failures over time), launchers that run your own start/stop scripts for any engine or multi-node ring and say which of them can start now, usage by model and key with the prompt-cache hit rate (prefill vs cached vs generated), API keys, and connect snippets for Claude Code, Codex and Kimi. |
| **Benchmarks** | Decode (any temperature, thinking on or off), prefill, quality (GSM8K, MMLU, …) and tool-calling benches after [sparkDash](https://github.com/MiaAI-Lab/sparkDash). Benches a node, a tensor-parallel group through its head, or every copy of a model through the gateway with a per-copy breakdown. Quality runs with the same questions and scoring compare with a McNemar test. |
| **Observe** | Log explorer across journald, gateway, engines and kernel (NVRM Xid), with a histogram and incident bands; alert rules whose limits you set, and incidents with timelines; **Jobs**, the long commands started on the host (engine builds, bench runs, quality suites): how far each is, how long it has left, its log as it is written, and a searchable history. |
| **Maintain** | DGX OS, apt and firmware updates rolled out ring by ring with approval; settings. |
| **SparkCode** | One page for the coding agents: Claude Code (Agent SDK), OpenAI Codex (`codex app-server`), omp (with the models you serve yourself), Google Antigravity (`agy acp`), Kimi Code (`kimi web`) and Grok Build (`grok agent stdio`) running **on the SparkMan host**, with real permission modes and approvals, diffs, questions, plans, models, context and plan limits, MCP, skills, plugins of Codex and Kimi, attachments, rewind and fork. Claude Code sessions in terminals can be watched and taken over, and subagents read along with. |

Every page's subtitle is a live status line — open incidents, the hottest node, errors in the last hour, nodes needing updates — instead of a description.

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/claude-dark.png" />
        <img src="docs/screenshots/claude-light.png" alt="Claude Code on the host asking to approve an edit, with a diff" />
      </picture>
      <p align="center"><sub>Claude Code on the host — approve an edit from its diff</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/codex-dark.png" />
        <img src="docs/screenshots/codex-light.png" alt="Codex on the host with a live plan" />
      </picture>
      <p align="center"><sub>Codex on the host — plans, reasoning, tokens</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/benchmarks-dark.png" />
        <img src="docs/screenshots/benchmarks-light.png" alt="Decode benchmark results for a tensor-parallel group" />
      </picture>
      <p align="center"><sub>Benchmarks — decode across concurrency on a TP group</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/node-detail-dark.png" />
        <img src="docs/screenshots/node-detail-light.png" alt="Node detail with live telemetry charts" />
      </picture>
      <p align="center"><sub>Node detail — live GB10 telemetry</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/logs-dark.png" />
        <img src="docs/screenshots/logs-light.png" alt="Log explorer with histogram" />
      </picture>
      <p align="center"><sub>Logs — every node, engine and the kernel in one place</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/deployments-dark.png" />
        <img src="docs/screenshots/deployments-light.png" alt="Deployments across the fleet" />
      </picture>
      <p align="center"><sub>Deployments — what each node serves, and for whom</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/cooling-dark.png" />
        <img src="docs/screenshots/cooling-light.png" alt="Cooling: the top shelf with three Pico-driven fans and their zones" />
      </picture>
      <p align="center"><sub>Cooling — Pico-driven front fans, zoned by box</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/alerts-dark.png" />
        <img src="docs/screenshots/alerts-light.png" alt="An incident with its timeline" />
      </picture>
      <p align="center"><sub>Alerts — incidents with live timelines</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/network-dark.png" />
        <img src="docs/screenshots/network-light.png" alt="Network: the LAN and fabric switches drawn with each port's live state" />
      </picture>
      <p align="center"><sub>Network — both switches, every port and what's on it</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/gateway-dark.png" />
        <img src="docs/screenshots/gateway-light.png" alt="The AI gateway endpoint with its models and connect snippets" />
      </picture>
      <p align="center"><sub>AI Gateway — one endpoint, routed by model</sub></p>
    </td>
  </tr>
</table>

More in [`docs/screenshots`](docs/screenshots) (every page, light and dark).

## Live fleet or simulator

**Live.** On a host with a site config (`/etc/sparkman/fleet.json`), every page is real:

| Area | Where it comes from |
|---|---|
| Nodes, metrics | one SSH stream per box (`/proc`, `/sys`, `nvidia-smi` and the ConnectX-7 ports' RDMA counters every 2 s, their RDMA error counters every 30 s); history in SQLite (raw for a day; averages, lows and highs per minute for 30 days) |
| Inventory, health, reboot, diagnostics | NVIDIA's DGX Spark lifecycle tools (`spark_updatectl`, `spark_diagctl`, `firmware_reporter`, …) over SSH |
| Logs | `journalctl -f -o json` from every box, a week hot, then gzip JSONL to an archive directory (e.g. an NFS mount) |
| Alerts | built-in rules over live telemetry and the kernel log (offline, GPU heat or throttling, Xid, ConnectX-7 link, RDMA packet loss and receiver-not-ready errors, disk, memory, NVMe), the fan controller (Pico offline, a fan stalled), the switches (unreachable, a node's port below speed) and the storage hosts (not answering, a pool not healthy or filling up, a drive with errors or hot); limits set on the Alerts page |
| Updates | `spark_updatectl update check` + fwupd per node; ring-by-ring rollouts (dry run unless `SPARKMAN_ROLLOUT_APPLY=1`) |
| Deployments | discovered llama-swap / Ollama / vLLM / SGLang / TensorFold servers and your launchers; each one's history from its engine's `/metrics` every 15 s, kept 30 days in SQLite (vLLM, SGLang, TensorFold) |
| Cooling | the Pico over USB serial (`firmware/pico-fan`): SparkMan sets each fan and the rack fan every second and reads their RPM and the rack-air probe back |
| Network | the switches listed in the site config, every 15 s: SNMPv3 (IF-MIB, BRIDGE-MIB, LLDP-MIB) or RouterOS REST, read-only accounts |
| Storage | the hosts in the site config's `storage` list over SSH: `zpool status` and `zfs list` every 30 s, `smartctl` every 10 minutes, and a NULL call to the NFS server, which never touches a mount |
| AI Gateway, Usage, Keys | `sparkman-gateway`: one OpenAI- and Anthropic-compatible `/v1`, routed by model, with keys and per-request usage; traffic sent straight to an engine is counted from its `/metrics` and shown as *Direct to engine* |
| Benchmarks | decode, prefill, quality ([sparkDash](https://github.com/MiaAI-Lab/sparkDash)'s suite, vendored) and tool-eval ([tool-eval-bench](https://github.com/SeraphimSerapis/tool-eval-bench)) |

**Simulator.** Without a site config (dev, e2e, the screenshots) the console runs on a deterministic in-browser
simulator.
Areas without a backend show **Not connected yet** rather than simulated data.

The **SparkCode** page drives the agents installed on the SparkMan host, and on [other machines](#other-machines) that have its helper.

## Run locally

Node 22+ and pnpm 10.

```bash
pnpm install
pnpm dev          # UI on http://localhost:5173
pnpm server       # host agents (Claude, Codex, omp, Antigravity, Kimi, Grok) on 127.0.0.1:4100 — Vite proxies /api/folders, /api/claude, /api/codex, /api/omp, /api/antigravity, /api/kimi, /api/grok and /api/prompts
pnpm server:fake  # scripted agents for UI work, no tokens spent
```

| Command | |
|---|---|
| `pnpm test` | unit tests (Vitest) |
| `pnpm e2e` | browser tests (Playwright; builds, then runs the server with fake agents on :5199) |
| `pnpm shots` | regenerate `docs/screenshots` |
| `pnpm build` · `pnpm typecheck` · `pnpm lint` | bundle · route generation + `tsc -b` · oxlint |
| `pnpm start` | production: build, then one process serving the UI and the agent API on :4100 |

## Deploy (Ubuntu)

As root (SparkMan's Claude and fleet SSH key are root's), the installer sets up two system services:
`sparkman` (UI, fleet backend, host agents) and `sparkman-gateway` (the model gateway, its own process so
restarting the console never cuts off a request).

```bash
git clone <repo-url> SparkMan && cd SparkMan
sudo ./deploy/install.sh                          # Node 22+, install, build, install + start both services
sudo cp deploy/fleet.example.json /etc/sparkman/fleet.json && sudo $EDITOR /etc/sparkman/fleet.json
sudo pnpm user:set <name>                         # console account (sign-in turns on once one exists)
sudo systemctl restart sparkman
sudo tailscale serve --bg 4100                                        # https://<host>.<tailnet>.ts.net
sudo tailscale serve --bg --set-path /v1 http://127.0.0.1:4200/v1     # the gateway at …/v1
```

- **Site config** (`/etc/sparkman/fleet.json`, never in git): SSH user and key, the boxes with their rack
  slot and update ring, ConnectX-7 groups (head first), and optionally a dnsmasq leases file and enrollment
  snapshots to fill in addresses, serials and BIOS versions, and the switches for the Network page (address,
  read-only credentials file, the speed a node's port should run at, and optionally the console cable's serial
  device), and the storage hosts for the Storage page. See `deploy/fleet.example.json`.
- **Each storage host** (`storage`: `id`, `host` as `user@address`, and optionally `name`, `sshKeyPath`, `nfs: true` to
  check its NFS server too, and `pools`, so one that isn't imported is noticed) needs OpenZFS 2.3 or newer and the SSH
  key. Temperatures and SMART need `smartctl` as root. For an account without passwordless sudo, a file in
  `/etc/sudoers.d/` can allow exactly that read, with one line per drive (a pattern like `/dev/sd[a-z]` never matches in
  sudo-rs, which newer Ubuntu releases use):
  `admin ALL=(root) NOPASSWD: /usr/sbin/smartctl --json\=c -n standby -i -H -A -l scttempsts /dev/sda`
- **Each box** needs the SSH key with passwordless sudo, NVIDIA's lifecycle tools in `/opt/dgx_spark_management`,
  Docker with the NVIDIA runtime (for deployments) and a firewall that lets the SparkMan host in.
- **Accounts:** `pnpm user:set|remove|list` (scrypt hashes in `/etc/sparkman/users.json`). Sessions are 30-day
  HttpOnly cookies; five failed sign-ins a minute are throttled.
- **Several copies of a model:** the gateway sends a request to the freest one, by what each server's `/metrics` says; a
  conversation stays with the copy that has already read it until that one is full.
- **Gateway keys** are created on the Keys page; clients use `https://<host>.<tailnet>.ts.net/v1` with the key as
  a bearer token (or `x-api-key`).
- **Update:** `./deploy/update.sh`. **Logs:** `journalctl -u sparkman -u sparkman-gateway -f`.
- **Log archive repair:** `pnpm logs:rebuild journal|gateway <first-day> <last-day> …` rewrites whole archived days
  from each box's journal or the gateway's request history, and removes an old file only when every line is covered.
- As a normal user, `./deploy/install.sh` installs one systemd *user* service instead (the console and host
  agents, without the separate gateway service; settings in `~/.config/sparkman`).
- **Fans:** wiring, the serial protocol and the bridge are in [the cooling spec](docs/superpowers/specs/2026-10-09-sparkman-cooling-design.md#6-phase-2-the-sparkman-host--built-2026-11-03).

### Jobs

Long commands started on the SparkMan host go through `pnpm job run`, so the **Jobs** page can show them live:

```bash
pnpm -s job run --name "decode bench 4x" -- bash bench.sh --nodes 4    # or: -- ssh <node> '<command>'
pnpm -s job run --name "Atlas 2x: agent suite" --progress '/srv/evals/atlas/*/result.json' --total 89 \
  --log /srv/evals/atlas/run.log -- bash suite.sh                      # with progress and time left
pnpm -s job set <id> --step "part 2 of 2" --total 120                  # say or change that while it runs
pnpm -s job list                                                       # running jobs, then finished ones, newest first
pnpm -s job tail <id>                                                  # the end of its log, then follow it
```

`job run` runs the command without a shell (stdin closed), appends its stdout and stderr to the job's
`output.log` and mirrors them to the terminal (so it can sit in a tmux window), passes Ctrl-C / SIGTERM / SIGHUP
on to the command, and exits with its exit code. The page has running jobs on top, then finished ones with a search
and filters: done, failed, **stopped** (ended by Ctrl-C, SIGTERM or a hangup) or **lost** (the record says running but
the `job run` process is gone). Each job has its own page, which streams its output like a terminal:
colors stripped, `\r` progress lines overwritten in place, following the end until you scroll up. Each job is
`<jobsDir>/<id>/job.json` plus `output.log`; nothing is deleted automatically. `jobsDir` in the site config sets the
folder (default `/var/lib/sparkman/jobs`, or `SPARKMAN_JOBS_DIR` when the site config doesn't set it). The CLI
reads the same site config as the server, so both agree without the service's environment.

What a job can say about itself, with `job run` or later with `job set` (all optional, kept in `track.json`; the job's
own command can call `job set` without the id):

- `--progress '<files>'` and `--total <n>`: a pattern for its result files, one per finished item, as a full path in
  quotes. Their number is the progress, and their dates give the time left from 5 results on: a range around the pace so
  far, wider when results come in unevenly. Replayed over 44 finished benchmark runs of 30 to 89 tasks, the real end was
  inside it 80% of the time. An amber note shows when no result has come for over twice the longest wait before it.
- `--log <file>`: the log the command writes itself. Without it the page looks for one in the command line
  (`> file`, `tee file`) and offers it beside the output.
- `--step "<text>"`: what it is doing now. `--project <name>`: for the filter; without it, the start of its name.

Result files and logs may be on a network mount: a process of its own reads them, so a mount that went away holds up
nothing else. The page then keeps what it last knew, says that the files don't answer, and tries again every minute. When
a job ends, `job run` writes its result count into the job's record, so files that are cleaned up or written over later
don't change it.

### Installing models

`docs/playbooks/model-install.md` is the step-by-step for putting a model on the fleet (library download, copy,
multi-node prerequisites, first start, SparkMan launcher), written so an AI agent can follow it. Site specifics go
in `/etc/sparkman/site-notes.md` next to the site config, not in the repo.

### Evaluating models

`docs/playbooks/model-eval.md` sets which tests run when (a serving check per deployment, quick quality per build,
a fixed capability suite per model) and how two results are compared item by item.

## The simulator

- 12 nodes, seeded and ticking every 2 s. The top shelf mirrors a real rack, left to right: an ASUS Ascent GX10, four DGX Sparks and two Dell Pro Max GB10s; shelf 2 is placeholder.
- `spark-05` runs hot (an ongoing thermal incident) and one of the Dells has a pending reboot.
- **Settings → Simulator** takes a node offline, disconnects the Pico or stalls a fan, or injects gateway 5xx errors, an Xid storm or failing API requests. State is in memory and resets on reload.

## SparkCode: Claude, Codex, omp, Antigravity, Kimi and Grok on the host

- **One list for all agents.** SparkCode shows the sessions of every agent that is installed, each with its agent's logo. The button beside the logos sorts them by project (the folder they run in), by host or by time; those that need you and those at work stay on top either way. A click on a logo leaves only that agent's sessions in the list. The browser keeps both. Conversations of different agents can stand side by side. `/claude`, `/codex`, `/omp`, `/antigravity`, `/kimi` and `/grok` lead here, to that agent's sessions.
- **Other machines** can be in the list as well, with everything the agents can do here: see [below](#other-machines).
- **New session** asks what to do first and starts with that message, or blank. Any folder of the host can be found by name or typed as a path. The agent, its login, model, how hard it thinks, and what it may do without asking are set below the message, and each agent keeps what you picked last. *Ask several at once* gives the same task to several agents, side by side; they start in the mode in which each asks before it changes something. In tmux, Claude gets the message as soon as it is up, also when it asks about the folder first.
- **Shell commands.** A message that begins with `!` is a command, as in the agents' own programs: `! df -h`. It runs in the session's folder on the session's machine, one at a time per session, and what it prints appears while it runs. When it is done, the agent gets the command, its output (the start and the end of a very long one) and its exit code, and answers. *Stop* ends the command and everything it started; the agent isn't told then. A Claude session in tmux runs it in Claude Code's own shell mode, and everywhere else SparkMan runs it with `bash -lc`, as the account SparkMan (or the helper) runs as. That is **outside the agent's permission mode and sandbox**. There is no keyboard input, so programs that ask for something in the terminal don't work. Sessions that only look things up have no commands. A `!` with a space before it is an ordinary message.
- **Commands that auto mode blocks.** In Claude's auto mode, a check refuses what looks risky. One line below the conversation says what was refused, also when a subagent wanted it; a click shows each command as a whole. *Allow a retry* does what *retry* in Claude Code's `/permissions` does: Claude may run exactly that command once more, right away, and auto mode checks it again. It can refuse it again; then you can still run it yourself with `!`. In a session without tmux, Claude gets that permission as a message from you. It goes away when the command has run, with your next message, or with *Hide*.
- **Claude** uses the Claude Agent SDK with the host's Claude Code login, settings and `CLAUDE.md` files. Permission modes as in the CLI (Default, Accept edits, Plan, Auto, Don't ask, Bypass); `/` commands and skills; model, effort, thinking and context controls; MCP, subagents, background tasks; question and plan-approval cards, and the forms MCP servers ask for; *Don't ask again* saves what it allows where the terminal does, in the folder's `.claude/settings.local.json`; long commands and subagents can go on in the background; rewind files and fork sessions. Sessions started here can look up the Sparks, models, jobs, temperatures and logs in SparkMan with five tools that only read (what log lines say goes to Claude like any other text; keys and passwords are masked where they can be recognized). New sessions can have a fallback model, a token budget and a sandbox for commands. On Linux the sandbox needs `bwrap` and `socat`, and Ubuntu needs [one more step](docs/claude-sandbox.md); the page says what is in the way.
- **Sessions in terminals.** Claude Code sessions running in a terminal of the same user are listed too, and can be read along with, live, from Claude Code's own transcripts. One in tmux can also be written to: messages, files, answers to its questions and Stop go into its tmux window as if typed there, so the same Claude serves the terminal and the page, whichever login it runs as. What somebody left half-written in the window comes back after the message. A session outside tmux can only be taken over: that ends it in its terminal (at once, or when Claude is done) and resumes it here. A new session can start in tmux right away: *New session* asks where it should run, and what Claude Code asks before it is up, such as whether to trust the folder, can be answered on the page. *To tmux* moves a session started here into a tmux window. For both, tmux has to be running already. A session here ends its current turn when SparkMan restarts, one in tmux doesn't. The row below the message box shows the model, effort, permission mode and context of the session. Model and effort can be changed there, for that session only: SparkMan picks them in the list `/model` opens in the tmux window. The permission mode can be changed as well, by pressing Shift+Tab there; Bypass can only be set in the terminal. A new effort counts from your next message. A `/` lists the commands and skills the session has, and what they open in the window shows up here with its keys. Pictures Claude looked at are shown small below its steps. Sessions that ended are listed, too, from the same transcripts, and can be resumed here or in tmux as long as their folder is there.
- **The list of sessions** has those that need you on top, then those at work, then the rest, each with what it asks, does or said last. A green dot means there is an answer nobody has seen here yet. Right-click a session, or hold it on a phone, to rename, pin or hide it. Renaming one in tmux types `/rename` there; for one that ended it adds the same line to its transcript that `/rename` would. Sessions in a terminal outside tmux can't be renamed from here. Pins, hidden sessions and what was seen are kept in `marks.json` in the data folder, for everybody who uses the page.
- **Plan usage** (Claude): the ring at the top shows the fullest limit of the login the open conversation runs as; click it for the limits of all logins. SparkMan asks Claude Code for that at most every 5 minutes while the page is open, and again when you click. No message is sent, and nothing counts against a limit. Claude Code calls this interface experimental: if it goes away, so does the ring.
- **SparkMan's tools in terminals.** `pnpm claude:tools on` gives the same five tools to the Claude Code sessions people run in terminals on the host, in tmux or not. Run it once, as the user SparkMan runs as; it puts an MCP server `sparkman-fleet` into the settings of every Claude login on the host, and lets the five tools run without asking. New sessions have them from then on; type `/reload-plugins` in one that is running. `pnpm claude:tools status` says which logins have them, `off` takes them out again. They are answered on `127.0.0.1` only, for programs that have the key in SparkMan's data folder, which only that user can read. After signing in to another login, run `on` again.
- **Explain** on an incident (Alerts, and the incident's details on the Logs page) starts a Claude session that looks up what was behind it and answers in a few lines. It runs as the first login in the list, only when somebody clicks, and has the five lookups and nothing else: no commands, no files, no other MCP servers, and no hooks or `CLAUDE.md` of the host. What the incident and the logs say goes to Claude. Moved to tmux, it becomes a session like any other. Without the lookups (`SPARKMAN_CLAUDE_TOOLS=0`) there is no Explain.
- **Subagents** can be opened to read their task and what they say. Permission requests name the subagent that asks.
- **Notifications** (Claude, Codex and incidents) tell you about an answer to your message, a question, an error, or a critical incident while you do something else. Switch them on per browser under **Settings > Notifications**, where the phones and tablets that get them are listed, too; they arrive as long as SparkMan is open in a tab. What rings is the same everywhere, and the bell at the top of a conversation silences just that one. **Phones and tablets** get them also while SparkMan is closed: the host calls them through the push service of Apple, Google or Mozilla, for which it has to reach the internet. What a notification says is encrypted, and only the phone can read it. On an iPhone or iPad, SparkMan has to be on the Home Screen first (Safari > Share > Add to Home Screen). A phone rings five seconds later than the rest, and not at all when somebody has read the conversation by then. The key and the phones are in `push.json` in the data folder. A program of your own can listen at `/api/notices/stream` with a sign-in cookie; it gets the last 24 hours it missed when it sends `Last-Event-ID`.
- **Saved views**: `+` at the top of the page saves which sessions are on the screen and how they share it, as a tab. A click or its key (`⌘1` to `⌘9` in the Mac app, `Ctrl+1` to `Ctrl+9` in a browser) brings it back. Each tab has a dot for sessions in it that need you, have something new or are at work. A click on a session that isn't in the view leaves it: that session opens on its own. To change a view, drag a session into it or split one of its conversations, and press *Update*; until then the tab stays as it was saved. Only sizes are kept by themselves. They are in `views.json` in the data folder, the same for every device.
- **Prompts** (Claude and Codex): texts you write often, saved under **Prompts** at the top of the page. A click puts one into the message box where the cursor is; nothing is sent. `⌥P` (`Alt+P`) opens the list and `⌥1` to `⌥9` put in the first nine. They are the same for everybody who uses the page and are kept in `prompts.json` in the data folder.
- **Arrow up** in the empty message box brings back what you sent before, arrow down goes forward again. With Claude, messages it hasn't read yet come back first, all of them with their files, so they can be changed; that works for sessions in tmux, too, except when a picture is among them.
- **Files** (Claude and Codex): the name of a file on this host is a link in the chat, once SparkMan has seen that there is such a file. It opens on top of the page: Markdown as a document, code with line numbers, and PDFs, pictures and HTML pages as they look, each with Copy, Copy path and Download. A short name means the file by that name that was used last, or else the one in a folder Claude went to or works in; the path is always shown. SparkMan only reads files, and only those that came up in the conversation (what Claude or you said, and what its tools were called with). It never opens places for keys and logins: folders like `.ssh` and `secrets`, names like `.env`, `*.key` and `credentials.json`, and its own data and settings other than Markdown (`server/host-sessions/open-files.ts` has the list). HTML pages run in a sandboxed frame without access to SparkMan; the only thing they may load is fonts from Google.
- **Side by side** (Claude, Codex and omp): up to six conversations on one screen, in any arrangement. Drag a session from the list to an edge of a conversation to split it there, or to its middle to open it in its place; drag a conversation by its title to move it, or to the middle of another to swap the two. Without dragging: the button on a session in the list, the split buttons in a conversation's title, and **Layout** at the top with ready-made ones, equal parts and undo. Drag the lines between them to change sizes. Needs a window at least 1280 pixels wide; each conversation needs 280 by 300 pixels, and where not all of them have room, those used last are shown.
- **Half-written messages** (Claude and Codex) stay in your browser, one for each conversation, until you send them or sign out, 30 days at most: you can look something up on another page and go on writing. The menu brings back the conversations that were open. Attached files only stay until the page is loaded again.
- **Replying** (Claude and Codex): select text in the chat and click Reply next to it. It goes into your message as a quote, and you write below it; one message can quote several passages.
- **Right click** (Claude and Codex): on a message, on selected text and on the name of a file it opens a menu with what can be done there. With Shift you get the browser's own.
- **Copying** (Claude and Codex): point at a message, a table, a box or the output of a command, and a button copies it. Tables and answers paste into Excel, Word or Mail as they look, and as Markdown into plain text.
- **Attachments** (Claude and Codex): pictures go to the model as pictures, other files are saved in `files/<session>` of the data folder and the agent gets the path. Up to 10 per message, 25 MB each. Nothing deletes them.
- **Several Claude logins.** Claude Code keeps one login per config folder: `~/.claude`, and any `~/.claude-<name>` you signed in to with `CLAUDE_CONFIG_DIR=~/.claude-<name> claude`. The page finds them, shows the plan and organization of each, and lets you pick one for a new session. An open session can move to another login and keep its conversation when both use the same history (their `projects` folders are the same one, e.g. a symlink).
- **Codex** drives `codex app-server` (the protocol the IDE extensions use): live approvals for commands and patches ("always allow this session" too), questions, plans, reasoning summaries, models, MCP status, skills, plan limits and Codex **plugins** (browse, install, remove). The `/` menu has `/compact`, `/review` (what isn't committed yet, or what you describe), `/goal` (works on until it is reached; `pause`, `resume`, `clear`) and your skills. Modes: Read only, Auto (default), Ask every time, Full access. On a ChatGPT plan Codex reports tokens, not dollars.
- **Codex sessions in tmux**: *New session* can open one in a tmux window as well, and *Open in tmux* does it for any other, with everything said so far. The page and the window show the same conversation: messages, approvals, the model and the mode from either side, and an approval given in one closes it in the other. For this Codex runs as a service of its own, `sparkman-codex` (`deploy/install.sh` sets it up when it finds Codex), which also keeps Codex at work while SparkMan restarts; the page adds what it missed. Quitting Codex in the window leaves the session on the page. `/new` or `/resume` in the window goes to another conversation there, and the page goes along. After an update of Codex, restart the service when nothing is at work: `systemctl restart sparkman-codex`.
- **Codex sessions nobody started in SparkMan**: a `codex` in any terminal of the host joins that service by itself, so it is in the list as soon as something is said in it, and works from both sides like one opened from the page; in tmux the page also names the window. One that works by itself (`codex --no-daemon`, or with a `-c` setting) can be read along with and **taken over**: Codex ends there and the session goes on here. **Earlier sessions** are listed with their last words and can be read, resumed here or opened in tmux. **Subagents** can be opened from the call that started them and read along with. **Fork** goes on from the end of any turn in a session of its own (turns from before this version have no fork button). The ring in the header shows what is used of the plan, and every session has SparkMan's **lookups** (Sparks, models, jobs, temperatures, logs), which only read and don't ask. Codex can't take back changes to files, so there is no rewind.
- **omp** ([oh-my-pi](https://omp.sh)) works with the models served here and no others: those of SparkMan's gateway, and those of an Ollama server if `SPARKMAN_OMP_OLLAMA` names one. Only models that can call tools are offered. SparkMan runs `omp --mode rpc`, one process per session, which ends after 10 minutes without work and comes back with the next message. It has a folder of its own (`omp/agent` in the data folder), so the omp in your terminal keeps its settings, and it gets no cloud keys from SparkMan's environment. The gateway key it uses is made with the first session and shows as *omp in SparkMan* under API Keys. Modes: Ask first (default; reading is free, except in folders with keys and logins), Accept edits, Never ask. What the list of sessions, side by side, replying, files, prompts and notifications do for Codex they do here, too. SparkMan's **five lookups** (Sparks, models, jobs, temperatures, logs) are in every session and run without asking; `SPARKMAN_CLAUDE_TOOLS=0` turns them off here, too. A session can be **forked** from the end of a turn; files stay as they are. **Subagents** can be opened and read along with, and stopped under *Session details* while the session runs in SparkMan.
- **omp sessions in tmux**: *New session* can start one in a tmux window, and *Open in tmux* moves any other there once it is done with its turn, with everything said so far. omp then runs in the window, not in SparkMan, and an extension SparkMan loads into it (`server/omp/bridge.ts`) connects the two over a socket that only SparkMan's user can open. The page and the window show the same conversation: messages, questions, approvals, the model, how hard it thinks and the mode from either side. It goes on when SparkMan restarts, with the mode you chose, and the page adds what it missed. Only the window can answer when omp wants something in a protected folder, and only there do omp's own commands work, except `/compact`. When omp is closed in the window, or goes on with another conversation there (`/new`, `/resume`), the session goes on in SparkMan with the next message.
- **omp sessions nobody started in SparkMan**: `pnpm omp:share on`, run once as the user SparkMan runs as and after SparkMan has started, puts a small extension into omp's own folder (`~/.omp/agent/extensions/sparkman.ts`). Every omp started in a terminal of the host after that is in the list as soon as something is said in it, with everything said so far, and works from both sides; in tmux the page also names the window, and after `/new` or `/resume` it goes along. It keeps the models and the approval rules it has there until you pick a mode on the page. `pnpm omp:share off` takes the extension out again, `status` says whether it is there. An omp without it can be read along with and **taken over**: omp ends there and the session goes on here, with the models SparkMan serves. **Earlier sessions** are listed with their last words and can be read, resumed here or opened in tmux.

- **Antigravity** ([antigravity.google](https://antigravity.google)) is Google's coding agent, run as `agy acp`: the interface its CLI has for other programs. Install the CLI on the host and sign in once with `agy login`; SparkMan never reads that login, it only starts the CLI. The models are those of your Google plan, Gemini's and others', each with how hard it thinks. Modes: Default, Accept edits, Plan. Its commands and your skills are in the `/` menu. The ring at the top shows what is used of the plan: Gemini and the other models have limits of their own, and it shows the ones that count for the open conversation. A message written while it works is taken up after the step it is at. One process per session, which ends after 10 minutes without work and comes back with the next message; one that was told to do something later stays. Every command asks: the CLI offers other programs no "from now on" (in tmux it does, see below).
- **Antigravity sessions in tmux**: *New session* can start one in a tmux window, and *Open in tmux* moves any other there once it is done with its turn. The CLI then runs in the window and not in SparkMan, because two of them on one conversation don't see each other. SparkMan reads the record the CLI keeps of the conversation, looks at the window for what it asks, and types there what is written or answered on the page. It goes on when SparkMan restarts, and the page adds what it missed. When the CLI is closed in the window, or goes on with another conversation there, the session goes on in SparkMan. Something it asks that SparkMan doesn't know can only be answered in the window. The model is changed there with `/model`, which Antigravity also keeps as the default for new sessions. The window may read the session's own pictures and files without asking; that rule, and the trust in the folder, are for that start only and aren't saved.
- **Antigravity sessions nobody started here** are in the list as well, by themselves. One that somebody started with `agy` in tmux is there after its first message, with everything said so far, and both sides go on with it; after `/clear` or `/resume` in the window, the page goes along. One in a terminal outside tmux can be read along with, and **Take over** ends it there, now or when it is done, and goes on with it here. Those that ended can be read, and resumed here or in tmux. Subagents can be opened and read along with in all of them.
- **SparkMan's five lookups** are in the Antigravity sessions that run in SparkMan, too, and run without asking. In tmux windows Antigravity only takes such tools from its own settings, so they aren't there.
- **Kimi** ([code.kimi.ai](https://code.kimi.ai)) is Moonshot AI's coding agent, run as `kimi web`: the local server its CLI has for other programs, on `127.0.0.1` with a key that only SparkMan's memory holds. Install Kimi Code on the host and sign in once with `kimi login`; SparkMan never reads that login. Permissions by Kimi's own names: *Always ask* (only reading and a few harmless commands go through), *Ask when needed* (it runs what it takes for harmless), *Plan*, and *Never ask*, which has to be allowed on this host (`SPARKMAN_ALLOW_BYPASS`). A command or an edit can be allowed for the rest of the session. A plan is shown before it goes ahead, with the ways it proposes to pick from. The `/` menu has `/compact`, `/goal` (Kimi goes on by itself until the goal is reached; `/goal pause`, `resume` and `clear`) and your skills. Commands can go on in the background and be stopped, sessions can be forked from an answer, and MCP servers and plugins are in the session's details. A message written while it works is taken up after the command it is at. The server ends after two minutes without work and comes back with the next message. A restart of SparkMan interrupts what runs in it. Kimi can't take files back to how they were, so there is no rewind.
- **Kimi sessions in terminals**: *New session* can start one in a tmux window, and *Open in tmux* moves any other there once it is done with its turn. It then runs in the window and goes on when SparkMan restarts; SparkMan reads the record Kimi keeps, and types there what is written, answered or set on the page, so answers appear one finished piece at a time. The model and the mode count for that session only. One that somebody started with `kimi` in tmux is in the list by itself after its first message. One in a terminal outside tmux can be read along with and taken over, and those that ended can be read, with their subagents, and resumed here or in tmux.
- **SparkMan's five lookups for Kimi**: `pnpm kimi:tools on`, run once as the user SparkMan runs as after it has started, puts them into Kimi's own settings (`mcp.json` and `config.toml` in `~/.kimi-code`), for its sessions here and in terminals alike, and lets the five run without asking. `status` says whether they are there, `off` takes them out again. Kimi gives other programs no way to add tools to one session.
- **Grok** ([x.ai/cli](https://x.ai/cli)) is xAI's coding agent, run as `grok agent stdio`: the interface Grok Build has for other programs. Install it on the host and sign in once with `grok login`; SparkMan never reads that login. Modes: *Always ask* (only reading and harmless commands go through), *Ask when needed* (Grok edits and runs by itself, and what its own second look finds risky isn't done), *Plan*, *Only answer*, and *Never ask*, which has to be allowed on this host (`SPARKMAN_ALLOW_BYPASS`). *Don't ask again* counts for exactly that command in that folder, *Allow all edits* for the files in the session's folder until the session ends; a no ends Grok's turn. A plan is shown before it goes ahead. The `/` menu has `/compact`, `/goal` and your skills. A message written while it works is taken up after the step it is at. Commands and subagents can go on in the background and be stopped, sessions can be forked at any answer, and MCP servers can be switched on and off (Grok keeps that for all its sessions). SparkMan's five lookups are there and run without asking. One process per session, which ends after 10 minutes without work and comes back with the next message. SparkMan switches Grok's own updates off for the ones it starts.
- **Grok sessions in terminals**: *New session* can start one in a tmux window, and *Open in tmux* moves any other there once it is done with its turn. It then runs in the window and goes on when SparkMan restarts; SparkMan reads the record Grok keeps, and types there what is written, answered or set on the page, so answers appear one finished piece at a time, and messages wait until Grok is done. The model is changed in the window with `/model`. Grok keeps a mode that is changed there, from either side, as the default for new windows. One that somebody started with `grok` in tmux is in the list by itself after its first message. One in a terminal outside tmux can be read along with and taken over, and those that ended can be read, with their subagents, and resumed here or in tmux. Grok lets one program at a time have a conversation: after `/new` in a window, the one before goes on in SparkMan only once that window is closed.

### Other machines

SparkCode can show and drive the coding agents of other machines, next to those of the SparkMan host. Run this on the SparkMan host, with an ssh target that works without a password:

```bash
pnpm hosts:add <ssh target> [--id <id>] [--name <name>] [--user <account>]
```

It copies SparkMan's code to `/opt/sparkcode` there, installs what that needs, and starts the service `sparkcode-helper`: SparkMan's own server without a page, a fleet or a network port. It runs as `root`, or as the account given with `--user`, and uses that account's agents, logins, settings and history. The machine needs Node.js 22+, and `sudo` without a password unless ssh comes in as root. The entry goes to `/etc/sparkman/hosts.json`, which SparkMan reads anew whenever it changes. *Settings → SparkCode hosts* says which commit the helper on each machine comes from, whether it needs an update, and which versions of the agents are there. *Update* there does the same as running the command again: it restarts the helper, which ends the turns of sessions there that aren't in tmux, so it asks first when there are any. A change of SparkMan that doesn't touch what a helper runs, such as one of its pages, needs no update. 

The same page looks once an hour, while it is open, for later versions of the agents on every machine, and updates them on a click: one by one or all of a machine. It runs the program's own update command (`claude update`, `codex update`, `omp update`, `agy update`, `kimi upgrade`, `grok update`), so an agent stays on the release channel it is set to. Nothing is updated by itself. When Codex runs as a shared service, its update restarts that service, and SparkMan asks first when that would stop a reply.

A session in tmux keeps the version it was started with. When a later one is there, its row has a small arrow and its message bar says *2.1.4 ready*. *Restart now* closes the agent and opens the same conversation in the same window, with the same login, model and permission mode, and puts back what stood unsent in its message box. *Restart when it's done* waits for the reply, the subagents and the background commands. *Not now* hides it until the next version. SparkMan never restarts a session by itself.

- The list, the title of a conversation and *New session* say which machine a session is on. The logo is that of its system: green while an agent works there or needs you, white when it is quiet, gray when it can't be reached. The list can show one machine only.
- *New session* has the folders of all machines in one list; a path that is typed is looked for on each of them.
- What an agent there has to tell arrives as a notification of SparkMan, with the machine's name.
- When a machine can't be reached, its sessions stay in the list, gray, and come back with it. Those in tmux go on meanwhile, and so does the helper.
- SparkMan's lookups (`claude:tools` and the like) are only for agents on the SparkMan host.
- Settings of a helper go to `/etc/sparkcode/helper.env` on its machine, with the names listed under [Environment](#environment), such as `SPARKMAN_ALLOW_BYPASS=1`.

SparkMan reaches a helper only through ssh, which forwards the socket `/run/sparkcode/helper.sock`. Only the account ssh comes in with can open that socket; whoever has that account can use the agents there. SparkMan passes on requests about agents and folders and nothing else, without cookies or names, and a file from another machine can't run as a page of SparkMan.

### Security model

- The server binds to loopback only (it refuses other `SPARKMAN_HOST` values); publish it with `tailscale serve`.
- Every request must come from a loopback socket with a `Host`/`Origin` of `localhost`, `127.0.0.1`, `[::1]`, a `*.ts.net` name or one of `SPARKMAN_ALLOWED_HOSTS` — this blocks DNS-rebinding pages.
- State-changing requests must be JSON, so there are no cross-site form posts.
- Tailscale Serve requests must carry an allowed `Tailscale-User-Login`; requests without one are accepted only directly from the host.
- **Bypass (Claude), Full access (Codex) and Never ask (omp) are off** unless `SPARKMAN_ALLOW_BYPASS=1`, and sessions saved in those modes fall back when the host doesn't allow them.
- Use plain `tailscale serve <port>` (HTTP proxy). The `--tcp` / `--tls-terminated-tcp` modes add no identity headers and must not be used.
- Sessions skip Claude Code's folder-trust prompt: a repo's project settings and hooks apply as soon as you open a session in it.

### Environment

| Variable | Default | Meaning |
|---|---|---|
| `SPARKMAN_ALLOWED_USERS` | (empty) | Comma-separated Tailscale logins allowed in |
| `SPARKMAN_ALLOWED_HOSTS` | (empty) | Extra Host names to accept (loopback names and `*.ts.net` always are) |
| `SPARKMAN_ALLOW_BYPASS` | (off) | `1` offers Claude's Bypass, Codex's Full access and omp's Never ask |
| `SPARKMAN_PORT` / `SPARKMAN_HOST` | `4100` / `127.0.0.1` | Listen address (loopback only) |
| `SPARKMAN_SESSION_CWD` | home dir | Default working directory for new Claude, Codex, omp, Antigravity, Kimi and Grok sessions |
| `SPARKMAN_HOSTS_FILE` | `/etc/sparkman/hosts.json` | Other machines whose agents SparkCode shows |
| `SPARKMAN_HELPER_SOCKET` / `SPARKMAN_HELPER_OWNER` | (none) | Makes this server the helper of a SparkMan on another machine: where it listens, and who may open that, as `uid:gid`. `deploy/helper.sh` sets both |
| `SPARKMAN_CLAUDE_MODE` | `default` | Default Claude permission mode |
| `SPARKMAN_CLAUDE_MODEL` | Claude Code's default | Claude model override |
| `SPARKMAN_CLAUDE_BIN` | `claude` on PATH | Claude Code to run; without one, the copy inside the Agent SDK, which may not know the newest models |
| `SPARKMAN_CLAUDE_TOOLS` | (on) | `0` keeps Claude sessions, also those in terminals, from looking up the fleet in SparkMan |
| `SPARKMAN_DATA_DIR` | `~/.sparkman/host-sessions` | Session index and event logs (Codex sessions in `codex/`, omp's in `omp/`, Antigravity's in `antigravity/`, Kimi's in `kimi/`, Grok's in `grok/` inside it) |
| `SPARKMAN_CODEX_BIN` | `codex` on PATH | Codex CLI to run as `codex app-server` |
| `SPARKMAN_CODEX_MODEL` | Codex's default | Model for new Codex threads |
| `SPARKMAN_CODEX` | (on) | `0` turns Codex off |
| `SPARKMAN_CODEX_SOCKET` | (none) | Where Codex's own service listens; without it SparkMan runs `codex app-server` itself, and Codex sessions can't be opened in tmux, and those in terminals aren't noticed. `deploy/install.sh` sets it to `~/.codex/app-server-control/app-server-control.sock` |
| `SPARKMAN_OMP_BIN` | `omp` on PATH | omp to run as `omp --mode rpc` |
| `SPARKMAN_OMP_OLLAMA` | (empty) | Address of an Ollama server whose models omp may use, such as `http://127.0.0.1:11434` |
| `SPARKMAN_OMP` | (on) | `0` turns omp off |
| `SPARKMAN_ANTIGRAVITY_BIN` | `agy` on PATH | Antigravity CLI to run as `agy acp` |
| `SPARKMAN_ANTIGRAVITY` | (on) | `0` turns Antigravity off |
| `SPARKMAN_KIMI_BIN` | `kimi` on PATH, or `~/.kimi-code/bin/kimi` | Kimi Code to run as `kimi web` |
| `SPARKMAN_KIMI` | (on) | `0` turns Kimi off |
| `SPARKMAN_GROK_BIN` | `grok` on PATH, or `~/.grok/bin/grok` | Grok Build to run as `grok agent stdio` |
| `SPARKMAN_GROK` | (on) | `0` turns Grok off |
| `SPARKMAN_FLEET_CONFIG` | `/etc/sparkman/fleet.json` | Site config; without it the console uses the simulator |
| `SPARKMAN_FLEET` | (on) | `0` ignores the site config |
| `SPARKMAN_FLEET_DB_DIR` | `~/.sparkman` | Fleet, logs and gateway SQLite files |
| `SPARKMAN_SECRETS_DIR` | `secrets/` beside the site config | Launchers' engine API keys (one 0600 file each); the console and the gateway must see the same folder |
| `SPARKMAN_JOBS_DIR` | `/var/lib/sparkman/jobs` | Jobs folder when the site config has no `jobsDir` (server and `pnpm job` alike) |
| `SPARKMAN_USERS_FILE` | `/etc/sparkman/users.json` | Console accounts; sign-in is on when it exists |
| `SPARKMAN_AUTH` | (on) | `0` turns sign-in off |
| `SPARKMAN_LOGS` | (on) | `0` turns log collection off |
| `SPARKMAN_LOG_ARCHIVE` | (none) | Existing directory for logs older than a week (gzip JSONL per host and day) |
| `SPARKMAN_ROLLOUT_APPLY` | (off) | `1` lets rollouts really install updates and reboot; otherwise every rollout is a dry run |
| `SPARKMAN_GATEWAY` | (on) | `0` turns off the gateway, deployments, usage, keys and benchmarks |
| `SPARKMAN_GATEWAY_PORT` | `4200` | Gateway listen port (loopback only) |
| `SPARKMAN_TOOL_EVAL_BIN` | (none) | `tool-eval-bench` executable; the Tool Eval bench is off without it |
| `SPARKMAN_TOOL_EVAL_USER` | (none) | Unprivileged account to run tool-eval-bench as |

## Stack

Vite · React 19 · TypeScript · Tailwind 4 · shadcn/ui · TanStack Router & Query · Recharts · Motion · Hono (host server) · Claude Agent SDK · Codex app-server · omp · Antigravity CLI · Kimi Code · Grok Build · Vitest · Playwright.

## Credits

Benchmark methodology after [sparkDash](https://github.com/MiaAI-Lab/sparkDash) (Apache-2.0), whose quality suite is vendored in `server/bench/vendor/sparkdash`; quality items sample GSM8K and MMLU (MIT); tool eval after [tool-eval-bench](https://github.com/SeraphimSerapis/tool-eval-bench) (MIT). Brand icons from [simple-icons](https://simpleicons.org) and [LobeHub Icons](https://github.com/lobehub/lobe-icons) (MIT). The SparkMan character was conceived in Midjourney and vectorized in Illustrator with Codex.

Design notes: [`docs/superpowers/specs`](docs/superpowers/specs).

## Changelog

Versions and what changed in each are in [CHANGELOG.md](CHANGELOG.md).

## License

[Apache License 2.0](LICENSE). The vendored sparkDash suite in `server/bench/vendor/sparkdash` keeps its own Apache-2.0 license.
