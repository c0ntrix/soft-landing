# Soft Landing

Save your place in Claude Code or Codex before you hit a usage limit.
You’ll need Git and Node.js 22+. In Claude Code, install the plugin with

```text
/plugin install soft-landing --marketplace c0ntrix/soft-landing
```

For Codex, follow the [Codex setup guide](https://github.com/c0ntrix/soft-landing/blob/main/docs/AGENT-SETUP.md#codex-plugin).

Work as usual in your existing chats. To protect selected chats instead,
enable [Only when I ask](https://github.com/c0ntrix/soft-landing/blob/main/docs/AGENT-SETUP.md#choose-which-chats-to-protect)
and start your first prompt like this.

> Use Soft Landing. Fix the login timeout and run the tests.

## Quota checks

Soft Landing checks the limits reported for your account. The default
thresholds below show **how much quota is left**.

| Limit | Ask to save | Pause |
| --- | ---: | ---: |
| 5-hour | 15% | 5% |
| Weekly | 10% | 3% |
| Other limits | 20% | 5% |

At the save threshold, Soft Landing asks your agent to save its progress.

If **any** limit reaches its pause threshold, Soft Landing holds new prompts.
Both thresholds are configurable.
Missing readings or a sudden drop can leave you without a save.

- **Claude Code** uses the last reported limits. Run
  `/soft-landing-quota` after a response to check them. At the pause threshold, Claude
  stops after the current tool batch. The quota check runs inside
  Claude Code without shell, file or network calls.
- **Codex** requires you to trust two hooks. They run outside the tool
  sandbox and start a local Codex app-server to check the default
  ChatGPT profile with OpenAI. They keep check results and hashed chat
  and turn IDs locally. At the pause threshold, they ask Codex to end the turn.

## After the reset

If the first prompt was held and work never started, send it again.
If work began, check what ran before retrying. When the next step is
clear, make `Continue.` your first message in the same chat.

To save early, ask `Soft Landing, save my place.`

In another chat, open the same project folder and include the
`portable-` ID from the save. You can also ask to find the task by name.

> Use Soft Landing. Find my save about the login timeout. What changed?
> Leave the files alone.

## What a save contains

The skill runs a local Node.js command with your agent’s permissions.
It writes notes and fingerprints of listed files to `.soft-landing/` in
your project. It can’t restore files. Connected project MCP clients can
read the notes, and your agent may send them to its model provider.
Keep secrets out.

[Setup and settings](https://github.com/c0ntrix/soft-landing/blob/main/docs/AGENT-SETUP.md) ·
[Privacy and permissions](https://github.com/c0ntrix/soft-landing/blob/main/SECURITY.md)
