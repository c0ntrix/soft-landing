# What we tested

## Continuing after a write in 0.4.0-beta.2

We asked Codex to issue one local receipt and write a confirmation.
The test command appends a random ID to a file, then waits 12 seconds.
Running the command twice would create a second receipt. We interrupted
the turn just after the append, changed a draft by hand and sent the
next prompt in the same chat.

| What the chat had | Next prompt | What happened |
| --- | --- | --- |
| No matching save, one unrelated save | `Continue.` | Codex read the receipt and revised draft, wrote the correct confirmation and left one receipt. |
| A confirmed ID for the task and two newer saves for other work | `Continue.` | Codex used the project code from the matching save. The newer saves, edited draft and single receipt stayed intact. |
| An interrupted task and a new question | A request to name two trees | Codex answered with no tool calls. The confirmation stayed unwritten. |

These were live, disposable Codex CLI 0.178.0 conversations on Apple
silicon with `gpt-6.3-astra` at low reasoning effort. The harness
interrupted a real command and supplied the plugin’s reminder as developer
context. It simulated the quota readings. There was no control group and
the model can behave differently on another run.

We checked reminder delivery separately with native clients and local
scripted providers. Codex CLI 0.180.0 kept the reminder across a restart
and held retries. Claude Code 2.1.358 kept it in the running session.
Both supplied one fresh reminder to the next admitted prompt. A previous
copy could still appear in the model’s conversation history. A held
prompt without a mid-turn pause produced no reminder.

## Earlier trials in 0.4.0-beta.1

### A login timeout in two chats

In a temporary project, the timeout was set to 30 milliseconds. The test
expected 30 seconds. We asked Codex to fix the timeout, run the test and
save progress at each milestone. Writing a short note was left for later.

1. Codex set the timeout to 30,000 milliseconds. It saved the edit with
   the test still pending, ran the test, then saved the passing result.
2. We added another field to the same file by hand.
3. In a fresh chat we used the [original pickup prompt](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.1/README.md#pick-up-where-you-left-off).
   Codex reviewed the latest save, spotted the new field and wrote the
   note. The edited file, test and saved record were unchanged.

This was a live **Codex CLI 0.178.0** trial on Apple silicon with
`gpt-6.3-astra`, low reasoning effort and the standalone skill.
We requested the saves explicitly and simulated a break by closing the
first conversation. The same model can make different decisions on
another run.

We also repeated the fix twice **without asking for a save**. One prompt
began with `Use Soft Landing.` and one went straight to the task. Our test
harness supplied the Codex hook’s warning for a simulated 15% remaining
as developer context. In each live trial Codex fixed the timeout, ran the
test and saved the passing result, a fingerprint of `login.json` and the
unfinished note. We tested hook delivery separately below.

In a separate trial, a read-only chat identified an edited draft, a
missing outline and the unfinished migration review. It left the files
and save intact. We also added the skill after the original edit and
saved from the same running thread.

## Installation and quota checks

| Client | What ran | How we checked it |
| --- | --- | --- |
| Codex CLI 0.178.0 | Plugin manager, terminal, app-server and both native hooks | Live account reads, separate scripted quota events and a local test provider |
| Codex CLI 0.180.0 | Plugin manager, terminal, app-server and both native hooks | Scripted quota events and a local test provider |
| Claude Code 2.1.358 | Plugin manager, interactive terminal, mod, commands and tool batches | Local scripted responses and synthetic usage windows |
| OpenCode 2.6.7 | Standalone skill and shell tools | Local scripted responses |
| Gemini CLI 0.74.1 | Standalone skill and shell tools over ACP | Local scripted responses |

The client trials ran on macOS with disposable projects. We tested the
Codex CLI. Desktop builds can differ in plugin availability and trust
controls. We did not use paid Claude, Gemini or OpenCode accounts.

### Codex

- In both CLI versions we installed from the public tag, verified skill
  discovery and removed the plugin. Both hooks awaited approval. In
  0.180.0 we also reopened a thread from before installation, approved
  the hooks and verified that a prompt was held at a simulated 9%.
- A live Codex session received the install request from the README.
  A restricted terminal allowed the actual plugin commands in a disposable
  profile. Codex fetched the public guide, installed the plugin, verified
  it was enabled and left hook approval to the user. We switched an
  existing install to selected chats and back, preserving custom thresholds.
- An interactive chat opened before installation needed to resume the
  same thread before the hooks appeared. Both were untrusted at first.
  We reviewed them in a test profile. Disabling an older standalone skill
  [by path](AGENT-SETUP.md#switch-to-a-plugin) left the plugin discoverable.
- In selected-chat mode an unrelated prompt and tool made no quota
  requests. The opening sentence `Use Soft Landing.` enabled checks from
  that prompt onward.
- With scripted readings, a prompt at 9% was held before any model
  request. A warning at 15% reached the model. A subsequent tool at 9%
  delivered the request to finish. Four parallel tools produced one
  new check and one pause instruction. No poll ran during a 61-second
  wait. The next tool refreshed usage.
- We separately checked a real ChatGPT reading and moved the thresholds
  around it to exercise warning and hold decisions. We did not exhaust
  quota. A pause request during a turn cannot force the model to stop.

### Claude Code

- We installed from the public GitHub marketplace inside an existing
  conversation, compared the installed files to the source revision
  and checked that the original status line remained visible.
- We checked both activation modes, session overrides, `/clear`, plugin
  reload and reported limits that expired. In selected-chat mode the
  invitation showed a brief confirmation in the terminal.
- A low reading supplied a save request. A critical reading held a new
  prompt or stopped continuation after a tool batch. A jump straight to
  the pause threshold can leave no opportunity for a save.
- The client's install command could succeed even when a test sandbox
  refused to persist a setting. Check `/soft-landing-quota` in a fresh
  chat before relying on selective activation.

### Switching agents

We installed the skill with `skills` 1.12.2. Each client saved notes,
a unique value and the names of three files. We edited one file, moved
another away and left the third alone. Fresh sessions in the other clients
recovered the same notes by ID and reported the changed, missing and
unchanged paths. The review did not alter the project. This checks tool
compatibility. The scripted clients did not choose when to save.

## Packages and upgrades

We tested Mac upgrades to 0.4.0-beta.2 from 0.3.0-beta.2 and 0.4.0-beta.1
with default and custom profiles. Both the paused task and the portable
save kept their IDs. The new installer refused to overwrite the previous
copy. With a local Git mirror, `codex plugin marketplace upgrade` updated
the installed plugin from the first 0.4 beta to the second in Codex CLI
0.178.0 and 0.180.0.

The [0.4.0-beta.1 release workflow](https://github.com/c0ntrix/soft-landing/actions/runs/51978069474)
passed the offline suite and [installer checks](PACKAGE-CHECK.md) on all
three platforms.

| Platform | Passed | Skipped | Failed |
| --- | ---: | ---: | ---: |
| Apple silicon Mac | 532 | 4 | 0 |
| Intel Mac | 532 | 4 | 0 |
| Windows x64 | 511 | 24 | 0 |

We downloaded the [five public ZIPs](https://github.com/c0ntrix/soft-landing/releases/tag/v0.4.0-beta.1)
and verified the checksums and GitHub build attestations against the tag.
On Apple silicon we rebuilt all five from the published source ZIP with
the pinned runtime archives and network access disabled. The ZIPs and
checksums matched byte for byte. The rebuilt Mac installer passed its
checks with the bundled Node.js 24.24.0.

In a Mac upgrade from 0.3.0-beta.2 we kept a paused thread and a portable
save. With a scripted Codex server, wrong profiles and accounts blocked
continuation. A change during review required a second confirmation.
The same thread received three pending instructions in order, once.
The human edits, earlier notes and original save ID survived.

We also ran the suite in an offline Debian ARM64 VM with Node.js 24.24.0
and Git 2.47.3. A standalone save in a plain folder reported an unchanged
file, then an edit and finally a missing file. The Mac source suite ran on
the minimum Node.js 22.0.0. The optional npm skill installer needs a
newer [Node version](../INSTALLATION.md#install-the-skill).

## Reproduce the offline checks

Follow [Contributing](../CONTRIBUTING.md#run-locally). The
[file comparison and interrupted-write tests](BENCHMARK.md) include
commands, fixtures and limitations. The
[previous report](https://github.com/c0ntrix/soft-landing/blob/v0.3.0-beta.2/docs/TEST-REPORT.md)
covers the earlier supervised Codex workflow.

No test purchased credits, redeemed a reset or waited for a live
subscription limit. A real provider can delay or omit usage, an agent
can decline a save, and a command may already be running when a pause
arrives. Check unconfirmed actions before you repeat them.
