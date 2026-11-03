'use strict';
const fs = require('fs');
const path = require('path');
const { redact } = require('./log');

// append-only record of every tool request and its outcome; args are summarized and redacted, never stored whole
function createAudit(file, agent) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return {
    record(entry) {
      const line = JSON.stringify(Object.assign({ ts: new Date().toISOString(), agent }, redact(entry))) + '\n';
      try { fs.appendFileSync(file, line); } catch (_) { /* audit failure is logged by the caller's logger */ }
    },
    tail(n) {
      try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-(n || 100)).map((l) => { try { return JSON.parse(l); } catch (_) { return { raw: l }; } }); } catch (_) { return []; }
    }
  };
}

module.exports = { createAudit };
