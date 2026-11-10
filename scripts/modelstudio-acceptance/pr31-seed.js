/* Electron-main probe: seeds a THROWAWAY profile for the PR 3.1 packaged acceptance run.
 * The harness writes the approval rows' state directly into the throwaway registry (it acts as a database writer, like anyone with file
 * access would): this is NOT a feature of the app and NOT the approval path under test. The real approval dialog is tested separately. */
const { app } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const REPO = require('path').resolve(__dirname, '..', '..');
const ud = process.env.SEED_UD;
app.setPath('userData', ud);
app.whenReady().then(async () => {
  const out = { templates: {} };
  try {
    const ms = require(REPO + '/electron/lib/modelstudio');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-seed31-'));
    const repo = path.join(tmp, 'proj'); fs.mkdirSync(repo + '/.git', { recursive: true }); fs.writeFileSync(repo + '/.git/HEAD', 'a'.repeat(40) + '\n');
    fs.writeFileSync(repo + '/LICENSE', 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy.\nThe above copyright notice and this permission notice shall be included.\n');
    let code = ''; for (let i = 0; i < 20; i++) code += 'function f' + i + '(a, b) {\n  // weighted sum number ' + i + '\n  const t = a * ' + (i + 3) + ' + b;\n  if (t > ' + (i + 9) + ') { return t - ' + i + '; }\n  return t;\n}\n\n';
    fs.writeFileSync(repo + '/a.js', code);
    const c = ms.create({ dataDir: path.join(ud, 'modelstudio'), flag: { get: () => true, set() {} }, hardwareProbe: async () => null, confirm: async () => true });
    const imp = await c.datasetImport({ name: 'accept-set', role: 'train', sources: [{ sourceId: c.internal.approveSourcePath(repo).sourceId, ownership: 'third_party', attested: false }] });
    out.datasetId = imp.datasetId;
    const db = c.internal.ensure().db;
    const T = JSON.parse(process.env.SEED_TEMPLATES);          // [{label, steps, expired?, grant?}]
    for (const t of T) {
      const req = { experimentName: 'accept ' + t.label, baseModelId: 'qwen3.5-9b', datasetId: imp.datasetId, adapter: 'mock', outputLabel: t.label, workload: { steps: t.steps }, budget: t.steps > 100 ? { maxSteps: t.steps } : undefined };
      if (!req.budget) delete req.budget;
      const p = await c.jobPrepare(req);
      out.templates[t.label] = { hash: p.paramsHash, scopes: p.approvals.length };
      if (t.grant !== false) {
        const exp = new Date(Date.now() + (t.expired ? -60000 : 30 * 60000)).toISOString();
        db.run("UPDATE approvals SET state = 'granted', decided_by = 'harness-seed', decided_at = ?, expires_at = ? WHERE params_hash = ? AND state = 'pending'", new Date().toISOString(), exp, p.paramsHash);
      }
    }
    fs.mkdirSync(path.join(ud, 'modelstudio', 'store', 'outputs', 'taken-1'), { recursive: true });
    c.internal.close();
    fs.writeFileSync(path.join(ud, 'desktop-state.json'), JSON.stringify({ recents: [], lastWorkspace: null, windowBounds: null, modelStudioEnabled: true }));
  } catch (e) { out.error = String(e && e.stack || e); }
  fs.writeFileSync(process.env.SEED_OUT, JSON.stringify(out)); app.quit();
});
