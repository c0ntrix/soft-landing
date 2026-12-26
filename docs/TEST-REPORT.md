# Validation

## Apple Silicon, 2026-12-26

The source checkout passed a two-turn test on macOS with Node 26.15.1,
Codex CLI 0.178.0 and ChatGPT sign-in. The controller read the account
limits, then checked the loaded thread's provider. Only the low-quota
signal was simulated.

1. During a shell command, the test injected a reading of 10% remaining.
   Codex accepted the pause request and saved a checkpoint for a file
   containing `437`.
2. The test stopped the server and resumed the same thread in a new process.
   Codex read the first file and wrote `444` to a second file. The test checked
   both values, the original modification time and the new checkpoint.

To repeat this test on a signed-in machine, run `node scripts/e2e.js` from
the source checkout. It spends real quota and leaves local test evidence
under `artifacts/`. Keep that evidence private. Offline CI never runs it.

The [native package checks](https://github.com/c0ntrix/soft-landing/actions/runs/51872512914)
also passed on Windows x64, macOS Apple Silicon and macOS Intel. The Apple
Silicon package was checked separately with the real CLI and a minimal
launcher PATH, including sign-in detection and skill discovery.

## Original controller, 0.1.0-rc.1

2026-09-09: Windows 10 x64, Node 24.13.0, Codex CLI 0.153.4, ChatGPT sign-in.

- 35 offline tests passed.
- Real quota reads completed without model calls.
- A real short task accepted and acknowledged a steering warning.
- A two-turn real test paused, saved a checkpoint, resumed through a new server and
  verified files without rewriting the first result.
- Warning percentages were injected. No real quota exhaustion or reset redemption.

Raw development records may contain project text and are excluded from public downloads.

## 0.2.0-beta.1

Windows, macOS Apple Silicon and macOS Intel each passed 40 offline tests and native
package installation checks in this
[successful CI run](https://github.com/c0ntrix/soft-landing/actions/runs/34783852040).
The tag workflow repeats these checks before publishing downloads.

[Package verification](PACKAGE-CHECK.md) records local and CI results. Offline tests use
fake Codex responses with real local processes/files: thresholds, resets, sparse data,
preflight races, RPC timeouts, disconnects, checkpoints, locks and resume checks.

## Limits of these checks

The tests do not exhaust real quota or redeem a reset. A short run cannot
establish a guaranteed stop time, exactly-once external effects or behavior
during power loss. Native packaging jobs use a scripted server.
