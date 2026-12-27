# Install Soft Landing for the current agent

Use the client and scope the user requested. For automatic quota checks,
install the plugin in the current **Codex** or **Claude Code** profile.
The plugin includes the skill. For **OpenCode**, **Gemini CLI**, or an
explicit request for manual saves only, install just the skill.

Keep the current project and conversation. Check for an existing plugin,
marketplace and standalone skill first. Reuse the requested integration
in the right scope. A skill alone cannot enable automatic checks. If a
name points elsewhere, stop and show the conflict. Leave unrelated
settings, credentials, permissions and existing skills alone.

If a previous install already supplies the skill, keep it in place.
Follow the [migration guide](https://github.com/c0ntrix/soft-landing/blob/main/docs/AGENT-SETUP.md#switch-to-a-plugin)
to avoid duplicate skills or two quota monitors. Check the installed
version before offering the setup test below. For older plugins, explain
how to [update and review the hooks](https://github.com/c0ntrix/soft-landing/blob/main/docs/AGENT-SETUP.md#update-or-remove).
Early betas used different activation rules and may not display the
selected mode. If an update isn't requested, keep the installed version
and report which checks remain unverified.

## Codex

Use a current local Codex CLI, Git and Node.js 22+. Confirm this is the
profile the user works in. The plugin checks all its chats unless you
enable **Only when I ask** below. Apply the requested mode before
asking the user to trust the hooks.
Check `codex plugin marketplace list --json` and
`codex plugin list --json`. Run only the missing steps.

```sh
codex plugin marketplace add c0ntrix/soft-landing
codex plugin add soft-landing@soft-landing --json
```

Keep the returned `installedPath` for the offline command below. Verify
the plugin appears enabled in `codex plugin list --marketplace soft-landing --json`.
The listing’s `source.path` points to the marketplace source.
Ask the user to reopen this same chat and review the `UserPromptSubmit`
and `PostToolUse` commands in `/hooks` (CLI) or **Settings → Hooks**
(desktop, if available). Leave trust to the user. Until then, report
quota checks as pending.
Automatic checks require the default ChatGPT profile to report limits.

**Only when I ask.** If the user wants to choose chats individually,
set `"onMentionOnly": true` in the active profile’s `soft-landing.json`
(`CODEX_HOME` or `~/.codex`). Preserve the rest of the file. If it is
missing, create it with only `{"onMentionOnly":true}`. Leave the setting
absent for all chats, or set it to `false` when switching back. Explain
that a prompt starting with `Use Soft Landing.` starts checks for that chat.

## Claude Code

Use a version with plugin mods, Git and Node.js 22+. Both modes use
the same plugin. Check `claude plugin marketplace list --json` and
`claude plugin list --json` first. If the plugin is missing, run the
following in the user's normal Claude Code environment.

```sh
claude plugin install soft-landing --marketplace c0ntrix/soft-landing
```

If the client needs interactive confirmation, give the user the in-chat
command `/plugin install soft-landing --marketplace c0ntrix/soft-landing`.
Use user scope to make the plugin available across projects. Leave
existing status lines alone. Have the user run `/reload-plugins` if needed.

**Only when I ask.** For selected conversations, have the user enable
the plugin’s **Only when I ask** setting in `/config` and start a prompt
with `Use Soft Landing.` For all chats, keep the setting off.

Verify the enabled entry and its `installPath` with
`claude plugin list --json`. Ask the user to run `/soft-landing-quota`.
Look for **Selected chats by default** or **All chats by default**.
The session can be on in either mode. In a fresh chat, selective mode
should ask for `Use Soft Landing.` If the client
warns that a setting was not applied, report setup as incomplete even
if installation succeeded. A new chat may need a response before Claude
Code reports limits.

## Standalone skill

This path supports saving and reviewing work on request. Tell users
who asked for automatic quota checks that these are unavailable with
the standalone skill. Never silently substitute it for a plugin.

With Git, npm and Node.js 22.20+, use the current agent's ID from
`codex`, `claude-code`, `opencode` or `gemini-cli`. Replace `AGENT` below.
Use `-g` only for a personal install across projects. Otherwise run this
in the requested project, which can create `skills-lock.json`.

```sh
npx skills add c0ntrix/soft-landing --skill soft-landing --agent AGENT
```

Select only the requested agent and decline optional extras. Keep scope
and replacement prompts interactive. If that isn't possible, use the
[manual file locations](https://github.com/c0ntrix/soft-landing/blob/main/INSTALLATION.md#manual-installation).
Keep the entire skill folder together. Verify the installed copy with
`node "<installed skill>/app/src/cli.js" --version`.

## Finish

Give a short setup summary with the client, scope, version and mode
(all chats, selected chats or manual saves). Name any pending trust or
reload step. Report quota readings as unverified unless you saw one.
An enabled plugin or a successful `limits --plugin` preview alone
cannot confirm that hooks are running in this chat.

Show how to start work in the chosen mode. For selected chats, suggest
`Use Soft Landing. Fix the login timeout and run the tests.` as an example.
For all chats, tell the user to give their task as usual. In Codex CLI,
a prompt starting with `Use Soft Landing.` shows the mode and any reading.
In Claude Code, suggest `/soft-landing-quota` after the first reply.
If switching Codex to selected chats, mention Soft Landing again in
existing chats. For Codex already at work, suggest
`Use Soft Landing. Check what already ran and continue.`
Leave the first prompt to the user.

Include one copyable command to review saves offline from a project
folder. Use the actual installed CLI path, quoted for the user's shell.
For either plugin, find `soft-landing/app/src/cli.js` in the installed
plugin directory. For a standalone skill, use `app/src/cli.js` beside
`SKILL.md`. Check `--version` and that `--help` lists `status --pick`,
then give the user `node "<absolute CLI path>" status --pick`.
If an earlier version only offers `status --list`, give that command
with the same path. Explain how to substitute a listed ID in
`status --run ID --summary` and `status --run ID --files`.
If the installed path or command is unavailable, link to
[offline review](https://github.com/c0ntrix/soft-landing/blob/main/INSTALLATION.md#review-a-save-offline)
instead of guessing.

Do not start another task, open private saves, save test notes in the
project, change sign-ins, buy credits or redeem a reset to verify setup.

[Update or remove](https://github.com/c0ntrix/soft-landing/blob/main/docs/AGENT-SETUP.md#update-or-remove) ·
[Optional desktop tools](https://github.com/c0ntrix/soft-landing/blob/main/INSTALLATION.md)
