'use strict';
/* The app ships under MIT: the text is at the repository root, package.json names it, and packaged builds carry it. */
const fs = require('fs');
const path = require('path');

module.exports = async (t) => {
  const root = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  let text = '';
  try { text = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8'); } catch (_) { /* reported below */ }
  t.match('license: MIT text with the copyright line', text, /^MIT License\r?\n\r?\nCopyright \(c\) 2026 Krishan Oedairadjsingh\r?\n[\s\S]*Permission is hereby granted, free of charge[\s\S]*THE SOFTWARE IS PROVIDED "AS IS"/);
  t.equal('license: package.json names it', pkg.license, 'MIT');
  t.ok('license: packaged builds include it', pkg.build.files.includes('LICENSE'));
};
