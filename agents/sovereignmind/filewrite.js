'use strict';
const fs = require('fs');
const crypto = require('crypto');
const ops = require('./broker/fileops');

/* The file-write tools (M3.7 tool, M3.8 execution boundary).
 *
 * Two ways to execute an approved write, chosen when the tools are created:
 *   - BROKER (default, M3.8): the tool builds a signed work order and hands it to the file broker (broker/client.js), a separate, permission-confined
 *     process. This process never opens, creates, links or renames the target. If the broker cannot be started, is not confined, crashes or times out,
 *     the write is reported as NOT DONE. There is no fallback to a direct write.
 *   - DIRECT (M3.7, development only): safeWrite() in this process. Only created when cfg.developmentDirect === true; never the default.
 *
 * Both modes run only after a USER approval for this exact operation (ctx.__approval, set by the guard), re-check the filesystem themselves after the
 * policy decision, and read the file back afterwards. See broker/fileops.js for the write procedure and what it does not prevent. */

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const fail = (code, msg, stage) => { const e = new Error(msg); e.code = code; e.stage = stage || null; return e; };
const PARAMS_IDS = (maxBytes) => ({ type: 'object', properties: { target: { type: 'string', minLength: 2, maxLength: 8, description: 'target identifier such as T1, from list_write_targets' }, content: { type: 'string', maxLength: maxBytes, description: 'the complete text of the file' } }, required: ['target', 'content'] });
const PARAMS = (maxBytes) => ({ type: 'object', properties: { path: { type: 'string', minLength: 1, maxLength: 240, description: 'file path inside the authorised workspace (relative to it, or absolute)' }, content: { type: 'string', maxLength: maxBytes, description: 'the complete text of the file' } }, required: ['path', 'content'] });

/* -> tool definitions for the registry. cfg: { workspace (canonical), maxBytes, extensions, allowOverwrite, deadlineMs, hooks, broker (client) | developmentDirect: true } */
function createFileWriteTools(cfg) {
  if (!cfg.broker && cfg.developmentDirect !== true) throw new Error('createFileWriteTools: a broker client is required (direct writes are development-only and must be requested explicitly)');
  const maxBytes = cfg.maxBytes || 65536, extensions = cfg.extensions || ['.txt', '.md', '.json', '.csv'];
  // targetMode 'ids' (M3.10): the model names an application-issued target identifier (T1, T2, ...) taken from the files the USER named; it cannot supply a path
  const ids = cfg.targetMode === 'ids' && cfg.targets ? cfg.targets : null;
  const userFacing = (msg) => Object.assign(new Error(msg), { userFacing: true });
  const noTarget = (ctx, why) => { const b = ids.book(ctx && ctx.sessionId, ctx); const rej = b.rejected.slice(0, 3).map((x) => '"' + x.token + '" (' + x.reason + ')').join('; '); const usable = Array.from(b.ids.keys()).filter((k) => !b.usable(k)); return userFacing((why && why !== 'no such target' ? why : 'there is no such write target') + (usable.length ? ' (available: ' + usable.join(', ') + ')' : '. The user has not named a file in this conversation that can be written') + (rej ? '. Files the user mentioned that cannot be used: ' + rej : '') + '. Ask the user which file to write, using a name inside the workspace; you cannot choose a path yourself.'); };
  // -> the path the write is about (workspace-relative or absolute), for either mode. In 'ids' mode the identifier must still be bound to this user, agent, session, policy and destination.
  const pathOf = (a, ctx) => { if (!ids) return a && a.path; const r = ids.resolve(ctx, a && a.target); if (!r.ok) throw noTarget(ctx, r.reason); return r.entry.abs; };
  const make = (name, mode, description) => ({
    name, perm: 'own', effect: 'file', timeoutMs: 30000, description,
    parameters: ids ? PARAMS_IDS(maxBytes) : PARAMS(maxBytes),
    // the policy decides on this resource: the lexical target inside the workspace (the policy then resolves links itself)
    resource(a, ctx) { const r = ops.resolveTarget(cfg.workspace, pathOf(a, ctx)); if (!r.ok) throw new Error(r.reason); return [r.abs]; },
    // M3.12: read-only feasibility, asked before the user is bothered and again after the approval. Never a substitute for the checks run() makes.
    async precheck(a, ctx, info) {
      let want; try { want = pathOf(a, ctx); } catch (e) { return { ok: false, reason: e.message }; }
      const p = ops.precheck({ workspace: cfg.workspace, path: want, content: a.content, mode, maxBytes, extensions });
      if (!p.ok) return { ok: false, reason: p.reason };
      if (cfg.broker) {
        // the broker is a prerequisite: if it cannot be brought up (not confined, not installed, not started), the user is not asked to approve a write that cannot happen
        try { await cfg.broker.start(); } catch (e) { return { ok: false, reason: 'the file broker is not available (' + String(e && e.message || e).slice(0, 160) + '), so nothing can be written' }; }
      }
      return { ok: true };
    },
    async run(a, ctx) {
      const ap = ctx && ctx.__approval;
      let want; try { want = pathOf(a, ctx); } catch (e) { throw Object.assign(new Error('nothing was written: ' + e.message), { code: 'PATH_DENIED' }); }
      const detailOf = (d) => { if (ctx) ctx.__detail = Object.assign({ target: String(want).slice(0, 200), approvalRef: ap && ap.ref || null }, ids ? { targetId: String(a.target).slice(0, 8) } : {}, d); };
      if (!ap || ap.by !== 'user') { detailOf({ stage: 'approval' }); throw fail('UNATTENDED', 'a file write runs only after the user approves this exact operation; unattended or pre-approved execution is refused', 'approval'); }
      try {
        let out;
        if (cfg.broker) {
          const r = ops.resolveTarget(cfg.workspace, want);
          if (!r.ok) throw fail('PATH_DENIED', r.reason, 'validate');
          const rel = r.parts.join('/');
          const res = await cfg.broker.write({ op: mode, path: rel, content: a.content, opHash: ap.bind, bindingHash: ap.binding, approvalRef: ap.ref }, { signal: ctx && ctx.signal });
          if (!res.ok) { detailOf({ stage: res.stage || 'broker', error: res.error, broker: 'pid ' + res.pid }); throw fail(res.error === 'PATH_DENIED' ? 'PATH_DENIED' : (res.error || 'ERROR'), res.message, res.stage); }
          // the broker's answer is not taken on trust: this process reads the file back and compares the hash before anything is called a success
          let back; try { back = fs.readFileSync(res.path); } catch (_) { throw fail('VERIFY_FAILED', 'the broker reported success but the file cannot be read back', 'verify'); }
          if (sha(back) !== sha(Buffer.from(a.content, 'utf8')) || res.sha256 !== sha(back)) throw fail('VERIFY_FAILED', 'the file on disk does not match the approved content', 'verify');
          out = { path: res.path, sha256: res.sha256, bytes: res.bytes, mode: res.mode, broker: 'pid ' + res.pid };
        } else {
          out = ops.safeWrite({ workspace: cfg.workspace, path: want, content: a.content, mode, maxBytes, extensions, signal: ctx && ctx.signal, deadlineMs: cfg.deadlineMs, hooks: cfg.hooks, tempKey: cfg.tempKey });
        }
        detailOf({ path: out.path, sha256: out.sha256, bytes: out.bytes, mode: out.mode, broker: out.broker });
        return (mode === 'create' ? 'Created ' : 'Replaced ') + out.path + ' (' + out.bytes + ' bytes, sha256 ' + out.sha256.slice(0, 16) + '). The file was read back and matches.';
      } catch (e) {
        if (ctx && !ctx.__detail) detailOf({ stage: e.stage || 'write', error: String(e.code || 'ERROR') });
        else if (ctx && ctx.__detail && !ctx.__detail.error) ctx.__detail.error = String(e.code || 'ERROR');
        if (e.code === 'PATH_DENIED') throw Object.assign(new Error('nothing was written: ' + e.message), { code: 'PATH_DENIED' });
        if (/^BROKER_/.test(String(e.code)) || e.outcomeUnknown) throw Object.assign(new Error((e.outcomeUnknown ? 'the file write could not be confirmed (' : 'nothing was written (') + e.message + ')'), { code: e.code });
        throw new Error('nothing was reported as written: ' + e.message);
      }
    },
    // independent check after the call: read the file back and compare it with what the user approved
    verify(a, _text, ctx) {
      try { const r = ops.resolveTarget(cfg.workspace, pathOf(a, ctx)); if (!r.ok) return { verified: false }; return { verified: sha(fs.readFileSync(r.abs)) === sha(Buffer.from(a.content, 'utf8')), source: 'filesystem read-back' }; } catch (_) { return { verified: false, source: 'filesystem read-back' }; }
    },
    facts(a, _text, ctx) { let w; try { w = pathOf(a, ctx); } catch (_) { return []; } const r = ops.resolveTarget(cfg.workspace, w); return r.ok ? [{ effect: 'file', holds: true, subject: r.abs }] : []; },
    // M3.15: what a complete run would leave on disk, recorded in the receipt when the call begins; after a crash or restart the runtime compares it with the disk
    expected(a, ctx) { try { const r = ops.resolveTarget(cfg.workspace, pathOf(a, ctx)); return r.ok ? [{ target: ids ? String(a.target).slice(0, 8) : null, path: r.abs, sha256: sha(Buffer.from(String(a.content), 'utf8')) }] : []; } catch (_) { return []; } }
  });
  const where = ids ? ' You cannot choose the path: pass the target identifier (T1, T2, ...) from list_write_targets, which lists only files the user named.' : '';
  const tools = [make('write_workspace_file', 'create', 'Create a NEW text file inside the authorised workspace. The user is asked to approve every write. Fails if the file already exists. Nothing is written unless the result says it was.' + where)];
  if (cfg.allowOverwrite === true) tools.push(make('overwrite_workspace_file', 'overwrite', 'Replace the text of an EXISTING file inside the authorised workspace. Needs its own authorisation and the user\'s approval. Fails if the file does not exist.' + where));
  /* M3.13 phase 5: structured multi-file write (targetMode 'ids' only, off unless cfg.allowBatch === true, and it needs its own grant in the authorization policy).
   *   args: { files: [{ target, content }, ...] }   target = an application-issued identifier (T1, T2, ...); the model cannot supply a path.
   * One approval covers the COMPLETE batch: the binding hash covers every target identifier, every resolved destination (the tool's resources, in order) and every file's complete
   * content, and the approval display shows each destination and its own sha256. The list cannot change after approval: the approved arguments are what run() receives, and
   * any change makes the binding hash differ. Every file is checked (feasibility) before the user is asked and again before the first write; if any file cannot be written, nothing is written.
   * Execution is sequential through the broker and stops at the first failure. The broker writes one file per work order, so a batch is NOT atomic: a failure after some files were
   * written is reported as PARTIAL with the exact lists of written and not-written files, and the result is never described as a success. Nothing rolls back. */
  const maxFiles = Math.min(32, cfg.maxBatchFiles || 8), /* 32 = what the receipt records per operation */ maxTotal = cfg.maxBatchBytes || 12000;
  const makeBatch = () => {
    const parse = (a, ctx) => {
      const list = a && a.files;
      if (!Array.isArray(list) || list.length < 1 || list.length > maxFiles) throw userFacing('files must list between 1 and ' + maxFiles + ' files');
      const seenId = new Set(), seenPath = new Set(); let total = 0; const out = [];
      for (const f of list) {
        if (!f || typeof f !== 'object' || typeof f.target !== 'string' || typeof f.content !== 'string' || Object.keys(f).some((k) => k !== 'target' && k !== 'content')) throw userFacing('each file needs exactly a target identifier and its complete content');
        if (seenId.has(f.target)) throw userFacing('target ' + f.target + ' is listed twice');
        seenId.add(f.target);
        const r = ids.resolve(ctx, f.target); if (!r.ok) throw noTarget(ctx, r.reason);
        const key = String(r.entry.abs).toLowerCase(); if (seenPath.has(key)) throw userFacing('two targets resolve to the same file');
        seenPath.add(key);
        if (Buffer.byteLength(f.content, 'utf8') > maxBytes) throw userFacing('the content for ' + f.target + ' is larger than ' + maxBytes + ' bytes');
        total += f.content.length; out.push({ target: f.target, abs: r.entry.abs, content: f.content });
      }
      if (total > maxTotal) throw userFacing('the batch is larger than ' + maxTotal + ' characters in total, which is more than can be shown to you in full; split it');
      return out;
    };
    const feasible = async (a, ctx) => {
      let files; try { files = parse(a, ctx); } catch (e) { return { ok: false, reason: e.message }; }
      for (const f of files) { const p = ops.precheck({ workspace: cfg.workspace, path: f.abs, content: f.content, mode: 'create', maxBytes, extensions }); if (!p.ok) return { ok: false, reason: f.target + ': ' + p.reason }; }
      if (cfg.broker) { try { await cfg.broker.start(); } catch (e) { return { ok: false, reason: 'the file broker is not available (' + String(e && e.message || e).slice(0, 160) + '), so nothing can be written' }; } }
      return { ok: true, files };
    };
    return {
      name: 'write_workspace_files', perm: 'own', effect: 'file', timeoutMs: 60000,
      description: 'Create SEVERAL new text files in one request, each named by its target identifier (T1, T2, ...) from list_write_targets, with its complete content. The user approves the whole list once. Fails, writing nothing, if any file cannot be created. If it stops part-way the result says exactly which files were and were not written; never call it a success then.',
      parameters: { type: 'object', properties: { files: { type: 'array', maxItems: maxFiles, description: 'the files to create', items: { type: 'object', properties: { target: { type: 'string', minLength: 2, maxLength: 8 }, content: { type: 'string', maxLength: maxBytes } }, required: ['target', 'content'] } } }, required: ['files'] },
      resource(a, ctx) { return parse(a, ctx).map((f) => { const r = ops.resolveTarget(cfg.workspace, f.abs); if (!r.ok) throw new Error(r.reason); return r.abs; }); },
      async precheck(a, ctx) { const f = await feasible(a, ctx); return f.ok ? { ok: true } : f; },
      async run(a, ctx) {
        const ap = ctx && ctx.__approval;
        const setDetail = (d) => { if (ctx) ctx.__detail = Object.assign({ approvalRef: ap && ap.ref || null }, d); };
        if (!ap || ap.by !== 'user') { setDetail({ stage: 'approval' }); throw fail('UNATTENDED', 'a file write runs only after the user approves this exact operation; unattended or pre-approved execution is refused', 'approval'); }
        const f = await feasible(a, ctx);
        if (!f.ok) { setDetail({ stage: 'validate', error: 'PATH_DENIED' }); throw Object.assign(new Error('nothing was written: ' + f.reason), { code: 'PATH_DENIED' }); }
        const done = [], unknown = [], todo = f.files.map((x) => x.target); let stopped = null;
        // M3.14: what is on disk now for a file whose write did not return normally. A broker that dies or is aborted after publishing but before it answers must not be reported as "not written".
        const observe = (file) => { try { const b = fs.readFileSync(file.abs); return sha(b) === sha(Buffer.from(file.content, 'utf8')) ? 'matches' : 'other'; } catch (e) { return e && e.code === 'ENOENT' ? 'absent' : 'unreadable'; } };
        for (const file of f.files) {
          try {
            if (ctx && ctx.signal && ctx.signal.aborted) throw fail('CANCELLED', 'the run was cancelled', 'cancel');
            let out;
            if (cfg.broker) {
              const r = ops.resolveTarget(cfg.workspace, file.abs); if (!r.ok) throw fail('PATH_DENIED', r.reason, 'validate');
              const res = await cfg.broker.write({ op: 'create', path: r.parts.join('/'), content: file.content, opHash: ap.bind, bindingHash: ap.binding, approvalRef: ap.ref }, { signal: ctx && ctx.signal });
              if (!res.ok) throw fail(res.error === 'PATH_DENIED' ? 'PATH_DENIED' : (res.error || 'ERROR'), res.message, res.stage);
              let back; try { back = fs.readFileSync(res.path); } catch (_) { throw fail('VERIFY_FAILED', 'the broker reported success but the file cannot be read back', 'verify'); }
              if (sha(back) !== sha(Buffer.from(file.content, 'utf8')) || res.sha256 !== sha(back)) throw fail('VERIFY_FAILED', 'the file on disk does not match the approved content', 'verify');
              out = { path: res.path, sha256: res.sha256, bytes: res.bytes };
            } else out = ops.safeWrite({ workspace: cfg.workspace, path: file.abs, content: file.content, mode: 'create', maxBytes, extensions, signal: ctx && ctx.signal, deadlineMs: cfg.deadlineMs, hooks: cfg.hooks, tempKey: cfg.tempKey });
            done.push({ target: file.target, path: out.path, sha256: out.sha256, bytes: out.bytes }); todo.shift();
          } catch (e) {
            const seen = e && e.code === 'PATH_DENIED' && !e.outcomeUnknown ? 'absent' : observe(file);
            stopped = { target: file.target, code: String(e.code || 'ERROR'), message: String(e.message || e).slice(0, 200), unknown: !!e.outcomeUnknown, seen };
            if (seen === 'matches') { done.push({ target: file.target, path: file.abs, sha256: sha(Buffer.from(file.content, 'utf8')), bytes: Buffer.byteLength(file.content, 'utf8'), afterFailure: true }); todo.shift(); }
            else if (seen !== 'absent') { unknown.push(file.target); todo.shift(); }
            break;
          }
        }
        // M3.15: authoritative per-file outcomes for the claims check: verified (read back and matching), not_written (checked: absent), unknown (anything else, including files never reached after an unknown outcome)
        const outcomes = f.files.map((x) => { const d = done.find((y) => y.target === x.target); return { target: x.target, path: x.abs, state: d ? 'verified' : unknown.indexOf(x.target) >= 0 ? 'unknown' : 'not_written' }; });
        setDetail({ outcomes, stage: stopped ? 'batch' : 'done', files: done.map((d) => ({ targetId: d.target, path: d.path, sha256: d.sha256, confirmedAfterFailure: d.afterFailure === true })), unknown: unknown.slice(), notWritten: todo.slice(), error: stopped ? stopped.code : undefined });
        if (!stopped) return 'Created ' + done.length + ' of ' + done.length + ' files, each read back and matching: ' + done.map((d) => d.target + ' ' + d.path + ' (' + d.bytes + ' bytes, sha256 ' + d.sha256.slice(0, 16) + ')').join('; ') + '.';
        const why = stopped.target + ' (' + stopped.code + (stopped.unknown ? ', the outcome was not reported back' : '') + ': ' + stopped.message + ')';
        const lists = (done.length ? ' Written and verified on disk: ' + done.map((d) => d.target + ' ' + d.path + (d.afterFailure ? ' (found complete after the failure)' : '')).join('; ') + '.' : '') + (unknown.length ? ' OUTCOME UNKNOWN, a different file is present, check it yourself: ' + unknown.join(', ') + '.' : '') + (todo.length ? ' Not written (checked on disk, absent where it was attempted): ' + todo.join(', ') + '.' : '');
        const head = done.length || unknown.length ? (unknown.length && !done.length ? 'UNCERTAIN: the batch stopped at ' : 'PARTIAL: ' + done.length + ' of ' + f.files.length + ' files were written and the batch stopped at ') + why + '.' + lists + ' Nothing was rolled back; this request is NOT complete.'
          : 'nothing was written: ' + why + '. Checked on disk: ' + stopped.target + ' is absent.';
        throw Object.assign(new Error(head), { code: done.length || unknown.length ? 'PARTIAL' : stopped.code, partial: done.length > 0 || unknown.length > 0 });
      },
      verify(a, _t, ctx) { try { const files = parse(a, ctx); return { verified: files.every((f) => { try { return sha(fs.readFileSync(f.abs)) === sha(Buffer.from(f.content, 'utf8')); } catch (_) { return false; } }), source: 'filesystem read-back of every file' }; } catch (_) { return { verified: false, source: 'filesystem read-back' }; } },
      facts(a, _t, ctx) { try { return parse(a, ctx).map((f) => ({ effect: 'file', holds: true, subject: f.abs })); } catch (_) { return []; } },
      expected(a, ctx) { try { return parse(a, ctx).map((f) => ({ target: f.target, path: f.abs, sha256: sha(Buffer.from(f.content, 'utf8')) })); } catch (_) { return []; } }
    };
  };
  if (ids && cfg.allowBatch === true) tools.push(makeBatch());
  if (ids) {
    // read-only helper: what the application will let this conversation write to
    tools.push({
      name: 'list_write_targets', perm: 'own', timeoutMs: 5000, description: 'List the files the user has named in this conversation, each with its target identifier. Only these can be written. If the list is empty, ask the user which file they want.',
      parameters: { type: 'object', properties: {} },
      run(_a, ctx) {
        const b = ids.book(ctx && ctx.sessionId, ctx);
        const bad = b.rejected.slice(0, 3).map((x) => x.token + ' (' + x.reason + ')').join('; ') + (b.ignored && b.ignored.length ? (b.rejected.length ? '; ' : '') + 'file names in messages from ' + b.ignored.join(', ') + ' (not typed by the user directly) cannot be targets' : '');
        const live = Array.from(b.ids.entries()).filter(([id]) => !b.usable(id));
        if (!live.length) return 'No write target yet: the user has not named a file inside the workspace' + (b.ids.size ? ' (earlier targets are no longer valid)' : '') + '.' + (bad ? ' Files they mentioned that cannot be used: ' + bad + '.' : '') + ' Ask them which file to write (for example notes/todo.txt).';
        const lines = live.map(([id, t]) => id + ': ' + t.rel + (fs.existsSync(t.abs) ? ' (exists: overwrite needs separate authorisation)' : ' (new)'));
        return 'Write targets (the only ones you may use):\n' + lines.join('\n') + (bad ? '\nMentioned but not usable: ' + bad : '');
      }
    });
  }
  return tools;
}

module.exports = { createFileWriteTools, safeWrite: ops.safeWrite, checkWorkspace: ops.checkWorkspace, resolveTarget: ops.resolveTarget, checkComponent: ops.checkComponent };
