<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><strong>Save your place before your coding agent hits a usage limit.</strong></p>
<p align="center"><a href="#install">Install</a> · <a href="#when-should-it-pause">Set your limits</a> · <a href="docs/AGENT-SETUP.md">Agent setup</a> · <a href="INSTALLATION.md#1-download-your-zip">Downloads</a></p>

**Soft Landing watches your quota in Codex and Claude Code.** As you
run low, it asks your agent to save progress and pause. After the reset,
you can pick up in the same chat. Your agent can check what already
ran before it repeats a command.

## Install

Paste this into Codex or Claude Code. To choose individual chats,
replace `for all my chats` with `only when I ask`.

```text
Install Soft Landing for all my chats using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

- **Codex** · Reopen your chat. Review both commands in `/hooks` (CLI)
  or **Settings → Hooks** (desktop, if available). Checks start once
  you trust them.
- **Claude Code** · Run `/soft-landing-quota` after a response to
  see whether Claude reports usage.

For all chats, work as usual. With [Only when I ask](docs/AGENT-SETUP.md#choose-which-chats-to-protect),
start a chat with `Use Soft Landing.` You can also add it to your next
prompt in a chat that’s already open.

> Use Soft Landing. Fix the login timeout and run the tests.

[Read the instructions](INSTALL.md) · [Install manually](#manual-installation) · [OpenCode and Gemini CLI](#opencode-gemini-cli-and-manual-saves)

## When should it pause?

**You choose both thresholds.** The defaults are based on quota left.

| Remaining | What happens |
| --- | --- |
| **20%** | Soft Landing asks your agent to save progress at a safe point. |
| **10%** | Soft Landing holds new prompts. It asks Codex to wrap up. Claude Code stops after a batch of tools. |

Want more room? Set [Codex](docs/AGENT-SETUP.md#codex-plugin) or
[Claude Code](docs/AGENT-SETUP.md#claude-code-plugin) to `30/15`.
Choose any two percentages from 0 to 100, higher one first.

Both plugins are in beta. Codex checks the default ChatGPT profile.
Claude Code uses the last limits it reported. Missing data or a sudden
drop can leave you without a save. A held prompt never ran. Submit it
again when quota recovers.

## Pick up where you left off

If Soft Landing asked your agent to pause mid-task, come back to
the same chat after the reset and say

> Continue.

The [plugin](docs/AGENT-SETUP.md#after-a-pause) reminds your agent to
verify the last action. Codex remembers across restarts. Claude Code
needs the same running session.

**Switching chats or agents?** Open the same project folder and give
your agent the `portable-` ID from the original chat. If there was no
save, check the original chat and files first.

Your agent can spot a second edit to a file that Git still marks as
modified. It checks the files listed in the save.

```text
changed     draft.md
missing     outline.md
unchanged   check.txt
```

Taking a break early? Say `Soft Landing, save my place.`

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

Project MCP clients can read saves. Your agent may send notes to its
model provider. A save can use tokens. Soft Landing has no telemetry
or background service. [Privacy and permissions](SECURITY.md)

## Optional desktop tools

The [Mac and Windows downloads](INSTALLATION.md#1-download-your-zip)
include Node.js and an offline demo. The menu can also supervise a
separate Codex task, track interrupted commands and resume its original
thread. [How recovery works](docs/INTEGRATION.md)

[CLI](docs/CLI.md) · [MCP](docs/AGENT-SETUP.md#other-local-mcp-clients) · [Tests](docs/TEST-REPORT.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
