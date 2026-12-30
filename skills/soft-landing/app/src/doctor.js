import { AppServer } from './rpc.js';
import { windowLabel } from './runs.js';
import { LimitMonitor, percentage } from './limits.js';
import { validateConfig } from './config.js';
import { findCodex } from './environment.js';
import { assertSameHome, checkedOwner } from './profile.js';

// Listen before initialization. Only updates that overlap the actual
// quota request can supersede an explicit recovery in its reply.
export async function readQuotaOnce(rpc, monitor, { state, checks, menu, excludeResetCreditDetails = false } = {}) {
  let updates;
  const cancel = () => rpc.fail(new Error('Check cancelled.'));
  const onUpdate = ({ method, params }) => {
    if (method === 'account/rateLimits/updated') monitor.ingest(params, Date.now(), false, updates);
  };
  rpc.on('notification', onUpdate);
  if (menu) process.on('SIGINT', cancel);
  try {
    const server = await rpc.initialize();
    assertSameHome(state?.server?.codexHome, server?.codexHome);
    checks?.push('Connected to Codex.');
    if (checks || state?.loginOwner !== undefined) {
      const auth = await rpc.request('account/read', { refreshToken: false });
      const signedIn = auth.account?.type === 'chatgpt';
      if (state) checkedOwner(state, 'loginOwner', signedIn ? auth.userId : null);
      if (checks && !signedIn) throw new Error('ChatGPT sign-in is missing. Choose option 5 in the Soft Landing menu to sign in.');
      checks?.push('Signed in with ChatGPT.');
    }
    updates = new Map();
    const data = await rpc.request('account/rateLimits/read', excludeResetCreditDetails ? { excludeResetCreditDetails } : {});
    if (state) checkedOwner(state, 'quotaOwner', data?.accountId);
    return monitor.ingest(data, Date.now(), true, updates);
  } finally {
    if (menu) process.off('SIGINT', cancel);
    rpc.off('notification', onUpdate);
  }
}

export async function doctor({ rpcFactory = () => new AppServer(), executable = () => findCodex(), menu } = {}) {
  const result = { ok: false, node: process.version, codex: null, checks: [], canStart: false };
  let rpc;
  try {
    if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node.js 22 or later is required. Use the complete download for your operating system.');
    result.codex = executable();
    rpc = rpcFactory();
    const monitor = new LimitMonitor(validateConfig());
    const limits = await readQuotaOnce(rpc, monitor, { checks: result.checks, menu });
    result.canStart = limits.canStart;
    result.limitHealth = limits.health;
    // A usage block can coexist with high percentages or incomplete readings.
    if (monitor.ordinaryUsageBlocked) result.checks.push('Ordinary usage is blocked until Codex confirms recovery.');
    else if (limits.blocked) result.checks.push('Codex reports an account limit.');
    if (limits.health === 'unknown') throw new Error('Quota data is missing or incomplete. Check your connection and try again.');
    if (limits.canStart) result.checks.push('Enough quota to start.');
    else if (limits.blocked) result.checks.push('Check account limits in Codex, then run this check again.');
    else {
      for (const w of limits.windows) {
        if (w.severity !== 'handoff') continue;
        const reset = Number.isFinite(w.resetsAt) ? new Date(w.resetsAt * 1000).toLocaleString() : 'unknown';
        result.checks.push(`${windowLabel(w)}: ${percentage(w.remaining, w.usedPercent)} remaining | reset ${reset}`);
      }
      result.checks.push('Default pause threshold reached. Recheck quota before starting.');
    }
    result.checks.push('No model call was made. Chat hooks and the Codex sandbox were not tested.');
    result.ok = true;
  } catch (error) { result.error = error.message; }
  finally { await rpc?.close(); }
  return result;
}
