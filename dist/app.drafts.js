/* app.drafts.js — unsaved editor text, per file, and a Save that does not silently overwrite a newer version.
   S.ideBuffer is the open file's text, S.ideBase the file's content that text started from. Switching files keeps unsaved text in
   S.ideDrafts. Nothing here writes a file by itself. */
(function () {
  'use strict';
  function S() { return window.S; }
  function FS() { return window.Engine.FS; }
  function drafts() { return S().ideDrafts || (S().ideDrafts = {}); }

  function stash() {
    var s = S();
    if (s.ideFile && s.ideDirty) drafts()[s.ideFile] = { text: s.ideBuffer, base: s.ideBase };
  }
  function select(p) {
    stash();
    var s = S(), d = drafts()[p];
    s.ideFile = p;
    if (d) { s.ideBuffer = d.text; s.ideBase = d.base; s.ideDirty = true; delete drafts()[p]; return; }
    s.ideBuffer = FS().read(p) || ''; s.ideBase = s.ideBuffer; s.ideDirty = false;
  }
  // paths with text that is not in the file yet
  function names() {
    var s = S(), out = Object.keys(drafts());
    if (s.ideDirty && s.ideFile && out.indexOf(s.ideFile) < 0) out.push(s.ideFile);
    return out;
  }
  // path -> latest text, for saving everything
  function latest() {
    var s = S(), out = {};
    Object.keys(drafts()).forEach(function (p) { out[p] = drafts()[p].text; });
    if (s.ideDirty && s.ideFile) out[s.ideFile] = s.ideBuffer;
    return out;
  }
  function clear() { var s = S(); s.ideDrafts = {}; s.ideDirty = false; }
  function saved(p, text) {
    var s = S();
    delete drafts()[p];
    if (s.ideFile === p) { s.ideBase = text; if (s.ideBuffer === text) s.ideDirty = false; }
  }

  // Writes o.text to o.path. Asks first when the file changed since the text was started (a run rewrote it) or, in a real folder,
  // when the copy on disk is not the one the app knows (another program changed it). Returns true at once when there is nothing to
  // ask; otherwise a promise of whether it wrote.
  function save(o) {
    var s = S();
    var base = s.ideFile === o.path ? s.ideBase : (drafts()[o.path] || {}).base;
    var known = FS().read(o.path);
    var rewritten = typeof base === 'string' && known !== null && known !== base && known !== o.text;
    function done() { o.write(o.path, o.text); saved(o.path, o.text); return true; }
    if (!rewritten && !o.disk) return done();
    var reason = Promise.resolve(rewritten ? o.path + ' was changed after you started editing it.' : null);
    if (!rewritten && o.disk) {
      reason = o.disk(o.path).then(function (onDisk) {
        if (onDisk === known || onDisk === o.text) return null;
        return o.path + ' was changed on disk by another program.';
      }, function () { return o.path + ' could not be read from disk, so it may have been changed by another program.'; });
    }
    return reason.then(function (why) {
      if (!why) return done();
      return Promise.resolve(o.confirm(why + ' Saving replaces that version with yours.')).then(function (ok) { return ok ? done() : false; });
    });
  }

  window.CSDrafts = { select: select, stash: stash, names: names, latest: latest, clear: clear, save: save };
})();
