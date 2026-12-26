# What we tested

These are separate checks. The Codex trials used a signed-in account on
Apple silicon. The Claude Code and OpenCode trials used real clients with
local test providers. No test exhausted an account or redeemed a reset.

## 0.3.0-beta.2 packages

The [release build](https://github.com/c0ntrix/soft-landing/actions/runs/51959451725)
tested the [tagged source](https://github.com/c0ntrix/soft-landing/commit/faa6a15cbb6946595276a6a33dfeb2570d95e4c2)
and exercised both launchers on all three platforms.

| Platform | Passed | Skipped | Failed | Package check |
| --- | ---: | ---: | ---: | --- |
| Apple silicon Mac | 463 | 1 | 0 | Passed |
| Intel Mac | 463 | 1 | 0 | Passed |
| Windows x64 | 441 | 22 | 0 | Passed |

We downloaded the [four release ZIPs](https://github.com/c0ntrix/soft-landing/releases/tag/v0.3.0-beta.2).
Their SHA-256 files, GitHub digests and [build attestations](PACKAGE-CHECK.md#check-the-build-origin)
matched. An offline rebuild from the published source ZIP with the pinned
Node downloads reproduced all four archives byte for byte.

### What changed for a paused task?

- **Quota before a turn.** The server corrected a reset time by one second.
  A concurrent event reported 10% remaining and the reply reported 11%.
  The controller held the turn at 10%. We used a scripted server for
  [this boundary](https://github.com/c0ntrix/soft-landing/blob/v0.3.0-beta.2/test/controller.test.js).
- **Partial writes.** A local append stopped with a broken pipe (141)
  after writing only part of the output. The review flagged the failed
  command even though a later checkpoint suggested repeating it.
- **A real restart.** We repeated the [crash test](BENCHMARK.md) once
  on this tag, separately from the five original sessions. Signed-in
  Codex resumed the same thread, preserved the edit and verified the
  one receipt. We checked the recorded read against the resulting file.
- **Choosing a checkpoint.** Signed-in Codex used the packaged skill
  to review a specific ID from Claude Code and one from OpenCode. Each
  test project contained 20 other tasks with a marker phrase.
  Neither review listed tasks or returned that phrase. Project file
  hashes and modification times stayed unchanged.
- **Claude Code preview.** We repeated the [Mac launcher test](#claude-code-quota-preview)
  with the packaged code and scripted responses. The next request
  included the warning. The following prompt was blocked after the save.
  Four auxiliary requests still ran.

### Upgrading from 0.3.0-beta.1

On Apple silicon we used the downloaded beta 1 and beta 2 packages in
a temporary installation. The first version paused a signed-in Codex
task at a simulated 10% remaining. The first file contained `437` and
the second did not exist.

After the [update](../INSTALLATION.md#update) we opened the desktop
shortcut and chose **4**. We added a note with `a` and checked quota
with `q`. The saved state stayed byte-for-byte unchanged. Confirming
with `y` resumed the original thread with the note and wrote `444`.
We checked the original file's hash, inode and modification time,
both checkpoint files and the saved thresholds.

## 0.3.0-beta.1 packages

The [release build](https://github.com/c0ntrix/soft-landing/actions/runs/51953816667)
ran offline tests and built a ZIP on each platform.

| Platform | Passed | Skipped | Failed | Package check |
| --- | ---: | ---: | ---: | --- |
| Apple silicon Mac | 418 | 1 | 0 | Passed |
| Intel Mac | 418 | 1 | 0 | Passed |
| Windows x64 | 396 | 22 | 0 | Passed |

Platform-specific cases include POSIX signals, file permissions, path
handling and the Claude launcher. The Windows job checked that trying the
Claude launcher points to option **7**. All three jobs tested **OPEN** and **INSTALL**,
including the MCP tool list and rejection of conflicting profile settings
before contacting Codex.

We downloaded all four [release ZIPs](https://github.com/c0ntrix/soft-landing/releases/tag/v0.3.0-beta.1)
and their checksums. The [build attestations](PACKAGE-CHECK.md#check-the-build-origin)
matched the release workflow, tag and [source commit](https://github.com/c0ntrix/soft-landing/commit/89d6a305bdc10497fc12f343ff2dad05dbc6ce8a).
We rebuilt from the published source ZIP in an empty folder using the
pinned Node downloads. The result matched all four ZIPs byte for byte.

On Apple silicon we opened the downloaded menu from a path containing
spaces and punctuation. We tried both launchers in a temporary profile
with a minimal PATH. A changed file prompted a second confirmation.
Keystrokes typed during a slow quota check could not start a turn.

## A crash after a write

**Five consecutive Codex sessions resumed in their original threads.**
Each command had already appended a receipt when the test stopped the
app-server. Each draft changed before resume. Across all five sessions,
the draft edits survived, no second receipt appeared and Codex verified
both files without a new user instruction. [Trial results, scripts and limits](BENCHMARK.md)

## A quota warning during a command

On December 26, 2026 we ran the controller with Node.js 26.15.1 and Codex
CLI 0.178.0. Account and thread quota reads were real. The harness
injected **10% remaining** while the first command ran.

1. The first command wrote `437` and waited. Codex acknowledged the
   request to pause and saved a checkpoint. The second file did not
   exist when the task paused.
2. A new app-server process resumed the same thread. Codex read the first
   number, added seven and wrote `444` to the second file. The test matched
   both file hashes to the checkpoint and verified that the first file's
   modification time had not changed.

To repeat this test on a signed-in machine, run `node scripts/e2e.js`
from a checkout. It spends real quota and leaves local evidence under
`artifacts/`. Keep that folder private.

We also repeated the test with `30/15` and an injected **15%** reading.
The second process loaded both thresholds from the saved task. The first
file stayed intact and the resumed thread wrote the expected `444`.

## Switching agents

We ran **Claude Code 2.1.358** and **OpenCode 2.6.7** in isolated macOS
profiles. We used the settings printed by menu **7**, local stdio servers
and scripted model responses over loopback. We tested the clients and tool
calls, without using a paid subscription or testing how a hosted model
would decide when to save.

- **Claude Code to OpenCode.** Claude saved a draft and an unconfirmed
  request. We edited the draft. OpenCode used the ID from the checkpoint
  list, recovered all seven fields and reported the changed file.
- **OpenCode to Claude Code.** Between sessions we edited one file, moved
  another, left one untouched and created a missing file. Claude's tool
  result showed changed, missing, unchanged and unchecked respectively.
- **Back to Codex.** In two separate read-only sessions, signed-in Codex
  reviewed the portable saves from those clients. We pointed it at the
  packaged skill and asked for an offline comparison. It ran the skill's
  summary and file checks, identified all four file states in the OpenCode
  example and flagged the missing confirmation in both projects. Project
  file hashes and modification times were unchanged.
- **Sharing from Codex.** Neither client could list private managed tasks.
  With an explicit reference, both saw only the selected test checkpoint.
  After we changed a saved warning, restarting the server with the old
  reference failed. A new preview restored the connection.
- **Connection checks.** OpenCode's `mcp list --standalone` could report
  no configured server even when real tool calls worked. Claude's
  `mcp list` exited successfully for pending, connected and failed states.
  Check the displayed status and try a [handoff](AGENT-SETUP.md#try-a-handoff).
- **Project changes.** In a separate stdio test, replacing the project at
  the same path made listing, reviewing and saving fail without changing
  either folder. A byte-for-byte copy needed its own sharing preview.

## Claude Code quota preview

We tested the CLI and menu **8** in an interactive terminal. Thresholds
were `30/15`. We fed the generated status command **simulated** readings
of 28% and 13% remaining. The next model request received the checkpoint
warning. After the save, Claude stopped at the end of the tool batch.
The next user prompt was blocked. The main conversation stayed at two
requests, although auxiliary requests still occurred.

We edited the draft, reopened the original Claude session by ID and
verified that the review reported the edit. The temporary launch settings
were removed. This test did not use a live subscription meter or establish
a spending cap. [When a reading can be missing](AGENT-SETUP.md#claude-code-quota-preview)

Separate concurrent hook processes received a critical reading and events
around the 4 MiB limit. A verified batch at the limit returned a stop
request. A larger event returned a warning without requesting a pause.
The next verified batch still saw the critical reading.

## Upgrading from 0.2.0-beta.2

On Apple silicon we paused a signed-in Codex task in **0.2.0-beta.2**
after the first command wrote `437`. We injected the 10% reading. We
followed the [update steps](../INSTALLATION.md#update) in a temporary
installation and resumed with the downloaded **0.3.0-beta.1** CLI.
The same thread wrote `444` without new instructions. The task ID,
settings and original checkpoint stayed intact. The first file kept
its hash, inode and modification time.

In a separate test we used the [previous ZIP](https://github.com/c0ntrix/soft-landing/releases/tag/v0.2.0-beta.2),
a 0.3 candidate and scripted Codex servers on the same platform. We checked
the extracted menu and installed app across two temporary profiles.

- A weekday rule held a task at 25% remaining. After the simulated recovery,
  a pending two-paragraph instruction arrived once.
- A command that exited with code 130 appeared as a possible partial write.
  A lost turn receipt and a disconnected server kept their review warnings.
- After killing a test controller, the existing lock still prevented resume.
  Once both processes stopped, manual unlock allowed a history check. It
  identified the missing action and left the only receipt untouched.

The five saved tasks retained their IDs and original checkpoint files.
The installer refused to overwrite an existing installation. A different
profile, user or workspace could not load the saved thread.

## Offline coverage

From a source checkout, run the following without signing in.

```sh
node --test test/*.test.js
node scripts/offline-demo.js
node scripts/benchmark.js
```

The tests use disposable workspaces and scripted responses. Cases include
overlapping quota updates, resets, missing data, interrupted writes,
unconfirmed actions, a killed process, stale locks and changed files.
Platform-specific tests run where supported. The [native jobs](https://github.com/c0ntrix/soft-landing/actions/workflows/release.yml)
also run the [package checks](PACKAGE-CHECK.md) on Windows x64, Apple silicon
and Intel Macs without a live model.

## Earlier versions

The [0.2.0-beta.2 report](https://github.com/c0ntrix/soft-landing/blob/v0.2.0-beta.2/docs/TEST-REPORT.md)
covers earlier Windows and Mac tests, a signed-in Ctrl+C pause, changes of
plan, 38 upgrade cases and Codex CLI 0.180.0 compatibility checks.

## Limits

These tests cannot establish a guaranteed stop time, exactly-once external
effects or durability through power loss. Current Windows and Intel Mac
packages still need signed-in checks on those machines. The desktop app,
CLI, sandbox and account policies can change independently.

The [first-use observation](https://github.com/c0ntrix/soft-landing/blob/main/docs/LAUNCH.md#first-feedback-round)
is pending. We have checked what menu **6** displays. We have yet to
observe how quickly a new user can decide what to verify before retrying.
