## Soft Landing 0.4.0-beta.11

**The default pause moves from 10% to 5% remaining.** The save warning
stays at 20%. Custom settings still apply. To keep the earlier margin,
set 20/10 explicitly. Codex explains holds during setup. During ongoing
work it can ask the model to save and pause. Verify the save ID before
assuming the work is safe.

**Claude Code** can accept a save request during a hold. In an idle
composer, send `Soft Landing, save my place.` alone, without attachments.
This requires host support and enough quota for a reply. After an
interrupted tool batch, reopening the same chat in the same project can
restore a reminder to verify the last action when private storage is
available. If previously reported limits disappear, a one-time notice
points to `/usage`. Missing readings alone do not block work.

**Find a save by file.** In desktop option **4** or `status --pick`,
type `/draft.md` to filter by listed path, goal or ID. Select a number.
The compact desktop review flags competing saves and notes that cannot
be handed off. When reviewing an interrupted task, check unconfirmed
actions from that turn before retrying anything.

Linux now runs the offline regression suite alongside the Windows and
macOS package checks.

### Install in your chat

Paste this into Codex or Claude Code. Replace `selected chats only`
with `all my chats` for automatic checks in every chat.

```text
Install Soft Landing for selected chats only using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

- **Codex** · Reopen your chat. Review and trust both commands in
  `/hooks` or **Settings → Hooks** on desktop if available. Checks use
  the default local ChatGPT profile.
- **Claude Code** · For selected chats, enable **Only when I ask**
  in `/config`. Check `/soft-landing-quota` after a reply. The plugin
  uses the last limits Claude Code reported.
- **OpenCode or Gemini CLI** · The standalone skill supports saving
  and reviewing on request.

For selected chats, begin your first prompt with `Use Soft Landing.`
In an idle chat you can send it on its own to check the setup.

Both plugins ask for a save at **20%** left and hold new prompts at
**5%**. [Change either threshold](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.11/README.md#when-should-it-pause).
A sudden drop or missing reading can leave you without a save.

The install request follows `main`. To [install this version manually](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.11/docs/AGENT-SETUP.md),
use `c0ntrix/soft-landing@v0.4.0-beta.11` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.11` for Claude Code.

### Updating

[Update the plugin](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.11/docs/AGENT-SETUP.md#update-or-remove).
Review both Codex hooks again. In Claude Code, refresh the marketplace
before updating the plugin. If you saved an offline command, [check
its path and version](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.11/docs/CLI.md#find-the-command)
after updating.

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.11/docs/PACKAGE-CHECK.md)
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

[Updating the desktop tools](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.11/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.11/docs/TEST-REPORT.md)
