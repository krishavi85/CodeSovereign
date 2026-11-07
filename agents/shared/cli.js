'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { createRuntime, resolveHome } = require('./runtime');
const { readJson, pidAlive, sleep } = require('./util');

function parse(argv) {
  const flags = {}, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['detach', 'show', 'json', 'no-stream', 'foreground'].indexOf(k) >= 0) flags[k] = true;
      else flags[k] = argv[++i];
    } else pos.push(a);
  }
  return { flags, pos };
}

const HELP = (n) => n + ' - standalone agent\n\n  start [--detach] [--home DIR] [--port N]   run the agent (foreground, or detached)\n  status                                      health of the running agent\n  stop                                        graceful stop\n  chat "message" [--session ID] [--no-stream] talk to the running agent\n  sessions                                    list sessions\n  token [--show]                              API token location (or value)\n  permissions                                 show the permission policy file\n';

async function api(info, token, method, p, body) {
  const res = await fetch('http://127.0.0.1:' + info.port + p, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return res;
}

async function runCli(spec, argv, io) {
  const out = (io && io.out) || ((s) => process.stdout.write(s + '\n'));
  const { flags, pos } = parse(argv);
  const cmd = pos[0];
  if (flags.home) process.env[spec.envPrefix + '_HOME'] = flags.home;
  if (flags.port != null) process.env[spec.envPrefix + '_PORT'] = flags.port;
  const home = resolveHome(spec);
  const rtFile = path.join(home, 'runtime.json');
  const running = () => { const i = readJson(rtFile, null); return i && pidAlive(i.pid) ? i : null; };
  const ownerToken = () => { try { return fs.readFileSync(path.join(home, 'owner-token'), 'utf8').trim(); } catch (_) { return ''; } };
  const token = () => { try { return fs.readFileSync(path.join(home, 'api-token'), 'utf8').trim(); } catch (_) { return ''; } };

  if (!cmd || cmd === 'help' || flags.help) { out(HELP(spec.name)); return 0; }

  if (cmd === 'start') {
    if (flags.detach) {
      if (running()) { out(spec.name + ' is already running (pid ' + running().pid + ')'); return 0; }
      const args = [spec.binPath, 'start'];
      if (flags.home) args.push('--home', flags.home);
      if (flags.port != null) args.push('--port', flags.port);
      const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
      child.unref();
      for (let i = 0; i < 100; i++) {
        await sleep(150);
        const info = running();
        if (info) { try { const r = await fetch('http://127.0.0.1:' + info.port + '/livez'); if (r.ok) { out(spec.name + ' started: pid ' + info.pid + ', port ' + info.port + ', home ' + home); return 0; } } catch (_) { /* not yet */ } }
      }
      out('error: ' + spec.name + ' did not become ready; see ' + path.join(home, 'logs', 'agent.log')); return 1;
    }
    let rt;
    try { rt = await createRuntime(spec, {}); const r = await rt.start(); out(spec.name + ' listening on 127.0.0.1:' + r.port + ' (pid ' + process.pid + ', home ' + r.home + ')'); } catch (e) { out('error: ' + e.message); return 1; }
    const down = () => { rt.stop().then(() => process.exit(0), () => process.exit(1)); };
    process.on('SIGINT', down); process.on('SIGTERM', down); process.on('SIGBREAK', down);
    return new Promise(() => { /* serve until stopped */ });
  }

  if (cmd === 'token') { if (flags.show) out(token()); else out(path.join(home, 'api-token')); return 0; }
  if (cmd === 'permissions') { out(path.join(home, 'permissions.json')); try { out(fs.readFileSync(path.join(home, 'permissions.json'), 'utf8')); } catch (_) { out('(not created yet; start the agent once)'); } return 0; }

  const info = running();
  if (!info) { out(spec.name + ' is not running'); return cmd === 'status' ? 3 : 1; }
  const tk = ownerToken() || token(); // the CLI is the owner's own tool: it uses the owner credential when it exists

  if (cmd === 'status') { const r = await api(info, tk, 'GET', '/health'); out(JSON.stringify(await r.json(), null, 2)); return r.ok ? 0 : 1; }
  if (cmd === 'sessions') { const r = await api(info, tk, 'GET', '/v1/sessions'); out(JSON.stringify(await r.json(), null, 2)); return 0; }
  if (cmd === 'stop') {
    await api(info, tk, 'POST', '/v1/shutdown', {});
    for (let i = 0; i < 100; i++) { await sleep(100); if (!pidAlive(info.pid)) { out(spec.name + ' stopped'); return 0; } }
    out('error: still running after 10 s'); return 1;
  }
  if (cmd === 'chat') {
    const text = pos.slice(1).join(' ');
    if (!text) { out('usage: chat "message"'); return 2; }
    let sid = flags.session;
    if (!sid) { const r = await api(info, tk, 'POST', '/v1/sessions', { title: text.slice(0, 60) }); sid = (await r.json()).id; }
    if (flags['no-stream']) { const r = await api(info, tk, 'POST', '/v1/sessions/' + sid + '/messages', { text }); const j = await r.json(); out(j.text || JSON.stringify(j)); return j.status === 'done' ? 0 : 1; }
    const res = await api(info, tk, 'POST', '/v1/sessions/' + sid + '/messages', { text, stream: true });
    if (!res.ok) { out('error: HTTP ' + res.status + ' ' + (await res.text())); return 1; }
    let buf = '', status = 'failed';
    const dec = new TextDecoder();
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const line = buf.slice(0, i).replace(/^data: /, ''); buf = buf.slice(i + 2);
        let e; try { e = JSON.parse(line); } catch (_) { continue; }
        if (e.type === 'delta') process.stdout.write(e.text);
        else if (e.type === 'tool.requested') process.stderr.write('\n[tool: ' + e.tool + ']\n');
        else if (e.type === 'tool.denied') process.stderr.write('[tool denied: ' + e.tool + ']\n');
        else if (e.type === 'result') { status = e.result.status; if (e.result.error) process.stderr.write('\n[' + e.result.error.code + '] ' + e.result.error.message + '\n'); }
      }
    }
    process.stdout.write('\n(session ' + sid + ')\n');
    return status === 'done' ? 0 : 1;
  }
  out(HELP(spec.name)); return 2;
}

module.exports = { runCli, parse };
