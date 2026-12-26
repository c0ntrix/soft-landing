# Trust and security

Soft Landing runs with your user permissions. Review the
[installation steps](INSTALLATION.md) and [verify the ZIP](docs/PACKAGE-CHECK.md)
before opening it.

## What gets installed

The installer checks the bundled runtime, installer helper and skill files.
It copies the skill and runtime to your Codex profile and tries to add a
desktop launcher. It leaves existing installations and shortcuts in place.
It needs no administrator privileges, network access or background service.

The installers are unsigned. Windows uses a PowerShell execution policy for
that process only. On Mac, use [Apple's per-file approval process](https://support.apple.com/en-us/102445)
only if you trust the download. Keep system protections enabled.

## What can access your project

A managed Codex task can edit the selected project by default. Choose
[`read-only`](docs/CLI.md#configuration) for review work. Soft Landing
requests the OpenAI provider and declines interactive approvals and forms.
Check your Codex configuration and connected tools before starting.

Codex handles sign-in and communicates with OpenAI. Soft Landing does not
read login-token files. It removes `OPENAI_API_KEY` and `CODEX_API_KEY`
from its Codex subprocess environment. Other environment variables and
configured tools may still be available to Codex. The controller has no
telemetry, hosted backend or automatic updater.

The installed app records the local profile path in
`app/runtime/codex-home.txt`. A conflicting `CODEX_HOME` blocks live use.
When Codex reports user or billing account IDs, the controller saves per-task
fingerprints and checks them on subsequent reads. Older servers and older
tasks may lack these fields. Verify your sign-in before resuming.

## Keep task records private

Prompts, tool results, file paths and Git status can include sensitive text.
The controller saves them in `<project>/.soft-landing/`. On first start or
resume it creates `.soft-landing/.gitignore` with a `*` rule if absent.
It preserves existing rules and the root `.gitignore`.

Before publishing, check for tracked files from the project root.

```sh
git ls-files -- .soft-landing
```

Review any output before sharing. Ignore rules cannot protect files already
tracked, forced into Git or uploaded by other tools. If the private ignore
file is empty or damaged, inspect it and restore a `*` on its own line.

A quota warning can arrive late. Independently launched processes can
survive an interruption. Keep backups of your working files and verify
uncertain effects before repeating actions. See [crash recovery](docs/CLI.md#after-a-crash).

## Reporting problems

Use [Issues](https://github.com/c0ntrix/soft-landing/issues) for non-sensitive
bugs. Remove private text, credentials, IDs and paths. For vulnerabilities,
use [GitHub's private reporting option](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
when available. Keep sensitive details out of public issues and pull requests.
Fixes target the latest beta.
