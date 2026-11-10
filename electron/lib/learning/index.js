'use strict';
/* Sovereign Autonomous Learning Engine (SALE), main-process entry. SALE-1: source registry + collector + restart-safe weekly schedule.
 * Feature flag `learningEnabled` default OFF.  ipc.register(guardedHandle, controller) after the sender guard is installed. */
module.exports = { create: require('./controller').createLearning, ipc: require('./ipc') };
