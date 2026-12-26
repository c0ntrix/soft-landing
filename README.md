<h1 align="center"><img src="docs/banner.svg" alt="Soft Landing" width="100%"></h1>

<p align="center"><strong>Save your place before your coding agent hits a usage limit.</strong></p>
<p align="center"><a href="#install">Install</a> · <a href="#automatic-quota-checks">Quota checks</a> · <a href="docs/BENCHMARK.md">Benchmarks</a> · <a href="INSTALLATION.md">Downloads</a></p>

**Soft Landing adds checkpoints to the chat you’re already in.**
Save on demand in Codex, Claude Code, OpenCode or Gemini CLI.
The [Codex and Claude Code plugins](#automatic-quota-checks) can also watch your quota.

| When | Ask your agent |
| --- | --- |
| Before a break | `Soft Landing, save my place.` |
| After the reset | `Soft Landing, check what changed and pick up where I left off.` |

A checkpoint records what’s done, what’s uncertain and the next step.
When you return, your agent can see which files changed while you were
away. You can switch agents in the same project folder.

> **12 of 12 handoffs worked.** Each of the four clients saved once.
> The other three recovered the notes and correctly identified an edited
> file, a missing file and an untouched file. Codex used a live model.
> The other clients used scripted replies. [See the test](docs/BENCHMARK.md#four-agents-twelve-handoffs)

## Install

For on-demand saves, run this in your project and choose your agent.

```sh
npx skills add c0ntrix/soft-landing
```

Works on macOS, Windows and Linux with Git and Node.js 22.20+.
Return to your chat and ask for a save. Look for an ID starting with
`portable-`. [If the skill doesn’t appear](docs/AGENT-SETUP.md#use-your-existing-chat)

Want the agent to watch your quota too? **Choose a plugin below instead.**
Each plugin includes the skill.

## Automatic quota checks

You choose both percentages. The defaults leave room for a checkpoint
before the pause.

| Quota left | What happens |
| --- | --- |
| **20%** | Ask the agent to save progress at a safe point. |
| **10%** | Hold new prompts and request a pause at a tool boundary. |

Use `30/15` to get an earlier warning and pause. Any pair from 0 to 100
works, higher number first. Resume when you’re ready after the reset.

### Codex

```sh
codex plugin marketplace add c0ntrix/soft-landing
codex plugin add soft-landing@soft-landing
```

Reopen the same chat and review both commands in `/hooks`. The plugin
checks the default ChatGPT profile before each prompt and periodically
after tools run. Codex decides how to finish a turn already in progress.
[Set your thresholds](docs/AGENT-SETUP.md#codex-plugin)

### Claude Code

In your current chat, enter

```text
/plugin install soft-landing --marketplace c0ntrix/soft-landing
```

Use `/soft-landing-quota` to see the last reported limits or
`/soft-landing-quota 30/15` to change this session. Claude Code can stop
after a batch of tools. [How Claude reports usage](docs/AGENT-SETUP.md#claude-code-plugin)

Both plugins are in beta. If usage data is unavailable, work can continue.
A sudden drop can skip the warning. Check for a saved ID before leaving.

## What changed while I was away?

Suppose a teammate edits a draft you had already modified. A checkpoint
can spot that second edit even when Git still marks the file `M`.

```text
changed     draft.md
missing     outline.md
unchanged   check.txt
```

In our [11-file test](docs/BENCHMARK.md#one-handoff-eleven-files),
Soft Landing caught **7 of 7 changes** and flagged **0 unchanged files**.
Comparing Git status codes alone caught 5 of 7 and flagged one file
that had only been unstaged.

## What stays on your machine?

Soft Landing stores notes and file fingerprints in `.soft-landing/` in
your project. It can’t restore overwritten files. Keep using version control.

Project MCP clients can read portable saves. Your agent may send notes
to its model provider. A save can use tokens. Soft Landing has no telemetry
or background service. [Privacy and permissions](SECURITY.md)

## Optional desktop tools

The [Mac and Windows downloads](INSTALLATION.md#1-download-your-zip)
include Node.js and an offline demo. The menu can also supervise a
separate Codex task, track interrupted commands and resume the original
thread. [Five crash and recovery tests](docs/BENCHMARK.md#five-interrupted-codex-sessions)

### Watch a simulated resume

From a source checkout with Node.js 22+, run

```sh
node scripts/offline-demo.js
```

[CLI](docs/CLI.md) · [MCP](docs/AGENT-SETUP.md#other-local-mcp-clients) · [Test report](docs/TEST-REPORT.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
