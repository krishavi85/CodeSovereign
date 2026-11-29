#!/usr/bin/env node
'use strict';
/* Model capability registry tool.
 *   node agents/capabilities-cli.js probe --model <name> [--url http://127.0.0.1:11434] [--num-ctx 8192] [--trials 12] [--only native,text,...]
 *   node agents/capabilities-cli.js import-m21 <evidence.json> [...]
 *   node agents/capabilities-cli.js show [--model <name>]
 *   node agents/capabilities-cli.js decide --model <name> [--mode native|text-fallback] [--num-ctx 8192] [--url ...]
 *   node agents/capabilities-cli.js recommend <tool_execution|coding|research|conversation>
 * All commands accept --dir <registry folder> (default: the shared per-user folder, or CODESOVEREIGN_CAPABILITY_DIR).
 * Probes only talk to the model server; they never execute a tool and never choose or change a model for any agent. */
const { CapabilityRegistry, decide, recommend, defaultDir } = require('./shared/capabilities');
const { runProbes, ALL } = require('./shared/probes');
const { importM21 } = require('./shared/import-m21');
const { createOllamaProvider } = require('./shared/ollama');

function parse(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith('--')) { opt[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; } else pos.push(argv[i]); }
  return { pos, opt };
}

async function main(argv) {
  const { pos, opt } = parse(argv);
  const cmd = pos[0];
  const url = opt.url || 'http://127.0.0.1:11434';
  const numCtx = Number(opt['num-ctx'] || 8192);
  const out = (x) => process.stdout.write((typeof x === 'string' ? x : JSON.stringify(x, null, 2)) + '\n');
  if (cmd === 'probe') {
    if (!opt.model) throw new Error('--model is required');
    const reg = new CapabilityRegistry({ dir: opt.dir });
    const only = opt.only ? String(opt.only).split(',') : ALL;
    const r = await runProbes({ baseUrl: url, model: opt.model, numCtx, trials: Number(opt.trials || 12), only, registry: reg, log: out });
    out('recorded in ' + reg.file);
    return 0;
  }
  if (cmd === 'import-m21') {
    const reg = new CapabilityRegistry({ dir: opt.dir });
    for (const f of pos.slice(1)) { const r = importM21(reg, f); out(f + ': ' + JSON.stringify(r.imported)); }
    return 0;
  }
  if (cmd === 'show') {
    const reg = new CapabilityRegistry({ dir: opt.dir, readOnly: true });
    const l = reg.load(); if (l.problems.length) out({ problems: l.problems });
    out(Object.values(l.entries).filter((e) => !opt.model || e.identity.model === opt.model));
    return 0;
  }
  if (cmd === 'decide') {
    if (!opt.model) throw new Error('--model is required');
    const reg = new CapabilityRegistry({ dir: opt.dir, readOnly: true });
    const p = createOllamaProvider({ baseUrl: url, model: opt.model, numCtx });
    const id = await p.identity();
    out(decide(reg.lookup(Object.assign({}, id, { config: { numCtx } })), { toolCallMode: opt.mode || 'native', numCtx }));
    return 0;
  }
  if (cmd === 'recommend') {
    const reg = new CapabilityRegistry({ dir: opt.dir, readOnly: true });
    out(recommend(reg.list(), pos[1] || 'tool_execution'));
    return 0;
  }
  out('usage: see the header of agents/capabilities-cli.js (registry folder: ' + defaultDir() + ')');
  return 2;
}

if (require.main === module) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { process.stderr.write('error: ' + e.message + '\n'); process.exit(1); });
module.exports = { main };
