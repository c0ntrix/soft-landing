// Codex provides the plugin root in the environment. Reading it there keeps
// profile paths out of shell syntax, including under PowerShell and cmd.exe.
import('./quota.mjs')
  .then(({ quotaHook }) => quotaHook(process.argv.at(-1)), error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    return { systemMessage: 'Soft Landing could not load its plugin files. Reinstall the plugin and review /hooks. No automatic pause for this event.' };
  })
  .catch(() => ({ systemMessage: 'Soft Landing could not check quota. No automatic pause for this event.' }))
  .then(result => process.stdout.write(JSON.stringify(result)));
