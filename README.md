<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><strong>Save your place in Codex before you hit a usage limit.</strong></p>
<p align="center"><a href="INSTALLATION.md#1-download-your-zip">Download</a> · <a href="#coding-agents">Agents</a> · <a href="docs/CLI.md">CLI</a> · <a href="docs/BENCHMARK.md">Benchmark</a></p>

Your quota runs out while Codex is sending a review request. The last
saved step still says *request a review*. **Did it go through?**

Start your task in Soft Landing. It watches your quota and asks Codex to
save progress before pausing. After the reset, review changed files and
unconfirmed commands, then **resume the same thread**. You can also
[pass a checkpoint to Claude Code or OpenCode](docs/AGENT-SETUP.md#share-one-managed-codex-checkpoint).

> **5 interrupted sessions. 5 edits preserved. 0 duplicate receipts.**<br>
> In [five signed-in trials](docs/BENCHMARK.md), we stopped Codex after it
> wrote a local receipt but before the command finished. We edited a draft
> and resumed each thread without extra instructions.

## When should it pause?

**You choose both thresholds** when you start a task. Press Enter for the defaults.

- **20% left** · Soft Landing asks Codex to save progress, test results and the next step.
- **10% left** · It requests a pause and holds new turns until quota recovers.

Want more time to wrap up? Type `30/15` to warn at 30% and request a pause
at 15%. Codex tasks keep your settings on resume.
[Custom thresholds and weekday rules](docs/CLI.md#configuration)

## Install

[Find the 0.3 ZIP for your computer](INSTALLATION.md#1-download-your-zip).
Extract it and run **OPEN.command** on Mac or **OPEN.cmd** on Windows.
Node.js is included.

If you see only 0.2 on the [releases page](https://github.com/c0ntrix/soft-landing/releases),
those [older downloads](https://github.com/c0ntrix/soft-landing/blob/v0.2.0-beta.2/INSTALLATION.md)
support Codex only. Try the 0.3 preview from source with Node.js 22+
and `node src/menu.js`.

Choose **6** to see a paused task in a temporary folder. It works offline
without an account or installation.

```text
Changed     draft.md
Missing     outline.md

Unconfirmed Review request
Next        Check for reviews.
```

For a desktop shortcut and the Codex skill, run **INSTALL.command** or
**INSTALL.cmd**. You can also ask Codex to install the published release.

```text
Install the GitHub project
c0ntrix/soft-landing.
Follow INSTALLATION.md for
my operating system.
```

[Installation guide](INSTALLATION.md) · [Update](INSTALLATION.md#update) · [Verify the download](docs/PACKAGE-CHECK.md)

## Coding agents

- **Codex** · Use **3** to start a monitored task and **4** to review
  and resume it. Soft Landing checks quota before each turn and while
  Codex works. It can't take over an existing chat.
- **Claude Code** · On Mac, use **8** to try quota monitoring in an
  interactive session. Reopen it by ID. The preview needs recent status
  line data and can't check quota before launch.
- **Claude Code and OpenCode** · Use **7** to connect either client.
  Ask one agent to save a checkpoint and another to review it. This also
  works with [other local MCP clients](docs/AGENT-SETUP.md#other-local-mcp-clients).
  MCP alone provides no automatic pause or quota monitoring.

[Connect an agent](docs/AGENT-SETUP.md) · [What we tested](docs/TEST-REPORT.md)

## Use it with Codex

1. **Check setup.** Choose **1** to check Codex and your quota.
   Live tasks need Codex signed in with ChatGPT.
2. **Start.** Choose **3**, paste the project folder and describe the task.
   Finish with a single `.` on its own line. Set your thresholds, then enter
   `y` to start. Leave the window open. Press **Ctrl+C** once to request an early pause.
3. **Resume.** Choose **4** and the same project. Review the saved task,
   changed files and unconfirmed actions. Enter `q` to check quota or `y`
   to resume. If Codex saved a checkpoint, enter `s` to preview sharing it.

With the skill installed, you can also ask in a new Codex chat.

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

Run `node src/menu.js` from a checkout with Node.js 22+. No npm dependencies.
Release packaging also needs Python 3.10+.

```sh
node --test test/*.test.js
node scripts/benchmark.js
```

[Architecture](docs/INTEGRATION.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
