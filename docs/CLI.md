# Command line

`status` works offline. `doctor` and `limits` contact Codex without starting
a model turn. Use `start` and `resume` to run a Codex task. For the
interactive `claude` preview, `mcp` and `status --run ID --share-preview`,
see the [agent setup guide](AGENT-SETUP.md).

## Installed commands

After [installation](../INSTALLATION.md), open a terminal in your project.
The download includes Node.js. These examples use the default profile.
For a custom profile, set `app` to the full path of its `skills/soft-landing/app` folder.

**macOS**

```sh
app="$HOME/.codex/skills/soft-landing/app"
"$app/soft-landing" --version
"$app/soft-landing" status --list
"$app/soft-landing" --help
```

**Windows PowerShell**

```powershell
$app = Join-Path $HOME '.codex\skills\soft-landing\app'
& "$app\runtime\node.exe" "$app\src\cli.js" --version
& "$app\runtime\node.exe" "$app\src\cli.js" status --list
& "$app\runtime\node.exe" "$app\src\cli.js" --help
```

## From a checkout

Use Node.js 22+ in the repository root. No npm install is needed.
Run `node src/menu.js` for the desktop menu. For the commands below,
substitute your existing project folder and the run ID printed at start.
With an installed copy, replace `node src/cli.js` with the command above.

```sh
node src/cli.js doctor --json
node src/cli.js limits
node src/cli.js start --cwd "/path/to/project" --prompt "Find the test command. Leave files unchanged."
```

Use `--prompt-file task.md` for a multiline task. File arguments are relative
to the shell's working directory. `--cwd` selects the project and defaults to
that same directory. Git is optional.

**Pause** with Ctrl+C once. Keep the terminal open while Codex saves a
checkpoint. A second Ctrl+C requests an interrupt. A pause can arrive too
late for a new checkpoint.

**Find a task** with `status --list`. It shows IDs, last activity in UTC
and saved status, newest first. It omits goals, instructions, errors and
checkpoint notes even when an agent captures the output. If you already
know the ID, go straight to that task.

```sh
node src/cli.js status --cwd "/path/to/project" --list
```

**Review** the saved task and its files before returning to work.

```sh
node src/cli.js status --cwd "/path/to/project" --run RUN_ID --summary
node src/cli.js status --cwd "/path/to/project" --run RUN_ID --files
```

The summary separates reported progress and tests from unconfirmed actions.
The file check compares up to 200 paths listed in the checkpoint. It hashes
regular files up to 5 MiB. Check **changed**, **missing** and **unchecked**
paths yourself. An unchanged file says nothing about files outside that list.

**Resume** after checking live quota and any uncertain outcomes.

```sh
node src/cli.js limits --cwd "/path/to/project" --run RUN_ID
node src/cli.js resume --cwd "/path/to/project" --run RUN_ID
```

`limits --run` uses the saved settings and the default provider. It leaves
the saved task and thread untouched. Resume checks again, including the
loaded thread's provider on [supported servers](INTEGRATION.md).
A reset time on the clock alone cannot confirm a refill.

To change direction, add `--prompt "Keep the title."` or `--prompt-file FILE`
to `resume`. Review the guidance in the summary or menu. Keep the original
text until you can see it there. A wrong project, profile or account can
stop the request before the new instructions are saved.

| Label | What to check |
| --- | --- |
| Pending | A hold or rejection prevented delivery. The text is saved even if the file is removed. New instructions are appended in order. |
| Unconfirmed | A start receipt was lost. Verify whether the instruction ran before repeating it. |
| Earlier | A turn containing these instructions started. Check the actual outcome. |

Menu option **4** offers the same offline review, most recent activity first.
Use `n` and `p` to change pages and enter a number shown on the current
page. For a managed task, `q` checks live quota and Enter goes back.
Press `a` to add or edit a one-line note, such as “I verified receipt #42.
Skip the review request.” Leave the line empty to clear the draft. Only
`y` resumes with the note. Leaving the menu discards the draft.
If Codex saved an agent checkpoint, `s` opens a
[sharing preview](AGENT-SETUP.md#share-one-managed-codex-checkpoint).
If a checked file changes during review, the menu shows the updated list
and asks again.

## Scripts

- `doctor --json` separates working setup (`ok`) from sufficient quota
  with the defaults (`canStart`). An unavailable sandbox may only surface
  on the first task.
- `status --json` returns an array with goals, saved guidance, next steps and
  counts of unconfirmed actions and deliveries. An empty project returns `[]`.
  `status --run ID --json` returns one object including tool and warning records.
- Plain `status` prints a short list in a terminal and preserves the original
  per-task JSON output when redirected. Use `--json` for one JSON document.

| Exit | Meaning |
| --- | --- |
| 0 | Command succeeded, including a confirmed pause or a working setup with low quota. |
| 1 | Invalid input, setup or storage error, or a start held before a turn. Check the message and any saved run ID. |
| 2 | Failed setup check, blocking quota check, or a turn that needs attention, failed or was interrupted. |

The `claude` preview passes through the Claude process's exit code. For a
Codex task, a completed turn can still lack a recent checkpoint. Check the
result against your goal before treating the work as done.

## Configuration

By default, Soft Landing asks for a checkpoint at **20% remaining** and
requests a pause at **10%**. Choose both percentages for each new task.

In desktop option **3**, press Enter to keep the defaults, type `30/15` to
warn at 30% and pause at 15%, or paste a JSON file path. Check the thresholds
before typing `y`. If a pair also names a file, use the full path for the file
or include percent signs for the pair, as in `30%/15%`.

The same pair works with `limits` and `start` on the command line.

```sh
node src/cli.js limits --thresholds 30/15
node src/cli.js start --thresholds 30/15 --prompt "Find the test command."
```

Use percentages from 0 to 100, with the warning higher than the pause.
Decimals such as `22.5/12.5` work too. Resume uses the task's saved settings.

For more options, pass `--config FILE` instead of `--thresholds`. To replace
saved settings, use `resume --config FILE`. Each file starts from the defaults.
Unknown keys are rejected.

| Setting | Default | Effect |
| --- | --- | --- |
| `warningRemaining` | `20` | Ask for a checkpoint at or below this percentage. |
| `handoffRemaining` | `10` | Request a pause and hold new turns. |
| `mode` | `"finish"` | Allow a short finish after warning. Use `"pause"` to pause and hold new turns at the warning threshold. |
| `weekdayThresholds` | `null` | Override the two thresholds for five-hour windows. |
| `pollSeconds` | `60` | Supplement quota events with reads every 10 seconds or more. |
| `staleSeconds` | `180` | Maximum age of a reading. At least twice the poll interval. |
| `graceSeconds` | `120` | Wait 10–3600 seconds after asking for a pause before requesting an interrupt. |
| `limitIds` | `["*"]` | Watch all reported pools, or specify an array of exact pool IDs. |
| `sandbox` | `"workspace-write"` | Use `"read-only"` for review tasks. |
| `model`, `effort` | `null` | Inherit Codex settings. Optional effort values are `low`, `medium`, `high` and `xhigh`. |

For example, reserve more of Monday's five-hour allowance.

```json
{
  "weekdayThresholds": {
    "timeZone": "Europe/Berlin",
    "days": {
      "mon": { "warningRemaining": 30, "handoffRemaining": 15 }
    }
  }
}
```

Use a named IANA time zone and at least one of `mon`, `tue`, `wed`, `thu`,
`fri`, `sat` or `sun`. Every pair must satisfy
`0 <= handoffRemaining < warningRemaining <= 100`. The top-level values apply
on other days, to weekly windows and to any duration other than 300 minutes.
The local weekday changes at midnight in that zone. The next check or queued
warning uses the new thresholds. Server reset times stay in effect.

Check a file with `limits --config FILE` separately from `limits --run ID`.
The most restrictive monitored window wins. A missing known window or an
account block prevents a new turn.

## Codex discovery

Use the desktop menu's **5 · Sign in with ChatGPT** or run `codex login`.
API-key mode is unsupported. Soft Landing searches PATH and common desktop
and CLI locations. Set `CODEX_BIN` to an absolute executable path if needed.
On Windows use a native `codex.exe`. Run `doctor` from the same terminal.

## After a crash

Inspect `.soft-landing/runs/RUN_ID/` in the project. `state.json` holds
controller state, `checkpoint-*.json` records progress, Git status and file
fingerprints, and `events.jsonl` contains the journal. Keep these records
[private](../SECURITY.md). You still need your working files.

Verify that the controller and its app-server stopped. Check separately
launched processes and external effects. Only then use
`unlock --cwd "/path/to/project"` to remove a stale lock. Read the summary
before resuming. Never run two clients against the same task.

If the latest save failed, an earlier step may already be done. Compare
the journal, Codex thread and current files. Check external receipts before
repeating a command. A missing receipt alone cannot establish that it failed.
