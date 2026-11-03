'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { uid, now, err, atomicWrite, readJson, validSessionId, pidAlive } = require('./util');
const { MARKER } = require('./permissions');

/* Per-agent storage under one data directory. Nothing here knows about another agent.
 *   identity.json        agent id (created once)
 *   .sovereign-agent-home  marker: file tools refuse to read anything below it
 *   lock                 single running instance per data directory
 *   sessions/<id>.jsonl  append-only message log (one JSON object per line; a torn last line after a crash is ignored)
 *   sessions/<id>.meta.json
 *   runs/<id>.json       run state, replaced atomically
 */
function createStore(dataDir, agentName) {
  const dirs = { sessions: path.join(dataDir, 'sessions'), runs: path.join(dataDir, 'runs') };
  fs.mkdirSync(dirs.sessions, { recursive: true });
  fs.mkdirSync(dirs.runs, { recursive: true });
  try { fs.writeFileSync(path.join(dataDir, MARKER), agentName + '\n'); } catch (_) { /* best effort */ }

  const sfile = (id, ext) => { if (!validSessionId(id)) throw err('BAD_SESSION_ID', 'invalid session id'); return path.join(dirs.sessions, id + ext); };
  const rfile = (id) => { if (!/^run-[a-f0-9]{16}$/.test(id)) throw err('BAD_RUN_ID', 'invalid run id'); return path.join(dirs.runs, id + '.json'); };

  const store = {
    dataDir,
    identity() {
      const f = path.join(dataDir, 'identity.json');
      let id = readJson(f, null);
      if (!id || !id.agentId) { id = { agentId: crypto.randomUUID(), name: agentName, createdAt: now() }; atomicWrite(f, JSON.stringify(id, null, 2)); }
      return id;
    },
    acquireLock() {
      const f = path.join(dataDir, 'lock');
      for (let i = 0; i < 2; i++) {
        try { const fd = fs.openSync(f, 'wx'); fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: now() })); fs.closeSync(fd); return true; } catch (e) {
          if (e.code !== 'EEXIST') throw e;
          const cur = readJson(f, {});
          if (cur.pid && cur.pid !== process.pid && pidAlive(cur.pid)) throw err('ALREADY_RUNNING', agentName + ' is already running in ' + dataDir + ' (pid ' + cur.pid + ')');
          try { fs.unlinkSync(f); } catch (_) { /* raced with another starter */ }
        }
      }
      throw err('LOCK_FAILED', 'could not take the instance lock');
    },
    releaseLock() { try { const f = path.join(dataDir, 'lock'); if ((readJson(f, {}) || {}).pid === process.pid) fs.unlinkSync(f); } catch (_) { /* gone */ } },

    createSession(title, meta) {
      const id = 's-' + crypto.randomBytes(6).toString('hex');
      const m = Object.assign({ id, title: String(title || 'New session').slice(0, 120), created: now(), updated: now() }, meta || {});
      atomicWrite(sfile(id, '.meta.json'), JSON.stringify(m));
      fs.writeFileSync(sfile(id, '.jsonl'), '');
      return m;
    },
    sessionMeta(id) { return readJson(sfile(id, '.meta.json'), null); },
    touch(id) { const m = store.sessionMeta(id); if (m) { m.updated = now(); atomicWrite(sfile(id, '.meta.json'), JSON.stringify(m)); } },
    listSessions() {
      return fs.readdirSync(dirs.sessions).filter((f) => f.endsWith('.meta.json')).map((f) => readJson(path.join(dirs.sessions, f), null)).filter(Boolean).sort((a, b) => (a.updated < b.updated ? 1 : -1));
    },
    appendMessage(id, msg) {
      const line = JSON.stringify(Object.assign({ ts: now() }, msg)) + '\n';
      const file = sfile(id, '.jsonl');
      // a crash can leave a half-written last line with no newline; start on a fresh line so the new record is not glued to it
      let prefix = '';
      try { const st = fs.statSync(file); if (st.size > 0) { const b = Buffer.alloc(1); const f = fs.openSync(file, 'r'); try { fs.readSync(f, b, 0, 1, st.size - 1); } finally { fs.closeSync(f); } if (b[0] !== 10) prefix = '\n'; } } catch (_) { /* new file */ }
      const fd = fs.openSync(file, 'a');
      try { fs.writeSync(fd, prefix + line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    },
    loadMessages(id) {
      const file = sfile(id, '.jsonl');
      let raw = '';
      try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return []; }
      const out = [];
      for (const l of raw.split('\n')) { if (!l) continue; try { out.push(JSON.parse(l)); } catch (_) { /* torn line from a crash */ } }
      return out;
    },

    saveRun(run) { run.updatedAt = now(); atomicWrite(rfile(run.id), JSON.stringify(run)); },
    loadRun(id) { return readJson(rfile(id), null); },
    listRuns() {
      return fs.readdirSync(dirs.runs).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(dirs.runs, f), null)).filter(Boolean).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
    },
    newRunId() { return 'run-' + crypto.randomBytes(8).toString('hex'); },
    uid
  };
  return store;
}

module.exports = { createStore };
