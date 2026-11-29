'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { buildPayload, buildPackage } = require('../electron/lib/hosted-gpu/package');

const RUNNER = path.join(__dirname, '..', 'electron', 'lib', 'hosted-gpu', 'runner.py');

// drives the real runner with a fake model server and a fake clock; prints one JSON object
const HARNESS = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("runner_under_test", sys.argv[1])
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
payload = r.decode_payload(r.PAYLOAD_B64)

def scenario(digest="56671c2ab938", step=0, eval_count=3, boom_at=None):
    calls, saves, now = [], [], [0.0]
    def call(path, body=None, timeout=None):
        calls.append([path, body])
        if path == "/api/version": return {"version": "0.40.18"}
        if path == "/api/tags": return {"models": [{"name": "qwen3.5:9b", "digest": digest + "f" * 52}]}
        now[0] += step
        chats = len([c for c in calls if c[0] == "/api/chat"])
        if boom_at is not None and chats == boom_at: raise RuntimeError("server went away")
        return {"message": {"content": "answer %d" % chats}, "eval_count": eval_count, "total_duration": 2000000000}
    res = r.run_prompts(dict(payload), call, lambda x: saves.append(len(x["answers"])), lambda: now[0])
    return {"results": res, "calls": calls, "saves": saves}

out = {"ok": scenario(), "cut": scenario(eval_count=8), "slow": scenario(step=1000), "digest": scenario(digest="000000000000"), "boom": scenario(boom_at=3)}
try:
    r.check_gpus([]); out["nogpu"] = "accepted"
except Exception as e:
    out["nogpu"] = str(e)
written = []
r.gpu_report = lambda: []
r.write_results = lambda x: written.append(json.loads(json.dumps(x)))
r.setup = lambda *a: (_ for _ in ()).throw(AssertionError("setup must not run without a GPU"))
r.main()
out["mainNoGpu"] = written[-1]
sys.stdout.write("\\n@@" + json.dumps(out))
`;

function findPython() {
  for (const exe of ['python3', 'python', 'py']) {
    const r = spawnSync(exe, ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)'], { encoding: 'utf8' });
    if (r.status === 0) return exe;
  }
  return null;
}

module.exports = async (t) => {
  const source = fs.readFileSync(RUNNER, 'utf8');
  t.equal('hosted-gpu runner: one payload placeholder', source.split('__PAYLOAD_B64__').length, 2);
  t.doesNotMatch('hosted-gpu runner: no pipe into a shell', source, /\|\s*(ba)?sh\b/);
  t.doesNotMatch('hosted-gpu runner: no shell=True', source, /shell\s*=\s*True/);
  t.match('hosted-gpu runner: the model server listens on loopback', source, /"OLLAMA_HOST":\s*"127\.0\.0\.1:11434"/);
  t.doesNotMatch('hosted-gpu runner: nothing listens on every interface, no tunnel', source, /0\.0\.0\.0|ngrok|cloudflared|trycloudflare/);
  t.match('hosted-gpu runner: pinned release', source, /releases\/download\/v0\.40\.18\/ollama-linux-amd64\.tar\.zst/);
  t.match('hosted-gpu runner: pinned checksum', source, /OLLAMA_SHA256 = "b82649006cb5b54ed1237fa2d1a26a7f939a4fd03150033759acbff7ff315adf"/);
  t.ok('hosted-gpu runner: the checksum is checked before extracting', source.indexOf('!= OLLAMA_SHA256') > 0 && source.indexOf('!= OLLAMA_SHA256') < source.indexOf('"tar"'));

  const python = findPython();
  if (!python) { console.log('  - SKIPPED: no Python 3 found, so the runner behaviour checks did not run'); return; }
  const jobId = 'gjob_0123456789abcdef';
  const payload = buildPayload({ jobId, prompts: ['one', 'two', 'three'], model: 'qwen3.5:9b', maxOutputTokens: 8, minutes: 30 });
  const pkg = buildPackage({ template: source, payload, owner: 'someone', jobId });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs hgpu py '));
  fs.writeFileSync(path.join(dir, 'under_test.py'), pkg.script);
  fs.writeFileSync(path.join(dir, 'harness.py'), HARNESS);
  const r = spawnSync(python, ['-B', path.join(dir, 'harness.py'), path.join(dir, 'under_test.py')], { encoding: 'utf8', timeout: 60000 });
  fs.rmSync(dir, { recursive: true, force: true });
  const at = String(r.stdout).lastIndexOf('@@');
  t.ok('hosted-gpu runner: importing and driving it works' + (r.status === 0 ? '' : ' ' + String(r.stderr).slice(-400)), r.status === 0 && at >= 0);
  if (at < 0) return;
  const out = JSON.parse(r.stdout.slice(at + 2));

  const ok = out.ok.results;
  const chats = out.ok.calls.filter((c) => c[0] === '/api/chat');
  t.equal('hosted-gpu runner: one warm-up plus one call per prompt', chats.length, 4);
  t.ok('hosted-gpu runner: the warm-up is not one of the prompts', !['one', 'two', 'three'].includes(chats[0][1].messages[0].content));
  t.deepEqual('hosted-gpu runner: answers', ok.answers.map((a) => [a.index, a.text, a.outputTokens, a.seconds, a.cutOff]), [[0, 'answer 2', 3, 2, false], [1, 'answer 3', 3, 2, false], [2, 'answer 4', 3, 2, false]]);
  t.deepEqual('hosted-gpu runner: result identity', [ok.schema, ok.status, ok.jobId, ok.model, ok.digest, ok.ollamaVersion, ok.inputSha256], [1, 'ok', jobId, 'qwen3.5:9b', '56671c2ab938', '0.40.18', payload.sha256]);
  t.deepEqual('hosted-gpu runner: saved after every answer', out.ok.saves.filter((n, i, a) => a.indexOf(n) === i && n > 0), [1, 2, 3]);
  t.equal('hosted-gpu runner: thinking is off for this model', chats[1][1].think, false);
  t.ok('hosted-gpu runner: an answer at the token limit is marked cut off', out.cut.results.answers.every((a) => a.cutOff === true));
  t.equal('hosted-gpu runner: past the time budget it stops sending prompts', out.slow.calls.filter((c) => c[0] === '/api/chat').length, 2);
  t.deepEqual('hosted-gpu runner: and reports partial results', [out.slow.results.status, out.slow.results.answers.length], ['partial', 1]);
  t.deepEqual('hosted-gpu runner: a wrong digest sends no prompt', [out.digest.results.status, out.digest.calls.filter((c) => c[0] === '/api/chat').length], ['failed', 0]);
  t.deepEqual('hosted-gpu runner: a server error keeps the earlier answers', [out.boom.results.status, out.boom.results.answers.length], ['partial', 1]);
  t.match('hosted-gpu runner: no GPU is an error', out.nogpu, /GPU/);
  t.deepEqual('hosted-gpu runner: main reports no GPU as failed without installing', [out.mainNoGpu.status, /GPU/.test(out.mainNoGpu.error)], ['failed', true]);
};
