'use strict';
/*
 * preload.js — the ONLY channel between the renderer and the OS.
 * Exposes a small typed API as `window.desktop`. No Node globals leak through.
 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

function subscribe(channel, cb) {
  const listener = (_e, payload) => { try { cb(payload); } catch (err) { console.error(err); } };
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,

  info: () => invoke('app:info'),

  app: {
    recents: () => invoke('app:recents'),
    clearRecents: () => invoke('app:clearRecents'),
    setTitle: (t) => invoke('app:setTitle', t),
    onMenu: (cb) => subscribe('menu:action', cb)
  },

  workspace: {
    current: () => invoke('ws:current'),
    pickAndOpen: () => invoke('ws:pickAndOpen'),
    open: (dir) => invoke('ws:open', dir),
    pickParentDir: () => invoke('ws:pickParentDir'),
    createProject: (opts) => invoke('ws:createProject', opts),
    readTree: () => invoke('ws:readTree'),
    reveal: (rel) => invoke('ws:reveal', rel),
    exportZip: () => invoke('ws:exportZip'),
    exportDelivery: () => invoke('ws:exportDelivery')
  },

  fs: {
    read: (p) => invoke('fs:read', p),
    write: (p, content) => invoke('fs:write', p, content),
    remove: (p) => invoke('fs:remove', p),
    mkdir: (p) => invoke('fs:mkdir', p),
    rename: (from, to) => invoke('fs:rename', from, to)
  },

  proc: {
    shell: (cwd) => invoke('proc:shell', cwd),
    spawnAllowed: (opts) => invoke('proc:spawnAllowed', opts),
    write: (id, data) => invoke('proc:write', id, data),
    kill: (id) => invoke('proc:kill', id),
    killAll: () => invoke('proc:killAll'),
    running: () => invoke('proc:running'),
    run: (opts) => invoke('proc:run', opts),
    onData: (cb) => subscribe('proc:data', cb)
  },

  trust: {
    status: () => invoke('trust:status'),
    grant: () => invoke('trust:grant'),
    revoke: () => invoke('trust:revoke'),
    audit: (limit) => invoke('trust:audit', limit)
  },

  mcp: {
    start: (opts) => invoke('mcp:start', opts),
    request: (id, method, params) => invoke('mcp:request', { id: id, method: method, params: params }),
    stop: (id) => invoke('mcp:stop', id)
  },

  net: {
    fetch: (opts) => invoke('net:fetch', opts)
  },

  git: {
    available: () => invoke('git:available'),
    exec: (args) => invoke('git:exec', args),
    status: () => invoke('git:status')
  },

  observer: {
    load: (url) => invoke('obs:load', url),
    read: () => invoke('obs:read'),
    crawl: (opts) => invoke('obs:crawl', opts),
    screenshot: () => invoke('obs:screenshot'),
    visualProbe: (opts) => invoke('obs:visualProbe', opts),
    stop: () => invoke('obs:stop')
  },

  creds: {
    available: () => invoke('creds:available'),
    get: (key) => invoke('creds:get', key),
    set: (key, value) => invoke('creds:set', key, value),
    delete: (key) => invoke('creds:delete', key),
    keys: () => invoke('creds:keys')
  },

  dialog: {
    message: (opts) => invoke('dialog:message', opts),
    error: (title, content) => invoke('dialog:error', title, content)
  },

  snapshots: {
    list: () => invoke('snap:list'),
    create: (reason) => invoke('snap:create', reason),
    restore: (id) => invoke('snap:restore', id)
  },

  hardware: {
    probe: () => invoke('hw:probe')
  },

  adapters: {
    probe: () => invoke('adapter:probe'),
    run: (kind, opts) => invoke('adapter:run', { kind, opts })
  },

  ai: {
    discover: () => invoke('ai:discover'),
    request: (opts) => invoke('ai:request', opts),
    // stream(opts, onChunk) -> { done: Promise<result>, abort() }. Chunks are the
    // raw response text as it arrives (for an SSE answer: `data: {...}` lines).
    stream: (opts, onChunk) => {
      const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
      const off = subscribe('ai:stream-chunk', (m) => { if (m && m.id === id && onChunk) onChunk(m.data); });
      const done = invoke('ai:stream', Object.assign({}, opts, { streamId: id })).finally(off);
      return { done, abort: () => invoke('ai:stream-abort', id) };
    },
    omniroute: (action) => invoke('ai:omniroute', action)
  },

  // Experimental Sovereign agents. The page gets status, start/stop and a chat bridge; never a token or a path. Answers are { modelText, runtimeNotes[] }.
  // Builder integration (experimental, off by default). Flags live in the main process; the page can only ask, and turning one on needs a native confirmation.
  builder: {
    flags: () => invoke('builder:flags'),
    setFlag: (flag, on) => invoke('builder:setFlag', String(flag), on === true),
    brief: (input) => invoke('builder:brief', input),
    plan: (input) => invoke('builder:plan', input),
    remember: (input) => invoke('builder:remember', input),
    report: (input) => invoke('builder:report', input),
    requests: () => invoke('builder:requests'),
    resolve: (id, decision) => invoke('builder:resolve', String(id), String(decision)),
    reminders: () => invoke('builder:reminders'),
    schedule: (project, every) => invoke('builder:schedule', String(project), String(every)),
    unschedule: (id) => invoke('builder:unschedule', String(id)),
    notes: () => invoke('builder:notes'),
    decideNote: (id, decision) => invoke('builder:decideNote', String(id), String(decision)),
    audit: () => invoke('builder:audit')
  },
  sovereign: {
    status: (name) => invoke('sovereign:status', name),
    setEnabled: (on) => invoke('sovereign:setEnabled', on === true),
    start: (name) => invoke('sovereign:start', name),
    stop: (name) => invoke('sovereign:stop', name),
    sessions: (name) => invoke('sovereign:sessions', name),
    createSession: (name, title) => invoke('sovereign:createSession', name, title),
    transcript: (name, id) => invoke('sovereign:transcript', name, id),
    send: (name, id, text) => invoke('sovereign:send', name, id, text),
    fileAccess: (name) => invoke('sovereign:fileAccess', name),
    chooseFolder: (name) => invoke('sovereign:fileAccessChoose', name),
    enableFileAccess: (name) => invoke('sovereign:fileAccessEnable', name),
    disableFileAccess: (name) => invoke('sovereign:fileAccessDisable', name),
    receipts: (name, id) => invoke('sovereign:receipts', name, id),
    approvals: (name) => invoke('sovereign:approvals', name),
    enableApprovals: (name) => invoke('sovereign:enableApprovals', name),
    openApprovals: (name) => invoke('sovereign:openApprovals', name),
    cancel: (name, sessionId) => invoke('sovereign:cancel', name, sessionId)
  },

  /* Hosted GPU (experimental, off by default): batches of prompts on Kaggle or on this PC. Every upload is approved in a native dialog built by the
     main process; the page never passes a path, a command or an approval. */
  hostedGpu: {
    status: () => invoke('hostedgpu:status', {}),
    setEnabled: (enabled) => invoke('hostedgpu:setEnabled', { enabled: enabled === true }),
    refreshAccount: () => invoke('hostedgpu:refreshAccount', {}),
    pickCli: () => invoke('hostedgpu:pickCli', {}),
    pickPrompts: () => invoke('hostedgpu:pickPrompts', {}),
    prepare: (req) => invoke('hostedgpu:prepare', req),
    approveAndSubmit: (req) => invoke('hostedgpu:approveAndSubmit', req),
    runLocal: (req) => invoke('hostedgpu:runLocal', req),
    cancelLocal: (req) => invoke('hostedgpu:cancelLocal', req),
    discard: (req) => invoke('hostedgpu:discard', req),
    resolveUnknown: (req) => invoke('hostedgpu:resolveUnknown', req),
    deleteRemote: (req) => invoke('hostedgpu:deleteRemote', req),
    jobs: () => invoke('hostedgpu:jobs', {}),
    job: (req) => invoke('hostedgpu:job', req),
    results: (req) => invoke('hostedgpu:results', req),
    exportResults: (req) => invoke('hostedgpu:exportResults', req),
    openOnKaggle: (req) => invoke('hostedgpu:openOnKaggle', req)
  },

  /* Sovereign Model Studio (experimental, off by default). Plain requests only: the main process validates every request and response against a schema,
     the page never passes a path (folders are chosen in a native dialog and come back as an opaque id), and there is no method that starts a process. */
  dualBrain: {
    status: () => invoke('dualbrain:status', {}),
    setEnabled: (enabled) => invoke('dualbrain:setEnabled', { enabled: enabled === true }),
    createRun: (req) => invoke('dualbrain:createRun', req),
    approveRun: (req) => invoke('dualbrain:approveRun', req),
    startRun: (req) => invoke('dualbrain:startRun', req),
    cancelRun: (req) => invoke('dualbrain:cancelRun', req),
    runs: () => invoke('dualbrain:runs', {}),
    run: (req) => invoke('dualbrain:run', req),
    events: (req) => invoke('dualbrain:events', req),
    artifact: (req) => invoke('dualbrain:artifact', req),
    resources: () => invoke('dualbrain:resources', {}),
    models: () => invoke('dualbrain:models', {}),
    probe: () => invoke('dualbrain:probe', {}),
    checkProposal: (req) => invoke('dualbrain:checkProposal', req),
    setHandoffEnabled: (enabled) => invoke('dualbrain:setHandoffEnabled', { enabled: enabled === true }),
    handoffPrepare: (req) => invoke('dualbrain:handoffPrepare', req),
    handoffApprove: (req) => invoke('dualbrain:handoffApprove', req),
    handoffTake: (req) => invoke('dualbrain:handoffTake', req),
    handoffAssess: (req) => invoke('dualbrain:handoffAssess', req),
    handoffCancel: (req) => invoke('dualbrain:handoffCancel', req),
    handoffs: () => invoke('dualbrain:handoffs', {}),
    handoff: (req) => invoke('dualbrain:handoff', req)
  },

  /* Android toolchain (A2): the page can only ASK for a step by name; every download, install, licence acceptance and removal is approved in a native dialog built by the main process from a pinned manifest. */
  androidToolchain: {
    plan: () => invoke('androidtoolchain:plan', {}),
    install: (item) => invoke('androidtoolchain:install', { item }),
    licencePrepare: (set) => invoke('androidtoolchain:licencePrepare', set === 'emulator' ? { set: 'emulator' } : {}),
    packagesInstall: (set) => invoke('androidtoolchain:packagesInstall', set === 'emulator' ? { set: 'emulator' } : {}),
    remove: () => invoke('androidtoolchain:remove', {}),
    adopt: () => invoke('androidtoolchain:adopt', {})
  },

  androidSpec: {
    review: (spec) => invoke('androidspec:review', { spec }),
    status: () => invoke('androidspec:status', {})
  },

  androidBuild: {
    status: () => invoke('androidbuild:status', {}),
    start: (emulator, sandbox, offline) => invoke('androidbuild:start', Object.assign({}, emulator === true ? { emulator: true } : {}, sandbox === true ? { sandbox: true } : {}, offline === true ? { offline: true } : {})),
    prepareCache: () => invoke('androidbuild:preparecache', {}),
    cancel: () => invoke('androidbuild:cancel', {})
  },

  modelStudio: {
    status: () => invoke('modelstudio:status', {}),
    setEnabled: (enabled) => invoke('modelstudio:setEnabled', { enabled: enabled === true }),
    capability: (req) => invoke('modelstudio:capability', req == null ? {} : req),
    baseModels: () => invoke('modelstudio:baseModels', {}),
    jobCreate: (req) => invoke('modelstudio:jobCreate', req),
    jobPrepare: (req) => invoke('modelstudio:jobPrepare', req),
    approvalDecide: (req) => invoke('modelstudio:approvalDecide', req),
    approvalList: () => invoke('modelstudio:approvalList', {}),
    jobCancel: (req) => invoke('modelstudio:jobCancel', req),
    jobResume: (req) => invoke('modelstudio:jobResume', req),
    jobVerify: (req) => invoke('modelstudio:jobVerify', req),
    jobLogs: (req) => invoke('modelstudio:jobLogs', req),
    resources: () => invoke('modelstudio:resources', {}),
    jobs: () => invoke('modelstudio:jobs', {}),
    jobGet: (req) => invoke('modelstudio:jobGet', req),
    audit: (req) => invoke('modelstudio:audit', req == null ? {} : req),
    datasetPickSource: () => invoke('modelstudio:datasetPickSource', {}),
    datasetSources: () => invoke('modelstudio:datasetSources', {}),
    datasetImport: (req) => invoke('modelstudio:datasetImport', req),
    datasets: () => invoke('modelstudio:datasets', {}),
    datasetGet: (req) => invoke('modelstudio:datasetGet', req),
    datasetVerify: (req) => invoke('modelstudio:datasetVerify', req)
  },

  /* Sovereign Autonomous Learning Engine (experimental, off by default; SALE-1 = collector only). Plain requests; the main process validates them
     and the page can neither approve a source (a native dialog does) nor name a file, program or header. */
  learning: {
    status: () => invoke('learning:status', {}),
    setEnabled: (enabled) => invoke('learning:setEnabled', { enabled: enabled === true }),
    schedule: () => invoke('learning:schedule', {}),
    setSchedule: (req) => invoke('learning:setSchedule', req == null ? {} : req),
    sources: () => invoke('learning:sources', {}),
    proposeSource: (req) => invoke('learning:proposeSource', req),
    approveSource: (req) => invoke('learning:approveSource', req),
    setSourceState: (req) => invoke('learning:setSourceState', req),
    setEgress: (req) => invoke('learning:setEgress', req),
    startSync: (req) => invoke('learning:startSync', req == null ? {} : req),
    retrySource: (req) => invoke('learning:retrySource', req),
    cancelSync: (req) => invoke('learning:cancelSync', req),
    jobs: () => invoke('learning:jobs', {}),
    job: (req) => invoke('learning:job', req),
    documents: (req) => invoke('learning:documents', req == null ? {} : req),
    validate: (req) => invoke('learning:validate', req == null ? {} : req),
    reviewDocument: (req) => invoke('learning:reviewDocument', req),
    setSourceAuthority: (req) => invoke('learning:setSourceAuthority', req),
    publish: () => invoke('learning:publish', {}),
    rollback: () => invoke('learning:rollback', {}),
    knowledge: () => invoke('learning:knowledge', {}),
    search: (req) => invoke('learning:search', req),
    claims: (req) => invoke('learning:claims', req == null ? {} : req),
    document: (req) => invoke('learning:document', req)
  },

  hermes: {
    getStatus: (key) => invoke('hermes:status', key),
    install: () => invoke('hermes:install'),
    openSetup: () => invoke('hermes:openSetup'),
    setupApiServer: () => invoke('hermes:setupApiServer'),
    startGateway: (key) => invoke('hermes:startGateway', key),
    stopGateway: () => invoke('hermes:stopGateway'),
    openDownloadPage: () => invoke('hermes:openDownloadPage')
  },

  openclaw: {
    detect: () => invoke('openclaw:detect'),
    install: () => invoke('openclaw:install'),
    getStatus: () => invoke('openclaw:status'),
    probeGateway: () => invoke('openclaw:probe'),
    installGateway: () => invoke('openclaw:gatewayInstall'),
    startGateway: () => invoke('openclaw:gatewayStart'),
    stopGateway: () => invoke('openclaw:gatewayStop'),
    restartGateway: () => invoke('openclaw:gatewayRestart'),
    openOnboarding: () => invoke('openclaw:openOnboarding'),
    openDashboard: (url) => invoke('openclaw:openDashboard', url),
    runAgentTurn: (opts) => invoke('openclaw:runAgentTurn', opts)
  },

  terminal: {
    listShells: () => invoke('terminal:listShells'),
    create: (opts) => invoke('terminal:create', opts),
    sendInput: (id, data) => ipcRenderer.send('terminal:input', { id, data }),
    resize: (id, cols, rows) => ipcRenderer.send('terminal:resize', { id, cols, rows }),
    kill: (id) => ipcRenderer.send('terminal:kill', { id }),
    onData: (cb) => subscribe('terminal:data', cb),
    onExit: (cb) => subscribe('terminal:exit', cb)
  }
});
