## Soft Landing 0.4.0-beta.1

Keep working in your usual coding chat. The new Codex and Claude Code
plugins watch quota, ask your agent to save useful progress and hold new
prompts when you’re close to a limit. You choose which chats to protect.

### Install in your chat

Give your agent this request. Replace `for all my chats` with
`only when I ask` to choose conversations individually.

```text
Install Soft Landing for all my chats using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

- **Codex** · Reopen your chat and review both commands in `/hooks`.
  Checks start when you trust them. You need a local ChatGPT profile.
- **Claude Code** · Check `/soft-landing-quota` after a response. The
  plugin uses the last limits Claude Code reported.
- **OpenCode or Gemini CLI** · The standalone skill supports saves and
  reviews on request. Try “Use Soft Landing. Fix the login timeout and
  run the tests. Save my place at each milestone.”

The install request follows `main`. To pin a fresh install to this beta,
use the [manual instructions](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.1/docs/AGENT-SETUP.md)
with `c0ntrix/soft-landing@v0.4.0-beta.1` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.1` for Claude Code.

### When quota runs low

At **20% left**, Soft Landing asks your agent to save progress at a
safe point. At **10%**, it holds new prompts. During a turn it asks
Codex to finish or stops Claude Code after a tool batch. Both percentages
are configurable.

Checks can be late or unavailable. A held prompt never ran. A save
requires permission and can use tokens. Look for its `portable-` ID.
After the reset, open the same project and ask

> Use Soft Landing. Review my last save, check what changed and pick up where we left off.

A review checks the listed files for edits, creations and deletions.
Verify uncertain actions before repeating them. Your files stay in
your working folder. Soft Landing does not restore overwritten contents.

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.1/docs/PACKAGE-CHECK.md)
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

[Upgrading from 0.3](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.1/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.1/docs/TEST-REPORT.md)
