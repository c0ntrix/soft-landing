# What we tested

**Two real Codex sessions paused and resumed on Apple silicon.** Both used
a ChatGPT sign-in and real project files. Both used controlled pause
conditions. We did not exhaust a real allowance or redeem a reset.

## A quota warning during a command

On December 26, 2026, the [source controller](https://github.com/c0ntrix/soft-landing/commit/caa7fbcc62b20072989596c72e64e9e248d671d9)
ran with Node 26.15.1 and Codex CLI 0.178.0 on macOS.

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

The [beta 2 Mac build](https://github.com/c0ntrix/soft-landing/commit/2267bc94bc602b5633f4b1b33245aa8444d72652)
was installed into a temporary skill folder. It ran with bundled Node 24.24.0,
a minimal launcher PATH and the same real Codex CLI.

1. The task was to write a foreword and then edit chapter two. One Ctrl+C
   during the first command paused it before the second edit.
2. A manual change to the foreword appeared as **changed** in the offline
   preview. A new instruction file asked Codex to preserve both files and
   verify the edit in a separate note.
3. A deliberate 100% pause threshold held that attempt without starting a
   turn. We deleted the instruction file and resumed with normal thresholds.
4. The same thread verified the edit, created the note and saved a checkpoint.
   The foreword and chapter two retained their exact bytes and timestamps.

## Offline coverage

Run these commands from a checkout. They need no account.

```sh
node --test test/*.test.js
node scripts/offline-demo.js
```

The tests use disposable workspaces and scripted responses. Cases include
overlapping quota updates, resets, missing data, interrupted writes,
unconfirmed actions, a killed process, stale locks and changed files.
Platform-specific tests run where supported. The [native package checks](PACKAGE-CHECK.md)
exercise Windows x64, macOS Apple silicon and macOS Intel without a live model.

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
