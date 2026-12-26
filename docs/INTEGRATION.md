# Architecture

Soft Landing starts its own Codex app-server over stdio. It does not read desktop
databases, attach to active desktop tasks or use session-private app tools.

```mermaid
flowchart LR
  U[Skill or menu] --> C[Local controller]
  C <-->|JSON-RPC over stdio| A[Codex app-server]
  A --> Q[Account quota]
  A --> T[Managed task]
  C --> S[Checkpoints and tool journal]
  C -->|Warning or pause request| A
```

The [official protocol](https://learn.chatgpt.com/docs/app-server) provides quota
reads/events, thread creation, turn start, steering, interruption and thread resume.
Soft Landing uses the public methods without opting into experimental APIs.
The [original Windows integration](TEST-REPORT.md) used CLI 0.153.4. Schema
checks and offline package tests cannot establish sign-in, sandbox behavior
or checkpoint delivery on newer Codex versions.

- `rpc.js`: subprocess lifetime, request correlation, timeouts, notifications.
- `limits.js`: pure quota interpretation, thresholds, resets, stale data.
- `controller.js`: preflight, steering, pause deadlines, task lifecycle.
- `store.js`: checkpoints, file hashes, durable journals, workspace locks.
- `environment.js` / `doctor.js`: executable discovery, read-only setup checks.
- `cli.js` / `menu.js`: user entrypoints.

Only start/resume begins a model turn. Quota polling supplements events to detect
other sessions' consumption. A quota update during a read covers only the
windows and account flags it reports. The controller still checks the rest
of the reply. For overlapping readings of the same period it keeps the higher
usage. A later reset or a subsequent full read can confirm recovery. A missing
known window blocks new turns until its data returns.

An explicit [`ordinaryUsageAllowed: false`](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L391-L395)
during a managed run blocks that run across restarts. Only a full quota read with `true` clears that
block. A reset, a higher remaining percentage or a missing permission field
cannot confirm recovery. Runs without a prior denial still use the usual
window checks on older servers.

A provider with [no individual spend cap](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L915-L925)
can send a placeholder percentage of 100. Soft Landing ignores that value.
It still checks account restrictions and requires a measured quota window.

Initial checks use the default provider. After thread creation or resume,
Soft Landing sends [`threadId` for quota reads](https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/app-server/README.md#provider-spend-in-account-usage-reads)
on servers reporting version 0.175.0 or newer. These reads skip the extra
lookup of individual reset credits. Older or unidentified servers
keep the default read. A failed scoped read never retries against the default
provider. Use a first-party ChatGPT default. A gateway can report different
windows and missing known windows still block a turn.

The [account protocol](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/app-server-protocol/src/protocol/v2/account.rs)
can identify the signed-in user and the account that owns a quota reading.
Soft Landing checks these separately. Once a task has seen either ID, a
missing or different value on the corresponding read blocks the task.
The controller stores only per-task fingerprints of these fields. A profile
directory alone cannot distinguish multiple accounts sharing one sign-in path.

Agent checkpoint blocks arrive through ordinary text; validation and storage make
no extra model call. Agent claims about checks are distinct from observed tool
outcomes. The controller replaces state with a synchronized temporary file and
flushes each journal entry. Command output keeps its last 16,000 characters.
Large diffs and structured tool results use excerpts. The journal marks omitted
content with `outputTruncated` and keeps up to 200 paths per file change.
Check the source files and original tool before relying on an excerpt.

For new locks and ignore rules it links a complete
file when possible. On volumes without hard links, an exclusive copy can leave
a partial file after a crash. A damaged lock or incomplete ignore file stops
new work for manual inspection. Ambiguous actions require verification.

Interactive approvals/forms are rejected and recorded as needing attention.
The selected sandbox stays enabled. No automatic reconnect/resume, usage reset or
quota purchase.

The installers, executable search and child environment handle platform
differences. On POSIX, the server runs in its own process group so the controller
can handle Ctrl+C first. No daemon is needed. Native CI checks installation and
the bundled runtime. A signed-in test separately exercises model access and the
Codex sandbox.

Other agent adapters need verified quota data, live warning delivery and durable
resume semantics. Hooks alone do not establish these. No other agent is supported yet.

