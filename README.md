<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><strong>Save your place before your coding agent hits a usage limit.</strong></p>
<p align="center"><a href="#install">Install</a> · <a href="docs/DEMO.md">Demo</a> · <a href="#when-should-it-pause">Limits</a> · <a href="INSTALLATION.md#1-download-your-zip">Downloads</a></p>

**Soft Landing watches your quota in Codex and Claude Code.** As you
run low, the plugin asks your agent to save progress and pause.
After the reset, pick up in the same chat. The saved notes tell
your agent what’s done, what to check and where to continue.

Did the review request go through before the chat stopped?
[See how a saved note and a new file answer that question.](docs/DEMO.md)

**Already at your limit?** Open the notes linked in the chat or
[find a save offline](INSTALLATION.md#review-a-save-offline).

## Install

You’ll need Git and Node.js 22+. Soft Landing is [free and open source](LICENSE).
Your agent uses its usual quota. In Codex, [trusted hooks](SECURITY.md#in-your-current-chat)
run outside the tool sandbox and check your default ChatGPT profile.

Paste one of these into Codex or Claude Code.

**Selected chats** · Turn it on in your first prompt.

```text
Install Soft Landing for selected chats only using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

**All chats** · Install once and use your usual prompts.

```text
Install Soft Landing for all my chats using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

[Read the instructions](INSTALL.md) · [Install manually](#manual-installation) · [OpenCode and Gemini CLI](#opencode-gemini-cli-and-manual-saves)

In **Codex**, reopen the chat. Review and trust both commands in
`/hooks` (CLI) or **Settings → Hooks** (desktop, if available).
In **Claude Code**, check `/config`. **Only when I ask** should be on
for selected chats and off for all chats.
[Finish a pending setup](docs/AGENT-SETUP.md#confirm-selected-chats) before starting work.

## Start work

For **selected chats**, include Soft Landing in your first prompt.

> Use Soft Landing. Fix the login timeout and run the tests.

If Codex is already working, you can still turn on checks with
`Use Soft Landing. Check what already ran and continue.`

For **all chats**, just give your task.

**Check setup.** In Codex CLI, a prompt starting with `Use Soft Landing.`
should show your mode, quota and limits in a **Hook** message.
In Claude Code, run `/soft-landing-quota` after the first reply.
[Agent setup and troubleshooting](docs/AGENT-SETUP.md#choose-which-chats-to-protect)

**No reading, or taking a break early?** While you can still send
prompts, say `Soft Landing, save my place.` Look for a `portable-` ID.
Open `.soft-landing/runs/<ID>/notes.txt` even after you run out of quota.

## When should it pause?

**You can change both defaults.**

| Quota left | What Soft Landing does |
| --- | --- |
| **20%** | Asks your agent to save progress at a safe point. |
| **10%** | Holds new prompts. Asks Codex to wrap up or stops Claude Code after a tool batch. |

For more room, set [Codex](docs/AGENT-SETUP.md#codex-plugin) or
[Claude Code](docs/AGENT-SETUP.md#claude-code-plugin) to `30/15`.
Choose two percentages from 0 to 100, higher one first.

Both plugins are in beta. [Codex checks quota](docs/AGENT-SETUP.md#codex-plugin)
on prompts and tool results. Claude Code uses its last reported limits. A five-hour reset can leave
you at the weekly limit. Missing data or a sudden drop can leave you
without a save.

## Pick up where you left off

**Unsure whether an action went through?** Ask before repeating it.

> Use Soft Landing. Check whether the review request went through.
> Show me what you found before sending anything again.

**Paused with a clear next step?** After the reset, send `Continue.`
first in the same chat. The [plugin](docs/AGENT-SETUP.md#after-a-pause) can remind
your agent to verify the last action. Codex keeps the reminder across
restarts. Claude Code needs the same running session.

If you already asked something else or work stopped abruptly, say

> Use Soft Landing. Check what already ran and continue.

**First prompt held?** Resend it when quota recovers. If work had already
started, check what ran first.

**Switching chats or agents?** Open the original project folder.
In new `notes.txt` files, copy the last paragraph starting with `Use Soft Landing.`
It includes the exact save ID and asks for a review without edits or retries.

For older saves, include the ID if you have it or describe the task.

> Use Soft Landing. Find my save about the login timeout. What changed?

Your agent can spot edits to the listed files, even when Git already
showed them as modified. [Try it with a missing reply](docs/DEMO.md).
If there’s no matching save, check the original chat and files first.

## Manual installation

Choose one option per agent. Both plugins include the save and review
commands. Both check all chats by default. You’ll need Git and Node.js 22+.

### Codex

In a terminal with the same Codex profile, run

```sh
codex plugin marketplace add c0ntrix/soft-landing
codex plugin add soft-landing@soft-landing
```

To choose chats individually, set `"onMentionOnly": true` in
`~/.codex/soft-landing.json` or the file in your `CODEX_HOME`.
If it’s new, use `{"onMentionOnly":true}`. Keep any existing settings.

Reopen the same chat and [review both hooks](docs/AGENT-SETUP.md#codex-plugin).
Once you trust them, start a prompt with `Use Soft Landing.` and look
for the **Hook** message. Sending just `Use Soft Landing.` activates
this chat without requesting a save. A `limits --plugin` preview alone
can’t confirm that hooks are running in this chat.

### Claude Code

In your current chat, enter

```text
/plugin install soft-landing --marketplace c0ntrix/soft-landing
```

To choose chats individually, enable **Only when I ask** in the
plugin’s settings in `/config`. Run `/soft-landing-quota` after a
reply to check the mode and last reading. If the command is missing,
try `/reload-plugins`.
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
