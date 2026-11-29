'use strict';
const fs = require('fs');
const path = require('path');
const view = require('../dist/hostedgpu/view');

const EVIL = '<img src=x onerror=alert(1)>';
const ID = 'gjob_0123456789abcdef';
const models = [{ key: 'qwen3.5:9b', enabled: true }, { key: 'gpt-oss:20b', enabled: false }];
const status = (over) => Object.assign({ enabled: true, signIn: 'ok', cliVersion: '2.2.5', owner: 'someone', quota: { remainingHours: 27.78, refreshAt: 'x' }, quotaReadAt: '2026-11-27T00:00:00.000Z', problem: '', activeJobId: null, models, limits: {} }, over || {});
const job = (over) => Object.assign({ jobId: ID, target: null, state: 'PREPARED', model: 'qwen3.5:9b', minutes: 30, maxOutputTokens: 64, promptCount: 1, sourceName: 'p.json', error: null, partial: false, remoteStatus: null, remoteDeleted: false, testDouble: false, slug: null, owner: null, startedAt: null, endedAt: null, createdAt: '2026-11-27T00:00:00.000Z', prompts: ['hello prompt'], log: '' }, over || {});
const st = (over) => Object.assign({ enabled: true, status: status(), preview: null, jobs: [], detail: null, results: null, busy: false, error: '', notice: '', form: { model: 'qwen3.5:9b', minutes: 30, maxOutputTokens: 1024 } }, over || {});
const has = (html, action) => new RegExp('data-hg="' + action + '"').test(html);
const detail = (j, results) => view.panelHtml(st({ jobs: [j], detail: j, results: results || null }));

module.exports = async (t) => {
  const off = view.settingsCardHtml(st({ enabled: false, status: null }));
  t.ok('hosted-gpu view: off shows only the switch', has(off, 'toggle') && !has(off, 'check') && !has(off, 'pick') && !/checked/.test(off));
  t.ok('hosted-gpu view: on shows the panel inside the card', has(view.settingsCardHtml(st()), 'check'));

  const hostile = view.panelHtml(st({
    error: EVIL, notice: EVIL, status: status({ problem: EVIL, owner: EVIL }), preview: { sourceId: 's', sourceName: EVIL, prompts: [EVIL] },
    jobs: [job({ sourceName: EVIL })], detail: job({ state: 'FAILED', target: 'kaggle', error: EVIL, log: EVIL, prompts: [EVIL], remoteStatus: EVIL }),
    results: { partial: true, results: { gpus: [EVIL], answers: [{ index: 0, text: EVIL, outputTokens: 1, seconds: 1, cutOff: true }] } }
  }));
  t.ok('hosted-gpu view: hostile text is never markup', !hostile.includes('<img'));
  t.ok('hosted-gpu view: and is shown as text', hostile.includes('&lt;img src=x onerror=alert(1)&gt;'));

  const unknown = view.panelHtml(st({ status: status({ signIn: 'unknown', cliVersion: null, owner: null, quota: null, quotaReadAt: null }) }));
  t.ok('hosted-gpu view: unknown values say unknown', (unknown.match(/unknown/g) || []).length >= 4);
  t.doesNotMatch('hosted-gpu view: no invented quota', unknown, /hours left/);
  t.match('hosted-gpu view: quota with the time it was read', view.panelHtml(st()), /27\.78 hours left[\s\S]*2026-11-27 00:00/);
  t.match('hosted-gpu view: signed out shows the command', view.panelHtml(st({ status: status({ signIn: 'needed' }) })), /kaggle auth login/);

  const preview = view.panelHtml(st({ preview: { sourceId: 's', sourceName: 'p.json', prompts: ['first', 'second'] } }));
  t.ok('hosted-gpu view: every prompt is shown before preparing', preview.includes('first') && preview.includes('second') && has(preview, 'prepare'));
  t.match('hosted-gpu view: an unavailable model cannot be chosen', preview, /<option value="gpt-oss:20b"[^>]*disabled/);

  const prepared = detail(job());
  t.ok('hosted-gpu view: a prepared job offers submit, local run, discard', has(prepared, 'submit') && has(prepared, 'local') && has(prepared, 'discard'));
  t.ok('hosted-gpu view: ... with its prompts on screen', prepared.includes('hello prompt'));
  t.ok('hosted-gpu view: no submit without the prompts shown', !has(detail(job({ prompts: [] })), 'submit'));
  for (const state of ['QUEUED', 'RUNNING', 'DOWNLOADING']) {
    const h = detail(job({ state, target: 'kaggle', owner: 'someone', slug: 'codesovereign-job-01234567' }));
    t.ok('hosted-gpu view: no submit and no cancel for a ' + state + ' Kaggle job', !has(h, 'submit') && !has(h, 'cancel') && !has(h, 'delete') && /cannot be cancelled/.test(h) && has(h, 'open'));
  }
  const localRun = detail(job({ state: 'RUNNING', target: 'local' }));
  t.ok('hosted-gpu view: a local run can be cancelled', has(localRun, 'cancel') && !has(localRun, 'open'));
  t.ok('hosted-gpu view: an unclear submission can be marked failed', has(detail(job({ state: 'SUBMIT_UNKNOWN', target: 'kaggle' })), 'resolve'));
  const done = detail(job({ state: 'COMPLETED', target: 'kaggle', owner: 'someone', slug: 'codesovereign-job-01234567' }), { partial: false, results: { gpus: ['Tesla T4'], answers: [{ index: 0, text: 'fine', outputTokens: 1, seconds: 1, cutOff: false }] } });
  t.ok('hosted-gpu view: a finished job', has(done, 'export') && has(done, 'open') && has(done, 'delete') && has(done, 'local') && done.includes('Tesla T4'));
  t.doesNotMatch('hosted-gpu view: nothing called partial or cut off when it is not', done, /Partial results|cut off/);
  const part = detail(job({ state: 'FAILED', target: 'kaggle', partial: true }), { partial: true, results: { gpus: [], answers: [{ index: 0, text: 'x', outputTokens: 1, seconds: 1, cutOff: true }] } });
  t.ok('hosted-gpu view: partial and cut-off answers are labelled', /Partial results/.test(part) && /cut off/.test(part));
  t.match('hosted-gpu view: a test double is never presented as real', detail(job({ state: 'COMPLETED', target: 'kaggle', testDouble: true })), /test double/);
  t.match('hosted-gpu view: warns before switching off with an active job', view.panelHtml(st({ status: status({ activeJobId: ID }) })), /keep running on Kaggle/);

  const root = path.join(__dirname, '..', 'dist');
  const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  t.ok('hosted-gpu: scripts are in the page, view first', index.indexOf('hostedgpu/view.js') > 0 && index.indexOf('hostedgpu/view.js') < index.indexOf('app.hostedgpu.js'));
  const app = fs.readFileSync(path.join(root, 'app.hostedgpu.js'), 'utf8');
  t.ok('hosted-gpu app: talks only to the hostedGpu bridge', app.includes('window.desktop.hostedGpu') && !/\bfetch\(|XMLHttpRequest|eval\(/.test(app));
};
