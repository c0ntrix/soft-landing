# Take a checkpoint to another agent

You can leave a review in Claude Code and pick it up in OpenCode. Both
agents work in the same project folder. They share notes and file checks
through a local [MCP](https://modelcontextprotocol.io/) server. Each keeps
its own conversation, permissions and account.

## Claude Code quota preview

On macOS, choose **8** for an interactive Claude Code session. Use your
usual Claude Code sign-in. Enter the project folder, press Enter to start
a new session and choose your thresholds. This includes the checkpoint
tools for this session. Skip the manual setup in **7**.

From a checkout in a POSIX terminal, use Node.js 22+ and a recent
`claude` executable on your PATH. You can also set `CLAUDE_BIN` to its
full path.

```sh
node src/cli.js claude --cwd "/path/to/project" --thresholds 30/15
```

Look for **Soft Landing** in the status line after the first response.
In this example, at **30% left** a hook asks Claude to save progress.
Look for a checkpoint ID starting with `portable-`. At **15% left**,
Soft Landing asks Claude to stop after a batch of tools or blocks the
next prompt.

**Check the save in menu 4.** A checkpoint request can fail.
If usage drops straight to the pause threshold, Claude may never get that
request. If the checkpoint is missing, reopen the original session after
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
spending limits. The window with the least quota left takes priority.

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
still connects to the original path. All portable checkpoints there are
visible to the client. It may send tool results to the model provider.

The server checks the folder before each operation. If the folder moves,
is replaced or can't be verified, that connection stops serving checkpoints.
Check the folder, generate new settings if needed and reconnect. Review
the path again before restarting a client, which opens a new connection.

Generate new settings after installing or moving the app. Moving a project
also changes its identity. Saved checkpoints from the old path stay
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

The desktop menu's **4** also lets you review a portable checkpoint offline.
From a checkout, use `node src/cli.js status --list --cwd DIR` to see IDs,
dates and statuses. Portable checkpoints have no Codex thread to resume.

### Review the handoff in Codex

With the [Codex skill installed](../INSTALLATION.md#2-open-the-menu), open
the same project in Codex. Replace `ID` with the portable ID.

```text
Use $soft-landing to review checkpoint ID.
Which files changed? What should I verify before continuing?
Leave all files unchanged.
```

Giving the ID lets the skill go directly to that checkpoint. It uses
local `status` commands to read the notes and compare files. Asking Codex to
interpret the result uses your account. Choose **4** in Soft Landing for
an offline review without a model.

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
  JSON, 50 entries per list and 4,096 characters per string.
- `list_checkpoints` returns ten entries at a time. Pass `nextOffset` as
  `offset` to see the next page. This sends goal previews to the client.
- `review_checkpoint` takes the `id` from the list. It compares current files
  with the saved fingerprints. **Unchecked** means the comparison could
  not be made. Files larger than 5 MiB and links outside the project are
  skipped. Changes to unlisted files won't appear.

Each server accepts up to ten tool calls per second.

## Share one managed Codex checkpoint

By default the MCP server lists only portable checkpoints. An agent with
file access can still read `.soft-landing/` directly. To share a Codex
checkpoint through MCP, choose **4** in the menu, select a task with an
agent checkpoint and enter `s` to preview what the client will receive.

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
the error message. If the notes or warnings change, the Codex share expires.
Portable checkpoints remain available on the open connection. A restart
with the expired reference fails. Use **4** then `s` for a fresh preview,
or use **7** for portable checkpoints alone. If the project folder itself
changes, the whole connection stops serving checkpoints.
To withdraw the share, remove the two strings and restart the client.
The client may retain information it already received.

## Limits

MCP alone cannot monitor quota, pause a running agent or restore its
conversation. Request a save while the agent can still respond. The client
may send tool results to its model provider. Use only trusted clients and
projects, omit secrets and keep `.soft-landing/` private. A checkpoint
doesn't contain backup copies of your files. [Security guide](../SECURITY.md)
