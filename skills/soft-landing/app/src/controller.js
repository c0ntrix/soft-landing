import { EventEmitter } from 'node:events';
import { AppServer } from './rpc.js';
import { journalItem } from './journal.js';
import { LimitMonitor } from './limits.js';
import {
  beginTurn, branchWarning, checkResumeThread, completionCheckpoint, confirmTurn, continuationPrompt, handoffWarning,
  laterTurnWarning, observeTool, prepareHistory, queueGuidance, recoverActions, StreamedMessages, toolOutcome,
} from './recovery.js';
import { assertSameHome, checkedOwner, mismatchedSetting, sameWorkspace } from './profile.js';
import { RunStore, snapshot } from './store.js';
import { parseAgentMessage } from './checkpoints.js';

export const checkpointInstructions = `You are working in a Codex Soft Landing managed session.
At the beginning, after each meaningful milestone, before risky/long operations, and before ending a turn, emit this exact block in an assistant message (valid JSON, no markdown inside the tags):
<soft-landing-checkpoint>{"goal":"...","completed":["..."],"files":["relative/path"],"tests":["actual command and observed result"],"open":["..."],"uncertain":["tool outcomes that need checking"],"nextStep":"one concrete next step, or verify completion"}</soft-landing-checkpoint>
The external controller saves this block durably. Use concise factual strings; never claim checks passed without evidence. A checkpoint is a handoff, not a backup of file contents.
On quota warnings, reduce optional work and preserve necessary checks. A pause instruction means save a checkpoint and end the turn at a safe boundary. Do not wait for reset, auto-resume, buy credits, consume usage resets, publish, contact anyone or spawn subagents. Follow the user's authorization for ordinary task operations.
On resume, inspect actual files, Git state and uncertain tool outputs BEFORE acting. Never blindly repeat an action from a checkpoint. If an external action's outcome cannot be verified, stop and ask the user. Do not alter .soft-landing controller files yourself.`;

function storedConfig(config) {
  // Keep resolved window pairs on disk so resume never guesses the original policy.
  const { weekdayThresholds, ...base } = config;
  return weekdayThresholds ? config : base;
}

function rejected(error) {
  return !error.uncertain && Number.isInteger(error.code);
}

function containsDenial(updates) {
  return updates?.some(({ message }) => message.params?.ordinaryUsageAllowed === false);
}

export class SignInRequired extends Error {}

export class Controller extends EventEmitter {
  constructor({ cwd, config, rpc = new AppServer(), store, now = () => Date.now() }) {
    super();
    this.cwd = cwd; this.config = config; this.rpc = rpc; this.store = store || new RunStore(cwd); this.now = now;
    this.state = { version: 1, id: this.store.id, cwd, createdAt: new Date().toISOString(), status: 'created', threadId: null, turnId: null, goal: '', checkpoint: null, toolActivitySinceCheckpoint: false, tools: {}, warnings: [], pendingWarnings: [], config: storedConfig(config) };
    this.monitor = new LimitMonitor(config);
    this.streamedMessages = new StreamedMessages();
    this.streamedTools = new Set();
    this.queue = Promise.resolve();
    rpc.on('notification', msg => { try { this.onNotification(msg); } catch (e) { this.fail(e, { saveAfterFinish: true }); } });
    rpc.on('disconnect', error => { if (!this.closing) this.fail(error); });
    rpc.on('request', msg => {
      if (!this.recording || this.finished) return;
      try {
        if (this.initialUpdates) {
          // A token refresh can arrive before account/read has returned.
          // Reject it now, but don't write a draft into an unverified task.
          this.unsupportedRequest = `Unsupported server request: ${msg.method}`;
          rpc.reject(msg.id, 'Soft Landing cannot approve requests during account setup.');
          return;
        }
        this.store.event('unsupported-server-request', { method: msg.method, id: msg.id });
        rpc.reject(msg.id, 'Soft Landing cannot approve this request. Save a checkpoint and ask the user through the final response.');
        this.unsupportedRequest = this.state.needsAttention = `Unsupported server request: ${msg.method}`;
        this.persist();
      } catch (e) { this.fail(e); }
    });
  }
  persist() {
    // A disconnect can finish the controller before the pending quota
    // request rejects. Preserve an early denial once login is verified.
    if (this.readUpdates && containsDenial(this.initialUpdates)) this.monitor.recordDenial();
    this.state.updatedAt = new Date().toISOString();
    this.state.monitor = this.monitor.saved();
    this.store.save(this.state);
  }
  persistAfterFailure() {
    // A disconnect or rejected quota read can coincide with a transient
    // write failure. Retry only the local state replacement, never the RPC.
    try { this.persist(); return; } catch { /* Retry once. */ }
    try { this.persist(); }
    catch (error) {
      this.emit('notice', 'The latest state was not saved. Verify instructions, quota and action outcomes before resuming. ' + error.message);
    }
  }
  fail(error, { saveAfterFinish = false, notify = true } = {}) {
    // Completion stops the turn, but pending replies still need to
    // reach disk. A later acknowledgment must never clear a recording error.
    if (this.finished && !saveAfterFinish) return;
    this.unconfirmedHandoff = false;
    this.captureResumeActivity();
    // A disconnect during read-only setup has no uncertain thread creation.
    // Never replace a saved task before it has been loaded successfully.
    if (this.state.threadId || this.state.status === 'creating-thread') this.state.status = 'needs-attention';
    // Keep the first cause but still retry saving any newly received facts.
    if (!this.finished || !this.state.error) this.state.error = error.message;
    if (this.recording) {
      try { this.store.event('failure', { message: error.message }); } catch { /* Still attempt to save state. */ }
      this.persistAfterFailure();
    }
    if (notify) this.emit('notice', error.message);
    this.finish();
    // Loss of durable recording or transport must not leave a run continuing unmanaged.
    this.rpc.close();
  }
  async readLimits(profile) {
    const params = this.quotaThreadId ? { threadId: this.quotaThreadId, excludeResetCreditDetails: true } : undefined;
    // Keep only fields updated while this request is outstanding.
    this.readUpdates = new Map();
    try {
      // Await the RPC directly. If completion and this reply share a stdio
      // batch, record a verified denial before run() finishes draining its queue.
      let data;
      try { data = await this.rpc.request('account/rateLimits/read', params); }
      catch (error) {
        if (!this.finished && this.initialUpdates) this.persistAfterFailure();
        throw error;
      }
      if (!this.finished || data?.ordinaryUsageAllowed === false) this.recordQuotaRead(data, profile);
    } finally { this.readUpdates = null; }
  }
  recordQuotaRead(data, profile) {
    try {
      this.state.quotaOwner = checkedOwner(this.state, 'quotaOwner', data?.accountId);
      if (profile) Object.assign(this.state, profile);
      const early = this.initialUpdates;
      this.initialUpdates = null;
      // Check the whole verified batch before replay. A billing change can
      // stop processing before we reach a denial later in the same batch.
      if (data?.ordinaryUsageAllowed === false || containsDenial(early)) this.monitor.recordDenial();
      if (this.finished) { this.persist(); return; }
      const received = this.now();
      for (const { message, at, updates } of early || []) this.onNotification(message, at, updates);
      this.acceptLimits(data, true, received);
    } catch (error) {
      // A mismatch on first connection leaves the reviewed task alone.
      // Later mismatches and recording errors must stop a running turn.
      if (!this.initialUpdates) this.fail(error, { saveAfterFinish: true });
      throw error;
    }
  }
  acceptLimits(payload, full = false, at = this.now(), updates = this.readUpdates) {
    const result = this.monitor.ingest(payload, at, full, updates);
    this.applyEvaluation(result);
    return result;
  }
  applyEvaluation(result) {
    this.state.limits = { at: new Date(this.now()).toISOString(), ...result, actions: undefined };
    const updated = new Set(result.actions.map(action => action.key));
    this.state.pendingWarnings = this.state.pendingWarnings.flatMap(w => {
      if (w.key === 'user') return [w];
      if (updated.has(w.key)) return [];
      updated.add(w.key);
      if (w.key === 'data') return result.health !== 'fresh' ? [w] : [];
      const window = result.windows.find(x => x.key === w.key);
      if (!window?.severity) {
        this.monitor.discardQueuedWarning(w);
        return [];
      }
      // A blocked preflight queued a handoff without ever steering a turn.
      // If the task is now allowed, deliver the warning unless it was tried.
      if (w.severity === 'handoff' && window.severity === 'warning' &&
          this.state.warnings.some(record => Array.isArray(record.warnings) && record.warnings.some(previous =>
            previous?.key === w.key && previous.resetsAt === (window.resetsAt ?? null)))) return [];
      return [{ ...w, severity: window.severity, remaining: window.remaining, resetsAt: window.resetsAt ?? null }];
    });
    if (result.actions.length) {
      this.state.pendingWarnings.push(...result.actions);
      this.store.event('thresholds', result.actions);
    }
    this.persist();
    this.emit('limits', result);
    this.watchFreshness();
    this.scheduleWarnings();
  }
  watchFreshness() {
    clearTimeout(this.freshnessTimer);
    if (!this.state.turnId || this.finished || this.pauseRequested || this.state.limits.health !== 'fresh') return;
    // A stalled read must not extend the lifetime of the last good reading.
    let deadline = Infinity;
    for (const w of this.state.limits.windows) {
      deadline = Math.min(deadline, w.at + this.config.staleSeconds * 1000 + 1);
      if (Number.isFinite(w.resetsAt)) deadline = Math.min(deadline, w.resetsAt * 1000);
    }
    this.freshnessTimer = setTimeout(() => {
      try { this.applyEvaluation(this.monitor.evaluate(this.now())); }
      catch (error) { this.fail(error); }
    }, Math.min(2147483647, Math.max(1, Math.ceil(deadline - this.now()))));
  }
  async preflight(request) {
    let response;
    try { response = await request; }
    catch (error) { throw this.cancelled || error; }
    if (this.cancelled) throw this.cancelled;
    if (this.finished) throw new Error(this.state.error || 'Controller stopped');
    return response;
  }
  abortPreflight(error) {
    // Keep the failure available offline. The caller reports it once.
    this.fail(error, { notify: false });
    throw error;
  }
  async connect(queuedRun) {
    let server, auth;
    try {
      server = await this.preflight(this.rpc.initialize());
      assertSameHome(this.state.server?.codexHome, server?.codexHome);
      auth = await this.preflight(this.rpc.request('account/read', { refreshToken: false }));
    } catch (error) {
      // A rejected or timed-out setup request never sent the continuation.
      // Keep just the local edit, leaving profile mismatches untouched.
      if (queuedRun && !this.finished && (rejected(error) || error.uncertain)) {
        this.store.save({ ...queuedRun, updatedAt: new Date().toISOString() });
      }
      throw error;
    }
    if (auth.account?.type !== 'chatgpt') throw new SignInRequired('ChatGPT login required. Run codex login. API-key and other billing modes are not supported.');
    const loginOwner = checkedOwner(this.state, 'loginOwner', auth.userId);
    const profile = { server, loginOwner };
    // A failed quota request can still save pending guidance. Do not bind a
    // new login or profile to a known billing account until it matches.
    if (!this.state.quotaOwner) {
      const firstLogin = loginOwner && !this.state.loginOwner;
      Object.assign(this.state, profile);
      if (firstLogin) this.persist();
    }
    await this.preflight(this.readLimits(profile));
  }
  rememberLaterTurns(ids) {
    // IDs prevent replay even if Codex later omits these turns. Never import
    // someone else's messages or actions. An empty list means activity was
    // reported without a usable ID.
    const known = new Set(this.state.laterTurnIds);
    for (const id of ids) if (typeof id === 'string' && id.trim()) known.add(id);
    this.state.laterTurnIds = [...known];
  }
  async loadThread(options) {
    const threadId = this.state.threadId;
    try {
      const session = await this.preflight(this.rpc.request('thread/resume', { ...options, threadId }));
      const thread = session?.thread;
      if (thread?.id !== threadId) throw new Error('Codex did not resume the saved thread.');
      const ids = thread.turns?.map(turn => turn.id) ?? [];
      this.previousTurns = new Set(ids);
      this.lastSeenTurnId = ids.at(-1);
      const later = ids.slice(ids.lastIndexOf(this.state.lastTurnId) + 1);
      if (thread.status?.type !== 'idle' || thread.turns?.some(t => t.status === 'inProgress')) {
        this.rememberLaterTurns(later);
        throw new Error('Saved thread is still active or has an unresolved turn. Inspect it in Codex before resuming.');
      }
      if (later.length) {
        this.rememberLaterTurns(later);
        // Persist before journal writes or configuration checks can fail.
        this.persist();
      }
      return session;
    } catch (error) { this.abortPreflight(error); }
  }
  async prepare({ goal, resume = false, resumePrompt } = {}) {
    if (this.recording || this.finished) throw new Error('Controller already started or stopped');
    this.resuming = resume;
    let queuedRun;
    if (resume) {
      this.state = this.store.load();
      if (!sameWorkspace(this.state.cwd, this.cwd)) throw new Error('Run belongs to a different workspace');
      checkResumeThread(this.state);
      const previous = this.state.pendingResumePrompt;
      queueGuidance(this.state, resumePrompt);
      if (this.state.pendingResumePrompt !== previous) queuedRun = { ...this.state };
      // Future checkpoints must use the selected folder even if an old link moves.
      this.state.cwd = this.cwd;
      prepareHistory(this.state);
      this.state.config = storedConfig(this.config);
      // A manual pause belongs to the old turn, never to its continuation.
      this.state.pendingWarnings = (this.state.pendingWarnings || []).filter(w => w.key !== 'user');
      this.state.warnings ||= [];
      this.state.tools ||= {};
      this.monitor = new LimitMonitor(this.config, this.state.monitor);
    } else {
      this.state.goal = goal;
      this.store.checkpoint({ source: 'controller-initial', goal, completed: [], files: [], tests: [], open: [goal], uncertain: [], nextStep: 'Inspect workspace and begin the task.' }, this.state);
    }
    this.initialUpdates = [];
    this.recording = true;
    try { await this.connect(queuedRun); }
    catch (error) {
      // A late disconnect must not save a rejected sign-in's draft.
      this.finish();
      throw error;
    }
    if (this.unsupportedRequest) {
      this.state.needsAttention = this.unsupportedRequest;
      this.abortPreflight(new Error(this.unsupportedRequest));
    }
    if (!this.state.limits.canStart) {
      this.state.status = 'waiting-for-budget'; this.persist();
      throw new Error('No safe start: quota is critical, missing, expired or stale. Recheck with limits and resume manually later.');
    }
    const options = { cwd: this.cwd, sandbox: this.config.sandbox, approvalPolicy: 'never', modelProvider: 'openai', developerInstructions: checkpointInstructions, config: { 'forced_login_method': 'chatgpt', 'features.multi_agent': false } };
    if (this.config.model) options.model = this.config.model;
    const resumeId = resume ? this.state.threadId : null;
    let session;
    if (resumeId) {
      this.resumeActivity = new Set();
      session = await this.loadThread(options);
    } else {
      this.state.status = 'creating-thread';
      this.store.event('thread-start-requested', { cwd: this.cwd }); this.persist();
      this.creatingThread = true;
      try {
        session = await this.rpc.request('thread/start', { ...options, ephemeral: false });
        if (typeof session?.thread?.id !== 'string' || !session.thread.id.trim()) {
          throw new Error('Codex did not return a thread ID. Inspect Codex history before starting a new run.');
        }
        this.state.threadId = session.thread.id; this.state.model = session.model;
        // A disconnect can run between receipt and this continuation.
        // Save the confirmed identity without starting any work.
        if (this.finished) {
          this.state.status = 'needs-attention';
          this.persist();
          throw this.cancelled || new Error(this.state.error || 'Controller stopped');
        }
      } catch (error) {
        // Explicit JSON-RPC rejections can be corrected on manual resume.
        // Timeouts or transport loss still require inspection first.
        if (!this.state.threadId && rejected(error)) {
          this.state.status = 'created'; this.state.error = error.message; this.persist();
        }
        throw error;
      } finally { this.creatingThread = false; }
    }
    const mismatch = mismatchedSetting(session, options);
    if (mismatch) {
      this.abortPreflight(new Error(`Codex did not confirm the requested ${mismatch}. Check the saved task and Codex settings.`));
    }
    if (resumeId) {
      const { thread } = session;
      this.checkResumeActivity();
      this.recordHistory(thread.turns);
      if (this.state.laterTurnIds) {
        this.resumeAttention = [this.state.needsAttention, laterTurnWarning].filter(Boolean).join(' ');
        this.emit('notice', laterTurnWarning);
      }
      if (this.state.historyIncomplete) {
        this.store.event('incomplete-history', { lastTurnId: this.state.lastTurnId, turnIds: this.state.incompleteTurnIds });
        this.emit('notice', 'Codex did not return the full interrupted turn. Verify any effects before repeating an action.');
      }
      this.store.event('thread-resumed', { threadId: thread.id, status: thread.status, lastTurn: thread.turns?.at(-1)?.status });
    }
    // A saved ID alone is not a loaded thread. Older servers have no
    // provider selector, and initialize has no separate capability bit.
    // The product name can include spaces, e.g. "Codex Desktop/0.178.0".
    const version = this.state.server?.userAgent?.match(/^[^/]+\/(\d+)\.(\d+)\.\d+(?=[\s+-]|$)/);
    if (version && (Number(version[1]) > 0 || Number(version[2]) >= 175)) this.quotaThreadId = this.state.threadId;
    // Keep an existing paused run's status until its continuation is sent.
    if (this.state.status === 'creating-thread') this.state.status = 'ready';
    this.persist();
    if (this.cancelled) throw this.cancelled;
    this.ready = true;
  }
  captureResumeActivity() {
    if (!this.resumeActivity || this.turnRequested) return false;
    const later = [...this.resumeActivity].filter(id => !id || !this.previousTurns?.has(id));
    if (!this.resumeStatus && !later.length) return false;
    this.rememberLaterTurns(later);
    return true;
  }
  checkResumeActivity() {
    if (this.captureResumeActivity()) {
      this.abortPreflight(new Error('The saved thread changed during resume. Review the Codex thread and verify any actions before resuming again.'));
    }
  }
  checkBeforeDispatch(previous) {
    // Saving the start record can span a reset, midnight or system sleep.
    // Re-evaluate the measured windows after each write, without another RPC.
    while (true) {
      const current = this.monitor.evaluate(this.now());
      if (!current.canStart) {
        Object.assign(this.state, previous, { status: 'waiting-for-budget' });
        this.store.event('turn-start-withheld', { reason: 'Quota changed while saving the task' });
        this.applyEvaluation(current);
        throw new Error('Quota changed before turn start. Recheck limits and resume manually later.');
      }
      if (!current.actions.length && current.fiveHourPolicy?.weekday === this.state.limits.fiveHourPolicy?.weekday) return;
      this.applyEvaluation(current);
    }
  }
  async run({ resumePrompt } = {}) {
    if (this.cancelled) throw this.cancelled;
    if (this.finished || !this.ready) throw new Error('Controller is not ready');
    this.ready = false;
    if (resumePrompt) {
      queueGuidance(this.state, resumePrompt);
      this.persist();
    }
    // Thread setup or user delay can outlive the preflight data while other sessions consume quota.
    try { await this.preflight(this.readLimits()); }
    catch (error) { this.abortPreflight(error); }
    if (this.finished) throw this.cancelled || new Error(this.state.error || 'Controller stopped');
    if (this.unsupportedRequest) throw new Error(this.unsupportedRequest);
    this.checkResumeActivity();
    if (!this.state.limits.canStart) {
      this.state.status = 'waiting-for-budget'; this.persist();
      throw new Error('Quota became critical or unavailable before turn start. Resume manually later.');
    }
    // A held task may have no prior thread. Inspect once, after thread setup
    // and the final quota read, so edits made during either reach the prompt.
    if (this.resuming) {
      this.state.resumeInspection = snapshot(this.cwd, this.state.checkpoint?.files || []);
      const branch = branchWarning(this.state);
      if (branch) this.emit('notice', branch + ' Check the intended branch before editing.');
      this.store.event('resume-inspection', this.state.resumeInspection);
      this.persist();
    }
    // Setup can cross the stop threshold and recover before this final read.
    // The next drop must still reach the new turn, including on first start.
    this.monitor.rearmHandoffs(this.state.limits.windows);
    const prompt = this.resuming || resumePrompt !== undefined ? continuationPrompt(this.state, this.resumeAttention) : this.state.goal;
    // Compaction can omit an earlier interrupted turn from this snapshot.
    // Its ID still cannot acknowledge a new instruction.
    if (this.previousTurns) {
      const { lastTurnId, startAfterTurnId, pendingHistoryTurnId, incompleteTurnIds, laterTurnIds, preStartTurnIds } = this.state;
      for (const id of [lastTurnId, startAfterTurnId, pendingHistoryTurnId]) {
        if (id) this.previousTurns.add(id);
      }
      for (const ids of [incompleteTurnIds, laterTurnIds, preStartTurnIds]) {
        for (const id of ids ?? []) if (id) this.previousTurns.add(id);
      }
      for (const tool of Object.values(this.state.tools)) {
        if (tool.turnId) this.previousTurns.add(tool.turnId);
        if (tool.unconfirmedTurnId) this.previousTurns.add(tool.unconfirmedTurnId);
        if (tool.recoveredFromTurn) this.previousTurns.add(tool.recoveredFromTurn);
      }
    }
    const previous = beginTurn(this.state, this.lastSeenTurnId, this.previousTurns);
    this.state.error = null;
    this.state.status = 'starting';
    this.store.event('turn-start-requested', { threadId: this.state.threadId }); this.persist();
    const params = { threadId: this.state.threadId, input: [{ type: 'text', text: `${prompt}\nCurrent observed quota: ${JSON.stringify(this.state.limits.windows.map(w => ({ key: w.key, remaining: w.remaining, resetsAt: w.resetsAt })))}. Mode: ${this.config.mode}.` }] };
    if (this.config.effort) params.effort = this.config.effort;
    this.beforeStart = { tools: { ...this.state.tools }, toolActivitySinceCheckpoint: this.state.toolActivitySinceCheckpoint };
    this.checkBeforeDispatch(previous);
    const completion = new Promise(resolve => { this.resolveCompletion = resolve; });
    try {
      this.earlyEvents = [];
      this.turnRequested = true;
      const { turn } = await this.rpc.request('turn/start', params);
      this.activateTurn(turn?.id, previous);
    } catch (error) {
      // A definite rejection did not create a turn. Keep the last actual
      // turn's evidence available for manual retry.
      const refused = rejected(error) && !this.state.turnId;
      if (refused) Object.assign(this.state, previous);
      this.fail(error, { saveAfterFinish: refused || Boolean(this.state.turnId) });
    }
    await completion;
    await this.queue;
    // Completion can precede the steer receipt, including in one stdout read.
    if (this.unconfirmedHandoff && this.handoffAccepted) {
      this.state.status = 'paused';
      this.state.needsAttention = null;
      this.persist();
    }
    return this.state;
  }
  async poll() {
    if (this.readUpdates || this.finished) return;
    try {
      await this.readLimits();
    } catch (error) {
      if (this.finished) return;
      this.store.event('limit-read-failed', { message: error.message });
      this.emit('notice', `Limits unavailable: ${error.message}`);
      this.applyEvaluation(this.monitor.evaluate(this.now()));
    }
  }
  recordHistory(turns) {
    const previousAttention = this.state.needsAttention;
    const recovered = recoverActions(this.state, turns);
    if (!previousAttention && this.state.needsAttention) this.emit('notice', this.state.needsAttention);
    if (!recovered.length) return;
    this.persist();
    for (const record of recovered) this.store.event('recovered-actions', record);
    this.emit('notice', 'Codex history contains actions missing from the local log. Their outcomes need verification.');
  }
  saveBlocks(blocks, invalidCheckpoint = false) {
    for (const { checkpoint, error } of blocks) {
      if (error) {
        this.state.invalidCheckpoint = true;
        this.store.event('invalid-checkpoint', { message: error });
        this.emit('notice', `Could not save progress. ${error}.`);
        continue;
      }
      // Publish checkpoint and freshness together, keeping prior evidence
      // if the write fails.
      const next = { ...this.state, lastTurnCheckpointSaved: true, toolActivitySinceCheckpoint: false,
        invalidCheckpoint, checkpointSaveFailed: false };
      try { this.store.checkpoint({ ...checkpoint, source: 'agent' }, next); }
      catch (error) {
        this.state.checkpointSaveFailed = true;
        throw error;
      }
      Object.assign(this.state, next);
      this.emit('checkpoint', this.state.checkpointFile);
    }
  }
  activateTurn(id, previous) {
    if (typeof id !== 'string' || !id.trim() || id === this.state.lastTurnId || this.previousTurns?.has(id)) {
      throw new Error('Codex returned an unexpected turn ID. Inspect the saved thread before resuming.');
    }
    this.previousTurns = null;
    this.state.turnId = id;
    confirmTurn(this.state, previous);
    if (!this.finished) {
      this.state.status = 'running';
      delete this.state.laterTurnIds;
      delete this.state.priorOutcome;
      this.state.needsAttention = this.unsupportedRequest ?? null;
    }
    const early = this.earlyEvents;
    // Drop provisional observations from other turns. Keep matching actions
    // uncertain on disk until their completions reach the journal.
    Object.assign(this.state, this.beforeStart);
    for (const { params: { item, turnId } } of early) {
      if (turnId == null || turnId === id) observeTool(this.state, item);
    }
    this.beforeStart = null;
    this.earlyEvents = null;
    this.persist();
    if (this.finished) return;
    if (!this.pauseRequested && !this.interruptReason) this.emit('running');
    for (const event of early) this.onNotification(event);
    if (this.finished) return;
    this.timer = setInterval(() => this.poll().catch(e => this.fail(e)), this.config.pollSeconds * 1000);
    this.watchFreshness();
    if (this.interruptReason) this.interrupt(this.interruptReason).catch(e => this.fail(e));
    else this.scheduleWarnings();
  }
  onNotification({ method, params: p }, at, updates) {
    if (!this.recording || this.closing) return;
    if (this.finished) {
      // The final batch may contain a denial after turn/completed. Retain
      // it for the next start without steering a turn that already ended.
      if (!this.initialUpdates && method === 'account/rateLimits/updated' &&
          p?.ordinaryUsageAllowed === false && !this.monitor.ordinaryUsageBlocked) {
        this.monitor.recordDenial(this.readUpdates);
        this.persist();
      }
      return;
    }
    // Keep early denials, but never mix another profile's data into this run.
    if (this.initialUpdates) {
      if (method === 'account/rateLimits/updated' || method === 'account/updated') {
        this.initialUpdates.push({ message: { method, params: p }, at: this.now(), updates: this.readUpdates ?? null });
      }
      return;
    }
    if (method === 'account/updated' && p?.authMode != null && !['chatgpt', 'chatgptAuthTokens'].includes(p.authMode)) {
      throw new Error('Codex switched away from ChatGPT billing. Check your login before resuming.');
    }
    if (method === 'account/rateLimits/updated') { this.acceptLimits(p, false, at, updates); return; }
    if (p?.threadId !== this.state.threadId) return;
    if (!this.turnRequested) {
      // Notifications can share a batch with the idle snapshot or the final
      // quota read. Ignore replays of turns already in the snapshot.
      if (!this.resumeActivity) return;
      if (method === 'thread/status/changed') {
        if (p.status?.type === 'active') this.resumeStatus = 'active';
        if (!this.previousTurns && p.status?.type === 'idle' && this.resumeStatus === 'completed') this.resumeStatus = null;
      }
      if (['turn/started', 'turn/completed', 'item/started', 'item/completed'].includes(method)) {
        if (method === 'turn/completed' && this.resumeStatus === 'active') this.resumeStatus = 'completed';
        this.resumeActivity.add(p.turn?.id ?? p.turnId);
      }
      return;
    }
    // Only the turn/start reply identifies our turn. Even turn/started may
    // announce a different one. Keep its ID for older, untagged item events.
    if (method === 'turn/started' && !this.state.turnId) this.announcedTurnId = p.turn?.id;
    if (!['item/started', 'item/completed', 'turn/completed'].includes(method) || p.item?.type === 'reasoning') return;
    const turnId = p.turn?.id ?? p.turnId;
    if (!this.state.turnId) {
      const candidate = turnId ?? this.announcedTurnId;
      if (candidate && (candidate === this.state.lastTurnId || this.previousTurns?.has(candidate))) return;
      this.earlyEvents.push({ method, params: { ...p, turnId: candidate } });
      // The process may die before the reply. A provisional action must
      // survive even when no disconnect handler gets a chance to run.
      const tool = observeTool(this.state, p.item, candidate);
      if (tool) {
        tool.unconfirmedTurnId = candidate ?? null;
        this.persist();
      }
      return;
    }
    if (turnId != null && turnId !== this.state.turnId) return;
    if (method === 'item/started' || method === 'item/completed') {
      const item = p.item;
      const record = journalItem(item);
      // Record a start as unconfirmed before appending to the journal. Keep
      // its completion in the journal before clearing that durable marker.
      const tool = observeTool(this.state, record);
      if (tool) this.streamedTools.add(item.id);
      if (method === 'item/completed') {
        try { this.store.event(method, record); }
        catch (error) {
          // A failed append can stop us before a later handoff is saved.
          if (item.type === 'agentMessage' && parseAgentMessage(item.text).blocks.length) {
            this.state.checkpointSaveFailed = true;
          }
          throw error;
        }
        if (tool) tool.status = toolOutcome(item);
        if (this.interruptSent && tool?.type === 'commandExecution' && tool.status === 'failed') {
          tool.interruptRequested = true;
        }
      }
      if (method === 'item/completed' && item.type === 'agentMessage') {
        const { text, blocks } = parseAgentMessage(item.text);
        const receipt = this.streamedMessages.record(item, blocks.length > 0);
        if (receipt === 'duplicate') return;
        this.emit('message', text);
        if (receipt === 'conflict') {
          this.state.needsAttention ||= 'Conflicting progress notes. Check the Codex thread and files before relying on the saved step.';
        } else this.saveBlocks(blocks);
      }
      this.persist();
      if (method === 'item/started') this.store.event(method, record);
    }
    if (method === 'turn/completed') {
      if (!p.turn?.id) throw new Error('Codex completed a turn without an ID. Inspect the saved thread before resuming.');
      // Completion can include actions missing from the item stream. Recover
      // their identities without duplicating raw results or reasoning.
      this.recordHistory([p.turn]);
      const final = completionCheckpoint(p.turn, this.streamedMessages, this.streamedTools);
      if (final?.warning) this.state.needsAttention ||= final.warning;
      else if (final) {
        this.saveBlocks(final.blocks, final.invalidCheckpoint);
        if (final.blocks.some(block => block.checkpoint)) {
          this.store.event('recovered-checkpoint', { turnId: p.turn.id, itemId: final.id });
        }
      }
      const { id, status, error, startedAt, completedAt } = p.turn;
      this.store.event(method, { id, status, error, startedAt, completedAt });
      this.state.lastTurnId = p.turn.id; this.state.turnId = null;
      this.state.status = p.turn.status === 'completed' ? (this.handoffAccepted ? 'paused' : 'turn-completed') : p.turn.status;
      if (p.turn.status === 'completed' && this.pauseRequested && !this.handoffAccepted && !this.state.needsAttention) {
        this.unconfirmedHandoff = true;
        this.state.needsAttention = handoffWarning;
      }
      if (p.turn.error) this.state.error = p.turn.error.message || JSON.stringify(p.turn.error);
      if (this.state.needsAttention) this.state.status = 'needs-attention';
      this.persist(); this.finish();
    }
  }
  scheduleWarnings() {
    // A slow warning acknowledgment must not delay a critical handoff.
    // Drain the pending notices once per microtask and await all receipts.
    if (this.deliveryScheduled || !this.state.turnId || this.finished || !this.state.pendingWarnings.length) return;
    this.deliveryScheduled = true;
    const delivery = Promise.resolve().then(() => {
      this.deliveryScheduled = false;
      return this.deliverWarnings();
    }).catch(e => this.fail(e, { saveAfterFinish: true }));
    this.queue = Promise.all([this.queue, delivery]).then(() => {});
  }
  async deliverWarnings() {
    if (!this.state.turnId || this.finished || this.interruptSent || !this.state.pendingWarnings.length) return;
    const dayChange = this.monitor.evaluateDayChange(this.now());
    if (dayChange) this.applyEvaluation(dayChange);
    if (!this.state.pendingWarnings.length) return;
    const warnings = this.state.pendingWarnings.splice(0);
    const pause = this.pauseRequested || warnings.some(w => w.severity === 'handoff') || this.config.mode === 'pause';
    if (pause) this.pauseRequested = true;
    const text = `SOFT LANDING ${pause ? 'HANDOFF' : 'WARNING'}: ${JSON.stringify(warnings)}. ${pause ? 'Pause in an orderly way now: finish only the current necessary safety check, emit a factual checkpoint, list uncertain tool outcomes, and end this turn. Do not start another milestone.' : 'Finish the task only if realistically achievable within the remaining budget. Reduce optional scope; retain necessary checks. Save a milestone checkpoint now. If completion is doubtful, checkpoint and end this turn.'}`;
    const record = { warnings, handoff: pause, turnId: this.state.turnId, status: 'delivery-outcome-unknown', at: new Date().toISOString() };
    this.state.warnings.push(record);
    try {
      this.store.event('steer-attempt', record);
      this.persist();
    } catch (error) {
      // No request left this process. Restore only this batch and stop now,
      // before a delivery queued by a day change can run.
      this.state.warnings.pop();
      this.state.pendingWarnings = warnings;
      this.fail(new Error(`The ${pause ? 'handoff' : 'warning'} was not sent. ${error.message}`, { cause: error }));
      return;
    }
    this.emit('notice', text, record);
    if (pause && !this.graceTimer) this.graceTimer = setTimeout(() => this.interrupt('Handoff grace period elapsed').catch(e => this.fail(e)), this.config.graceSeconds * 1000);
    try {
      const accepted = await this.rpc.request('turn/steer', { threadId: this.state.threadId, expectedTurnId: record.turnId, input: [{ type: 'text', text }] });
      if (accepted?.turnId !== record.turnId) throw Object.assign(new Error('Steer acknowledgment did not confirm the requested turn'), { uncertain: true });
      record.status = 'accepted'; record.acceptedTurnId = accepted.turnId;
    } catch (error) { record.status = error.uncertain ? 'delivery-outcome-unknown' : 'rejected'; record.error = error.message; }
    this.store.event('steer-result', record); this.persist();
    if (pause && record.status === 'accepted') this.handoffAccepted = true;
  }
  async interrupt(reason = 'User requested pause') {
    if (this.finished || this.interruptSent) return;
    if (!this.turnRequested && !this.state.turnId) {
      await this.pause();
      if (this.creatingThread) await this.close();
      return;
    }
    if (!this.state.turnId) { this.interruptReason = reason; return; }
    this.interruptSent = true;
    clearTimeout(this.graceTimer);
    this.pauseRequested = true;
    this.store.event('interrupt-attempt', { reason, turnId: this.state.turnId }); this.persist();
    this.emit('notice', reason);
    await this.rpc.request('turn/interrupt', { threadId: this.state.threadId, turnId: this.state.turnId });
    if (!this.finished) this.interruptTimer = setTimeout(() => this.fail(new Error('Interrupt did not complete; inspect uncertain tool outcomes before resuming')), 15000);
  }
  async pause() {
    if (this.finished || this.interruptSent) return;
    if (!this.turnRequested && !this.state.turnId) {
      this.cancelled = new Error('Stopped before turn start. Resume manually later.');
      // Ctrl+C can close the transport during the initial quota read. Save
      // pending guidance and denials once login has been checked.
      if (this.initialUpdates && this.readUpdates) this.persist();
      // Capture a pending thread ID before closing so resume can reuse it.
      if (!this.creatingThread) await this.close();
      return;
    }
    this.state.pendingWarnings.push({ key: 'user', severity: 'handoff', reason: 'User requested orderly pause' });
    this.persist(); this.scheduleWarnings(); await this.queue;
  }
  finish() { this.finished = true; clearInterval(this.timer); clearTimeout(this.freshnessTimer); clearTimeout(this.graceTimer); clearTimeout(this.interruptTimer); this.resolveCompletion?.(); }
  async close() {
    this.closing = true;
    if (!this.finished && this.captureResumeActivity()) this.persistAfterFailure();
    this.finish();
    await this.rpc.close();
  }
}
