'use strict';
/* Dual-Brain mode (DB-1): orchestrator control plane with deterministic mock brains. Feature flag `dualBrainEnabled` default OFF.
 * ipc.register(guardedHandle, controller) after the sender guard is installed. */
module.exports = { create: require('./controller').createDualBrain, ipc: require('./ipc') };
