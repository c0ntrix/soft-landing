// Codex provides the plugin root in the environment. Reading it there keeps
// profile paths out of shell syntax, including under PowerShell and cmd.exe.
import('./quota.mjs')
  .then(({ quotaHook }) => quotaHook(process.argv.at(-1)))
  .catch(() => ({ systemMessage: 'Soft Landing could not check quota. No automatic pause for this event.' }))
  .then(result => process.stdout.write(JSON.stringify(result)));
