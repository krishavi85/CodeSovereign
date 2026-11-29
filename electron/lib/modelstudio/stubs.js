'use strict';
/* Placeholders for later PRs. Each one refuses to run, so nothing can be mistaken for a working training / evaluation / deployment
 * path in this build. Nothing here spawns a process, opens a socket or writes a file. */
const notImplemented = (what, pr) => () => { const e = new Error(what + ' is not implemented in this build (' + pr + ')'); e.code = 'NOT_IMPLEMENTED'; throw e; };

module.exports = {
  trainingSupervisor: { start: notImplemented('Training', 'PR 3: Python training worker'), available: () => false },
  evaluationService: { run: notImplemented('Evaluation', 'PR 4: evaluation engine'), available: () => false },
  deploymentService: { deploy: notImplemented('Deployment', 'PR 5: registry promotion and deployment'), available: () => false },
  agentAdapters: { available: () => false, note: 'SovereignMind / SovereignClaw adapters and deployments are PR 9; the registry schema already records agent_scope and per-agent deployments' }
};
