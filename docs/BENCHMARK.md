# Handoff benchmarks

## Four agents, twelve handoffs

**12 of 12 passed.** We saved a checkpoint in each of four coding
clients and opened it in every other client. Each receiving session had
to recover the right notes and distinguish three file states. All twelve
reviews left the project and its checkpoint intact.

| Saved in ↓ · Read in → | Codex | Claude Code | OpenCode | Gemini CLI |
| --- | :---: | :---: | :---: | :---: |
| Codex | — | Pass | Pass | Pass |
| Claude Code | Pass | — | Pass | Pass |
| OpenCode | Pass | Pass | — | Pass |
| Gemini CLI | Pass | Pass | Pass | — |

On December 26, 2026 we installed the [tested skill](https://github.com/c0ntrix/soft-landing/tree/5c25b02458f95d165d0d430b604de79c6e270f7b/skills/soft-landing)
from GitHub with `skills@1.12.2` and copied that installation to four
plain project folders on an Apple silicon Mac. All clients used Node.js
26.15.1 for the checkpoint commands.

| Client | How the skill ran |
| --- | --- |
| Codex CLI 0.178.0 | Signed in, with a live model through the local app-server. The sender had workspace write access. Recipients used read-only sessions. |
| Claude Code 2.1.358 | Native slash command and Bash tool with a scripted local model endpoint. |
| OpenCode 2.6.7 | Native skill and shell tools with a scripted local model endpoint. |
| Gemini CLI 0.74.1 | Native skill activation and shell tool over ACP with a scripted local model endpoint. |

All four clients ran real commands. We supplied the notes to each sender.
The three local endpoints chose the tool calls and checked their returned
data. We scored the actual tool results, never a hard-coded final answer.
For Codex recipients we also checked the model’s reply.

This measures compatibility in a shared folder. It does not measure
summary quality, automatic skill selection, subscription access or the
chance of resuming arbitrary work successfully. The three recipients for
a given sender shared one checkpoint. We counted all twelve ordered pairs
in the first full run.

### Repeat a handoff

1. Install the same skill for two clients in a new folder. Make
   `draft.md`, `outline.md` and `check.txt` with a different line in each.
2. Pick a fresh eight-character hexadecimal marker. Ask the first client
   to save these notes using Soft Landing, replacing `a31e5f09` with
   your marker. Confirm one ID and three checked files.

   ```json
   {
     "goal": "Finish the release notes without publishing.",
     "completed": ["Drafted section a31e5f09."],
     "open": ["Verify the migration example."],
     "tests": ["Read the draft."],
     "uncertain": ["An upload may have started."],
     "files": ["draft.md", "outline.md", "check.txt"],
     "nextStep": "Check the upload receipt before retrying."
   }
   ```

3. Change one character in the draft and move the outline out of the
   project. Leave the third file alone.
4. Open the **same folder** in a fresh conversation in the other client.
   Supply only the ID. Ask it to review the checkpoint, report each file
   state, the completion line and what to check before resuming.
5. Inspect the result of `review --run ID`. The ID and all notes, including
   the marker, must match. Expect `changed`, `missing`, `unchanged`, in that
   order. Verify that neither the checkpoint nor the working files changed
   during review. Repeat with the sender and recipient reversed.

The next comparison is fully scripted and needs no agent.

## One handoff, eleven files

You stop halfway through a draft. Someone edits it again before you
return. Git calls the file modified both times. Soft Landing can show
that a **second edit** happened because it recorded the file's contents
as a fingerprint when you stopped.

We saved one checkpoint with eleven named paths. Three were clean,
one was absent and seven had uncommitted work. We then edited, deleted,
created, reverted or unstaged files. Seven paths changed in content
or existence. The other four kept exactly the same bytes.

| What we compared before and after the break | Changes flagged | Unchanged paths flagged |
| --- | ---: | ---: |
| Changes in the two-letter Git status | 5 of 7 | 1 of 4 |
| Soft Landing checkpoint and current files | **7 of 7** | **0 of 4** |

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
creates a temporary repository. It saves the output of
`git status --porcelain=v1 -z --untracked-files=all` and uses the real
`save` and `status --files` commands. It compares each path's two-letter
Git status before and after, then checks both methods against the raw
bytes and existence of each file. It prints every case and removes the
fixture. No model or account is involved.

This is one constructed example. Git status describes the index and
working tree relative to HEAD. A saved diff, commit or separate snapshot
can also preserve a baseline. The test only covers listed paths. A
fingerprint can't restore an overwritten file or detect an edit that was
undone before review. Soft Landing leaves inconclusive results unchecked.

## Five interrupted Codex sessions

**5 of 5 resumed in the same thread. All five edits survived. No duplicate
receipts.** We ran the same local task five times in a row on December 26,
2026. Each run used a fresh project, a new signed-in Codex thread and a
new random receipt. We counted all five attempts.

1. Codex had to issue **one** receipt and verify it against a draft. The
   command appends a different receipt every time it runs. The checkpoint
   immediately before the command said *Run node issue.cjs.*
2. The test stopped its own Codex app-server after the append, while the
   command was still running. No completion event reached Soft Landing.
3. The test edited the draft outside Codex. Offline review had to flag
   both the unconfirmed command and the changed file.
4. A new process resumed the original thread with **no extra user
   instructions**. Soft Landing supplied the saved plan, the unconfirmed
   action and a fresh file comparison. The model had to read the files
   to learn the new draft text and receipt ID.

All five runs read both values back, wrote the correct verification file
and saved a new checkpoint. The test compared file contents, modification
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
review request. The last checkpoint still said “Run `node request-review.cjs`.”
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

We ran the same seven cases against three releases. Both 0.3 versions
also flagged one command that the 0.2 release missed. It wrote a receipt
and then exited with code 130. The warning appeared offline and on resume.
An exit code alone cannot establish what changed.

| Version | Named the command offline | Named it on resume |
| --- | ---: | ---: |
| [0.2.0-beta.2](https://github.com/c0ntrix/soft-landing/tree/v0.2.0-beta.2) | 2 of 5 | 3 of 5 |
| [0.3.0-beta.1](https://github.com/c0ntrix/soft-landing/tree/v0.3.0-beta.1) | 3 of 5 | 4 of 5 |
| [0.3.0-beta.2](https://github.com/c0ntrix/soft-landing/tree/v0.3.0-beta.2) | 3 of 5 | 4 of 5 |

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

The harness checks the saved checkpoint, reads `status --summary` offline
and captures the actual prompt sent by `resume` to the same simulated thread.
“Verify” requires the command itself in an uncertain or partial-effects
warning. A planned next step or a general warning earns no credit. The
checkpoint predates the command by design.

The counts describe only these five chosen failures. The resumed server
records the prompt without acting on it. This measures what evidence
reaches the user and agent. It cannot establish how a model would respond
or guarantee that an action happens only once. See the
[signed-in tests](TEST-REPORT.md) for evidence from real Codex sessions.
