<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><strong>Save your place in Codex before you hit a usage limit.</strong></p>
<p align="center"><a href="INSTALLATION.md#1-download-your-zip">Download</a> · <a href="#coding-agents">Agents</a> · <a href="docs/CLI.md">CLI</a> · <a href="docs/BENCHMARK.md">Benchmark</a></p>

Your quota runs out while Codex is adding a line to your changelog.
The last saved step still says *add the entry*. **Is it already there?**

Start a **new Codex task** through Soft Landing. It watches your quota
and asks Codex to save progress before pausing. It can't attach to an
existing chat.

After the reset, check which files changed and which commands might
have run. Tell Codex what you verified and **resume the same thread**,
or [pass the checkpoint to Claude Code or OpenCode](docs/AGENT-SETUP.md#share-one-managed-codex-checkpoint).

> **5 interrupted sessions. 5 edits preserved. 0 duplicate receipts.**<br>
> We repeated [one local crash test](docs/BENCHMARK.md) in five signed-in
> Codex sessions. Each time, we stopped Codex after a script wrote a
> receipt, edited a draft and resumed the thread without extra instructions.

## When should it pause?

**You choose both thresholds** when you start a task. Press Enter for the defaults.

- **20% left** · Soft Landing asks Codex to save progress, test results and the next step.
- **10% left** · It requests a pause and holds new turns until quota recovers.

Want more time to wrap up? Type `30/15` for a warning at 30% and a pause
request at 15%. Pick any two values from 0 to 100, higher one first.
Codex tasks keep your settings on resume.
[Custom thresholds and weekday rules](docs/CLI.md#configuration)

## Try it offline

[Download and verify the ZIP](INSTALLATION.md#1-download-your-zip) for your
computer. It includes Node.js. The launchers are unsigned.

Extract the folder, run **OPEN.command** on Mac or **OPEN.cmd** on Windows
and choose **6**. You'll see a paused example without installing anything
or signing in.

```text
Changed     draft.md
Missing     outline.md

Unconfirmed Review request
```

Would you request another review? Press `r` to check the simulated receipt.

## Install

For a desktop shortcut and the Codex skill, run **INSTALL.command** or
**INSTALL.cmd**. Or paste this into Codex.

```text
Install c0ntrix/soft-landing
from GitHub using its
INSTALLATION.md.
```

[Installation guide](INSTALLATION.md) · [Update](INSTALLATION.md#update) · [Verify the download](docs/PACKAGE-CHECK.md)

## Coding agents

- **Codex** · Use **3** to start a monitored task and **4** to review
  and resume it. Soft Landing checks quota before each turn and while
  Codex works. To share a saved checkpoint, select the task in **4** and
  press `s` for a preview.
- **Claude Code** · On Mac, use **8** to try quota monitoring in an
  interactive session. Reopen it by ID. Checkpoint tools are included.
  The preview needs recent status line data and can't check quota before launch.
- **Claude Code and OpenCode** · Use **7** for portable checkpoints.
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
   changed files and unconfirmed actions. Press `q` to check quota.
   Use `a` to add a note like “I checked the changelog. Skip the entry.”
   Press `y` to resume.

With the skill installed, you can also ask in a new Codex chat.

```text
Start a $soft-landing task.
Fix the failing unit test
and run it again.
```

```text
$soft-landing, show me what
changed since my last save.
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
Managed Codex tasks can't handle interactive approvals. Soft Landing
instructs Codex to leave publishing and contacting people to you.

## Development

Run `node src/menu.js` from a checkout with Node.js 22+. No npm dependencies.
Release packaging also needs Python 3.10+.

```sh
node --test test/*.test.js
node scripts/benchmark.js
```

[Architecture](docs/INTEGRATION.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
