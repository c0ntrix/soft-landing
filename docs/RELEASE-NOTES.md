## Soft Landing 0.4.0-beta.7

**You add a detail while Codex is running a command. Your quota
drops and the new message is held. Did the command finish?**

It may have. A held follow-up can end the turn even after the
command ran. When Codex keeps working, Soft Landing now checks
again at the next tool result. After the reset, return to that chat
and ask the agent to check before repeating anything.

> Use Soft Landing. Check what already ran and continue.

The Codex plugin can attach that reminder automatically when it
recognizes the interrupted turn. If the original prompt never ran,
resend it after the reset. [How to tell the difference](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.7/docs/AGENT-SETUP.md#after-a-pause)

### What else changed

- Start your task with `Use Soft Landing.` to see the chat mode and
  available quota in Codex CLI. Add details during the turn without
  getting repeated requests to save at the same warning level.
- A script can lose its execute permissions and a link can point to
  a different file without changing a single byte of content. Reviews
  now catch both in new saves on macOS and Linux.
- If you turn checks on during a command, a held invitation reminds
  you to check what ran. A first invitation can't recover earlier
  activity that the plugin never saw.
- If a supervised task sees newer work in its Codex thread before a
  quota hold, the saved step stays marked for review. Preview it again
  before sharing. Earlier turn IDs cannot confirm a new instruction.
- In an idle Codex chat, send `Use Soft Landing` to see which chat mode
  is loaded even if the quota check fails or the prompt is held.
- In Claude Code, `/soft-landing-quota` now shows which chats get checks
  by default as well as whether checks are on in this chat.
- The desktop menu makes clear that checking the Codex connection
  doesn't verify the chat plugin.
- The skill directs the agent to save and review in the same project
  when a command changes folders. Older saves stay where you put them.
  `review --list` flags goals longer than its 200-character preview.
- A supervised Codex task can distinguish an old limit from usage that
  arrived during a reset. A corrected reset time no longer erases an
  overlapping critical reading that had no date.

Beta 7 includes the plugin changes from the beta 6 tag. A test timed
out on the Intel Mac runner before GitHub published the beta 6 packages.
Both the benchmark and the installed menu suite now have separate
time limits for individual commands and the full test run.

### Install in your chat

Paste this into Codex or Claude Code. Replace `selected chats only`
with `all my chats` for automatic checks in every chat.

```text
Install Soft Landing for selected chats only using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

- **Codex** · Reopen your chat. Review and trust both commands in
  `/hooks` or **Settings → Hooks** on desktop if available. Checks use
  the default local ChatGPT profile. Soft Landing now declines to
  read a different profile if Codex reports one at startup.
- **Claude Code** · Check `/soft-landing-quota` after a reply. The
  plugin uses the last limits Claude Code reported.
- **OpenCode or Gemini CLI** · The standalone skill supports saving
  and reviewing on request.

For selected chats, begin your first prompt with `Use Soft Landing.`
In an idle chat you can send it on its own to check the setup.

Both plugins ask for a save at **20%** left and hold new prompts at
**10%**. [Change either threshold](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.7/README.md#when-should-it-pause).
A sudden drop or missing reading can leave you without a save.

The install request follows `main`. To [install this version manually](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.7/docs/AGENT-SETUP.md),
use `c0ntrix/soft-landing@v0.4.0-beta.7` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.7` for Claude Code.

### Updating

[Update the plugin](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.7/docs/AGENT-SETUP.md#update-or-remove).
Review both Codex hooks again. In Claude Code, refresh the marketplace
before updating the plugin.

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.7/docs/PACKAGE-CHECK.md)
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

[Updating the desktop tools](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.7/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.7/docs/TEST-REPORT.md)
