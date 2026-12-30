# Use Soft Landing in your coding agent

## Choose which chats to protect

The [Codex](#codex-plugin) and [Claude Code](#claude-code-plugin) plugins
check all chats in their installation scope by default. Keep using your
usual prompts. No extra launcher is needed.

For **selected chats only**, ask your agent during [installation](../INSTALL.md)
or change the setting yourself.

| Client | Enable only when asked |
| --- | --- |
| Codex | Set `"onMentionOnly": true` in `~/.codex/soft-landing.json` or the file in your custom `CODEX_HOME`. |
| Claude Code | Enable **Only when I ask** in the plugin’s settings in `/config`. |

Start your prompt with `Use Soft Landing.` Include the period when you
give the task in the same message.

> Use Soft Landing. Fix the login timeout and run the tests.

To check setup before giving a task, send `Use Soft Landing.` on
its own. This turns on checks in this chat without asking for a save.
It can use a model reply. The pause threshold still applies.

If Codex is already working and you want to enable checks mid-task,
include the task. Until the first invitation, selected mode has no
record of the running work. If a standalone check leads to a pause,
the hook asks for a summary in the chat if work was underway. It
doesn’t request a file or assume there’s a task to resume.

> Use Soft Landing. Check what already ran and continue.

Checks continue in that chat. A mention inside a sentence, a file or
a tool result won't activate them. Other chats make no Soft Landing
usage requests. Codex remembers your choice when
you resume the same thread. If you switch Codex from all chats to
selected chats, start your next request in existing chats with
`Use Soft Landing.` too. An invitation in all chats mode doesn't mark
a chat as selected.

Claude Code remembers your choice for the running
conversation. After a restart or `/clear`, mention Soft Landing again
or run `/soft-landing-quota on`. In the interactive Claude Code client,
look for a brief confirmation. If the first response has yet to report
usage, checks can be on without a reading.

## Use your existing chat

Install the [skill](../INSTALLATION.md#install-the-skill) for the agent
you already use. The [Codex plugin](#codex-plugin) and
[Claude Code plugin](#claude-code-plugin) each include it. Pick one
installation per agent to avoid duplicate skills.

For the standalone skill, ask for progress saves as part of the task.

> Use Soft Landing. Fix the login timeout and run the tests. Save my place at each milestone.

The agent decides when a milestone is complete. If a particular step
matters, name it. For example, ask it to save after the first passing test.
This works without a quota reading. You can also ask to save at any time.

| Client | Save now | If the skill is missing |
| --- | --- | --- |
| [Codex](https://learn.chatgpt.com/docs/build-skills) | `$soft-landing save my place` | Look under `/skills`. Reopen the same thread if necessary. |
| [Claude Code](https://code.claude.com/docs/en/skills) | `/soft-landing save my place` | Use `/reload-skills` for the standalone skill or `/reload-plugins` for the plugin. |
| [OpenCode](https://opencode.ai/docs/skills/) | `Use Soft Landing to save my place.` | Allow skill discovery to refresh, then reopen the same session if needed. |
| [Gemini CLI](https://geminicli.com/docs/cli/skills/) | `Use Soft Landing to save my place.` | Check that you trust the project, then use `/skills reload`. |

For a plugin, the full skill name can appear as
`soft-landing:soft-landing`. Select the entry offered by your client.
If it asks for permission, check that the command runs the installed
skill’s `app/src/cli.js` in the intended project.

A successful save returns a `portable-` ID. The agent chooses what to
record. Tell it about any constraints, files or uncertain actions you
especially want to remember. Saves can be read by other local
Soft Landing MCP clients connected to the same project. Keep secrets out.

## After a pause

If work stopped mid-task, wait for quota to recover. A five-hour reset
can still leave you at the weekly limit. Check both readings if the
plugin reports two holds.

**An action may have gone through.** In the original chat, ask for
verification before another attempt.

> Use Soft Landing. Check whether the review request went through.
> Show me what you found before sending anything again.

**The next step is clear.** Send `Continue.` in the original chat.
The plugin attaches a short reminder to the first prompt it
lets through after asking Codex to pause or stopping a Claude Code tool
batch. It asks the agent to verify the last action if you’re continuing
the interrupted task. A different request also uses up the reminder.
Sending just `Use Soft Landing` leaves it for the next request.

Codex remembers the pause across restarts when plugin data is available.
Claude Code can remember it for up to eight days in the same chat and
project when its plugin store is available. In selected chats, enable
checks again after restarting. If storage is unavailable, ask to verify
the last action explicitly. Neither plugin can confirm that the model followed it. If the task never started,
resend the first prompt. A held follow-up doesn’t tell you whether
earlier work finished. Nothing is queued for automatic delivery.

If your agent stopped abruptly or you’re unsure whether the plugin
recorded a pause, say this in the original chat after the reset.

> Use Soft Landing. Check what already ran and continue.

After a restart, a change of topic or a switch to another agent, ask
for a review in the **same project folder**. A subfolder has its own
saves. If you use Git, check `git status --short --branch` before
continuing. Two branches can have identical files.

> Use Soft Landing. Review the save for the login fix. What changed and
> what should I verify first?

If you have the save, you can skip describing the task. Copy just the
last paragraph of `notes.txt`, starting with `Use Soft Landing.` It
includes the exact ID and asks for a review without edits or retries.
You can also get the request from [the offline picker](../INSTALLATION.md#review-a-save-offline).
For older notes, include the `portable-` ID from the original chat.

A reply can go missing after the agent saves. If a later save has the
same goal, the review flags it and keeps your chosen ID. Two chats can
also save at the same time. If you see an overlap warning, check both
saves before repeating the last action.

The newest save can belong to another task. If no save matches, return
to the original chat and check what actually ran. When ready, ask your
agent to continue. A different agent sees the saved notes and current files.
Your chat history and permissions stay with the original client.

## Codex plugin

Use a current local Codex CLI signed in with ChatGPT, Git and Node.js 22+.
In a terminal with the same Codex profile, run

```sh
codex plugin marketplace add c0ntrix/soft-landing
codex plugin add soft-landing@soft-landing
```

Reopen the thread with `codex resume` and select the original chat.
Review the two [hook commands](https://learn.chatgpt.com/docs/hooks) in
`/hooks` before trusting them. In the desktop app use **Settings → Hooks**
if available. We tested the CLI. A terminal already open during
installation needed to resume the same chat to see both hooks.

- **Before a prompt**, Soft Landing checks the default profile’s quota.
  At or below the pause threshold, the prompt is held before dispatch.
  A held prompt can’t save work. If the task never started, submit
  it again in the same chat once quota has recovered.
- **During a turn**, a successful tool call can trigger another check
  after a minute. The first tool after a warning or a held follow-up
  can check sooner.
  At the warning threshold, Soft Landing asks Codex to save progress.
  At the pause threshold it asks Codex to save and end the turn.
  The running model can keep working. Parallel calls may already be in flight.

**Steering while Codex works?** A held follow-up can end the turn.
An earlier command may still have finished. If another message in the
same batch went through, Codex can keep working. Soft Landing rechecks
at the next tool result and remembers to ask for verification if it
recognized the interrupted turn. That requires a matching entry in
the local cache (up to 16 turns, six hours). A missing reminder can
mean that the entry expired. If you’re unsure, ask
`Use Soft Landing. Check what already ran and continue.` after the reset.

The Codex hook can skip long strings in tool results, such as an image,
to fit the chat information into 4 MiB. If the remaining data or an
incoming prompt exceeds that limit, the hook can’t identify the chat.
**Only when I ask** warns and skips that check. Send a short prompt
starting with `Use Soft Landing.` to confirm checks. In all chats mode,
the quota check still runs but a pause reminder may be unavailable.

To override all windows with one pair, create `~/.codex/soft-landing.json`
or put the file in your custom `CODEX_HOME`. Keep your existing settings
if the file is already there. Changes apply at the next check.

```json
{ "warningRemaining": 30, "handoffRemaining": 15 }
```

Percentages mean quota **left**. Choose 0 to 100, with the warning higher
than the pause. The profile also accepts
[`weekdayThresholds`](CLI.md#configuration). A launcher environment
variable such as `SOFT_LANDING_THRESHOLDS=30/15` takes precedence.
Ordinary prompts stay quiet when quota is healthy. In either mode,
start a task with `Use Soft Landing.` to see the loaded mode. If usage
is available, you’ll also see a reading and the thresholds for that
window.
In the CLI, look for the **Hook** message. It confirms the prompt check only.

To preview the policy separately, ask your agent
`Soft Landing, check my quota with limits --plugin.` Look
for the thresholds and a remaining percentage.
Check trust separately in `/hooks`. If usage is unavailable, save
manually. Plain `limits` uses 15/5% for 5h, 10/3% for weekly and 20/5% for other limits.

Each check starts a short-lived local Codex app-server. It reads account
usage without starting a model turn. This adds latency. If Codex reports a
different home from `CODEX_HOME` or its default `~/.codex`, Soft Landing
skips the quota request. Check which profile your launcher uses. Older
servers may not report their home. The default profile
can differ from a custom provider, gateway or another account. Missing
readings trigger a warning and let work continue unless we already saw a
critical reading or explicit denial during that check. A fresh low-quota
notification can still prompt a save if the final read fails.

The plugin checks all quota pools the profile reports. A pool used by
another model can also hold the prompt. When several pools have readings,
the hook and `limits --plugin` use labels such as **Main pool** and
**Other pool** to keep account identifiers out of the chat. Use plain
`limits` locally if you need the original names.

Use `/hooks` to turn off both hooks or launch a CLI with
`SOFT_LANDING_CODEX=off`. This leaves the skill available. For the
stronger controls of a separate supervised run, see
[desktop tools](../INSTALLATION.md#3-start-and-return).

## Claude Code plugin

Use a Claude Code version with [mods](https://code.claude.com/docs/en/plugins/mods/overview),
Git and Node.js 22+. Choose **one** installation method.

**In your current chat**

```text
/plugin install soft-landing --marketplace c0ntrix/soft-landing
```

Review the marketplace and installation scope. To choose chats individually,
enable **Only when I ask** in the plugin’s settings in `/config` before your
first task.

**In a terminal, for selected chats** · For a fresh install across
projects with Claude Code 2.1.358, run

```sh
claude plugin install soft-landing --marketplace c0ntrix/soft-landing --config on_mention_only=true --json
```

Check `configApplied`. A value of `false` means the plugin can be
installed and checking **all chats**. If the setting didn’t stick,
[confirm selected chats](#confirm-selected-chats) before reloading.
Leave both percentage fields blank for 15/5% on 5h, 10/3% on weekly
and 20/5% on spending limits. Setting either applies one pair to all
windows. A missing warning uses 20%, a missing pause uses 5%.

**Project installs** · `--scope project` and `--scope local` limit
where Claude Code enables the plugin. In 2.1.358 the marketplace and
**Only when I ask** preference were stored in the user profile for
both scopes. Use a session override for a temporary change.

Both methods leave your status line in place. If the status command
is missing, try `/reload-plugins`.

| In your Claude Code chat | Effect |
| --- | --- |
| `/soft-landing-quota` | Check the default mode, this chat's status, thresholds and last reported reading. |
| `/soft-landing-quota 30/15` | Enable checks for this session, warn at 30% and pause at 15%. |
| `/soft-landing-quota off` | Keep the skill and ignore invitations until you turn checks back on or start a new session. |
| `/soft-landing-quota on` | Restore checks with this session’s thresholds. |

For a lasting change, adjust the plugin’s two percentage settings in
`/config`. A new conversation or `/clear` resets session overrides.
After a reload or restart, check `/soft-landing-quota` in a new chat.
**Selected chats by default** should wait for an invitation.
**All chats by default** should check immediately. A session override
can turn checks on or off without changing the displayed default.

The plugin reads the [windows Claude Code reports](https://github.com/anthropics/claude-code/blob/main/mods/types/claude-code.d.ts)
from the last response. There is no live account preflight. It uses
five-hour and seven-day windows and a gateway’s estimated spending
limit when supplied. It ignores readings without a plausible future
reset. In Claude Code 2.1.358 we saw readings rounded to one decimal
place before they reached the plugin.

API-key sessions and new chats may have no readings. When
`/soft-landing-quota` says unavailable, save manually.

At the warning threshold, the plugin asks Claude to save new progress at most once per
turn. At the pause threshold it holds a new prompt or stops after the current tool
batch. A jump straight to the pause threshold can skip the save entirely. Check the
original chat before retrying anything. After the reset, submit your
next prompt yourself. Claude Code can put a held prompt back in the
composer. Check the draft before typing a new command. Use one quota
integration at a time.

To request a save during a hold, clear the draft and type exactly
`Soft Landing, save my place.` by itself in the idle Claude Code chat.
The plugin must recognize a direct submission without attachments.
Claude still needs quota and permission to write. The tool-batch stop
still applies. Check for a confirmed save ID before relying on it.
If the prompt stays held, `/soft-landing-quota off` disables all checks
for this session. Use `/soft-landing-quota on` to restore them. Neither
command restores quota. [Review existing notes offline](../INSTALLATION.md#review-a-save-offline)
if Claude cannot respond.

### Confirm selected chats

Use the same profile that installed the plugin. Check the scope and
whether the plugin is enabled with `claude plugin list --json`. For a
local or project install, replace `user` below with the original scope.

**Just installed and still enabled?** If **Only when I ask** is on in
`/config`, you’re done. Otherwise, disable the new copy. Skip this
command if the installer already did that.

```sh
claude plugin disable soft-landing@soft-landing --scope user --json
```

You can set the preference while the plugin is disabled in Claude Code
2.1.358. Run these lines in your own terminal. The first changes only
the mode. The second shows what Claude Code saved.

```sh
echo '{"on_mention_only":"true"}' | claude plugin configure soft-landing@soft-landing --values-stdin --json
claude plugin configure soft-landing@soft-landing --json
```

Look for `"on_mention_only": "true"` under `inputs`. If the command
fails or the value is missing or false, leave the plugin off. A
storage error can prevent Claude Code from saving the preference.

Once confirmed, enable the same copy.

```sh
claude plugin enable soft-landing@soft-landing --scope user --json
```

Run `/reload-plugins` in the chat. Check `/soft-landing-quota` for
**Selected chats by default**.

## Switch to a plugin

The plugin includes the skill. Keep your existing project and saves.
If you installed the desktop menu, keep its runtime and launcher too.

**Codex** · Check `/skills` after installing the plugin. If a standalone
copy also appears, you can [disable just that path](https://learn.chatgpt.com/docs/build-skills#enable-or-disable-local-codex-skills)
in the active profile’s `config.toml`. Use the absolute path of the old
`SKILL.md`. Update an existing entry for that path if there is one.

```toml
[[skills.config]]
path = "/absolute/path/to/old/soft-landing/SKILL.md"
enabled = false
```

Reopen the thread. Check that the plugin skill is still enabled and
review the two commands in `/hooks`. To restore the old copy, remove
the entry you added or reverse your change. Avoid deleting a shared
`.agents/skills` folder that other clients use.

**Claude Code** · Use the plugin skill `/soft-landing:soft-landing`
if there are two copies. If you previously used desktop option **8**,
finish that session first. Resume the conversation in Claude Code
normally. Starting option **8** again can give you two quota monitors.
The MCP connection in option **7** only provides save and review tools.

## Update or remove

Finish current work first. Keep each project's `.soft-landing/` folder
if you want to use its saves later. Reload the client after any change.
After a plugin update, [find the new CLI path](CLI.md#find-the-command),
check `--version` and replace your saved `status --pick` command.

**Codex plugin** · For a GitHub install following the default branch, run
`codex plugin marketplace upgrade soft-landing`. Review changed hooks
again in `/hooks`. If you installed a pinned version, remove the plugin
and marketplace first, then [install the new version](#codex-plugin).
To uninstall, run both commands in this order.

```sh
codex plugin remove soft-landing@soft-landing
codex plugin marketplace remove soft-landing
```

**Claude Code plugin** · In `/plugin`, choose **Marketplaces**,
**soft-landing**, then **Update marketplace**. To update a default
branch install from your terminal, refresh the listing first. A stale
listing can make an older version look current.

```sh
claude plugin marketplace update soft-landing
claude plugin update soft-landing@soft-landing
```

Check the installation scope if you have several copies. Restart Claude
Code after a terminal update and verify the version with
`claude plugin list --json`. To disable or remove the plugin, open the
[Installed tab](https://code.claude.com/docs/en/plugins/install) in
`/plugin` and select Soft Landing.

**Standalone skill** · In the same project, run
`npx skills update soft-landing -p` or `npx skills remove soft-landing`.
For a personal installation, use `-g` in place of `-p`, or add `-g` to
the remove command. Review the selected agents. Some share the same
folder. If you copied the skill by hand, update or remove only that
copy. Keep any local edits separately.

**Desktop** · [Update the installation](../INSTALLATION.md#update) or
[remove the launcher and installed files](../INSTALLATION.md#uninstall).
An older desktop install may already supply a Codex skill. To keep
the shortcut when moving to the plugin, [disable that skill by its
exact path](https://learn.chatgpt.com/docs/build-skills) in Codex.
Alternatively use **OPEN** from the extracted ZIP for the desktop menu.

## Optional integrations

The sections below cover the older terminal launcher and local MCP
clients. The standalone skill and native plugins need neither.

## Claude Code quota preview

If you use the [Claude Code plugin](#claude-code-plugin), open Claude
Code normally. Menu **8** would start a second quota monitor.

For a separate Claude Code session on macOS, choose **8**. Use your
usual Claude Code sign-in. Enter the project folder, press Enter to
start a new session and choose your thresholds. This includes the MCP
tools for this session. Skip the manual setup in **7**.

From a checkout in a POSIX terminal, use Node.js 22+ and a recent
`claude` executable on your PATH. You can also set `CLAUDE_BIN` to its
full path.

```sh
node src/cli.js claude --cwd "/path/to/project" --thresholds 30/15
```

Look for **Soft Landing** in the status line after the first response.
In this example, at **30% left** a hook asks Claude to save progress.
Look for a save ID starting with `portable-`. At **15% left**,
Soft Landing asks Claude to stop after a batch of tools or blocks the
next prompt.

**Check the save in menu 4.** A save request can fail.
If usage drops straight to the pause threshold, Claude may never get that
request. If the save is missing, reopen the original session after
the reset and ask Claude to save before switching agents.

After the reset, use **8** with the original session ID and project,
or repeat the command with `--resume UUID`. Claude must have kept the
conversation. Save the Claude session ID printed at launch and pick your
thresholds again on resume. Changing sessions inside Claude or leaving
the project breaks the link to the original session.

**No quota check before launch.** The preview uses Claude's
[status line](https://code.claude.com/docs/en/statusline) and
[hooks](https://code.claude.com/docs/en/hooks). The temporary settings
replace the status line for this launch, leaving your settings files and
tool permissions alone. Claude can report five-hour, weekly or gateway
spending limits. A pause takes priority over a warning. Within the same
level, the window with the least quota left takes priority.

Only the original foreground session is covered. Updates may arrive late,
after a tool batch has already finished. Readings expire after three
minutes or at their reset. Redrawing the status line alone can't refresh
a reading. Without a usable reading or working hooks, Claude can
continue. Background requests may still consume quota.

**Large tool results can skip a pause.** Each hook or status update is
limited to 4 MiB. A larger event can't be checked against the session
and project. An oversized hook warns you and lets Claude continue, even
after a critical reading. An oversized status update is skipped. If you
see either warning, stop and check your quota before continuing.

## Connect a project

1. [Open Soft Landing](../INSTALLATION.md#2-open-the-menu) or run
   `node src/menu.js` from a checkout with Node.js 22+. Choose **7**,
   select your agent and paste the full path of your project.
2. Copy the printed JSON into the matching file **in that project**. If
   the file already exists, merge just the new server entry. Keep local
   paths out of shared commits. The menu never edits your settings.
3. Reopen the agent in that folder. Approve the server only after checking
   the executable and project paths. Try a [handoff](#try-a-handoff).

| Agent | Project file | What to check |
| --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/mcp) | `.mcp.json` | Run `claude mcp list` here. Check that the entry says **Connected**. |
| [OpenCode](https://opencode.ai/docs/mcp-servers/) | `opencode.json` | Look for `soft_landing` under `mcp.servers`. Test with a saved ID. In OpenCode 2.6.7, `mcp list --standalone` can miss a working project server. |

Repeat for the second agent, pointing it at the **same project**.
Check the full path after `--cwd`. Copying the settings to another checkout
still connects to the original path. All portable saves there are
visible to the client. It may send tool results to the model provider.

The server checks the folder before each operation. If the folder moves,
is replaced or can't be verified, that connection stops serving saves.
Check the folder, generate new settings if needed and reconnect. Review
the path again before restarting a client, which opens a new connection.

Generate new settings after installing or moving the app. Moving a project
also changes its identity. Saves from the old path stay
available for offline review in menu **4**. To use one in the new location,
check the notes and files, then ask for a fresh save there. Remove the
server entry and restart the agent to disconnect.

## Try a handoff

Ask your first agent to save its place before you close the session.

```text
Call save_checkpoint. Include the goal, files you changed, tests you ran,
open work and anything you couldn't confirm. Leave a specific next step.
```

Note the returned ID. You can also find it in menu **4**. Edit one of the
listed files yourself. Open the other agent in the same folder and replace
`ID` below with the saved ID.

```text
Call review_checkpoint with ID.
Tell me what changed and what needs checking. Don't edit anything yet.
```

Check the result before continuing. If a request might already have gone
through, look for its receipt first.

Choose **4** in the desktop menu to review a save offline. You can copy
the prompt with its ID into another agent in the same project.
From a checkout, use `node src/cli.js status --list --cwd DIR` to see IDs,
dates and statuses. Portable saves have no Codex thread to resume.

### Review the handoff in Codex

With the [Codex skill installed](../INSTALLATION.md#install-the-skill), open
the same project in Codex. Replace `ID` with the portable ID.

```text
Use Soft Landing. Review save ID.
Which files changed? What should I verify before continuing?
Leave all files unchanged.
```

Giving the ID lets the skill go directly to that save. It uses
`review --run ID` to read the notes and compare files. Asking Codex to
interpret the result uses your account. Choose **4** in Soft Landing for
an offline review without a model.

If you lost the ID, you can ask for a task by name.

> Use Soft Landing. Find my save about the login timeout. What changed?
> Leave the files alone.

This lets your agent see short goal previews from other portable saves in
the same project. If several match, choose one before continuing.

## Other local MCP clients

Use Node.js as the executable. Pass each argument separately. For example,
the following launches a server for one directory over standard input and
output. Your client normally launches it for you.

```sh
node /path/to/soft-landing/src/cli.js mcp --cwd /path/to/project
```

- `save_checkpoint` needs a `goal` and a `nextStep`. Optional lists are
  `completed`, `files`, `tests`, `open` and `uncertain`. Use project-relative
  paths with forward slashes. Each save gets a new ID. Limits are 32 KiB of
  JSON, 50 entries per list and 4,096 characters per string. The receipt
  separates `absent` paths from `unchecked` paths. Include a known output
  path to see whether a new file appears there.
- `list_checkpoints` returns ten entries at a time. Pass `nextOffset` as
  `offset` to see the next page. This sends goal previews to the client.
- `review_checkpoint` takes the `id` from the list. It compares current files
  with the saved fingerprints. **Changed** covers file contents, a new
  resolved path for a link and, on macOS and Linux, executable bits.
  **Created** means a file appeared at a previously absent path.
  **Absent** means neither check found a file there. **Unchecked**
  means a comparison wasn't possible, for example when a link now
  leads to an older receipt. Files over 5 MiB, links outside the project
  and unlisted paths aren't compared. [File checks in older saves](CLI.md#save-and-review)

Each server accepts up to ten tool calls per second.

<a name="share-one-managed-codex-checkpoint"></a>

## Share one managed Codex save

By default the MCP server lists only portable saves. An agent with
file access can still read `.soft-landing/` directly. To share a save
from a managed Codex task through MCP, choose **4** in the menu.
Select a task where Codex has saved progress and press `s` to preview
what the client will receive.

1. Read the notes, filenames, file checks and warnings. Look for secrets
   in the notes. If Codex may still be working, wait for it to stop and
   check for new saves. Review pending instructions in the original task.
   Press Enter to leave without changing any settings.
2. Select Claude Code or OpenCode. Copy the settings printed **here** into
   the [project file for your client](#connect-a-project), replacing any
   previous Soft Landing entry. Skip option **7**. It leaves out the Codex
   share. Restart the client in this project and check the connection.
3. Give the other agent the `review_checkpoint` instruction and task ID
   printed below the settings. Check the original task for restrictions
   or later activity before continuing.

**From the CLI**, find the task's ID with `status --cwd DIR --list`.
Use that ID for the offline preview.

```sh
node src/cli.js status --cwd DIR --run ID --share-preview
```

To share, append the last line's **two strings** (`"--share"` and the
reference) to `args` for Claude Code or `command` for OpenCode. Restart
the client and ask it to call `review_checkpoint` with the original task ID.

Neither method includes the original prompt, command log, file contents
or queued instructions as separate fields. The notes themselves can still
contain sensitive text. The reference covers the project folder, saved
notes, fingerprints and warnings. File checks reflect the current files.
Soft Landing checks the share when connecting and again when listing or
reviewing it. A failed or interrupted turn adds a warning without exposing
the error message. If the notes or warnings change, the Codex share
expires. This can happen when an update changes the text of a warning.
Portable saves remain available on the open connection. A restart
with the expired reference fails. Use **4** then `s` for a fresh preview,
or use **7** for portable saves alone. If the project folder itself
changes, the whole connection stops serving saves.
To withdraw the share, remove the two strings and restart the client.
The client may retain information it already received.

## Limits

MCP alone cannot monitor quota, pause a running agent or restore its
conversation. Request a save while the agent can still respond. The client
may send tool results to its model provider. Use only trusted clients and
projects, omit secrets and keep `.soft-landing/` private. A save doesn't
contain backup copies of your files. [Security guide](../SECURITY.md)
