'use strict';
/* Hosted GPU: batches of prompts on Kaggle's GPU or on this PC. Feature flag `hostedGpuEnabled`, default OFF.
 * ipc.register(guardedHandle, controller) after the sender guard is installed. No agent has a route to it. */
module.exports = { create: require('./controller').createHostedGpu, ipc: require('./ipc') };
