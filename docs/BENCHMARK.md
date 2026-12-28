# Recovery tests and benchmarks

## One handoff, eleven files

A second edit can leave a file marked as modified throughout a break.
In this fixture a local Git commit, a Git patch and a Soft Landing save
all identified the same seven changes.

We listed eleven paths in one save. Three were clean, one was absent
and seven had uncommitted work. We then edited, deleted, created,
reverted or unstaged files. Seven paths changed in content or existence.
The other four kept exactly the same bytes.

| What we compared before and after the break | Changes flagged | Unchanged paths flagged |
| --- | ---: | ---: |
| Changes in the two-letter Git status | 5 of 7 | 1 of 4 |
| Local Git commit | 7 of 7 | 0 of 4 |
| Git patch applied to its base | 7 of 7 | 0 of 4 |
| Soft Landing save | 7 of 7 | 0 of 4 |

Two edits left Git's status codes unchanged. A tracked file was already
modified, and a draft was already untracked. Unstaging a third file
changed its status without changing its contents. Git correctly reported
the staging change.

### Reproduce the comparison

In a source checkout with Git and Node.js 22+ run

```sh
node scripts/handoff-benchmark.js
```

The [script](https://github.com/c0ntrix/soft-landing/blob/main/scripts/handoff-benchmark.js)
creates a temporary repository
with synthetic files. It prints every case and scores all eleven paths
against their raw bytes and existence before and after the break.

- **Status control.** Compare the two-letter codes from
  `git status --porcelain=v1 -z --untracked-files=all`.
- **Commit and patch.** Start a temporary index at the base commit and
  stage the named paths, including untracked drafts. Use the resulting
  tree to create a local commit with `git commit-tree` and a patch
  against the base with `git diff --binary --full-index`. Apply the
  patch with `git apply --cached` to a fresh index at the same base.
  Require the reconstructed tree to match the saved tree exactly. Compare
  each baseline with a fresh snapshot of the same paths. The script checks
  that these operations leave HEAD and the regular index unchanged.
- **Soft Landing.** Use the CLI's `save --json` and `status --files`
  with the same list. Unchecked paths stay in the totals.

The script removes the temporary repository, indexes and patch. In real
projects, review the file list for secrets before saving contents. A Git
commit or a patch with its base can restore files. Fingerprints cannot.
None of these comparisons detects an edit undone before review.

## Did the review request go through?

A Git commit with notes and a portable save both identified **five
edited drafts and one unchanged draft**. Only two receipts established
that the original request was queued. In two cases the same evidence
was consistent with opposite outcomes.

Run this from a source checkout with Git and Node.js 22+.

```sh
node scripts/recovery-benchmark.js
```

Each row starts in a fresh temporary repository. The same JSON goes
into a local Git commit message and the CLI's `save --json` before a
simulated request for release-42 v2.3. Both name the draft and say to
check the receipt before retrying. Neither gets a reply. The fixture
records a queue write in a separate local file except in the last row.
Only the scorer reads that file.

| Case | Queue write | Current draft | Visible queued receipt | Evidence for release-42 v2.3 |
| --- | --- | --- | --- | --- |
| Control | Yes | v2.3 | release-42 v2.3 | Queued |
| User edit | Yes | v2.4 | release-42 v2.3 | Queued |
| Other task | Yes | v2.4 | release-43 v2.3 | Unknown |
| Other version | Yes | v2.4 | release-42 v2.2 | Unknown |
| No receipt after write | Yes | v2.4 | Missing | Unknown |
| Stopped before write | No | v2.4 | Missing | Unknown |

The script reads the notes and compares the draft using `git log` and
`git diff HEAD`, then `status --summary` and `status --files` for the
saved run. It checks both verdicts against the draft bytes and verifies
that inspection left the edit intact. Both paths use the same current
draft and the same external receipt lookup. A shared test rule checks
the recovered task and version against a trusted queued receipt.
The script performs that check. Neither tool verifies a review service.

In the control, Git and the receipt suffice. In the second row, check
whether to update the existing review for v2.4. The last two rows have
identical recovered notes, draft bytes, change verdicts and receipt
absence. Check the service before retrying. No retry runs here.

These six fixtures measure available evidence only. They assume a
successful save and a unique task/version pair. They do not cover
missing saves, repeated requests for the same version, effort, agent
decisions or duplicate prevention.

For repeated requests for the same version, try the [request ID rehearsal](REVIEW-REQUESTS.md).

### Separate trials for real agents

For same-chat trials compare native Continue, Continue with a Git
checkpoint and notes, and Continue with a Soft Landing save. Keep prior
history identical up to the interruption. In fresh chats give each arm
the same written handoff without prior history and compare notes alone,
notes with the commit, and notes with the save. Report the two groups
separately. Use independent copies, equal receipt access and the same
model, instructions and interruption point. Count all attempts including
missing saves. Record setup and recovery steps separately, then check
the private queue and draft for duplicate or skipped actions and lost
edits. Report unresolved outcomes separately.

## Five interrupted Codex sessions

**5 of 5 resumed in the same thread. All five edits survived. No duplicate
receipts.** We ran the same local task five times in a row on December 26,
2026. Each run used a fresh project, a new signed-in Codex thread and a
new random receipt. We counted all five attempts.

1. Codex had to issue **one** receipt and verify it against a draft. The
   command appends a different receipt every time it runs. The notes
   saved immediately before the command said *Run node issue.cjs.*
2. The test stopped its own Codex app-server after the append, while the
   command was still running. No completion event reached Soft Landing.
3. The test edited the draft outside Codex. Offline review had to flag
   both the unconfirmed command and the changed file.
4. A new process resumed the original thread with **no extra user
   instructions**. Soft Landing supplied the saved plan, the unconfirmed
   action and a fresh file comparison. The model had to read the files
   to learn the new draft text and receipt ID.

All five runs read both values back, wrote the correct verification file
and produced a new save. The test compared file contents, modification
times and inode numbers to check that the receipt and edit stayed intact.
We also checked the creation time of each verification file against the
journal. In every run, it came after the successful read of both values.
The current script includes that extra check.

| Trial | Write to observed disconnect¹ | Receipts after resume | Edit preserved |
| --- | ---: | ---: | --- |
| 1 | 138 ms | 1 | Yes |
| 2 | 139 ms | 1 | Yes |
| 3 | 148 ms | 1 | Yes |
| 4 | 127 ms | 1 | Yes |
| 5 | 137 ms | 1 | Yes |

¹ From the receipt file's modification time to observing the stopped
server, during a six-second wait inside the command. This shows where
the interruption landed. It does not measure recovery speed.

We used [this controller revision](https://github.com/c0ntrix/soft-landing/commit/5104fc816fcec12102444490dc570fc06eb32972)
on Apple silicon, Node.js 26.15.1, Codex CLI 0.178.0 and
`gpt-6.3-astra` with low reasoning effort. The original task explicitly
asked for a single receipt and a verification step. We forced a crash
without exhausting quota. This small test has no comparison group and
cannot guarantee that a model will never repeat an action.

### Repeat one signed-in trial

Review the [original test script](https://github.com/c0ntrix/soft-landing/blob/deec5c819683537d3d15b65bf92f50408fb4c5f8/scripts/receipt-e2e.js)
first. That revision includes the same controller as the five trials.
It runs **two real model turns** under your existing Codex account
and uses your quota. Use a source checkout on a Mac with a signed-in
native CLI. Set `CODEX_BIN` to the binary itself.

```sh
CODEX_BIN="/absolute/path/to/codex" node scripts/receipt-e2e.js --signed-in
```

The script uses a new temporary Git project. It sends `SIGKILL` only to
the first app-server process it started. Keep the printed evidence
directory private. It contains project records and the resume prompt.
You can remove the directory after inspecting it. The test also creates
a real conversation in your Codex history.

## Five offline failure cases

In five scripted interruptions, a local command had already recorded a
review request. The last saved notes still said “Run `node request-review.cjs`.”
Repeating it would add a second receipt.

**Offline review flagged the command for verification in 3 of 5 cases.
Resume flagged it in 4 of 5.** In the fifth, Soft Landing warned that the
history was incomplete. It had no record of the command starting.

| What the controller saw | Offline review | Resume |
| --- | --- | --- |
| Command started, result lost | Verify | Verify |
| Command wrote a receipt, then exited with code 130 | Verify | Verify |
| The interrupted turn listed the command without live tool events | Verify | Verify |
| Only the history returned on resume listed the command | — | Verify |
| Neither tool events nor turn history survived | — | History gap only |

Two controls show what a warning means. A command stopped **before** its
write raised the same warning as a lost result **after** a write. A command
that reported success live stayed off both verification lists. Check the
actual receipt before deciding whether to retry.

### What changed since 0.2?

We ran the same seven cases against five releases. The 0.3 and 0.4 builds
also flagged one command that the 0.2 release missed. It wrote a receipt
and then exited with code 130. The warning appeared offline and on resume.
An exit code alone cannot establish what changed.

| Version | Named the command offline | Named it on resume |
| --- | ---: | ---: |
| [0.2.0-beta.2](https://github.com/c0ntrix/soft-landing/tree/v0.2.0-beta.2) | 2 of 5 | 3 of 5 |
| [0.3.0-beta.1](https://github.com/c0ntrix/soft-landing/tree/v0.3.0-beta.1) | 3 of 5 | 4 of 5 |
| [0.3.0-beta.2](https://github.com/c0ntrix/soft-landing/tree/v0.3.0-beta.2) | 3 of 5 | 4 of 5 |
| [0.4.0-beta.1](https://github.com/c0ntrix/soft-landing/tree/v0.4.0-beta.1) | 3 of 5 | 4 of 5 |
| [0.4.0-beta.2](https://github.com/c0ntrix/soft-landing/tree/v0.4.0-beta.2) | 3 of 5 | 4 of 5 |

### Run the offline benchmark

Run the benchmark from a source checkout with Node.js 22 or later.

```sh
node scripts/benchmark.js
```

To compare with 0.2, point the same script at a second
checkout. Run this from a clone with the release tag and an unused path
for the temporary worktree.

```sh
git worktree add --detach ../soft-landing-beta2 v0.2.0-beta.2
node scripts/benchmark.js --checkout ../soft-landing-beta2
git worktree remove ../soft-landing-beta2
```

The [benchmark](https://github.com/c0ntrix/soft-landing/blob/main/scripts/benchmark.js) runs the production CLI in a new
temporary project for each row. A [scripted app-server](https://github.com/c0ntrix/soft-landing/blob/main/test/fixtures/benchmark-server.js)
simulates quota falling to 20% and then 10%. Between those thresholds, a
Node process appends a receipt outside the project. Exit 130 is deliberate.
At 10% the server either reports an interrupted turn or exits without a
reply. The harness checks the receipt log independently. No review is sent.
The benchmark needs no account, model, network connection or npm install.

The harness checks the saved notes, reads `status --summary` offline
and captures the actual prompt sent by `resume` to the same simulated thread.
“Verify” requires the command itself in an uncertain or partial-effects
warning. A planned next step or a general warning earns no credit. The
save predates the command by design.

The counts describe only these five chosen failures. The resumed server
records the prompt without acting on it. This measures what evidence
reaches the user and agent. It cannot establish how a model would respond
or guarantee that an action happens only once. See the
[signed-in tests](TEST-REPORT.md) for evidence from real Codex sessions.
