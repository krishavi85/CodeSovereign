#!/usr/bin/env node
'use strict';
const spec = require('./index');
const { runCli } = require('../shared/cli');
spec.binPath = __filename;
runCli(spec, process.argv.slice(2)).then((code) => { if (typeof code === 'number') process.exit(code); }, (e) => { process.stderr.write('error: ' + e.message + '\n'); process.exit(1); });
