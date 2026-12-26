# Changelog

## 0.2.0-beta.2

- **Install offline.** The installers verify the bundled Node 24.24.0 runtime
  and skill files, preserve existing installations and remember the selected
  Codex profile. The desktop menu includes a paused example.
- **Review before resuming.** Browse saved tasks by recent activity. Compare
  checkpoint files and inspect missing receipts offline. Check live quota
  with `q` or `limits --run ID` without loading the thread.
- **Keep changes of plan.** Enter multiline tasks and add guidance on resume.
  A blocked attempt keeps the text. An uncertain delivery stays separate.
- **Pause earlier.** Use `mode: "pause"` at the warning threshold or configure
  daily thresholds for five-hour windows. New turns wait for fresh quota.
- **Check the original context.** Where Codex reports the necessary fields,
  verify the project, profile, account and provider before starting a turn.
- **Recover interrupted work.** Reconcile missing actions with thread history,
  preserve the last valid checkpoint and flag later tool activity.
  New projects get a private Git ignore rule inside `.soft-landing/`.

See the [update steps](INSTALLATION.md#update) and [CLI guide](docs/CLI.md).
Keep upgraded tasks on beta 2 or later. Beta 1 can skip pending instructions
and recovery warnings, and cannot read weekday settings.

## 0.2.0-beta.1

- Add Windows x64, macOS Apple silicon and Intel bundles with pinned Node runtimes.
- Add a Codex skill, setup check, menu and desktop launcher.
- Discover standard Codex installations automatically.
- Accept task text with `--prompt` and handle projects without previous runs.
- Provide English documentation, MIT licensing and release workflows.

## 0.1.0-rc.1 - 2026-09-09

- Implement Codex app-server orchestration, quota warnings and pause requests.
- Save durable checkpoints and tool outcomes. Resume with Git and file inspection.
- Handle resets, stale data, disconnects and ambiguous actions conservatively.
- Validate with offline tests and short real Windows integration tests.
