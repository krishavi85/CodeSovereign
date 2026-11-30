'use strict';
/* leave-guard.js — before the window closes or reloads: let queued file writes finish, and ask when unsaved work would be lost.
   The page's beforeunload stops the unload (dist/desktop/desktop-persist.js); this decides what happens next. */
const WAIT_MS = 15000;

function within(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_res, rej) => { timer = setTimeout(() => rej(new Error('no answer')), ms); })])
    .finally(() => clearTimeout(timer));
}

function install(win, dialog) {
  let closing = false, busy = false;
  const run = (js) => win.webContents.executeJavaScript(js);

  async function decide(close) {
    let state;
    try { state = await within(run('window.CSPersist ? window.CSPersist.leaveState() : { unsaved: [] }'), WAIT_MS); }
    catch (_) { state = { unsaved: ['The window did not answer, so recent changes may not be saved or on disk.'] }; }
    if (state.unsaved.length) {
      const r = await dialog.showMessageBox(win, {
        type: 'warning', noLink: true,
        message: (close ? 'Close' : 'Reload') + ' and lose unsaved work?',
        detail: state.unsaved.join('\n'),
        buttons: ['Keep working', (close ? 'Close' : 'Reload') + ' and lose it'],
        defaultId: 0, cancelId: 0
      });
      if (r.response !== 1) return;
    }
    try { await within(run('window.CSPersist && window.CSPersist.allowLeave()'), WAIT_MS); }
    catch (_) { win.destroy(); return; }   // a page that cannot answer cannot be asked again
    if (close) win.close(); else win.webContents.reload();
  }

  win.on('close', () => { closing = true; });
  win.webContents.on('will-prevent-unload', () => {
    const close = closing;
    closing = false;
    if (busy) return;
    busy = true;
    decide(close).catch((e) => console.error('[leave-guard] ' + e.message)).finally(() => { busy = false; });
  });
}

module.exports = { install };
