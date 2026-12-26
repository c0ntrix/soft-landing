import { AppServer } from './rpc.js';
import { LimitMonitor } from './limits.js';
import { defaults } from './config.js';
import { findCodex } from './environment.js';
import { checkedOwner } from './profile.js';

// A newer event can arrive before an older account read finishes.
export async function readQuotaOnce(rpc, monitor, state) {
  const updates = new Map();
  const onUpdate = ({ method, params }) => {
    if (method === 'account/rateLimits/updated') monitor.ingest(params, Date.now(), false, updates);
  };
  rpc.on('notification', onUpdate);
  try {
    if (state?.loginOwner !== undefined) {
      const auth = await rpc.request('account/read', { refreshToken: false });
      checkedOwner(state, 'loginOwner', auth.account?.type === 'chatgpt' ? auth.userId : null);
    }
    const data = await rpc.request('account/rateLimits/read');
    if (state) checkedOwner(state, 'quotaOwner', data?.accountId);
    return monitor.ingest(data, Date.now(), true, updates);
  } finally {
    rpc.off('notification', onUpdate);
  }
}

export async function doctor({ rpcFactory = () => new AppServer(), executable = () => findCodex() } = {}) {
  const result = { ok: false, node: process.version, codex: null, checks: [], canStart: false };
  let rpc;
  try {
    if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node.js 22 or later is required. Use the complete download for your operating system.');
    result.codex = executable();
    rpc = rpcFactory();
    await rpc.initialize();
    result.checks.push('Connected to Codex.');
    const auth = await rpc.request('account/read', { refreshToken: false });
    if (auth.account?.type !== 'chatgpt') throw new Error('ChatGPT sign-in is missing. Choose option 5 in the Soft Landing menu to sign in.');
    result.checks.push('Signed in with ChatGPT.');
    const limits = await readQuotaOnce(rpc, new LimitMonitor(defaults));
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
