<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><strong>Save your place in Codex before you hit a usage limit.</strong></p>
<p align="center"><a href="INSTALLATION.md#1-download-your-zip">Download</a> · <a href="#coding-agents">Agents</a> · <a href="docs/CLI.md">CLI</a> · <a href="docs/BENCHMARK.md">Benchmark</a></p>

Codex starts a command to request a review. Your quota runs out before
the command reports back. The plan still says *request a review*.
**Would you run it again?**

Start a task in Soft Landing. It watches your quota and asks Codex to save
progress and pause. After the reset, check unconfirmed commands and
changed files before you resume the same thread. You can also
[share a checkpoint with Claude Code or OpenCode](docs/AGENT-SETUP.md#share-one-managed-codex-checkpoint).

> **5 interrupted sessions. 5 edits preserved. 0 duplicate receipts.**
> We stopped Codex just after a local write, edited the draft and resumed
> without extra instructions. [See the five signed-in trials](docs/BENCHMARK.md).

## When should it pause?

**You set both thresholds.** Press Enter for `20/10` when you start a task.

- **20% left** · Ask Codex to save progress, tests and the next step.
- **10% left** · Request a pause and hold new turns for this task.

Enter `30/15` to warn at 30% and pause at 15% instead. The lowest remaining
quota across monitored windows wins. [Custom settings and weekday rules](docs/CLI.md#configuration)

## Install

Run `node src/menu.js` from a checkout with Node.js 22+. The latest
[0.2 downloads](https://github.com/c0ntrix/soft-landing/releases/tag/v0.2.0-beta.2)
support Codex only. The new [0.3 beta](INSTALLATION.md#1-download-your-zip)
includes Node.js. Extract the ZIP and open **OPEN.command** on Mac or
**OPEN.cmd** on Windows.

Choose **6** to try a paused task in a temporary folder, offline and
without an account.

```text
Changed     draft.md
Missing     outline.md

Unconfirmed Review request
Next        Check for reviews.
```

For a desktop shortcut and the Codex skill, open **INSTALL.command**
or **INSTALL.cmd** instead. You can also ask Codex to install it.

> Install Soft Landing from https://github.com/c0ntrix/soft-landing.
> Follow INSTALLATION.md and use the release for my operating system.

[Installation guide](INSTALLATION.md) · [Update](INSTALLATION.md#update) · [Verify the download](docs/PACKAGE-CHECK.md)

## Coding agents

- **Codex** · Start a monitored task with **3**. Review and resume it
  with **4**. Soft Landing checks quota before starting each turn.
- **Claude Code** · On Mac, use **8** to try quota monitoring in an
  interactive session. Reopen it by ID. The preview needs recent status
  line data and can't check quota before launch.
- **Claude Code and OpenCode** · Use **7** to connect either client.
  Ask one agent to save a checkpoint and another to review it. This also
  works with [other local MCP clients](docs/AGENT-SETUP.md#other-local-mcp-clients).
  MCP alone provides no automatic pause or quota monitoring.

[Connect an agent](docs/AGENT-SETUP.md) · [What we tested](docs/TEST-REPORT.md)

## Use it with Codex

1. Choose **1** to check your ChatGPT sign-in and quota.
2. Choose **3**, paste the project folder and describe the task. Finish
   with a single `.` on its own line. Choose your thresholds and type `y`
   to start. Leave the window open. Press **Ctrl+C** once for an early pause.
3. After the reset, choose **4** and the same project. Review changed
   files and unconfirmed actions. Press `q` to check quota, `s` to preview
   sharing a checkpoint, or `y` to resume.

Soft Landing can't take over an existing chat. With the skill installed,
you can also ask in a new Codex chat.

```text
Use $soft-landing to start
a task here. Fix and rerun
the failing test.
```

```text
Use $soft-landing to show me
what changed since my last
checkpoint.
```

### Watch a simulated resume

From a source checkout with Node.js 22+, run the full sequence without
using quota.

```sh
node scripts/offline-demo.js
```

The demo checks that the edited draft survives and the simulated review
request happens only once.

## What stays on your machine?

Soft Landing keeps notes and file fingerprints in `.soft-landing/` inside
your project. Managed Codex tasks also record prompts and tool results.
Keep these files out of Git. Connected agents can send checkpoint text to
their model providers. [Trust and security](SECURITY.md)

No telemetry or background service. Monitoring makes no model calls.
Soft Landing never buys credits or redeems a reset.

## Limits

**Beta.** You decide when to resume. Other sessions can spend quota
between checks, and a pause request can arrive too late. Keep your
working files and verify uncertain actions before repeating them.
Managed Codex tasks don't support interactive approvals.

## Development

Requires Node.js 22+. No npm dependencies. Release packaging also needs
Python 3.10+.

```sh
node --test test/*.test.js
node scripts/benchmark.js
```

[Architecture](docs/INTEGRATION.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
