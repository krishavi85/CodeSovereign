'use strict';
/* Deterministic stand-ins for Brain A (planner) and Brain B (coder). DB-1 uses NO model: these functions have the same interface the real
 * adapters will have (a validated task contract in, a plain object out), so the orchestrator, contracts, leases and verifier are exercised
 * for real. Behaviour is chosen by markers in the GOAL text, which lets tests drive every failure path:
 *   [mock:request-tool]  Brain A's plan asks for a step type outside its capabilities
 *   [mock:oversize]      Brain A returns a summary over the size limit
 *   [mock:crash-a] / [mock:crash-b]   the brain throws
 *   [mock:bad-first]     Brain B's first patch misses the acceptance token; the repair fixes it
 *   [mock:always-bad]    Brain B never satisfies the acceptance check
 *   [mock:escape-path]   Brain B proposes a file outside the workspace
 *   [mock:self-verify]   Brain B adds a "verdict: verified" field
 *   [mock:tamper]        (used by tests that alter the stored artifact between steps) */
const crypto = require('crypto');

const has = (goal, m) => goal.includes('[mock:' + m + ']');
const h = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);

function createMockBrains(opts) {
  const delayMs = (opts && opts.delayMs) || 0;
  const calls = { a: 0, b: 0 };
  const wait = () => (delayMs ? new Promise((r) => setTimeout(r, delayMs)) : null);
  return {
    calls,
    brainA: {
      async plan(contract) {
        calls.a++; await wait();
        if (has(contract.goal, 'crash-a')) throw new Error('mock Brain A crashed');
        const words = contract.goal.replace(/\[mock:[^\]]*\]/g, '').split(/\s+/).filter(Boolean).slice(0, 6).join(' ') || 'the task';
        const steps = [{ id: 's1', title: 'Analyse ' + words, type: 'analyze' }, { id: 's2', title: 'Design the change', type: 'design' }, { id: 's3', title: 'Implement the change', type: 'implement' }, { id: 's4', title: 'Test the change', type: 'test' }];
        if (has(contract.goal, 'request-tool')) steps.push({ id: 's5', title: 'Run a shell command', type: 'run_command' });
        return { schemaVersion: 1, summary: has(contract.goal, 'oversize') ? 'x'.repeat(5000) : 'Plan for: ' + words, steps };
      }
    },
    brainB: {
      async implement(contract) {
        calls.b++; await wait();
        const goal = contract.goal;
        if (has(goal, 'crash-b')) throw new Error('mock Brain B crashed');
        const repairing = contract.kind === 'repair';
        const bad = has(goal, 'always-bad') || (has(goal, 'bad-first') && !repairing);
        const targets = contract.acceptance.length ? contract.acceptance : [{ path: 'notes/' + h(goal) + '.md', mustContain: 'done' }];
        const files = targets.map((t) => ({ path: t.path, op: 'create', content: bad ? 'placeholder ' + h(t.path) + '\n' : 'implemented ' + t.mustContain + '\n' }));
        if (has(goal, 'escape-path') && !repairing) files.push({ path: '../outside.txt', op: 'create', content: 'x' });
        const out = { schemaVersion: 1, summary: (repairing ? 'Repair: ' : 'Patch: ') + contract.feedback.join('; ').slice(0, 100), files };
        if (has(goal, 'self-verify')) out.verdict = 'verified';
        return out;
      }
    }
  };
}

module.exports = { createMockBrains };
