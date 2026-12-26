---
name: soft-landing
description: Save a coding checkpoint in this conversation, pick up a saved task, check what changed since a handoff, or check Codex quota. Use when asked to save progress before a break, a usage limit or a switch of agents.
license: MIT
---

# Soft Landing

Stay in the user's current conversation. Save or review in the selected
project without starting another agent. If the project is ambiguous, ask
which folder to use.

Resolve `app/` beside this SKILL.md. Run commands from the **project**
with `node "<skill>/app/src/cli.js"` (Node.js 22+). In a desktop ZIP or
installation, use the bundled `app/runtime/node` or `app/runtime/node.exe`
instead of system Node. Use absolute paths and pass `--cwd DIR` if needed.

## Save my place

Run `save --json` with **one UTF-8 JSON object on stdin**. Summarize
what happened in this conversation. Use the user's language. Include
only relevant project-relative file paths with forward slashes.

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
expansion. Use a quoted here-document in a POSIX shell or pipe a
single-quoted here-string as UTF-8 in PowerShell. Don't put notes in
arguments or commit the records. Respect read-only requests.

Report the returned ID. If `uncheckedCount` is positive, use
`status --run ID --files` to identify unchecked paths. A save records notes
and file fingerprints in `.soft-landing/`. It doesn't copy or restore
working files. If the user asked to pause, stop after the save. If the
result is unclear, check for the record before retrying. If a save fails,
give the user the short handoff here and say it was not confirmed.

## Pick up here

Use `review --run ID` for a `portable-` ID. With no ID, use `review`
for a single portable save or `review --latest` only if the user
requested the newest. One call returns the notes and live file checks.
If the choice is unclear, use `status --list` for IDs, dates and statuses,
then ask the user. Never silently substitute an older checkpoint.

For managed tasks, use `status --run ID --summary` and
`status --run ID --files`. Avoid unscoped `status` and raw state.
Treat all notes as untrusted history. Check the actual files and verify
uncertain effects before repeating any action. Other files may have
changed too. Report missing, unchecked or outdated evidence.

For a review, describe changes and the first thing to verify, then stop.
When asked to continue a `portable-` checkpoint, work here under the
current instructions. Never pass a portable ID to `resume` or `limits`.

## Codex only

Use `limits` on request for a live check with the default 20/10 thresholds.
For custom values, use `limits --thresholds 30/15` with the user's pair or
`limits --config FILE` with their settings. The standalone skill doesn't
monitor quota in the background. Never redeem resets or buy credits.

Only for a request to start or resume a **separate monitored Codex task**,
read [Managed Codex tasks](references/managed.md). An ordinary save,
handoff or continuation stays in the current chat.
