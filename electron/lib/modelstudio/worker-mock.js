'use strict';
/* The deterministic MOCK worker: a separate process that pretends to train, so the job control plane can be tested end to end.
 * It performs NO training, loads NO model and has NO network code. It reads one 'start' message from its parent, then emits log /
 * progress / checkpoint messages and writes tiny valid-but-meaningless .safetensors files (header metadata says mock=true) into the
 * output folder the PARENT chose. Its own writes go through confine(): relative names only, inside that folder. That is an
 * application-level check inside the worker, not an operating-system boundary: the supervisor therefore re-verifies every output itself.
 *
 * Test modes (set only by the controller, never by the page): crash-at-step, crash-always, hang, corrupt-output, escape-write, extra-file, overflow-output. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const port = process.parentPort || process;                         // an Electron utility process has parentPort; a forked Node process has process.send
const send = (m) => { try { if (process.parentPort) process.parentPort.postMessage(m); else if (process.send) process.send(m); } catch (_) { /* parent gone */ } };
const onMessage = (fn) => { if (process.parentPort) process.parentPort.on('message', (e) => fn(e.data)); else process.on('message', fn); };

let cancelled = false, spec = null;
function confine(outDir, name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(name) || name === '.' || name === '..') throw new Error('write refused: not a plain file name');
  const p = path.resolve(outDir, name);
  if (path.dirname(p) !== path.resolve(outDir)) throw new Error('write refused: outside the output folder');
  return p;
}
function safetensors(step, seed, junk) {                            // a valid minimal safetensors file: 4 x float32, deterministic
  const data = Buffer.alloc(16); for (let i = 0; i < 4; i++) data.writeFloatLE(((seed * 31 + step * 7 + i) % 1000) / 1000, i * 4);
  const header = Buffer.from(JSON.stringify({ __metadata__: { mock: 'true', step: String(step) }, w: { dtype: 'F32', shape: [4], data_offsets: [0, 16] } }));
  const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(header.length));
  return Buffer.concat([len, header, data, junk || Buffer.alloc(0)]);
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  const { outDir, steps, startStep, seed, mode, modeAt, stepDelayMs, maxBytes, attemptNo } = spec;
  send({ type: 'log', level: 'info', message: 'mock worker started (step ' + (startStep + 1) + ' to ' + steps + '); no training is performed' });
  const every = Math.max(1, Math.floor(steps / 4));
  let written = 0;
  for (let step = startStep + 1; step <= steps; step++) {
    if (cancelled) { send({ type: 'cancelled', step }); setTimeout(() => process.exit(0), 80); return; }
    if (mode === 'crash-at-step' && step === modeAt && attemptNo === 1) process.exit(3);      // crashes once: the resumed attempt gets through
    if (mode === 'crash-always' && step === modeAt) process.exit(3);
    if (mode === 'hang' && step === modeAt) { await new Promise(() => {}); }
    await sleep(stepDelayMs);
    const loss = Math.round(1000 / (1 + step * 0.1)) / 1000;           // deterministic "loss"
    send({ type: 'progress', step, total: steps, loss });
    if (step % every === 0 || step === steps) {
      const name = 'ckpt-' + step + '.safetensors';
      let buf = safetensors(step, seed);
      if (mode === 'overflow-output' && step === modeAt) buf = safetensors(step, seed, Buffer.alloc((maxBytes || 1024) + 1));
      fs.writeFileSync(confine(outDir, name), buf); written += buf.length;
      let claimed = sha(buf);
      if (mode === 'corrupt-output' && step === modeAt) { fs.writeFileSync(confine(outDir, name), Buffer.from('not a safetensors file')); }
      send({ type: 'checkpoint', step, name, sha256: claimed, bytes: buf.length });
    }
    if (mode === 'escape-write' && step === modeAt) {
      try { fs.writeFileSync(confine(outDir, '../escape.txt'), 'x'); send({ type: 'log', level: 'error', message: 'ESCAPE SUCCEEDED' }); }
      catch (e) { send({ type: 'log', level: 'warn', message: 'confinement held: ' + e.message }); }
    }
    if (mode === 'extra-file' && step === modeAt) fs.writeFileSync(confine(outDir, 'unlisted.bin'), 'planted');
  }
  if (cancelled) { send({ type: 'cancelled', step: steps }); setTimeout(() => process.exit(0), 80); return; }
  send({ type: 'done', steps });
  setTimeout(() => process.exit(0), 80);
}

onMessage((m) => {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'start' && !spec) { spec = m.spec; run().catch((e) => { send({ type: 'error', message: String(e && e.message || e) }); process.exit(1); }); }
  else if (m.type === 'cancel') cancelled = true;
});
process.on('disconnect', () => process.exit(0));                    // the parent is gone: do not linger
if (process.parentPort) process.parentPort.on('close', () => process.exit(0));
send({ type: 'ready', pid: process.pid });
setInterval(() => {}, 1 << 30);                                      // stay alive until told to start
