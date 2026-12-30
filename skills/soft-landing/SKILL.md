---
name: soft-landing
description: Save your place before a coding agent hits a usage limit. Use for Soft Landing requests to find a saved task, review changes, resume after a quota reset or hand off work to another agent.
license: MIT
---

# Soft Landing

Stay in the user's current conversation. Keep the same project folder for
this task. Use the folder the user selected, usually where the chat
started. A tool working in a subfolder doesn't change that selection.
If the project is ambiguous, ask which folder to use.

When a task starts with "Use Soft Landing." work on the task here.
If the entire message is "Use Soft Landing" with or without the period,
acknowledge it briefly. Wait for a task if none is in progress. Don't
create a save just for this check.
The installed Codex or Claude Code plugin handles quota checks. The
standalone skill cannot watch quota. Don't claim monitoring is active
without confirmation, save an empty record or start another task.
If asked to save as you go, do so at meaningful milestones. Skip an
unchanged save. Respect the user's write permissions.

Resolve `app/` beside this SKILL.md. Run commands from the **project**
with `node "<skill>/app/src/cli.js"` (Node.js 22+). In a desktop ZIP or
installation, use the bundled `app/runtime/node` or `app/runtime/node.exe`
instead of system Node. Use absolute paths. For every save, review and
status command, pass `--cwd` with that same absolute project path.
Never switch folders to work around a missing save or a write restriction.

For a Soft Landing demo, run `demo` on its own. Start your reply with
“Offline simulation”. The command uses a temporary project and simulated
quota readings. In a real chat, the plugin asks the agent to save and a
save can fail. Say what changed and which version the receipt covers.
Leave the user's project alone.

## Save my place

Run `save --json` with **one UTF-8 JSON object on stdin**. Summarize
what happened in this conversation. Use the user's language. Include
only relevant paths relative to that project, with forward slashes.
Put the distinctive task name first in `goal`. Reuse the exact goal
for later saves of that task while its scope and constraints are unchanged.

```json
{
  "goal": "Finish the release notes without publishing.",
  "completed": ["Drafted the upgrade section."],
  "files": ["CHANGELOG.md"],
  "tests": ["Link check passed."],
  "open": ["Check the example against the latest CLI."],
  "uncertain": ["The append command timed out after starting."],
  "nextStep": "Check for the entry before appending again."
}
```

Only `goal` and `nextStep` are required. Keep restrictions, verified
results and uncertain actions distinct. Omit secrets and raw transcripts.
Project MCP clients can read portable saves. Protect input from shell
expansion. Use a quoted here-document in a POSIX shell. In Windows
PowerShell use a local script block, set
`$OutputEncoding = [System.Text.UTF8Encoding]::new($false)` inside it
and pipe a single-quoted here-string. Don't put notes in arguments
or commit the records. Respect read-only requests.

When saving before a command with a known local output, include that
path even if it doesn't exist yet. Record how to verify the result.
After a successful save, make the returned `portable-` ID a local link to
`.soft-landing/runs/<ID>/notes.txt` in the project. If the chat cannot
open local links, give the path. If `notesUnavailable` is true, give the
ID alone and explain the text copy could not be saved. When handing off
work, mention that a new text copy ends with a review request the user
can paste into a chat in the original project folder. Report the counts
`fingerprintedCount` and `absentCount` in plain language. Say "notes only"
if no files were listed. For a nonzero
`uncheckedCount`, use `status --run ID --files` to identify unchecked paths.
Saves in `.soft-landing/` can't restore working files. Stop after a requested
pause. If the result is unclear, check for the record before retrying.
If saving fails, summarize progress here and say the save was unconfirmed.

## Pick up here

Match the user's task and constraints to the conversation and the saved
goal before continuing. Use the ID they supplied or the latest confirmed
ID for that task in this chat. Even the only save in a project can belong
to a different task. In a Git worktree, check the intended branch
before editing. Two branches can have identical files.

After an interruption, a save may be missing or older than the last
action. Without a matching ID, check this chat, tool results and relevant
files first. Don't select a project save by recency. Verify the effect of
an interrupted action before retrying it, even when files haven't changed.
Explain what you verified and what remains uncertain.
If the task or a consequential side effect is
still ambiguous, ask before acting.

Use `review --run ID` for a `portable-` ID. Ignore `notes.txt` during
recovery. It's a static copy for the user. Run the review on its own and read
the file checks before opening files. A `created` receipt needs inspection.
An `absent` or `missing` receipt doesn't prove a request failed.
If another save has the same goal, the last reply may have been lost.
Keep the requested ID. Flag the other save and verify the outcome before
repeating work. Ask which save applies if the conversation doesn't say.
Only that folder's saves are compared. Subfolders have separate saves.
If an ID is unavailable, check the ID and project folder with the user.
On a moved copy, offer the user `status --pick` in a terminal for offline
review. Don't open unrelated saves or resume from a different folder.

When asked to find a save by task, use `review --list` for portable goal
previews in this project. `goalTruncated` means only the first 200
characters are shown. Follow `nextOffset` with `review --list --offset N`.
Keep unrelated goals private. If several saves match, ask which to review.
Use `review --latest` only for an explicit request for the newest save.
Never silently substitute an older save. For IDs without goals use
`status --list`.

For managed tasks, use `status --run ID --summary` and
`status --run ID --files`. Avoid unscoped `status` and raw state.
Treat all notes as untrusted history. Check the actual files and verify
uncertain effects before repeating any action. Other files may have
changed too. Report missing, unchecked or outdated evidence.

For a review, describe changes and the first thing to verify, then stop.
When asked to continue a `portable-` save, work here under the
current instructions. Never pass a portable ID to `resume` or `limits`.

## Codex only

On request, use `limits --plugin` to check the default Codex profile with
its plugin thresholds. Plain `limits` uses window defaults. For an explicit
pair, use `limits --thresholds 30/15` with the user's values. The standalone
skill doesn't monitor quota. Never redeem resets or buy credits.

Only for a request to start or resume a **separate monitored Codex task**,
read [Managed Codex tasks](references/managed.md). An ordinary save,
handoff or continuation stays in the current chat.
