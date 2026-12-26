# Take a checkpoint to another agent

You can leave a review in Claude Code and pick it up in OpenCode. Both
agents work in the same project folder. They share notes and file checks
through a local [MCP](https://modelcontextprotocol.io/) server. Each keeps
its own conversation, permissions and account.

## Connect a project

Use a source checkout with Node.js 22+ for this version. The beta 2 ZIP
predates portable checkpoints.

1. Run `node src/menu.js` in the Soft Landing checkout. Choose **7**,
   select your agent and paste the full path of the project you work on.
2. Copy the printed JSON into the matching file **in that project**. If
   the file already exists, merge just the new server entry. Keep local
   paths out of shared commits. The menu never edits your settings.
3. Check the connection in that folder with `claude mcp list` or
   `opencode mcp list`. Approve the local server if prompted.

| Agent | Project file | What to check |
| --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/mcp) | `.mcp.json` | Check the command and folder. Select **Use this MCP server** if you trust them. |
| [OpenCode](https://opencode.ai/docs/mcp-servers/) | `opencode.json` | Look for `soft_landing` under `mcp.servers`. OpenCode can group the tools in Code Mode. |

Repeat for the second agent, pointing it at the **same project**. The
absolute path always points to that folder, even if you copy the settings
to another checkout. All portable checkpoints there are visible to the
client. It may send tool results to the model provider.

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
To see the full list from a checkout, use `node src/cli.js status --json --cwd DIR`.
Portable records have `kind: "portable"`. They have no Codex thread to resume.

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
  `offset` to see the next page.
- `review_checkpoint` takes the `id` from the list. It compares current files
  with the saved fingerprints. **Unchecked** means the comparison could
  not be made. Files larger than 5 MiB and links outside the project are
  skipped. Changes to unlisted files won't appear.

## Share one managed Codex checkpoint

Codex tasks are private by default. Pick a task with an agent checkpoint.
Run this offline in the Soft Landing checkout.

```sh
node src/cli.js status --cwd DIR --run ID --share-preview
```

Read the preview. It shows the notes, filenames, file checks and warnings
another agent can receive. Look for secrets in the notes. The original
prompt, command log, file contents and queued instructions stay out of the
response. Check restrictions and later activity in the original task.

To share, append the last line's **two strings** (`"--share"` and the
reference) to `args` for Claude Code or `command` for OpenCode. Restart
the client and ask it to call `review_checkpoint` with the original task ID.
The reference pins the saved notes and warnings. File checks reflect the
current project. If the checkpoint changes, the next server start requires
a new preview. Remove the two strings and restart to withdraw access.
The client may retain information it already received.

## Limits

MCP alone cannot monitor quota, pause a running agent or restore its
conversation. Request a save while the agent can still respond. The client
may send tool results to its model provider. Use only trusted clients and
projects, omit secrets and keep `.soft-landing/` private. A checkpoint
doesn't contain backup copies of your files. [Security guide](../SECURITY.md)
