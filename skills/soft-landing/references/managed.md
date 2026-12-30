# Managed Codex tasks

A managed task has its own Codex thread. Starting one spends quota and
cannot attach to an existing chat. Explain this before the first start.
Use only when the user explicitly requests a managed run.

Pass arguments separately. Quote paths and task text for the host shell.
Never evaluate a task as shell code. Use `--prompt-file FILE` for multiline
input. Preserve the user's full instructions, including restrictions.

Review the selected run as described in SKILL.md before resuming.
If a task was running at its last save, check the controller and server
before any retry. Use `unlock --cwd DIR` only after verifying that both
processes stopped.

## Check setup or quota

- On first live use, run `doctor --json`. Report `ok`, `canStart` and errors
  separately. Setup checks sign-in and quota without starting a model turn.
  The user can sign in with ChatGPT through desktop menu option 5.
- Check defaults with `limits` or a specific file with `limits --config FILE`.
- Check a saved task with `limits --cwd DIR --run ID`. This uses the default
  provider and leaves the thread unloaded. Resume checks again.

## Start or resume

- Start with `start --cwd DIR --prompt "TASK"`. Use `--thresholds 30/15` to
  warn at 30% remaining and request a pause at 15%, or `--config FILE`
  for advanced settings. Keep the saved settings when resuming.
- Review a saved task before `resume --cwd DIR --run ID`. Pass new guidance
  with `--prompt "TEXT"` or `--prompt-file FILE`. Pending instructions already
  saved for this attempt are included automatically.

Wait on the controller process through completion. Keep its session handle
across tool timeouts. Avoid duplicate starts, nested controllers and concurrent
edits to the same project. Report the task ID, checkpoint and final status.

Default checkpoint/pause pairs are 15/5% remaining for five hours,
10/3% for weekly and 20/5% for other limits. A pause can arrive too late. For `paused` or `waiting-for-budget`,
wait for a new user request to resume. Never buy credits or redeem a reset.
For `needs-attention`, review the error and uncertain actions. A
`turn-completed` result still needs verification against the user's goal.
