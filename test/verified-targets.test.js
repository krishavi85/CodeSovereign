'use strict';
const { world } = require('./verified-common');
const evmEv = { status: 'PASS', contracts: ['A'], assertions: [{ pass: true }], steps: [] };
const desk = (over) => Object.assign({ status: 'PASS', stages: { sourceGeneration: 'PASS', compileCheck: 'PASS', test: 'PASS' } }, over || {});
const ext = { status: 'PASS', stages: { sourceGeneration: 'PASS', staticValidation: 'PASS', loadUnpacked: 'PASS' } };
const ios = { sourceGeneration: 'PASS', staticValidation: 'PASS', build: 'PASS', signing: 'PASS', deviceExecution: 'PASS' };

module.exports = async (t) => {
  // the evidence file name of the staged targets is whatever the engine records for them
  const staged = (target, ev) => {
    const probe = world({ target }).evaluate();
    const file = target === 'ios' ? 'mobile-ios-evidence.json' : probe.detail.evidenceFile;
    return (extra) => world({ target, reports: Object.assign({ [file]: ev }, extra || {}) }).evaluate();
  };
  const evm = (extra) => world({ target: 'evm', reports: Object.assign({ 'blockchain-evidence.json': evmEv }, extra || {}) }).evaluate();
  t.equal('targets: evm with everything is verified', evm().level, 'verified');
  t.equal('targets: evm without a privacy report', evm({ 'privacy-findings.json': undefined }).level, 'unproven');
  t.equal('targets: desktop with everything is verified', staged('desktop', desk())().level, 'verified');
  t.equal('targets: a partial desktop run', staged('desktop', desk({ status: 'PARTIAL' }))().level, 'unproven');
  t.equal('targets: desktop tests skipped', staged('desktop', desk({ stages: { sourceGeneration: 'PASS', compileCheck: 'PASS', test: 'SKIPPED' } }))().level, 'unproven');
  for (const [name, d] of [['extension', staged('extension', ext)()], ['ios', staged('ios', ios)()]]) {
    t.deepEqual('targets: ' + name + ' has no test stage so it is not fully proven', [d.PASS, d.level, d.unproven.some((s) => /test/i.test(s))], [true, 'unproven', true]);
  }
  t.equal('targets: a requirement without evidence', world({ target: 'evm', claims: [], reports: { 'blockchain-evidence.json': evmEv } }).evaluate().level, 'unproven');
  t.equal('targets: evm failed', evm({ 'blockchain-evidence.json': { status: 'FAIL' } }).level, 'failed');
  t.equal('targets: desktop failed', staged('desktop', desk({ status: 'FAIL', stages: { sourceGeneration: 'FAIL' } }))().level, 'failed');
};
