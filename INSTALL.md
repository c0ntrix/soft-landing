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

## Optional plugin pin for a new install

The unpinned commands below follow `main`, which can change ahead of a
release. In Beta 13 and on `main`, warning/pause defaults are 15/5% remaining for 5h,
10/3% for weekly and 20/5% for other limits. Preserve custom thresholds.
To pin a version, say **“Install the Beta 13 plugin for selected chats”**
or **“Install the Beta 13 plugin for all chats.”** Opening a tagged guide
alone doesn't pin the code. Review the source first: hooks can run
outside the agent sandbox.

Follow the profile and scope checks below. Run only the marketplace
command for the requested client and version instead of the unpinned one.

**[Beta 13](https://github.com/c0ntrix/soft-landing/releases/tag/v0.4.0-beta.13)** · Expected commit `75392617c26443368dea5723166cfc92ea2c133b`

```sh
# Codex
codex plugin marketplace add c0ntrix/soft-landing@v0.4.0-beta.13

# Claude Code
claude plugin marketplace add c0ntrix/soft-landing#v0.4.0-beta.13
```

**Previous [Beta 12](https://github.com/c0ntrix/soft-landing/releases/tag/v0.4.0-beta.12)** · Only if requested.
Defaults were 20% warning and 5% hold.
Expected commit `88bc078c19d64747d7439dde8fecd7d9a7b357ef`

```sh
# Codex
codex plugin marketplace add c0ntrix/soft-landing@v0.4.0-beta.12

# Claude Code
claude plugin marketplace add c0ntrix/soft-landing#v0.4.0-beta.12
```

**Previous [Beta 11](https://github.com/c0ntrix/soft-landing/releases/tag/v0.4.0-beta.11)** · Only if requested.
Defaults were 20% warning and 5% hold.
Expected commit `7b4b2050cae299c3b5e8e75dd3fffbaf99c3dade`

```sh
# Codex
codex plugin marketplace add c0ntrix/soft-landing@v0.4.0-beta.11

# Claude Code
claude plugin marketplace add c0ntrix/soft-landing#v0.4.0-beta.11
```

**Previous [Beta 10](https://github.com/c0ntrix/soft-landing/releases/tag/v0.4.0-beta.10)** · Only if requested.
Defaults were 20% warning and 10% hold.
Expected commit `5d1e68393a549ebe4441a51d5b062e2205d46eb2`

```sh
# Codex
codex plugin marketplace add c0ntrix/soft-landing@v0.4.0-beta.10

# Claude Code
claude plugin marketplace add c0ntrix/soft-landing#v0.4.0-beta.10
```

Use the local marketplace directory from the add result or marketplace
listing (Codex: `root`). Before installing the plugin, verify the checkout
with `git -C "<marketplace root>" rev-parse HEAD`. Compare the result with the
expected commit for the requested version. Tags can move. If verification
fails, the client rejects the pin, or an existing source differs, stop.
Never fall back to the default branch.

- **Codex:** skip the unpinned marketplace add below. Use the plugin add
  and mode steps as written.
- **Claude Code:** in the install command below, replace
  `soft-landing --marketplace c0ntrix/soft-landing` with
  `soft-landing@soft-landing`, including for interactive setup.
  Keep the chosen scope and selected-chat options.

To upgrade a pin, review the new tag and commit first. Change the
marketplace source only with approval, verify it again, then update
the plugin and review its hooks. Refreshing the old tag alone does
not select a newer release.

## Codex

Use a current local Codex CLI, Git and Node.js 22+. Confirm this is the
profile the user works in. Check `codex plugin marketplace list --json`
and `codex plugin list --json`. Run only the missing steps.

```sh
codex plugin marketplace add c0ntrix/soft-landing
codex plugin add soft-landing@soft-landing --json
```

Keep the returned `installedPath` for the offline command below. Verify
the plugin appears enabled in `codex plugin list --marketplace soft-landing --json`.
The listing’s `source.path` points to the marketplace source.

**Set and verify the mode.** Check `soft-landing.json` in the active
profile (`CODEX_HOME` or `~/.codex`). Settings can outlive the plugin.
Keep all other settings, including custom thresholds.

- **Selected chats** · Set `"onMentionOnly": true`. If the file is
  missing, create it with only `{"onMentionOnly":true}`.
- **All chats** · Leave `onMentionOnly` absent or switch it to `false`.
  No file is needed for this default.

Read the setting back before asking the user to trust the hooks.
If you can’t confirm the requested mode, explain the problem and
report setup as incomplete.

Ask the user to reopen this same chat and review the `UserPromptSubmit`
and `PostToolUse` commands in `/hooks` (CLI) or **Settings → Hooks**
(desktop, if available). Leave trust to the user. Until then, report
quota checks as pending.
Automatic checks require the default ChatGPT profile to report limits.

## Claude Code

Use a version with plugin mods, Git and Node.js 22+. Work in the
requested Claude Code profile and scope. Check
`claude plugin marketplace list --json` and `claude plugin list --json`.
Leave disabled plugins disabled. Keep existing status lines.

**Scope matters.** These commands install across projects. `--scope project`
and `--scope local` limit where the plugin is enabled. The marketplace
and **Only when I ask** setting can still apply across the profile. For
a project-only request, explain this before installing. Don’t change
profile defaults when the request covers just one project.

For a **new install**, choose one command.

**Selected chats** · Check `claude plugin install --help` for `--config`.

```sh
claude plugin install soft-landing --marketplace c0ntrix/soft-landing --config on_mention_only=true --json
```

**All chats**

```sh
claude plugin install soft-landing --marketplace c0ntrix/soft-landing
```

If the flag is missing or confirmation must be interactive, leave the
install to the user. Give them `/plugin install soft-landing --marketplace c0ntrix/soft-landing`.
For selected chats, ask them to turn on **Only when I ask** in `/config`
before starting work. For all chats, leave it off.

**Verify the mode.** Check the enabled entry, scope and `installPath`
in `claude plugin list --json`. Installation can succeed with
`configApplied: false`. When supported, read back the setting with
`claude plugin configure soft-landing@soft-landing --json`.
Compare `inputs.on_mention_only` to the string `"true"` for selected
chats or `"false"` for all chats. A default value can appear under
`inputs` even when the option also appears in `unconfigured`.

**New install for selected chats.** If you can’t confirm the setting,
the plugin may check all chats. Before reloading, disable only the copy
you just installed in its exact scope. For a new user install, run
`claude plugin disable soft-landing@soft-landing --scope user --json`.
Verify `enabled: false` in the list. Leave existing installs alone.
Report the actual state, including any failure to disable, and give the
user [the steps to finish setup](https://github.com/c0ntrix/soft-landing/blob/main/docs/AGENT-SETUP.md#confirm-selected-chats).
Keep secure storage and permissions unchanged.

**Switching modes.** For a requested change to an existing profile, use
the same configure command with `--values-stdin` if supported. Send only
`{"on_mention_only":"true"}` or `{"on_mention_only":"false"}` on stdin.
Read the setting back. If it’s wrong or unknown, report the mode as
pending and point to `/config`.

After setting the mode, suggest `/reload-plugins` if needed. Ask the
user to check `/soft-landing-quota` for **Selected chats by default**
or **All chats by default**. Session overrides and quota availability
are separate. A new chat may need a reply before limits appear.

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
