'use strict';
/* Sovereign Model Studio (SMS), main-process entry. PR 1 (foundation) + PR 2 (dataset factory). Feature flag default OFF.
 *   const ms = require('./lib/modelstudio').create({ dataDir, flag:{get,set}, pickFolder, hardwareProbe });
 *   require('./lib/modelstudio').ipc.register(guardedHandle, ms);   // guardedHandle = the handle function of the main process AFTER the sender guard wrapped it */
const { createModelStudio } = require('./controller');
const ipc = require('./ipc');
const constants = require('./constants');

module.exports = { create: createModelStudio, ipc, constants };
