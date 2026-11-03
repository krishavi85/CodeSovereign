'use strict';
const fs = require('fs');
const { err } = require('./util');

// tools both agents offer. Neither runs commands, reaches the network or acts outside the agent's own state
function clockNow() {
  return {
    name: 'clock_now', perm: 'own', description: 'Current date and time (UTC and local).',
    parameters: { type: 'object', properties: {} },
    run() { const d = new Date(); return 'UTC ' + d.toISOString() + ' | local ' + d.toString(); }
  };
}

function readFileTool() {
  return {
    name: 'read_file', perm: 'read', description: 'Read a text file from a folder the user has authorized. The path must be absolute.',
    parameters: { type: 'object', properties: { path: { type: 'string', minLength: 1, maxLength: 1000, description: 'absolute file path' } }, required: ['path'] },
    run(a, ctx) {
      const c = ctx.permissions.checkReadPath(a.path);
      if (!c.ok) throw err('PATH_DENIED', 'cannot read that file: ' + c.reason);
      return fs.readFileSync(c.real, 'utf8');
    }
  };
}

module.exports = { clockNow, readFileTool };
