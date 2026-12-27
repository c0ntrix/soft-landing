## Soft Landing 0.4.0-beta.3

Your agent requested a review, then paused before the reply. Would you
send it again? [Open the receipt](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.3/docs/DEMO.md)
to see what happened. You can try the same example offline with menu
**6** or `node src/cli.js demo` in a checkout.

### Find your place

No save ID handy? Ask in the same project folder.

> Use Soft Landing. Find my save about the login timeout. What changed?

The agent can look up the task by goal. If you’re still out of quota,
[review the notes offline](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.3/INSTALLATION.md#review-a-save-offline).
Choose a task by number with `status --pick` or desktop menu **4**.

After a mid-task pause, say `Continue.` in the same chat when quota
recovers. The plugin can remind the agent to check the last action.
Codex remembers across restarts. Claude Code needs the same running
session. If a prompt was held before it ran, send it again.

[Update from a previous version](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.3/docs/AGENT-SETUP.md#update-or-remove)
or install below. Review both Codex hooks after updating.

### Install in your chat

Give your agent this request. Replace `for all my chats` with
`only when I ask` to choose conversations individually.

```text
Install Soft Landing for all my chats using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

- **Codex** · Reopen your chat and review both commands in `/hooks`
  or **Settings → Hooks** on desktop if available. Checks start when
  you trust them. You need a local ChatGPT profile.
- **Claude Code** · Check `/soft-landing-quota` after a response. The
  plugin uses the last limits Claude Code reported.
- **OpenCode or Gemini CLI** · The standalone skill supports saves and
  reviews on request. Try “Use Soft Landing. Fix the login timeout and
  run the tests. Save my place at each milestone.”

The install request follows `main`. To pin a fresh install to this beta,
use the [manual instructions](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.3/docs/AGENT-SETUP.md)
with `c0ntrix/soft-landing@v0.4.0-beta.3` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.3` for Claude Code.

### When quota runs low

At **20% left**, Soft Landing asks your agent to save progress at a
safe point. At **10%**, it holds new prompts. During a turn it asks
Codex to finish or stops Claude Code after a tool batch. Both percentages
are configurable.

Codex handles large text results and incomplete quota readings more
reliably. Claude Code shows fractional limits more clearly. Checks can
still be late or unavailable. Saving requires permission and can use
tokens.

A review distinguishes a file that was absent both times from a path
the agent couldn’t check. Neither proves whether an action ran. Verify
the result before retrying. Keep using version control for file recovery.

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.3/docs/PACKAGE-CHECK.md)
with the matching `.sha256` file.

| ZIP ending | Use it for |
| --- | --- |
| `-skill.zip` | All four agents on Mac, Linux or Windows with Node.js 22+. Includes the skill without quota hooks. |
| `-macos-arm64.zip` | Optional desktop tools for Apple silicon |
| `-macos-x64.zip` | Optional desktop tools for Intel Macs |
| `-windows-x64.zip` | Optional desktop tools for 64-bit Intel or AMD PCs |
| `-source.zip` | Source, tests and reproducible build instructions |

Desktop packages include Node.js and unsigned launchers. Extract into
an empty folder and run **OPEN** for the menu. Choose **6** for an offline
demo. **INSTALL** adds a desktop shortcut and the Codex skill.

[Updating the desktop tools](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.3/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.3/docs/TEST-REPORT.md)
