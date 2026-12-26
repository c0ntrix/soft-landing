import { AppServer } from './rpc.js';
import { LimitMonitor } from './limits.js';
import { defaults } from './config.js';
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
    const limits = await readQuotaOnce(rpc, new LimitMonitor(defaults), { checks: result.checks, menu });
    result.canStart = limits.canStart;
    result.limitHealth = limits.health;
    if (limits.health === 'unknown') throw new Error('Limit data is missing or incomplete. Check your connection and run Check setup again.');
    result.checks.push(limits.canStart ? 'Limits available; enough quota to start.' : 'Limits available; insufficient quota to start right now. Check again later.');
    result.checks.push('No model call was made. The Codex sandbox is only exercised by an actual task.');
    result.ok = true;
  } catch (error) { result.error = error.message; }
  finally { await rpc?.close(); }
  return result;
}
