# Changelog

## 0.4.0-beta.13

- Ask for a save at 15% remaining and pause at 5% for five-hour limits.
  Weekly limits use 10% and 3%, including on weekly-only accounts.
  Other limits keep 20% and 5%. A pause takes priority over a warning.
- Preserve explicit thresholds and saved task policies. The example
  configuration now inherits the window defaults.
- Show the applicable thresholds in quota previews. Codex can still
  recheck early after a tool at up to 25% remaining on the default
  five-hour policy.

## 0.4.0-beta.12

- Recheck Codex quota early after a tool when a prompt starts within
  five percentage points above the save warning. Defaults remain 20/5.
- Refresh the selected portable save, file checks and competing saves
  before showing details. Keep key warnings beside the copy prompt on
  small terminals.
- Explain controller locks and point to unverified local text copies
  when portable save records are missing or malformed.
- Stop recommending the same save request after Claude Code blocks it.

## 0.4.0-beta.11

- Keep the default save warning at 20% remaining and lower the default
  pause threshold from 10% to 5%. Keep custom thresholds.
- Allow an explicit save request during a Claude Code prompt hold.
  Remember interrupted tool batches across restarts when private session
  storage is available. Notify once when quota readings disappear.
- Search by listed file path, prioritize unconfirmed actions from the
  interrupted turn and flag competing or unusable saves in compact reviews.
- Explain Codex quota holds during setup. Add Linux offline regression
  tests to the release checks.

## 0.4.0-beta.10

- Search all pages of the desktop or CLI picker by goal or save ID
  with `/text`. Review long saves in a compact overview before opening
  the full notes.
- Keep unconfirmed actions visible when Codex history contains
  conflicting tool records. Warn if a complete turn history omits the
  expected checkpoint. Keep the local notes available for review.
- Show the configured Codex mode and offline review command when a
  quota check fails. Distinguish an invalid `CODEX_BIN` path from a
  connection problem and flag missing plugin modules on hook startup.
- Keep Claude Code background prompts from triggering a second save
  warning for the same foreground task.

## 0.4.0-beta.9

- Recognize when a link leads to a different release after a branch
  switch. A receipt at the new destination no longer counts as proof
  that a file appeared at the expected one.
- Flag overlapping file checks in two saves with the same goal.
  Keep the selected notes and the original list order.
- Avoid a second save request when a Codex follow-up and a tool result
  report low quota together. Recheck after conflicting readings.

## 0.4.0-beta.8

- Copy a request to review one specific save from `notes.txt`,
  `status --pick` or the desktop menu. It includes the ID and asks
  the agent to stop before making edits or retrying an action.
- When Codex holds a prompt, keep the quota reading close to the
  recovery steps. Check for earlier work even if the plugin no
  longer has a record of the turn.

## 0.4.0-beta.7

- Start a task with `Use Soft Landing.` to see the Codex chat mode,
  quota and thresholds without a separate setup prompt. More messages
  during the same turn no longer repeat the same request to save.
- Flag changes to a link’s destination or a script’s execute permissions
  when reviewing new saves. Treat files changing during a check as unchecked.
- Recheck the project and save folders during writes and retries to
  avoid publishing notes in a replacement folder.
- Check that Codex reports the expected profile before asking for
  quota, even when `CODEX_HOME` is unset.
- When you first mention Soft Landing during a command, Codex gets a
  reminder to check what already ran if the quota drops during setup.
- A supervised task remembers newer work across quota holds. Review
  the saved step again before sharing. A known earlier turn cannot
  confirm a new instruction, even if Codex omits it from later history.
- Keep warnings about failed or interrupted turns after a quota hold.
- Include the beta 6 changes in the desktop downloads. The Intel Mac
  runner timed out before GitHub published packages for that tag.
- Keep the 15-second deadline for each CLI call in the offline benchmark.
  The test now allows all 28 calls to finish on a slow runner and reports
  the scenario and action if a command fails.
- Give the installed menu test suite its own time budget. Each menu
  still has ten seconds to respond.

## 0.4.0-beta.6

- See **Selected chats** or **All chats** in Claude Code even after
  enabling the current chat. The desktop menu now distinguishes
  checking the Codex connection from checking chat hooks.
- Confirm the Codex chat mode with `Use Soft Landing` even if quota
  is unavailable or the check itself is held.
- Keep checking quota when Codex handles a follow-up during a task.
  A blocked message can no longer silence the next pause request.
  After a held follow-up, the next prompt can carry a reminder to
  check what already ran.
- Keep the selected project folder when tools work in subfolders.
  Review hints now explain folder boundaries. `review --list` marks
  truncated goal previews.
- Separate a supervised Codex task’s earlier quota peak from updates
  during a reset. Keep critical usage and five-hour thresholds when
  delayed readings arrive in a different order.

## 0.4.0-beta.5

- See both reset times when a five-hour and a weekly limit hold the
  same prompt in Codex or Claude Code. The Codex plugin and
  `limits --plugin` use anonymous pool labels and flag incomplete reads.
- Spot a later save for the same goal when the chat lost a reply.
  A review keeps the ID you chose and checks for a matching goal
  beyond the first page. It flags ties and incomplete searches.
- Keep a draft available to copy or edit if a supervised Codex resume
  needs a new sign-in. An early server request can no longer write
  the draft to the saved task before the account check.
- Limit the size of portable records read from disk and exclude
  unexpected managed-task metadata from portable reviews.

## 0.4.0-beta.4

- Open `notes.txt` from a new portable save even with no quota left.
  It lists what needs checking before the next step. Reviews compare
  files against the original record, even if you edit the text copy.
- Check settings in the chat. An invitation can show the measured
  window and both thresholds. Claude Code ignores identifiable
  background invitations and saves the reminder for a direct request.
- In selected chats, send `Use Soft Landing` on its own or start a task
  with `Use Soft Landing.` Activation alone can show a low reading without
  using up a reminder to verify interrupted work. An explicit request
  like `Use Soft Landing. Continue.` receives the reminder.
- Held prompts point to the offline review command from setup. Codex
  shows the quota reading and reset time once.
- Codex profile paths with a symlink followed by `..` use the intended
  settings on macOS and Linux.
- File reviews show hidden direction marks as escapes so two paths can
  be told apart. The CLI and menu use the same terms for saved progress.
  An updated warning can require a [fresh sharing preview](docs/AGENT-SETUP.md#share-one-managed-codex-save).
- Supervised Codex tasks can flag a branch change even when both branches
  point to the same commit, including a task held before its first turn.
  Portable saves still work without Git.

## 0.4.0-beta.3

- **Find a save by task.** Ask your agent to look for a goal in the same
  project. You can also use `review --list` for portable saves or choose
  a task by number with `status --pick` offline.
- **Check the last action.** Reviews distinguish a file that was absent
  both times from one that couldn’t be checked. The picker flags
  unreadable saves, uncertain dates and new saves made while you choose.
- **Try a pause.** [Open the receipt](docs/DEMO.md) on GitHub, choose
  desktop menu **6** or run `node src/cli.js demo` in a checkout.
  The local example uses real file checks and simulated quota readings.
- Codex handles large tool results, partial quota updates and changes
  of weekday during a check. Child sessions no longer suppress checks
  in the main chat. Claude Code displays fractional limits more clearly.
- Ambiguous JSON with duplicate fields is rejected before it can hide
  a restriction, a warning or an unfinished step.

## 0.4.0-beta.2

- **Continue in the same chat.** After a mid-task pause, the next prompt
  the plugin allows reminds your agent to verify the last action before
  retrying it. Codex remembers across restarts. Claude Code keeps the
  reminder for the running session.
- **Check the right task.** The skill looks for a confirmed save ID for
  the current task. If a save is missing, it checks the conversation,
  tool results and project files before continuing.
- **Switch agents.** Menu **4** gives you a review prompt with the save
  ID. Menu **8** warns Claude Code plugin users about overlapping monitors.
  Portable saves have clearer labels in the menu and CLI.
- Codex explains how to retry a selective invitation that exceeds the
  hook's 4 MiB event limit.

## 0.4.0-beta.1

- **Keep the chat you’re in.** [Install the plugin](INSTALL.md) in Codex
  or Claude Code. Check every chat by default or start selected prompts
  with `Use Soft Landing.` Both thresholds are configurable.
- **Save before a pause.** The plugins ask your agent to save useful
  progress when quota runs low. At the pause threshold, new prompts
  are held. During a turn Codex gets a request to finish and Claude Code
  can stop after a batch of tools.
- **Pick up in the same project.** The [standalone skill](INSTALLATION.md#install-the-skill)
  works on request in Codex, Claude Code, OpenCode and Gemini CLI.
  Use the skill ZIP with Node.js 22+ or install through `npx skills`.
- **Check what changed.** A save reports how many files it could check.
  `review` returns the notes and current file checks in one call. A path
  that was absent at save time can now show up as newly created.
- **Keep using existing tasks.** The optional desktop menu still runs
  supervised Codex tasks and can review earlier saves. The new in-chat
  plugins are a separate install.

## 0.3.0-beta.2

- **Tell Codex what you verified.** In **4**, press `a` to draft a note
  before resuming. Try **6** then `r` for a simulated review receipt.
- **Check for partial writes.** File changes and uncertain actions now
  take priority over a saved next step. Review includes timeouts,
  broken pipes and other possible signal exits.
- **Hold a turn when the evidence changes.** Check thread activity
  before dispatch and preserve ambiguous starts across quota holds.
  Keep critical updates when a quota read corrects the reset time.
  Stop recording if the task folder or lock changes.
- **Limit what you share.** Find a task with `status --list` without
  showing every goal. Open MCP connections recheck shared notes and
  warnings. Failed or interrupted Codex turns now carry a warning.
- **Check Claude's save.** The preview asks for the checkpoint ID and
  keeps newer confirmed warnings in effect as older readings expire.

## 0.3.0-beta.1

- **Try it without installing.** Extract the Mac or Windows ZIP and run
  **OPEN**. Choose **6** for an offline example. **INSTALL** adds the
  Codex skill and a desktop shortcut.
- **Choose when to pause.** Enter your own warning and pause percentages
  in the menu or use `--thresholds 30/15`. Codex tasks remember them.
  The defaults remain 20% and 10% left.
- **Check before retrying.** Review possible partial writes, missing
  command results and changes to checkpoint files. A recovered thread
  can reveal commands missing from the offline record.
- **Switch agents.** Save and review project notes in Claude Code or
  OpenCode with **7**. Share one reviewed Codex checkpoint from **4**
  without giving the other agent access to the full task log through MCP.
- **Try quota monitoring in Claude Code on Mac.** Choose **8** for an
  interactive session. The preview needs recent status line data.
  Oversized events can skip a pause.

See the [update steps](INSTALLATION.md#update), [agent setup](docs/AGENT-SETUP.md)
and [interrupted-write tests](docs/BENCHMARK.md).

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
