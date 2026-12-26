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
3. Reopen your agent in the project. Ask it to call `list_checkpoints`.
   An empty list means you're connected.

| Agent | Project file | What to check |
| --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/mcp) | `.mcp.json` | Check the command and folder. Select **Use this MCP server** if you trust them. |
| [OpenCode](https://opencode.ai/docs/mcp-servers/) | `opencode.json` | Look for `soft_landing` under `mcp.servers`. OpenCode can group the tools in Code Mode. |

Repeat for the second agent, pointing it at the **same project**. If you
move the app or the project, generate the settings again. Remove the server
entry to disconnect.

## Try a handoff

Ask your first agent to save its place before you close the session.

```text
Call save_checkpoint. Include the goal, files you changed, tests you ran,
open work and anything you couldn't confirm. Leave a specific next step.
```

Edit one of the listed files yourself. Open the other agent in the same folder.

```text
Call list_checkpoints and review_checkpoint for the release notes.
Tell me what changed and what needs checking. Don't edit anything yet.
```

Replace “release notes” with your task. Check the result before continuing.
If a request might already have gone through, look for its receipt first.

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

## Share one managed Codex task

The server only exposes portable checkpoints by default. To share a
specific Codex checkpoint, review it first with
`status --cwd DIR --run ID --summary` and `status --cwd DIR --run ID --files`.
Then append `--run` and the task ID to the server's arguments.

This shares the agent checkpoint available when the server starts, including
its text and filenames. Check for private details before connecting.
The server leaves out the raw command log, account details and queued
instructions. It reports the number of unconfirmed actions and omitted
paths. Check restrictions and any later activity in the original task.
Each server restart reads the selected task again. Remove the two arguments
and restart to withdraw access.

## Limits

MCP alone cannot monitor quota, pause a running agent or restore its
conversation. Request a save while the agent can still respond. The client
may send tool results to its model provider. Use only trusted clients and
projects, omit secrets and keep `.soft-landing/` private. A checkpoint
doesn't contain backup copies of your files. [Security guide](../SECURITY.md)
