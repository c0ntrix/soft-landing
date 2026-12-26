# CLI guide

Source use needs Node.js 22+ and Codex signed in with ChatGPT. No npm install.

```sh
node src/cli.js doctor
node src/cli.js limits
node src/cli.js limits --cwd "/path/to/project" --run RUN_ID
node src/cli.js start --cwd "/path/to/project" --prompt "Your complete task"
node src/cli.js status --cwd "/path/to/project"
node src/cli.js status --cwd "/path/to/project" --run RUN_ID --summary
node src/cli.js status --cwd "/path/to/project" --run RUN_ID --files
node src/cli.js resume --cwd "/path/to/project" --run RUN_ID
```

Use `--prompt-file task.md` for multiline instructions. The project must exist.
Git is optional. The menu is `node src/menu.js`.

Add instructions to a continuation with `resume --run RUN_ID --prompt "Keep the title."`
or `--prompt-file`. If quota blocks the turn, the task keeps the text even if
you remove the file. New instructions are appended in order. Review **Pending
guidance** in the menu or `status --run RUN_ID --summary` before resuming.
**Unconfirmed guidance** may already have reached Codex. Check the outcome
before requesting the same action again.

Desktop menu option 4, **View or resume a saved task**, shows the checkpoint
summary and file preview offline. Tasks with recent activity come first.
Use `n` and `p` to page through longer lists. Press Enter to go back or type `q` at the
resume prompt for one live quota check using the task's saved settings.
This is the same as `limits --run RUN_ID` in the project. It leaves the run
untouched and returns to the same resume prompt. This check uses Codex's default provider
because the saved thread is offline. Resume checks again before starting a turn.

Option 2 and plain `limits` use defaults. To check a specific configuration
file, use `limits --config FILE` separately from `--run`.

For scripts, `status --json` returns an array, including `[]` for an empty
project. It counts unconfirmed actions and warning deliveries. Use
`status --run RUN_ID --json` for one object with the tool and warning records.
Plain `status` prints a short list in a terminal and preserves the original
per-task JSON output when redirected.

Use `status --run RUN_ID --summary` after a pause to read the saved run status,
checkpoint progress, recorded tests, and unresolved actions. The summary runs
offline and leaves the saved run untouched. Verify the workspace and any
uncertain outcomes before following the checkpoint's next step.

Use `status --run RUN_ID --files` before resuming to compare files listed in the
saved checkpoint with their stored fingerprints. The preview works offline and
reports each listed file as unchanged, changed, missing, or unchecked. The check
covers up to 200 listed paths and regular files up to 5 MB. It displays paths
and results only.

The installed skill includes its runtime. Windows: run `<skill>/app/runtime/node.exe`
with `<skill>/app/src/cli.js` and the command arguments. Mac:
`<skill>/app/soft-landing` accepts the same arguments.

## Codex discovery

The tool checks PATH and standard desktop/CLI installation locations. For a custom
installation set `CODEX_BIN` to the absolute executable path. Windows requires a
native `codex.exe`, not a `codex.cmd` shim.

```powershell
$env:CODEX_BIN = 'C:\path\to\codex.exe'
node src/cli.js doctor
```

```sh
export CODEX_BIN="/path/to/codex"
node src/cli.js doctor
```

Sign in through `codex login` or the menu. Agent tasks require ChatGPT sign-in;
API-key authentication is rejected.

## Configuration

Use `--config soft-landing.example.json`. Resume uses saved settings unless
explicitly replaced. Unknown keys and invalid values fail.

| Key | Default | Meaning |
| --- | --- | --- |
| `warningRemaining` | 20 | Warn at or below this remaining percentage |
| `handoffRemaining` | 10 | Request pause and block new turns |
| `weekdayThresholds` | `null` | Optional local-day overrides for five-hour windows |
| `mode` | `finish` | Finish if realistic; otherwise checkpoint and end |
| `mode: "pause"` | optional | Pause and block new turns at the warning threshold |
| `pollSeconds` | 60 | Extra quota read interval; minimum 10 |
| `staleSeconds` | 180 | Maximum received-data age |
| `graceSeconds` | 120 | Time before requesting interruption |
| `limitIds` | `["*"]` | All reported pools/windows |
| `sandbox` | `workspace-write` | Alternative: `read-only` |
| `model`, `effort` | `null` | Inherit Codex settings |

To opt in from the desktop menu, choose **Start a new task** and paste the full
path to your configuration JSON file when prompted. Press Enter at that prompt
to use the defaults. From the CLI, pass the file to `start --config` or
`limits --config`. Resume uses the profile saved for the run, including when
resuming from the desktop menu. With a profile, `limits --config` shows the
effective five-hour thresholds and the local weekday and time zone used to
select them. The saved run summary, also shown in the menu, labels its most
recent recorded quota evaluation as offline. Resume checks quota again.

For example, save this configuration to a JSON file.

```json
{
  "weekdayThresholds": {
    "timeZone": "Europe/Berlin",
    "days": {
      "mon": { "warningRemaining": 30, "handoffRemaining": 15 },
      "tue": { "warningRemaining": 25, "handoffRemaining": 12 }
    }
  }
}
```

Use a named IANA time zone and at least one of `mon`, `tue`, `wed`, `thu`,
`fri`, `sat`, or `sun`. Each listed day needs both percentages with
`0 <= handoffRemaining < warningRemaining <= 100`. The top-level thresholds
apply on omitted days and to every window whose reported duration differs from
300 minutes or is unknown, including the weekly window. Daylight saving follows
the named zone. The controller applies the new day's thresholds at the next
quota check or queued warning delivery, using the same measurement while it
remains fresh. Account blocks still apply, and local midnight leaves the quota
window and its server reset time in place.

A clock reaching the reset time does not establish that quota renewed. Server data
must confirm it. Missing known windows block new turns. Explicit pool IDs can be
selected; the controller does not guess model-to-pool mappings.

## State and recovery

Under `<project>/.soft-landing/runs/<run-id>/`:

- `state.json`: atomically replaced controller state.
- `checkpoint-*.json`: goal, progress, files, checks, open issues, uncertain outcomes,
  next step, Git state and file hashes.
- `events.jsonl`: durable tool/message journal.

Checkpoints do not back up file contents. Resume checks up to 200 mentioned files
and hashes files up to 5 MB. Paths outside the project are rejected. Actual state
must be checked before repeating actions with uncertain outcomes.

Ctrl+C requests a pause; a second Ctrl+C requests interruption. An expired grace
period requests interruption too. Separately launched background processes may survive.

After a crash, inspect the saved state and verify the controller/server stopped.
Only then use `unlock --cwd <project>`. Do not resume the same run in concurrent
clients. There is no universal exactly-once guarantee for external effects.

