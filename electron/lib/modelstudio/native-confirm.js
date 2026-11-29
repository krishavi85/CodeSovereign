'use strict';
/* The native approval dialog, written to FAIL CLOSED. A grant is returned only when ALL of these hold:
 *   - the application window exists, is visible and is not minimised (otherwise the dialog is not even shown: an unobserved dialog is a denial);
 *   - the dialog returned a well-formed answer: the "Approve" button (index 0) AND the "I have read these exact settings" box ticked;
 *   - the answer did not arrive faster than a person can read it (minDwellMs): an instant click is treated as a script, not a decision;
 *   - the dialog was not closed, did not time out (an AbortSignal closes it after timeoutMs) and did not throw.
 * Everything else (Deny, Esc, the close button, a timeout, an error, an odd result, a hidden window) is a denial.
 * Every call returns evidence (dialog id, times, button, checkbox, outcome) and never any secret or the dialog text.
 * `dialog` and `getWindow` are injected so the behaviour is testable; main.js passes Electron's dialog and the app window. There is no
 * environment variable, flag or fallback that approves: the only configurable value is a SHORTER timeout. */
const crypto = require('crypto');

const DEFAULT_TIMEOUT_MS = 120000;
const DEFAULT_MIN_DWELL_MS = 600;
const CHECKBOX = 'I have read these exact settings and approve them';

function createNativeConfirm({ dialog, getWindow, now, timeoutMs, minDwellMs }) {
  const clock = now || Date.now;
  const limit = Math.max(1000, Math.min(DEFAULT_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));   // may only be made shorter
  const dwell = minDwellMs == null ? DEFAULT_MIN_DWELL_MS : Math.max(0, Number(minDwellMs) || 0);

  return async function confirm(o) {
    const dialogId = 'dlg_' + crypto.randomBytes(6).toString('hex');
    const ev = { source: 'native_dialog', dialogId, shownAt: null, answeredAt: null, elapsedMs: null, response: null, checkbox: null, outcome: null, timeoutMs: limit, minDwellMs: dwell };
    const deny = (outcome) => { ev.outcome = outcome; return { granted: false, evidence: ev }; };
    let win = null;
    try { win = getWindow && getWindow(); } catch (_) { win = null; }
    try { if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return deny('window_unavailable'); } catch (_) { return deny('window_unavailable'); }

    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, limit);
    const t0 = clock(); ev.shownAt = new Date(t0).toISOString();
    let r;
    try {
      // the abort signal asks Electron to close the dialog; the race makes the denial independent of whether it actually does
      const shown = dialog.showMessageBox(win, { type: 'question', noLink: true, title: o.title, message: o.message, detail: o.detail, buttons: ['Approve', 'Deny'], defaultId: 1, cancelId: 1, checkboxLabel: CHECKBOX, checkboxChecked: false, signal: ac.signal });
      const expire = new Promise((resolve) => ac.signal.addEventListener('abort', () => resolve({ __timeout: true })));
      r = await Promise.race([shown, expire]);
      if (r && r.__timeout) { shown.catch(() => {}); timedOut = true; }
    } catch (_) {
      clearTimeout(timer); const t1 = clock(); ev.answeredAt = new Date(t1).toISOString(); ev.elapsedMs = t1 - t0;
      return deny(timedOut ? 'timeout' : 'error');
    }
    clearTimeout(timer);
    const t1 = clock(); ev.answeredAt = new Date(t1).toISOString(); ev.elapsedMs = t1 - t0;
    if (timedOut) return deny('timeout');
    if (!r || typeof r !== 'object' || !Number.isInteger(r.response) || typeof r.checkboxChecked !== 'boolean') return deny('bad_result');
    ev.response = r.response; ev.checkbox = r.checkboxChecked;
    if (r.response !== 0) return deny('denied_or_closed');           // Deny, Esc and the close button all map to index 1
    if (r.checkboxChecked !== true) return deny('no_checkbox');
    if (ev.elapsedMs < dwell) return deny('too_fast');
    ev.outcome = 'approved';
    return { granted: true, evidence: ev };
  };
}

module.exports = { createNativeConfirm, DEFAULT_TIMEOUT_MS, DEFAULT_MIN_DWELL_MS, CHECKBOX };
