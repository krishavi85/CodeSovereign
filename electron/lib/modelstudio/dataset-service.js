'use strict';
/* Dataset service: PR 1 placeholder. The Dataset Factory (import, license assessment, redaction, dedup, splitting, manifests) is PR 2.
 * The method names below are the contract the controller and the job store already use; every one refuses until PR 2 lands. */
const nope = (what) => () => { const e = new Error(what + ' is not implemented in this build (PR 2: Dataset Factory)'); e.code = 'NOT_IMPLEMENTED'; throw e; };
const missing = () => { const e = new Error('unknown dataset'); e.code = 'NO_SUCH_DATASET'; throw e; };

function createDatasetService() {
  return {
    approveSource: nope('Dataset import'), pickSource: async () => nope('Dataset import')(), listSources: () => [],
    importDataset: async () => nope('Dataset import')(), list: () => [], get: () => null, verify: missing, resolveTrainingManifest: missing
  };
}

module.exports = { createDatasetService };
