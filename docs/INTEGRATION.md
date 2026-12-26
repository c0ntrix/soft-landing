# How a managed task works

The menu and skill call the same local controller. It starts a dedicated
[Codex app-server](https://learn.chatgpt.com/docs/app-server) over stdio.
It cannot attach to an existing desktop chat. No background service, desktop
database access or network listener is required.

```mermaid
flowchart LR
  U[Menu, CLI or skill] --> C[Controller]
  C <-->|JSON-RPC over stdio| A[Codex app-server]
  A --> Q[Account quota]
  A --> T[Managed thread]
  C --> S[Checkpoint and journal]
```

## Starting a turn

1. Lock the project. Save the original goal before asking Codex to work.
   On resume, check that the reviewed task still matches the saved state.
2. Check the profile, ChatGPT sign-in and default provider's quota.
   A hold here leaves the task available for manual resume.
3. Start a thread, or load the saved thread and check that it's idle.
   Check the returned project, provider, approval policy and sandbox when
   the server supplies them. The controller rejects interactive requests.
4. Read quota again. Save the pending start and recheck freshness and
   thresholds before dispatch. Only the `turn/start` receipt identifies the
   active turn. Earlier tool events stay provisional until the IDs match.

The [account protocol](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/app-server-protocol/src/protocol/v2/account.rs)
distinguishes the signed-in user from the owner of the reported quota.
Soft Landing stores separate per-task fingerprints when these IDs are
available. Once recorded, a missing or different ID on the corresponding
read blocks the task. Older servers can omit the IDs.

Servers reporting version 0.175.0 or newer receive the
[loaded thread ID on quota reads](https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/app-server/README.md#provider-spend-in-account-usage-reads).
These reads skip the extra reset-credit lookup. If one fails, the controller
doesn't retry it against the default provider. Older and unidentified
servers keep the default read. Use a first-party ChatGPT default.

## Deciding when to pause

Quota events update only the fields they report. Polls also pick up usage
from other sessions. If events overlap a full read, the higher usage for
the same period wins. A new period or subsequent fresh read can establish
recovery. Undated consumption observed after expiry counts toward the next
confirmed period. A missing known window, an expired reading or stale data
blocks new turns.

An explicit [ordinary usage denial](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L391-L395)
survives restarts. Only a full read with `ordinaryUsageAllowed: true` can
clear it. An [unlimited individual allowance](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L915-L925)
can report 100 as a placeholder. It supplies no usable measurement.
Account restrictions still apply.

At the [configured thresholds](CLI.md#configuration) the controller sends
`turn/steer` to the active turn. The warning asks for a checkpoint. The
handoff asks Codex to end the turn at a safe boundary. If the grace period
expires, the controller requests `turn/interrupt`.

A matching receipt confirms delivery. Checkpoint validity and tool outcomes
are separate facts. A turn ending before its handoff is confirmed needs
attention until a matching receipt arrives. A later receipt cannot clear
a recording error.

## What survives an interruption

Each run has its own folder under `.soft-landing/runs/`. The agent reports
progress in a JSON block. The controller validates it, records file hashes
and Git status, then saves a checkpoint and replaces the state file. A bad
final block leaves the last valid checkpoint in place with a warning.
If a final message never arrived separately, the controller checks the
ordered item list in the live completion. It accepts a missing checkpoint
only when the list is complete, agrees with observed messages and covers
the tools already seen. A later tool makes the earlier file state uncertain.
On resume, conflicting historical notes trigger a warning. A historical
checkpoint never acquires fingerprints from today's files.

- **State** is written to a temporary file and flushed before replacement.
  A short file-sharing conflict retries the same rename. A persistent
  failure stops the controller and can prevent recording the failure itself.
- **Journal** entries are flushed individually. A partial final line is
  preserved and separated from future records. Commands keep the last
  16,000 output characters. Large diffs and structured results use excerpts
  marked `outputTruncated`. Each change record lists up to 200 paths.
- **Workspace lock and ignore rules** use exclusive creation. On filesystems
  without hard links, a crash can leave a partial copy. Inspect damaged
  records before starting again.

## Returning to the task

Resume checks the listed files and Git state again. It compares interrupted
turns against Codex history, flags missing actions and keeps gaps visible
when history is incomplete. An accepted command can still have an uncertain
external outcome. Verify it before retrying.

A local hold or rejected start preserves new instructions. A lost start
receipt leaves them as unconfirmed evidence. Only instructions sent with a
confirmed turn move into its prior guidance. The controller never starts a
new turn automatically, buys credits or redeems a reset.

For beta 1 tasks, a retry could overwrite the previous failure with a
quota hold. Offline review checks the last 64 KiB of the journal for a
start or completion record. Resume checks the thread for missing actions.
If several turns could match, verify them manually. A pause without a
matching handoff receipt needs attention even if a later quota hold
replaced the saved pause status.

## Portable checkpoints

The [local MCP server](AGENT-SETUP.md) reads one project and offers three
tools. Each save uses a new `portable-` ID. It writes one state file and
an ignore rule in a private staging directory. A single rename makes the
record visible. The server checks for a managed lock without taking one,
so a crashed client cannot leave the Codex controller locked out.

Portable notes have no thread, quota monitor, raw tool log or Git snapshot.
Review compares fingerprints without exposing hashes or file contents.
The optional `--share` reference binds one managed checkpoint's notes,
saved file checks and warnings to the offline preview. A fresh server
rejects a changed reference. The reference does not authenticate clients.
Trust the local agent and the project before connecting.

## Claude Code preview

The POSIX launcher runs an interactive Claude CLI with a session UUID and
temporary settings. Its status line stores the most recent usable readings
from the original session. A redraw alone cannot refresh the observation.
A hook can ask Claude to save a portable checkpoint at the warning
threshold. At the pause threshold, a hook stops the conversation after
a tool batch or blocks the next user prompt. There is no preflight,
background polling or automatic restart. Claude owns the conversation,
permissions and sign-in.

See the [offline inspection commands](CLI.md) and [validation report](TEST-REPORT.md).
