# Trust and security

Soft Landing runs locally with your user's permissions. A managed Codex task can
edit its selected project in the configured sandbox and uses your existing allowance.

- Codex handles authentication; the controller does not parse login-token files.
- The installer works offline and records the local Codex home directory in
  `app/runtime/codex-home.txt`. A conflicting `CODEX_HOME` blocks live use.
  When Codex reports a user or billing account ID, the controller saves a
  fingerprint specific to that task. Live checks and resume require the same
  reported identity. Verify your sign-in on older servers and for tasks
  created before this check was available.
- Model API-key environment variables are removed from its app-server subprocess.
- Checkpoints, prompts and tool output can contain private project text.
  At startup the controller creates `.soft-landing/.gitignore` with a `*`
  rule if that file is absent. Existing rules and the project's root
  `.gitignore` are left alone. Check `git ls-files -- .soft-landing`
  before publishing. Ignore rules cannot protect files already tracked,
  force-added files, or uploads made outside Git.
  If the private ignore file is empty or damaged, inspect it and restore a
  `*` line before starting a new task. Soft Landing leaves that repair to you.
- No controller telemetry, hosted backend or automatic updater. Codex still
  communicates with OpenAI normally.
- Installers copy a skill/runtime and add a launcher. No administrator rights or
  global security changes. Windows uses a process-local execution-policy override.
- Official Node runtimes are checksum-pinned. Their license notices are included.
- ZIP hashes detect corruption, not publisher trustworthiness. Inspect source,
  CI results and the release's matching tag.

Installers are not code-signed/notarized. Use normal per-file approval if you trust
the download; do not disable platform protections globally.

Quota warnings cannot guarantee timely stops. Independent background processes
may survive the controller. Checkpoints are not backups. Unclear external effects
must be checked before resume. Interactive approvals are not supported.

Report non-sensitive bugs through [Issues](https://github.com/c0ntrix/soft-landing/issues).
For vulnerabilities use GitHub private reporting if enabled. Never publish
credentials or private source in an issue. Fixes target the latest beta.

