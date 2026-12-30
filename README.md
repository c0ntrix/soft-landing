<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><a href="#install">Install</a> · <a href="docs/DEMO.md">Demo</a> · <a href="#when-should-it-pause">Limits</a> · <a href="INSTALLATION.md#1-download-your-zip">Downloads</a></p>

**Soft Landing watches your usage limits in Codex and Claude Code.**
As you approach a limit, the plugin asks your agent to save its progress
and pause before it gets cut off mid-task.

After the reset, pick up in the same chat. The saved notes tell your
agent what’s done, what still needs work and where to continue.
It can also check the files listed in the save for changes.

## Install

<details open>
<summary><strong>Claude Code</strong> · In your chat</summary>

```text
/plugin install soft-landing --marketplace c0ntrix/soft-landing
```

If `/soft-landing-quota` is missing, run `/reload-plugins`.

</details>

<details open>
<summary><strong>Codex</strong> · In your terminal</summary>

```sh
codex plugin marketplace add c0ntrix/soft-landing
codex plugin add soft-landing@soft-landing
```

Reopen the chat. Review and trust both Soft Landing commands in
`/hooks` (CLI) or **Settings → Hooks** (desktop, if available).
[Trusted hooks run outside the tool sandbox](SECURITY.md#in-your-current-chat).

</details>

### Choose which chats to monitor

**All chats (default):** Soft Landing runs automatically in every chat
where the plugin is enabled. No change to your usual prompts.

**Only selected chats:** Enable monitoring only when you start a message
with `Use Soft Landing.`

To use this mode, enable **Only when I ask** in Claude Code’s
`/config` or set [`"onMentionOnly": true` in Codex](docs/AGENT-SETUP.md#choose-which-chats-to-protect).

<details>
<summary><strong>Prefer to have your agent install it?</strong></summary>

Instead of running the commands above, paste this into Codex or Claude Code.

```text
Install Soft Landing for all my chats using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

For selected chats, replace `all my chats` with `selected chats only`.
In Codex, you still need to review and trust the hooks yourself.

</details>

<details>
<summary><strong>OpenCode, Gemini CLI and standalone skill</strong></summary>

Run this in your project and select the agents you use.

```sh
npx skills add c0ntrix/soft-landing
```

The standalone skill saves and reviews progress on request without automatic limit checks.
The Codex and Claude Code plugins already include this skill.
[Skill installation](INSTALLATION.md#install-the-skill)

</details>

[Installation guide](INSTALLATION.md) · [Change which chats get checked](docs/AGENT-SETUP.md#choose-which-chats-to-protect) · [Update or remove](docs/AGENT-SETUP.md#update-or-remove)

## When should it pause?

Soft Landing checks the limits reported for your account. The default
thresholds below show **how much quota is left**.

| Limit | Ask to save | Pause |
| --- | ---: | ---: |
| 5-hour | 15% | 5% |
| Weekly | 10% | 3% |
| Other limits | 20% | 5% |

At the save threshold, Soft Landing asks your agent to save its progress.

If **any** limit reaches its pause threshold, Soft Landing holds new prompts.
It asks Codex to wrap up. Claude Code stops after the current tool batch.

You can adjust both thresholds in [Codex](docs/AGENT-SETUP.md#codex-plugin)
or [Claude Code](docs/AGENT-SETUP.md#claude-code-plugin).

Both plugins are in beta. Codex checks the default ChatGPT profile.
Claude Code uses its last reported limits. Missing readings or a sudden
drop can leave you without a save.

**To save early**, say `Soft Landing, save my place.` while you can still
send prompts. Look for a `portable-` ID and a link to your notes.

## After the reset

If the next step is clear, send `Continue.` in the same chat. If work
stopped mid-task, check what ran before repeating anything.

> Use Soft Landing. Show me what changed since the last save and what I should check first.

**Switching chats or agents?** Open the original project folder and
paste the last paragraph of `notes.txt` into the new chat. It includes
the save ID and asks for a review before making changes.

[Read your notes offline](INSTALLATION.md#review-a-save-offline) · [Try an interrupted task](docs/DEMO.md) · [Recovery tests](docs/BENCHMARK.md)

## Requirements and privacy

The plugins require Git, Node.js 22+ and either a current Codex CLI
signed in with ChatGPT or Claude Code with support for plugin mods.
The `npx` command for the standalone skill requires Git, npm and
Node.js 22.20+. [Mac and Windows downloads](INSTALLATION.md#1-download-your-zip)
include Node.js and an offline demo.

Soft Landing stores notes and fingerprints of the files your agent lists
in `.soft-landing/` in your project. It can’t restore files. Keep using Git.

Connected project MCP clients can read saves. Your agent may send notes
to its model provider and use tokens to save progress. Keep secrets out
of the notes. Soft Landing has no telemetry.

[Security](SECURITY.md) · [CLI](docs/CLI.md) · [MCP](docs/AGENT-SETUP.md#other-local-mcp-clients) · [Tests](docs/TEST-REPORT.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
