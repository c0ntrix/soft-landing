<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><strong>See what changed and what to verify before your coding agent continues.</strong></p>

<p align="center"><a href="#install">Install</a> · <a href="#try-the-offline-demo">Try the offline demo</a> · <a href="INSTALLATION.md#1-download-your-zip">Downloads</a> · <a href="#when-should-it-pause">Set your limits</a> · <a href="docs/AGENT-SETUP.md">Agent setup</a></p>

Your agent requests a review. The chat stops before the command reports
back. The plan still says *request a review*. **Did it go through?**

As quota runs low, Soft Landing asks **Codex or Claude Code** to save
progress. Even in a new chat, you can check which listed files changed
and see any uncertainties your agent recorded. In this case, check the
review queue before sending a second request.

## Install

With Git and Node.js 22+ available, paste this into Codex or Claude Code.
For selected chats, change
`for all my chats` to `only when I ask`.

```text
Install Soft Landing for all my chats using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

- **Codex** · Reopen your chat. Review both commands in `/hooks` (CLI)
  or **Settings → Hooks** (desktop, if available). Checks start once
  you trust them.
- **Claude Code** · Run `/soft-landing-quota` after a response to
  see whether Claude reports usage.

With **all chats** enabled, work as usual. For [selected chats](docs/AGENT-SETUP.md#choose-which-chats-to-protect),
begin your first prompt with `Use Soft Landing.` This also works
mid-conversation.

> Use Soft Landing. Draft a release note in draft.md. Save my place
> with draft.md listed. Leave the review open and stop there.

[Read the instructions](INSTALL.md) · [Install manually](#manual-installation) · [OpenCode and Gemini CLI](#opencode-gemini-cli-and-manual-saves)

## When should it pause?

**You can change both defaults.**

| Quota left | What Soft Landing does |
| --- | --- |
| **20%** | Asks your agent to save progress at a safe point. |
| **10%** | Holds new prompts. Asks Codex to wrap up or stops Claude Code after a tool batch. |

For more room, set [Codex](docs/AGENT-SETUP.md#codex-plugin) or
[Claude Code](docs/AGENT-SETUP.md#claude-code-plugin) to `30/15`.
Choose two percentages from 0 to 100, higher one first.

Both plugins are in beta. Codex checks the default ChatGPT profile.
Claude Code uses the last limits it reported. Missing data or a sudden
drop can leave you without a save. A held prompt never ran. Submit it
again when quota recovers.

## Pick up where you left off

**Same chat.** After a mid-task quota pause, wait for quota to recover
and say `Continue.` The [plugin](docs/AGENT-SETUP.md#after-a-pause)
uses the first prompt it lets through to remind your agent to verify
the last action. Codex can keep that reminder across restarts. Claude
Code needs the same running session.

**New chat or different agent.** Try the release note example above in
a test project. Look for a `portable-` ID and one fingerprinted file.
Edit the draft yourself. Open another chat with Soft Landing in the
same project folder and include the ID at the end of this request.

> Use Soft Landing. Review this save. What changed and what should I
> check first? Leave the files alone.

Look for **changed** next to `draft.md`. The fingerprint can reveal a
second edit even if Git still marks the file as modified. Only listed
paths are checked. If there’s no matching save, check the original
chat and files first.

Taking a break early? Say `Soft Landing, save my place.`

## Try the offline demo

See the opening example without an account or a project. [Download and verify a desktop ZIP](INSTALLATION.md#1-download-your-zip),
extract it and [open the menu](INSTALLATION.md#2-open-the-menu) with
**OPEN.command** on Mac or **OPEN.cmd** on Windows. From a source
checkout with Node.js 22+, run `node src/menu.js`.

Choose **6** to see a simulated pause.

```text
Changed     draft.md
Missing     outline.md

Unconfirmed Review request
Next        Verify before retrying.
```

Press **r** to reveal the simulated receipt. The review is already
queued. In a real task, verify the receipt yourself before retrying.

## Manual installation

Choose one option per agent. Both plugins include the save and review
commands. You’ll need Git and Node.js 22+.

### Codex

In a terminal with the same Codex profile, run

```sh
codex plugin marketplace add c0ntrix/soft-landing
codex plugin add soft-landing@soft-landing
```

Reopen the same chat and [review both hooks](docs/AGENT-SETUP.md#codex-plugin).
Quota checks start when you trust them. To see the current reading and
thresholds, ask `Soft Landing, check my quota with limits --plugin.`

### Claude Code

In your current chat, enter

```text
/plugin install soft-landing --marketplace c0ntrix/soft-landing
```

Run `/soft-landing-quota` to see the last reading.
[Claude Code setup](docs/AGENT-SETUP.md#claude-code-plugin)

### OpenCode, Gemini CLI and manual saves

The standalone skill can save and review work in all four agents.
It runs on request and does not monitor quota. With Node.js 22.20+
and npm, run this in the project and choose your agent.

```sh
npx skills add c0ntrix/soft-landing
```

You can ask for saves in your first prompt, even without quota data.

> Use Soft Landing. Fix the login timeout and run the tests. Save my place at each milestone.

[Install from a ZIP](INSTALLATION.md#manual-installation) · [Reload an existing chat](docs/AGENT-SETUP.md#use-your-existing-chat)

## What stays on your machine?

Soft Landing keeps notes and file fingerprints in `.soft-landing/` in
your project. It can’t restore overwritten files. Keep using version control.

Connected project MCP clients can read portable saves. Your agent may send notes to its
model provider. A save can use tokens. Soft Landing has no telemetry
or background service. [Privacy and permissions](SECURITY.md)

## Optional desktop tools

The [Mac and Windows downloads](INSTALLATION.md#1-download-your-zip)
include Node.js and an offline demo. The menu can also supervise a
separate Codex task, track interrupted commands and resume its original
thread. [How recovery works](docs/INTEGRATION.md) · [Which interruptions it caught](docs/BENCHMARK.md#five-offline-failure-cases)

For a full simulated pause and resume in a temporary project, run
`node scripts/offline-demo.js` from a source checkout. See the
[local development guide](CONTRIBUTING.md#run-locally) for tests.

[CLI](docs/CLI.md) · [MCP](docs/AGENT-SETUP.md#other-local-mcp-clients) · [Tests](docs/TEST-REPORT.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
