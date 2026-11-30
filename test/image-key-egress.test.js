'use strict';
/* A key and a prompt go to OpenAI only when OpenAI is the chosen provider. Seen live: with a local Ollama model selected
 * ("openai_compat", which merely contains "openai"), making an image posted the prompt and the configured key to api.openai.com.
 * The same would have sent an OpenRouter, Groq or Together key there. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load() {
  const store = {}, calls = [], cfg = {};
  const win = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    addEventListener() {}, setTimeout, clearTimeout, setInterval, clearInterval, Event: function Event() {}, MouseEvent: function MouseEvent() {},
    document: { createElement: () => ({ style: {}, appendChild() {}, click() {}, remove() {}, addEventListener() {} }), body: { appendChild() {} }, readyState: 'complete', addEventListener() {}, getElementById: () => null },
    fetch: async (url, o) => { calls.push({ url: String(url), headers: (o && o.headers) || {} }); return { ok: false, status: 401, text: async () => '{}' }; },
    S: { agentPrompt: '', agentChat: [], agentRuns: [], agentQuestions: [] }
  };
  win.window = win;
  const ctx = vm.createContext(win);
  for (const f of ['vendor/acorn.js', 'engine.js', 'engine.plugins.js', 'engine.llm.js', 'engine.loop.js', 'engine.orchestra.js', 'engine.runtime.js', 'engine.work.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'dist', f), 'utf8'), ctx, { filename: f });
  }
  win.Engine.LLM.getConfig = () => Object.assign({}, cfg);
  return { E: win.Engine, calls, set: (c) => { for (const k of Object.keys(cfg)) delete cfg[k]; Object.assign(cfg, c); } };
}

module.exports = async (t) => {
  const { E, calls, set } = load();
  const outside = async (config) => {
    set(config);
    calls.length = 0;
    const r = await E.Image.generate('a secret product idea', { path: '/assets/x' });
    return { r, sent: calls.filter((c) => !/^https?:\/\/(127\.0\.0\.1|localhost)/.test(c.url)) };
  };

  for (const [name, config] of [
    ['a local Ollama server (placeholder key)', { providerId: 'openai_compat', baseUrl: 'http://127.0.0.1:11434', apiKey: 'ollama', enabled: true }],
    ['another OpenAI-compatible service', { providerId: 'openai_compat', baseUrl: 'https://openrouter.ai/api', apiKey: 'sk-or-real', enabled: true }],
    ['OpenAI-compatible with no address', { providerId: 'openai_compat', baseUrl: '', apiKey: 'sk-other', enabled: true }],
    ['OpenAI chosen but pointed at another address', { providerId: 'openai', baseUrl: 'https://proxy.example', apiKey: 'sk-x', enabled: true }],
    ['OpenAI chosen with a leftover local address', { providerId: 'openai', baseUrl: 'http://127.0.0.1:11434', apiKey: 'sk-x', enabled: true }],
    ['an address that only starts like OpenAI', { providerId: 'openai', baseUrl: 'https://api.openai.com.evil.example', apiKey: 'sk-x', enabled: true }],
    ['the model switched off', { providerId: 'openai', apiKey: 'sk-x', enabled: false }]
  ]) {
    const got = await outside(config);
    t.equal('image: nothing is sent outside for ' + name, got.sent.length, 0);
    t.ok('image: a local placeholder is still made for ' + name, got.r && got.r.ok === true && got.r.live !== true);
  }
  for (const config of [{ providerId: 'openai', apiKey: 'sk-real', enabled: true }, { providerId: 'openai', baseUrl: 'https://api.openai.com/', apiKey: 'sk-real', enabled: true }]) {
    const got = await outside(config);
    t.ok('image: OpenAI itself is still used when it is the chosen provider', got.sent.length === 1 && got.sent[0].url === 'https://api.openai.com/v1/images/generations'
      && got.sent[0].headers.Authorization === 'Bearer sk-real');
  }
};
