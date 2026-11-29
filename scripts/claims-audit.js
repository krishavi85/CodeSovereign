'use strict';
/* claims-audit.js: a mechanical cross-check of what the README says CodeSovereign can do against what is in the repository.
 * For every engine and feature the README names it checks (1) the file exists, (2) index.html loads it, (3) it registers a namespace on window.Engine, (4) how many test
 * files mention it, (5) how many functions it exposes. It does NOT prove the feature works: presence and a passing test suite are weaker evidence than a live run.
 *   node scripts/claims-audit.js [--json out.json]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const TEST = path.join(ROOT, 'test');
const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
const loaded = new Set(Array.from(html.matchAll(/<script src="([^"]+)"/g), (m) => m[1]));
const testFiles = fs.readdirSync(TEST).filter((f) => f.endsWith('.js'));
const testSrc = testFiles.map((f) => [f, fs.readFileSync(path.join(TEST, f), 'utf8')]);

// claim -> the engine files the README names for it
const CLAIMS = [
  ['One request to a verified project (closed loop)', ['engine.orchestrator.js', 'engine.intent.js', 'engine.contract.js', 'engine.loop.js', 'engine.recovery.js', 'engine.dod.js']],
  ['Definition of Done, 14 criteria', ['engine.dod.js']],
  ['Spec / Figma intake', ['engine.intake.js']],
  ['Design (design system)', ['engine.design.js']],
  ['Documentation set (README, API, DATABASE, DEPLOYMENT, TROUBLESHOOTING)', ['engine.docs.js']],
  ['Generated e2e / install / upgrade tests', ['engine.testgen.js']],
  ['User-journey tests', ['engine.journeys.js']],
  ['Localization (i18n catalogue, window.t, pseudo-locale)', ['engine.localize.js']],
  ['Feature-completion graph', ['engine.features.js']],
  ['AST-safe refactor / rename', ['engine.refactor.js']],
  ['Dependency-upgrade plans', ['engine.upgrade.js']],
  ['CI for 5 providers', ['engine.cicd.js']],
  ['Environment doctor / bootstrap', ['engine.bootstrap.js']],
  ['Release: CHANGELOG, notes, SHA-256 checksums', ['engine.release.js']],
  ['ADR decision log', ['engine.decisions.js']],
  ['Delivery archive (manifest, certificate, evidence)', ['engine.delivery.js']],
  ['Performance check', ['engine.perfcheck.js']],
  ['Accessibility check', ['engine.a11y.js']],
  ['Visual-integrity check', ['engine.visualcheck.js']],
  ['Dependency / licence intelligence', ['engine.depintel.js']],
  ['Frontends: vanilla, React, Preact, Vue, Svelte, Angular', ['engine.frontends.js']],
  ['Backends: Node or Python', ['engine.backend.js', 'engine.pybackend.js']],
  ['GraphQL executor', ['engine.graphql.js']],
  ['WebSockets (realtime)', ['engine.realtime.js']],
  ['Microservices (gateway, per-domain services, compose)', ['engine.microservices.js']],
  ['Databases: SQLite / Postgres / JSON (schema)', ['engine.schema.js']],
  ['IaC: Docker, Compose, Kubernetes, Helm, Terraform', ['engine.deploy.js']],
  ['Android native', ['engine.mobile.js']],
  ['iOS native (staged)', ['engine.mobile.ios.js']],
  ['EVM smart contracts', ['engine.blockchain.js']],
  ['ML model training', ['engine.ml.js']],
  ['Native desktop (Tauri / Electron)', ['engine.desktop.js']],
  ['Browser extensions (MV3)', ['engine.extension.js']],
  ['Local Whisper speech-to-text', ['engine.audio.js']],
  ['Screenshot to component tree (vision)', ['engine.vision.js']],
  ['npm publish proof (pack / Verdaccio)', ['engine.registry.js']],
  ['Artifact signing (SHA-256, SBOM, provenance, Cosign)', ['engine.signing.js']],
  ['OpenTelemetry to a local collector', ['engine.observability.js']],
  ['Runtime adapters (build / run / observe)', ['engine.adapters.js', 'engine.runtime.js', 'engine.runtime-router.js']],
  ['Native coding agent (Ask / Plan / Edit / Agent / Auto)', ['engine.nagent.js', 'app.chat.agent.js', 'app.chat.task.js', 'app.chat.js']],
  ['Autonomy levels', ['engine.autonomy.js']],
  ['Cost sovereignty scan', ['engine.cost.js']],
  ['Model routing / local model discovery', ['engine.airouter.js', 'engine.modelmanager.js', 'engine.hardware.js']],
  ['LLM providers (direct, OpenClaw, Hermes)', ['engine.llm.js']],
  ['Security scan', ['engine.security.js']],
  ['Privacy scan', ['engine.privacy.js']],
  ['Architecture rules', ['engine.archrules.js']],
  ['Repository intelligence', ['engine.repointel.js']]
];

const rows = [];
for (const [claim, files] of CLAIMS) {
  const r = { claim, files: [], tests: 0, testFiles: new Set(), functions: 0, missing: [], notLoaded: [], noNamespace: [] };
  for (const f of files) {
    const p = path.join(DIST, f);
    if (!fs.existsSync(p)) { r.missing.push(f); continue; }
    const src = fs.readFileSync(p, 'utf8');
    r.files.push({ f, bytes: src.length });
    if (!loaded.has(f)) r.notLoaded.push(f);
    // namespace registered on window.Engine?
    const ns = Array.from(src.matchAll(/(?:window\.Engine|Engine)\.([A-Z][A-Za-z0-9]+)\s*=/g), (m) => m[1]);
    const ns2 = Array.from(src.matchAll(/Object\.assign\(\s*(?:window\.)?Engine\s*,\s*\{\s*([A-Z][A-Za-z0-9]+)/g), (m) => m[1]);
    const names = Array.from(new Set(ns.concat(ns2)));
    if (!names.length && !/^app\./.test(f)) r.noNamespace.push(f);
    r.functions += (src.match(/\bfunction\s+[A-Za-z_$][\w$]*\s*\(/g) || []).length;
    const base = f.replace(/\.js$/, '');
    for (const [tf, tsrc] of testSrc) if (tsrc.includes(base) || tsrc.includes(f) || names.some((n) => new RegExp('Engine\\.' + n + '\\b').test(tsrc))) r.testFiles.add(tf);
  }
  r.tests = r.testFiles.size; r.testFiles = Array.from(r.testFiles);
  rows.push(r);
}

const status = (r) => (r.missing.length ? 'MISSING FILE' : r.notLoaded.length ? 'NOT LOADED' : r.tests === 0 ? 'NO TESTS' : 'present, loaded, tested');
let out = '| Claim | Files | Loaded by index.html | Test files mentioning it | Mechanical status |\n|---|---|---|---|---|\n';
for (const r of rows) out += '| ' + r.claim + ' | ' + (r.files.map((x) => x.f).join(', ') || '-') + (r.missing.length ? ' (missing: ' + r.missing.join(', ') + ')' : '') + ' | ' + (r.notLoaded.length ? 'NO: ' + r.notLoaded.join(', ') : 'yes') + ' | ' + r.tests + ' | ' + status(r) + ' |\n';
console.log(out);
const tally = {}; rows.forEach((r) => { tally[status(r)] = (tally[status(r)] || 0) + 1; });
console.log(JSON.stringify(tally));
const ji = process.argv.indexOf('--json');
if (ji >= 0) fs.writeFileSync(process.argv[ji + 1], JSON.stringify(rows, null, 2));
