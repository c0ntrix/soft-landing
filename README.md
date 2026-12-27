<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><strong>Save your place before your coding agent hits a usage limit.</strong></p>
<p align="center"><a href="#install">Install</a> · <a href="docs/DEMO.md">Try the demo</a> · <a href="#when-should-it-pause">Set your limits</a> · <a href="docs/AGENT-SETUP.md">Agent setup</a> · <a href="INSTALLATION.md#1-download-your-zip">Downloads</a></p>

**Soft Landing watches your quota in Codex and Claude Code.** As you
run low, the plugin asks your agent to save progress and pause.
After the reset, pick up in the same chat. The saved notes tell
your agent what’s done, what to check and where to continue.

Your agent requested a review, then hit a limit before you saw the
reply. [Would you send it again?](docs/DEMO.md)

**Already at your limit?** Open the notes linked in the chat or
[find a save offline](INSTALLATION.md#review-a-save-offline).

## Install

You’ll need Git and Node.js 22+. Soft Landing is [free and open source](LICENSE).
Your agent uses its usual quota. In Codex, [trusted hooks](SECURITY.md#in-your-current-chat)
run outside the tool sandbox and check your default ChatGPT profile.

Paste this into Codex or Claude Code to **choose chats individually**.

```text
Install Soft Landing for selected chats only using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

<details>
<summary><strong>All chats</strong> · Install once and use your usual prompts.</summary>

```text
Install Soft Landing for all my chats using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

</details>

In **Codex**, reopen the chat. Review both commands in `/hooks` (CLI)
or **Settings → Hooks** (desktop, if available). Checks start once you
trust them. In **Claude Code**, confirm [your chosen mode](docs/AGENT-SETUP.md#choose-which-chats-to-protect)
in `/config`.

**Check setup** before giving your agent real work. In an idle chat,
send `Use Soft Landing.` This turns checks on in that chat without
requesting a save.

- **Codex CLI** · Look for the **Hook** message.
- **Claude Code** · Run `/soft-landing-quota` after the first reply.

Check for your chosen mode and a remaining percentage. Without a
reading, including on Codex desktop, [save manually](#pick-up-where-you-left-off).

For **selected chats**, start your first prompt like this.

> Use Soft Landing. Fix the login timeout and run the tests.

For **all chats**, use your usual prompts.

**Codex already working?** To start checks mid-task, send
`Use Soft Landing. Check what already ran and continue.`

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

Both plugins are in beta. [Codex checks all reported quota pools](docs/AGENT-SETUP.md#codex-plugin).
Claude Code uses its last reported limits. A five-hour reset can leave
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
Trust them to start checks. Send `Use Soft Landing.` and look for the
**Hook** message. A `limits --plugin` preview alone can’t confirm that
hooks are running in this chat.

### Claude Code

In your current chat, enter

```text
/plugin install soft-landing --marketplace c0ntrix/soft-landing
```

To choose chats individually, enable **Only when I ask** in the
plugin’s settings in `/config`. Run `/soft-landing-quota` after a
reply to check the mode and last reading.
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
