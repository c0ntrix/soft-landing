# What we tested

**Each task resumed in its original Codex thread.** On December 26, 2026,
we tested beta 2 on Apple silicon with Codex CLI 0.178.0, a ChatGPT sign-in
and real files. We controlled the pause conditions. We did not exhaust an
allowance or redeem a reset.

## A quota warning during a command

We ran the [source controller](https://github.com/c0ntrix/soft-landing/commit/c606e189b5c640008162bb047bcc0b0d363c3b96)
with Node 26.15.1.

1. The task asked for two separate commands. The first wrote `437` and
   waited. While it ran, the harness injected **10% remaining** into the
   controller. Actual account and thread quota reads still ran.
2. Codex acknowledged the pause request for that turn. A later checkpoint
   matched the first file. The second file did not exist when the task paused.
3. A new app-server process resumed the same thread. Codex read the first
   number, added seven and wrote `444` to the second file. The test matched
   both file hashes to the checkpoint and verified that the first file's
   modification time had not changed.

To repeat this test on a signed-in machine, run `node scripts/e2e.js` from
the source checkout. It spends real quota and leaves local evidence under
`artifacts/`. Keep that folder private.

## A manual edit and a change of plan

We installed the Mac ZIP from the same revision into a temporary skill
folder. It ran with bundled Node 24.24.0 and a minimal launcher PATH.

1. The task was to write a foreword and then edit chapter two. One Ctrl+C
   during the first command paused it before the second edit.
2. A manual change to the foreword appeared as **changed** in the offline
   preview. A new instruction file asked Codex to preserve both files and
   verify the edit in a separate note.
3. A deliberate 100% pause threshold held that attempt without starting a
   turn. We deleted the instruction file and resumed with normal thresholds.
4. The same thread verified the edit, created the note and saved a checkpoint.
   The foreword and chapter two retained their exact bytes and timestamps.

## A crash after a write

In a [second Mac build](https://github.com/c0ntrix/soft-landing/commit/b983cb1703a6a26b444e9ecacc4da6ba9f873603),
we stopped the test project's Codex app-server while a command was running.
The command had appended a local receipt, but the controller had no
confirmation. The last checkpoint still said to issue the receipt.

Offline review showed the unconfirmed command. We asked Codex to check
the file before continuing. It found one receipt, left the file and its
timestamp intact, and wrote the verification in a separate file. The
original command remained marked unconfirmed in the log.

## Compatibility checks

- **Upgrading from beta 1.** We ran the [previous CLI](https://github.com/c0ntrix/soft-landing/tree/v0.2.0-beta.1)
  against a scripted server, then opened its saved tasks in beta 2.
  All 38 cases passed. They included lost start receipts, repeated quota
  holds after rejected pauses, incomplete history and a 30-second timeout.
  Offline review left the saved files unchanged.
- **[Codex CLI 0.180.0](https://github.com/openai/codex/releases/tag/rust-v0.180.0).**
  On Apple silicon, a clean profile found the installed skill and icons.
  Setup reported the missing sign-in. A temporary thread returned the
  expected sandbox, approval policy and provider. We did not start a
  model turn with this version.

## Offline coverage

Run these commands from a checkout. They need no account.

```sh
node --test test/*.test.js
node scripts/offline-demo.js
```

All 300 tests passed on Apple silicon with Node 22.0.0. The suite uses
disposable workspaces and scripted responses. Cases include
overlapping quota updates, resets, missing data, interrupted writes,
unconfirmed actions, a killed process, stale locks and changed files.
Platform-specific tests run where supported. The [three native jobs](https://github.com/c0ntrix/soft-landing/actions/runs/51886917437)
also run the [package checks](PACKAGE-CHECK.md) on Windows x64, Apple silicon
and Intel Macs without a live model.

## Earlier versions

- **0.2.0-beta.1** passed [three native package jobs](https://github.com/c0ntrix/soft-landing/actions/runs/34783852040)
  with 40 tests each. A local Windows setup check also verified ChatGPT
  sign-in, quota and skill discovery with Codex CLI 0.154.0-alpha.6.2.
- **0.1.0-rc.1** passed a signed-in warning, pause and resume test on
  Windows 10 x64 with Codex CLI 0.153.4 and Node 24.13.0. That test used
  simulated thresholds and verified the files after a server restart.

## Limits

These tests cannot establish a guaranteed stop time, exactly-once external
effects or durability through power loss. Current Windows and Intel Mac
packages still need signed-in checks on those machines. The desktop app,
CLI, sandbox and account policies can change independently.
