# How Soft Landing works

## Existing chats

The plugins use the agent’s own lifecycle events. The agent still owns
the conversation, permissions and tools. Both plugins include the same
[skill](AGENT-SETUP.md#use-your-existing-chat) as the standalone install.

| Boundary | Codex | Claude Code |
| --- | --- | --- |
| Before a prompt | `UserPromptSubmit` reads default account usage | `UserPromptSubmit` checks the last reported windows |
| During work | `PostToolUse` checks again after a cooldown | `PostToolBatch` checks at each batch boundary |
| Warning | Ask for a local save | Ask for a local save |
| Pause during a turn | Ask Codex to save and finish | Stop continuation after the batch |
| Pause before a prompt | Hold it without dispatch | Hold it without dispatch |

With [selective activation](AGENT-SETUP.md#choose-which-chats-to-protect),
start a prompt with `Use Soft Landing.` or send `Use Soft Landing` on
its own. Only user prompts can turn on checks in this way. Codex
remembers the chat in plugin data. Claude Code keeps the choice for
the running session. An invitation on its own can show usage without
asking for a save. Codex recognizes tools from that turn by a matching
turn ID in its recent checks. If the ID or cache is missing, normal tool
checks still apply.

The Codex hook runs a local app-server over stdio. It omits reset-credit
details. The first successful tool after a warning can trigger an immediate
read. After an unavailable prompt reading it can retry after three seconds.
Otherwise tool checks in one turn share a one-minute cooldown. A new
prompt always gets its own check when active. The plugin keeps evidence
of a critical reading or account denial through an incomplete reply.
Without that evidence, an unavailable check lets the chat continue.

Claude Code exposes usage in the mod runtime. The plugin chooses the
lowest remaining percentage among supported windows with a plausible
future reset. It asks for at most one save per foreground turn. It can
still stop a later batch in that turn. Identifiable background messages
and other plugins’ submissions can’t activate a chat or consume a pending
reminder. Older versions that omit both origin and source can make them
indistinguishable from user input.

After a mid-turn pause request the next foreground prompt can carry a
one-time reminder. It asks the agent to verify interrupted work if the
user is continuing that task. A warning or a held prompt alone leaves
no reminder. A held retry or a standalone activation keeps an existing
reminder. It needs no project access and does not imply a reset, a
successful save or permission to continue. See [retention](../SECURITY.md#in-your-current-chat).

## Save and review

The skill passes one JSON object on stdin to `save --json`. The same
offline code serves the local MCP tools. A save is written in a private
staging folder, then renamed into the project’s `.soft-landing/runs/`
directory. The human-readable `notes.txt` is a snapshot. A review reads
`state.json` and compares the listed paths with their original file
fingerprints. No model, account, running agent or Git repository is
required for either command. [CLI examples](CLI.md#save-and-review)

The notes are portable between clients in the same folder. A save never
grants permission to resume a different client’s private conversation or
repeat an action. The receiving agent checks the work under its own
current instructions.

## How a managed task works

For a separate supervised task, the menu and CLI call a local controller.
It starts a dedicated
[Codex app-server](https://learn.chatgpt.com/docs/app-server) over stdio.
It cannot attach to an existing desktop chat. No background service, desktop
database access or network listener is required.

```mermaid
flowchart LR
  U[Menu, CLI or skill] --> C[Controller]
  C <-->|JSON-RPC over stdio| A[Codex app-server]
  A --> Q[Account quota]
  A --> T[Managed thread]
  C --> S[Saved progress and journal]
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
the same period wins. A correction to an earlier reset time can't hide
an event for the period returned by that read. If the dates conflict
and the reply can't resolve them, Soft Landing waits for a consistent
reading. A new period or subsequent fresh read can establish recovery.
Undated consumption observed after expiry counts toward the next
confirmed period. A missing known window, an expired reading or stale data
blocks new turns.

An explicit [ordinary usage denial](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L391-L395)
survives restarts. Only a full read with `ordinaryUsageAllowed: true` can
clear it. An [unlimited individual allowance](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L915-L925)
can report 100 as a placeholder. It supplies no usable measurement.
Account restrictions still apply.

At the [configured thresholds](CLI.md#configuration) the controller sends
`turn/steer` to the active turn. The warning asks Codex to save progress.
The handoff asks Codex to end the turn at a safe boundary. If the grace
period expires, the controller requests `turn/interrupt`.

The controller rechecks queued notices when a reset time or window
duration arrives late. If a five-hour rule turns a queued pause into a
warning, a later drop to the pause threshold can still stop the turn.

A matching receipt confirms delivery. It doesn't establish whether the
save is valid or a tool succeeded. A turn ending before its handoff is
confirmed needs attention until a matching receipt arrives. A later
receipt cannot clear a recording error.

## What survives an interruption

Each run has its own folder under `.soft-landing/runs/`. The agent reports
progress in a JSON block. The controller validates it, records file hashes
and Git status, then writes the save and replaces the state file. A bad
final block leaves the last valid save in place with a warning.
If the final message never arrives separately, the controller can recover
the missing notes from the ordered list of items in the live completion.
It does so only when the list is complete, agrees with observed messages
and covers the tools already seen. A later tool makes the earlier file
state uncertain. On resume, conflicting historical notes trigger a warning.
The controller never adds fingerprints from today's files to an earlier save.

If the same progress message arrives twice, the controller keeps the
original fingerprints. Conflicting messages trigger a review warning.
If a new save fails, the controller flags the previous save for review,
even if both attempts were in the same turn. The flag stays until the
next successful save.

- **State** is written to a temporary file and flushed before replacement.
  A short file-sharing conflict retries the same rename. After a disconnect
  or a failed initial quota read, a failed local state write gets one more
  attempt. A persistent failure can prevent recording the error itself.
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

Two branches can point to the same commit with identical files. For a
managed task, the existing Git check also records a fingerprint of the
local branch name or marks a detached `HEAD`. If this differs at resume
or a previously known branch can’t be verified, Soft Landing warns you
and asks Codex to confirm the intended branch before editing. This is
advisory. Earlier saves, branches without a commit and unavailable Git
readings may have no branch to compare. Portable saves never run Git.

If the thread has newer activity than the saved turn, Soft Landing asks
you and Codex to check for later instructions. New, unmatched activity
during the resume checks can stop the attempt before a turn starts.
After a lost start reply, a single later turn can be a possible match.
Several candidates stay ambiguous even if a shorter history later shows
only one. Check the original thread before repeating an action.

The review flags failed remote calls, multi-file edits and moves that
may have taken effect in part. For failed commands, a reported interruption,
a timeout exit (124), a missing or contradictory exit code, or a possible
signal exit (129–159) can also mean a partial write. For example, a broken
pipe (141) can leave a partly written file. Other failures can have side effects too.
Check the command log and the destination before trying again.

A quota hold or rejected start preserves new instructions. A lost start
receipt leaves them as unconfirmed evidence. Only instructions sent with a
confirmed turn move into its prior guidance. A setup rejection or timeout
can save a pending edit. An explicit project, profile or account mismatch
can stop the attempt before that edit is stored. The controller never
restarts work automatically, buys credits or redeems a reset.

For 0.2.0-beta.1 tasks, a retry could overwrite the previous failure with a
quota hold. Offline review checks the last 64 KiB of the journal for a
start or completion record. Resume checks the thread for missing actions.
If several turns could match, verify them manually. A pause without a
matching handoff receipt needs attention even if a later quota hold
replaced the saved pause status.

<a name="portable-checkpoints"></a>

## Portable saves

The [local MCP server](AGENT-SETUP.md) reads one project and offers three
tools. Each save uses a new `portable-` ID. It writes one state file and
an ignore rule in a private staging directory. A single rename makes the
record visible. The server checks for a managed lock without taking one,
so a crashed client cannot leave the Codex controller locked out.

Portable notes have no thread, quota monitor, raw tool log or Git snapshot.
Review compares fingerprints without exposing hashes or file contents.
The server checks the launch path and directory identity around each call.
An unavailable or replaced folder invalidates the connection. The optional
`--share` reference binds the reviewed folder, notes, saved file checks and
warnings. These can flag active work or pending guidance without sending
the guidance itself. An open server also checks the share when listing or
reviewing it. A changed record requires a new preview. The
reference does not authenticate clients. Trust the agent and project
before connecting.

## Claude Code preview

The POSIX launcher runs an interactive Claude CLI with a session UUID and
temporary settings. Its status line tracks the highest reported usage
for each window in the original session. A redraw alone can't refresh a
reading. A higher usage figure or an advance in comparable request or API
time counters can confirm a new observation. A lower figure can't clear a
fresh pause early. If a newer confirmed reading also calls for a pause
or warning, it still applies when the peak expires. Each reading expires
at reset or after three minutes, whichever comes first.

At the warning threshold, a hook can ask Claude once to create a
portable save. Check for the returned ID before relying on that save.
At the pause threshold, it requests a stop after a tool batch
or blocks the next user prompt. If the event exceeds 4 MiB, the hook
warns without requesting a pause. There is no preflight, background
polling or automatic restart. Claude owns the conversation, permissions
and sign-in.

See the [offline inspection commands](CLI.md) and [validation report](TEST-REPORT.md).
