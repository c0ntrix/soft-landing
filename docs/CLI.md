# Command line

For automatic checks in an existing chat, [install the plugin](AGENT-SETUP.md).
These commands also work from scripts and the standalone skill.

| Command | What it does | Needs an account |
| --- | --- | --- |
| `demo` | Try a simulated pause in a temporary project | No |
| `save --json` | Read notes on stdin and save them in the project | No |
| `review --run ID` | Return saved notes and current file checks as JSON | No |
| `review --list` | Find portable saves by their goal previews | No |
| `status --pick` | Choose a task by number and review it offline | No |
| `status --list` | List local IDs, dates and statuses | No |
| `limits --plugin` | Preview the Codex plugin’s quota decision | ChatGPT |
| `doctor` | Test the Codex connection and default thresholds | ChatGPT |
| `start`, `resume` | Run a separate supervised Codex task | ChatGPT |

## Find the command

From a source checkout, use `node src/cli.js`. For a project skill
with Node.js 22+, use the installed path instead.

```sh
node .agents/skills/soft-landing/app/src/cli.js --version
```

For a Claude Code project skill, replace `.agents` with `.claude`.
Plugins have their own copy. In the plugin folder, look for
`soft-landing/app/src/cli.js` and use its full path.

- **Codex** · `codex plugin list --marketplace soft-landing --json`
  shows the installed version. In Codex CLI 0.178.0 the plugin folder
  is `plugins/cache/soft-landing/soft-landing/<version>` under
  `CODEX_HOME` (normally `~/.codex`). Check the version before use.
- **Claude Code** · Run `claude plugin list --json` and find
  `installPath` on the enabled `soft-landing@soft-landing` entry.

An update can leave the old copy on disk. Check that the CLI version
matches the enabled plugin before you replace your saved command.
Run both lines in the project folder with the path you found.

```sh
node "/path/to/cli.js" --version
node "/path/to/cli.js" status --pick
```

To find an older task, type `/release` at the task number prompt to
filter all pages by part of a goal, save ID or listed project-relative path. For example,
`/tax.js` finds saves that list that file, even if it was only planned.
Matching ignores case. The filter skips file contents and progress notes.
Enter `/` to clear the filter. Choose a number from the displayed list,
even for a single match. You’ll see its saved notes, file changes and
any unconfirmed actions. The list includes private supervised tasks.
The [desktop menu](../INSTALLATION.md#review-a-save-offline) also works
without an agent.

**Earlier versions** · From 0.3.0-beta.2 through 0.4.0-beta.2, list
the IDs, then replace `ID` with the one you want. For older desktop
versions, choose menu **4**.

```sh
node "/path/to/cli.js" status --list
node "/path/to/cli.js" status --run ID --summary
node "/path/to/cli.js" status --run ID --files
```

Open the original project folder to continue work. File checks on a
copy compare the notes with the files in that copy.

## Save and review

These examples use a source checkout. Change `--cwd` to the project
folder. Without it, Soft Landing uses the shell's working directory.
No Git repository, agent or network is required.

Keep the same absolute `--cwd` even when a command runs in a subfolder.
For example, after running tests in `packages/api`, save from the original
project with `packages/api/report.json` as the path. Each folder has
its own saves. Reviews never search parent or child folders.

**macOS and Linux**

```sh
node src/cli.js save --cwd "/path/to/project" --json <<'NOTES'
{
  "goal": "Finish the release notes without publishing.",
  "completed": ["Drafted the upgrade section."],
  "files": ["draft.md"],
  "uncertain": ["A review request may have been sent."],
  "nextStep": "Check the review queue before sending another request."
}
NOTES
```

**Windows PowerShell**

```powershell
& {
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    @'
{
  "goal": "Review the upgrade notes.",
  "files": ["draft.md"],
  "nextStep": "Check the example before publishing."
}
'@ | node src/cli.js save --cwd "C:\Projects\notes" --json
}
```

Send one UTF-8 JSON object with `goal` and `nextStep`. Optional arrays are
`completed`, `tests`, `open`, `uncertain` and `files`. Use up to 50 nonempty
strings per array, 4,096 characters per string and 32 KiB of notes total.
Use project-relative paths with forward slashes. Omit secrets. Connected
[MCP clients](AGENT-SETUP.md#other-local-mcp-clients) can read these saves.

The receipt contains `id`, `at` in UTC and three counts. Each distinct
path counts once. Use the same spelling throughout. On some filesystems,
`README.md` and `Readme.md` name one file but count as two paths.
`fingerprintedCount` covers file contents, `absentCount` counts paths
confirmed absent and `uncheckedCount` covers paths Soft Landing couldn't
inspect. Keep the ID and review in the same project.

Open `.soft-landing/runs/<ID>/notes.txt` for a plain-text copy. This
file shows the observations at save time. If the disk fills up while
creating the copy, the receipt can include `notesUnavailable: true`.
Keep the ID. Reviews use `state.json` and still work without the copy.

From beta 8, the last paragraph of new notes is a request you can paste
into a chat with the skill in the original project folder. Check the ID
against your receipt. Copy from `Use Soft Landing.` to the end. The
request asks the agent to check that save and stop before making edits
or retrying actions. It doesn’t grant or restrict permissions.

For an older save, `status --pick` can print the same request. A moved
project still supports offline review. Its saved text hasn’t changed,
so use the request only in the original location.

```sh
node src/cli.js status --cwd "/path/to/project" --list
node src/cli.js review --cwd "/path/to/project" --list
node src/cli.js review --cwd "/path/to/project" --run PORTABLE_ID
```

`status --list` shows IDs, dates and statuses without notes.
`review --list` includes the first 200 characters of each portable goal,
ten saves at a time. `goalTruncated: true` marks a longer goal. Give each
task a distinctive opening and keep the same wording until its goal
changes. Pass `nextOffset` as `--offset N` for the next page.
Only share this output if the agent may read those goals. Check any
warning about unavailable saves before relying on an older entry.

With a single portable save, `review` needs no ID. Use `review --latest`
to select the newest explicitly. If a record is unreadable or the latest
time is ambiguous, choose an ID yourself. The JSON includes the notes
and a result for each listed path. Only regular files up to 5 MiB get a
content fingerprint. **Changed** covers edits, a different resolved
path for a link, and on macOS and Linux, a change to execute permissions.
For existing files, saves from before beta.7 compare only the contents.

**Created** means a file appeared at a previously absent path.
**Absent** means neither check found a file there. **Missing** means
a previously fingerprinted file is gone. **Unchecked** means the
comparison couldn't be made.

For example, switching branches can redirect `current/review.json`
to a receipt for an older release. Since beta.9, Soft Landing records
a hash of the expected destination even for absent files. A different
destination makes the comparison **unchecked**. Use the same spelling
and capitalization for new folders and files. Verify the release and
request ID before retrying. A missing receipt alone can't tell you
whether a request went through.

Treat the notes as history. Review current files and external effects
before acting. A `portable-` ID works across agents in the same folder.
The `resume` command is only for supervised Codex tasks.

If the chat lost a reply, the last ID you saw may predate a successful
save. A review checks the full goal against other readable portable saves
in this folder. It flags a later match, a tied timestamp or possible
overlap while the agents checked files. Save order still follows the
start time. Older saves lack the end time, so some overlaps can go
undetected. The review keeps the ID you chose. Check which save applies
before repeating a step. An unreadable record or a change to the goal
can hide a match.

In a copy of the project, `status --run ID --summary` can still show
the original notes. `status --run ID --files` compares them with files
in the copy. Both warn you about the move. Return to the original
folder for a handoff. If a save is damaged, check the project yourself
before choosing an earlier ID.

## Preview a Codex quota check

```sh
node src/cli.js limits --plugin
node src/cli.js limits --thresholds 30/15
```

Each command reads the default Codex profile without starting a model
turn. Plain `limits` uses the window defaults below. The first example uses the plugin's
[profile settings](AGENT-SETUP.md#codex-plugin) and shows what trusted,
active hooks would do. It cannot verify trust or activation in another
chat. For `--plugin`, exit 2 means hold the prompt. Missing data without
a known hold returns 1. A warning or healthy reading returns 0.
The plugin checks every reported pool and uses anonymous labels.
Plain `limits` can include identifiers and server diagnostics. Keep its
output local. If multiple windows hold a prompt, the first reset may be
too early to try again.

## Installed commands

After **INSTALL** from a [desktop ZIP](../INSTALLATION.md#1-download-your-zip),
open a terminal in your project. These examples use the bundled Node.js
and the default Codex profile.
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

### Supervise a separate Codex task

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

**Pause** with Ctrl+C once. Keep the terminal open while Codex saves
progress. A second Ctrl+C requests an interrupt. A pause can arrive too
late for a new save.

**Find a task** with `status --list`. It shows IDs, last activity in UTC
and saved status, newest first. It omits goals, instructions, errors and
saved notes even when an agent captures the output. If you already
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
The file check compares up to 200 paths listed in the save. It hashes
regular files up to 5 MiB. Check **changed**, **missing**, **unchecked**
and **created** paths yourself. An unchanged file says nothing about files outside that list.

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
If Codex saved progress, `s` opens a
[sharing preview](AGENT-SETUP.md#share-one-managed-codex-save).
If a checked file changes during review, the menu shows the updated list
and asks again.

## Scripts

- `doctor --json` separates a working Codex connection (`ok`) from
  sufficient quota with the defaults (`canStart`). It doesn't test chat
  hooks or exercise the sandbox. [Check your chat plugin separately](../README.md#install).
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

The `claude` preview passes through the Claude process's exit code.
A Codex turn can finish without a new save. Check the result against
your goal before treating the work as done.

## Configuration

The Codex plugin profile accepts `warningRemaining`, `handoffRemaining`,
`windowThresholds`, `weekdayThresholds` and `onMentionOnly`. Other settings below apply only
to supervised tasks. Warning/pause defaults are **15/5%** remaining for
five hours, **10/3%** for weekly and **20/5%** for other limits.
Setting either top-level percentage applies a global pair, with 20% or 5%
for the omitted half. A pair under `windowThresholds.fiveHour` or
`windowThresholds.weekly` overrides that pair for its window.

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
| `warningRemaining` | `20` fallback | Ask Codex to save progress at or below this percentage. |
| `handoffRemaining` | `5` fallback | Request a pause and hold new turns. |
| `mode` | `"finish"` | Allow a short finish after warning. Use `"pause"` to pause and hold new turns at the warning threshold. |
| `windowThresholds` | 5h 15/5%, weekly 10/3% unless a global pair is set | Set both percentages inside `fiveHour` or `weekly` to override that window. |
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
`0 <= handoffRemaining < warningRemaining <= 100`. A matching weekday overrides only the five-hour pair.
Other windows and days keep their effective thresholds.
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
