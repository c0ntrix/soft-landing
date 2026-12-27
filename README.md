<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><strong>Save your place before your coding agent hits a usage limit.</strong></p>
<p align="center"><a href="#install">Install</a> · <a href="docs/DEMO.md">Try the demo</a> · <a href="#when-should-it-pause">Set your limits</a> · <a href="docs/AGENT-SETUP.md">Agent setup</a> · <a href="INSTALLATION.md#1-download-your-zip">Downloads</a></p>

**Soft Landing watches your quota in Codex and Claude Code.** As you
run low, it asks your agent to save progress and pause. After the reset,
make `Continue.` your first message in the same chat. Your agent can
check what ran and pick up where it left off.

**Already at your limit?** Open the notes linked in the chat or
[find a save offline](INSTALLATION.md#review-a-save-offline).

## Install

Paste this into Codex or Claude Code to protect **all chats**.
Once set up, work as usual.

```text
Install Soft Landing for all my chats using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

<details>
<summary><strong>Prefer to choose individual chats?</strong> Copy this request instead.</summary>

```text
Install Soft Landing for selected chats only using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

</details>

In **Codex**, reopen your chat. Review both commands in `/hooks` (CLI)
or **Settings → Hooks** (desktop, if available). Checks start once
you trust them. In **Claude Code**, check `/soft-landing-quota` after
the first reply.

For [selected chats](docs/AGENT-SETUP.md#choose-which-chats-to-protect),
start your first prompt like this.

> Use Soft Landing. Fix the login timeout and run the tests.

You can also send `Use Soft Landing` on its own to turn on checks in
the current chat and see the latest available reading.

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
drop can leave you without a save.

## Pick up where you left off

**Paused mid-task?** After the reset, send `Continue.` first in the
same chat. The [plugin](docs/AGENT-SETUP.md#after-a-pause) can remind
your agent to verify the last action. Codex keeps the reminder across
restarts. Claude Code needs the same running session.

If you already asked something else or work stopped abruptly, say

> Use Soft Landing. Check what already ran and continue.

**Prompt held before it ran?** Send that prompt again when quota recovers.

**Switching chats or agents?** Open the same project folder. Use the
`portable-` ID from the original chat or ask your agent to find the save.

> Use Soft Landing. Find my save about the login timeout. What changed?

The agent can spot edits to files in the save, even when Git already
listed them as modified. [Try it with a missing reply](docs/DEMO.md).
If there’s no matching save, check the original chat and files first.

Taking a break early? Say `Soft Landing, save my place.` Look for a
`portable-` ID. New saves include a `notes.txt` you can open even
when you have no quota left.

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
It runs on request and does not monitor quota. With Git, Node.js 22.20+
and npm, run this in the project and select only the agents you use.

```sh
npx skills add c0ntrix/soft-landing
```

You can ask for saves in your first prompt, even without quota data.

> Use Soft Landing. Fix the login timeout and run the tests. Save my place at each milestone.

[Install from a ZIP](INSTALLATION.md#manual-installation) · [Reload an existing chat](docs/AGENT-SETUP.md#use-your-existing-chat)

## What stays on your machine?

Soft Landing keeps notes and file fingerprints in `.soft-landing/` in
your project. It can’t restore overwritten files. Keep using version control.

Project MCP clients can read saves. Your agent may send notes to its
model provider. A save can use tokens. Soft Landing has no telemetry
or background service. [Privacy and permissions](SECURITY.md)

## Optional desktop tools

The [Mac and Windows downloads](INSTALLATION.md#1-download-your-zip)
include Node.js and an offline demo. The menu can also supervise a
separate Codex task, track interrupted commands and resume its original
thread. [How recovery works](docs/INTEGRATION.md)

[CLI](docs/CLI.md) · [MCP](docs/AGENT-SETUP.md#other-local-mcp-clients) · [Tests](docs/TEST-REPORT.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
