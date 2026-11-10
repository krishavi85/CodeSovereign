'use strict';
/* Shared helpers for test/modelstudio-*.test.js (not itself a test: the runner only loads *.test.js). Everything runs on throwaway
 * temp folders; no user project is read or written. Secret-looking strings are assembled at run time so this file does not contain them. */
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p || 'sms-test-')));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* a process may still hold a file on Windows */ } };

const LICENSES = {
  MIT: 'MIT License\n\nCopyright (c) 2024 Example Author\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction.\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.\n',
  APACHE: '                                 Apache License\n                           Version 2.0, January 2004\n                        http://www.apache.org/licenses/\n\n   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION\n',
  BSD3: 'BSD 3-Clause License\n\nRedistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:\n\nNeither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software.\n',
  GPL3: '                    GNU GENERAL PUBLIC LICENSE\n                       Version 3, 29 June 2007\n\n Everyone is permitted to copy and distribute verbatim copies of this license document.\n',
  PROPRIETARY: 'Copyright (c) 2024 Some Company. All rights reserved.\n'
};

// distinct, valid JavaScript: `n` functions whose names and bodies depend on `seed`
function genCode(seed, n, extraLine) {
  let s = '';
  for (let i = 0; i < n; i++) {
    s += 'function ' + seed + 'Func' + i + '(alpha, beta) {\n  // ' + seed + ' computes the weighted value number ' + i + '\n  const total = alpha * ' + (i + 3) + ' + beta - ' + seed.length + ';\n  if (total > ' + (i * 7 + 11) + ') { return total - ' + i + '; }\n  return total + "' + seed + i + '";\n}\n\n';
  }
  return s + (extraLine || '') + 'module.exports = { ' + seed + 'Func0 };\n';
}

// makeRepo(root, name, { license:'MIT', git:true, files:{rel: text}, rev })
function makeRepo(root, name, o) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  if (o.git !== false) { fs.mkdirSync(path.join(dir, '.git'), { recursive: true }); fs.writeFileSync(path.join(dir, '.git', 'HEAD'), (o.rev || 'a'.repeat(40)) + '\n'); }
  if (o.license) fs.writeFileSync(path.join(dir, 'LICENSE'), LICENSES[o.license]);
  for (const rel of Object.keys(o.files || {})) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, o.files[rel]); }
  return dir;
}

function makeStudio(dir, extra) {
  const ms = require('../electron/lib/modelstudio');
  let on = true;
  const flag = { get: () => on, set: (v) => { on = v === true; } };
  const c = ms.create(Object.assign({ dataDir: path.join(dir, 'data'), flag, hardwareProbe: async () => DEV_HOST, clock: undefined }, extra || {}));
  return c;
}

// the host the task describes (Windows 11 laptop, Ryzen 7, 32 GB, integrated Radeon): a FIXTURE, not a measurement made by the test
const DEV_HOST = { platform: 'win32', arch: 'x64', cpu: { model: 'AMD Ryzen 7 (fixture)', cores: 16 }, ram: { totalGB: 32, freeGB: 18 }, gpu: { vendor: 'amd', name: 'AMD Radeon(TM) Graphics', vramGB: null }, effectiveVramGB: 0 };
const BIG_NVIDIA = { platform: 'linux', arch: 'x64', cpu: { model: 'x', cores: 32 }, ram: { totalGB: 128 }, gpu: { vendor: 'nvidia', name: 'NVIDIA A100 (fixture)', vramGB: 40 }, effectiveVramGB: 40 };

const imp = (c, sourceIds, o) => c.datasetImport(Object.assign({ name: 'ds-test', role: 'train', sources: sourceIds.map((id) => ({ sourceId: id, ownership: 'third_party', attested: false })) }, o || {}));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

module.exports = { tmp, rm, LICENSES, genCode, makeRepo, makeStudio, DEV_HOST, BIG_NVIDIA, imp, readJsonl };
