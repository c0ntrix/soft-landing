# Soft Landing 0.3 review handoff

For the maintainer working on the next beta. Please check these items against the latest code before making changes. Keep fixes focused and skip anything already covered.

## 1. Keep each MCP connection bound to the selected project

Treat the launch directory's identity as part of the user's consent. If that identity changes or can no longer be verified, stop serving checkpoint operations on that connection and ask the user to reconnect. Keep local diagnostics and private paths out of tool responses.

- Exercise the actual CLI over stdio with two disposable projects. After a project replacement, list, review and save must all refuse the operation. Neither project should gain or lose data, and no notes from the other project should appear.
- Cover both portable notes and explicitly shared managed checkpoints. Keep legitimate project aliases at launch working. Confirm that a new, intentional connection works and an old share reference cannot grant access to changed notes.
- Start with the shared boundary in src/portable.js and the project checks in src/cli.js and src/profile.js. Include a regression that fails before the fix.

## 2. Make Claude quota limits clear

Check src/claude-hooks.js and docs/AGENT-SETUP.md. An event above the current 4 MiB input limit can produce a warning without stopping the batch, even after a recent critical reading. Document the behavior where users enable the preview. Keep input bounded and never echo prompts or tool results. Test the oversized case alongside a normal critical reading and concurrent callbacks. Avoid promising a spending cap.

## 3. Check the first-use path

Keep the README download wording aligned with the packages actually available. Until 0.3 assets are published, distinguish the source preview from the Codex-only 0.2 downloads. Keep the distinction between checkpoint sharing and automatic quota monitoring visible.

For a future usability check, see whether a new user can identify the changed draft, missing outline and unconfirmed request in option 6 within 30 seconds, then explain what to verify before repeating the request. Record this as pending until observed.

## Verification and cleanup

Follow AGENTS.md. Run the focused offline tests, node --test test/*.test.js, node scripts/offline-demo.js, node scripts/benchmark.js and git diff --check. Report what was verified and any remaining limitations. No live accounts or publication are needed for this review.

Once the engineering items are addressed and any pending validation is recorded in the normal project notes, please remove only this temporary AGENT_HANDOFF.md in a regular commit. Preserve the review history.
