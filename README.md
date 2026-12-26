<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><strong>Save your place in Codex before you hit a usage limit.</strong></p>
<p align="center"><a href="https://github.com/c0ntrix/soft-landing/releases">Download</a> &nbsp;·&nbsp; <a href="INSTALLATION.md">Install</a> &nbsp;·&nbsp; <a href="docs/CLI.md">CLI</a> &nbsp;·&nbsp; <a href="docs/TEST-REPORT.md">Tests</a></p>

Soft Landing watches your remaining quota. At **20%** it asks Codex to record
progress. At **10%** it requests a pause. After the reset, review what changed
and **resume the same thread** when you're ready.

Start the task through Soft Landing. It can't take over a chat already in progress.

## Try a paused task offline

Choose **6 · View a paused example** in the beta 2 desktop menu. The example
uses a temporary folder. No Codex account or project needed.

```text
Changed     draft.md
Missing     outline.md

Unconfirmed Review request
Next        Check for reviews.
```

From a source checkout, run `node src/menu.js` with Node.js 22+.
Already using beta 1? [How to update](INSTALLATION.md#update)

## Install

Ask Codex to install the release for your computer.

```text
Install Soft Landing from https://github.com/c0ntrix/soft-landing.
Follow INSTALLATION.md and use the release for my operating system.
```

Or [choose your platform ZIP](INSTALLATION.md#1-download-your-zip), extract
the entire folder and open **INSTALL.cmd** on Windows x64 or **INSTALL.command**
on Mac. The platform ZIPs include Node.js.

Open **Soft Landing** on your desktop and choose **1 · Check setup**.
Live tasks require Codex signed in with ChatGPT. [Installation guide](INSTALLATION.md)

## Use it

Choose **3 · Start a new task**, paste the project folder and describe the work.
Finish with a single `.` on its own line. Press Enter for default settings.
Review the project and task, then type `y` to start.
Leave the window open. Press **Ctrl+C** once to request a pause.

After a reset, choose **4 · View or resume a saved task**. Review the saved
checkpoint and compare the files it lists. Press `q` to check quota or `y` to resume.

Or use the skill in a new Codex chat.

```text
Use $soft-landing to start a task here.
Fix the failing test and rerun it.
```

```text
Use $soft-landing to review my saved tasks.
Show what changed since the last checkpoint.
```

### Watch a simulated resume

Run this from a source checkout to see the full sequence without using quota.

```sh
node scripts/offline-demo.js
```

The demo uses a temporary project. It checks that the edited draft survives
and the simulated review request happens only once.

## What happens when quota gets low?

| Remaining | Default behavior |
| --- | --- |
| Above 20% | Codex works and saves checkpoints at milestones. |
| 20% or less | Soft Landing requests a checkpoint and asks Codex to limit optional work. |
| 10% or less | It requests a pause and blocks new turns. |
| After a reset | You choose when to resume. Soft Landing checks quota again before starting. |

The most restrictive monitored window wins. [Configure thresholds](docs/CLI.md#configuration)
or choose an earlier pause. Monitoring itself makes no model calls.

## What you are installing

A local controller, a Codex skill, a desktop menu and a bundled Node.js runtime.
Installation works offline, without administrator access or a background service.

Soft Landing stores checkpoints and tool results in `.soft-landing/` inside
your project. These records can contain private text. Keep them out of Git.
Codex handles sign-in. Soft Landing has no telemetry and never buys credits
or redeems a reset. [Trust and security](SECURITY.md)

## Status and limits

**Beta · Codex only.** Other sessions can spend quota between checks. A pause
request can arrive too late. Checkpoints record progress and file fingerprints,
so you still need your working files. Verify uncertain actions before repeating
them. Resume is manual. Interactive approvals are unsupported.

See [what's been tested](docs/TEST-REPORT.md) on Windows and macOS.
Soft Landing is an independent project with no affiliation to OpenAI.

## Development

Use Node.js 22+ for the source checkout. No npm dependencies. Release packaging
also requires Python 3.10+.

```sh
node --test test/*.test.js
node scripts/offline-demo.js
```

[Architecture](docs/INTEGRATION.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
