# Did the review request go through?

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

## Reproduce the result

Run the benchmark from a source checkout with Node.js 22 or later.

```sh
node scripts/benchmark.js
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
