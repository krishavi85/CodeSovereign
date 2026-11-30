/* desktop-persist.js — nothing leaves memory without a warning (contract: docs/PROJECT_PERSISTENCE.md).
   A scratch project (no folder open) is memory only. This file says when that holds work, offers Save Project, and holds the window
   while there are unsaved edits or writes still queued for the folder. */
(function () {
  'use strict';
  if (!window.desktop || !window.desktop.isDesktop) return;
  var D = window.desktop;
  var baseline = null, allowed = false;

  function FS() { return window.Engine.FS; }
  function toast(m, c) { try { window.toast && window.toast(m, c || '#22d3ee'); } catch (_) {} }
  function scratch() { return !(FS().__hasWorkspace && FS().__hasWorkspace()); }
  function paths() { return Object.keys(FS()._data).filter(function (p) { return FS().isFile(p); }).sort(); }
  function signature() { return JSON.stringify(paths().map(function (p) { return [p, FS().read(p)]; })); }
  // the sample a scratch project starts from is not work anyone would lose
  function markBaseline() { baseline = signature(); }
  var create = window.Engine.Proj && window.Engine.Proj.create;
  if (create) window.Engine.Proj.create = function () { var r = create.apply(this, arguments); if (scratch()) markBaseline(); return r; };
  window.addEventListener('load', function () { if (baseline === null && scratch()) markBaseline(); });

  function scratchHasWork() { return scratch() && baseline !== null && paths().length > 0 && signature() !== baseline; }

  function unsaved() {
    var out = [];
    if (scratchHasWork()) out.push('The temporary scratch project (' + paths().length + ' files) exists only in memory. Save Project writes it to a folder.');
    var edits = window.CSDrafts ? window.CSDrafts.names() : [];
    if (edits.length) out.push('Unsaved edits: ' + edits.join(', '));
    var failed = !scratch() && FS().__lastError && FS().__lastError();
    if (failed) out.push('A file could not be written to disk: ' + String(failed.message || failed));
    return out;
  }

  // Asked before an action that replaces the open project.
  function confirmDiscard() {
    var list = unsaved();
    if (!list.length) return Promise.resolve(true);
    return window.showPromptModal({ title: 'Discard unsaved work?', message: list.join(' ') + ' Continuing discards it.', confirmLabel: 'Discard and continue', showInput: false })
      .then(function (ok) { return !!ok; });
  }

  // Writes the scratch project, with the latest editor text, into a NEW folder. The project switches to it only after every file
  // is confirmed to be there.
  function saveProject() {
    if (!scratch()) { toast('This project is already a folder on disk'); return Promise.resolve(false); }
    return window.showPromptModal({ title: 'Save Project', message: 'Folder name. You choose where to create it next.', defaultValue: 'my-app', placeholder: 'my-app', confirmLabel: 'Choose folder…' })
      .then(function (name) {
        name = String(name || '').trim();
        if (!name) return false;
        return D.workspace.pickParentDir().then(function (parentDir) {
          if (parentDir === null) return false;
          var edits = window.CSDrafts ? window.CSDrafts.latest() : {};
          var files = paths().map(function (p) { return { path: p, content: Object.prototype.hasOwnProperty.call(edits, p) ? edits[p] : FS().read(p) }; });
          return D.workspace.createProject({ parentDir: parentDir, folderName: name, files: files }).then(function (res) {
            if (!res || res.ok === false) { toast('Project not saved: ' + ((res && res.error) || 'unknown error') + '. Your files are still open.', '#ef4444'); return false; }
            var there = {};
            (res.files || []).forEach(function (f) { there[f.path] = f.content; });
            // The listing leaves some files out (.github/, .gitignore, …), so anything it does not confirm is read back directly.
            var unlisted = files.filter(function (f) { return there[f.path] !== f.content; });
            var missing = [];
            var check = unlisted.reduce(function (chain, f) {
              return chain.then(function () { return D.fs.read(f.path); })
                .then(function (r) { if (!r || r.ok === false || r.content !== f.content) missing.push(f); }, function () { missing.push(f); });
            }, Promise.resolve());
            return check.then(function () {
              if (missing.length) {
                toast('Project not saved completely: ' + missing.length + ' file(s) did not reach ' + res.root + ' (first: ' + missing[0].path + '). Your files are still open.', '#ef4444');
                return false;
              }
              if (window.CSDrafts) window.CSDrafts.clear();
              window.CSDesktop.applyTree(res);
              toast('Saved ' + files.length + ' files to ' + res.root, '#34d399');
              return true;
            });
          });
        });
      }).catch(function (e) { toast('Project not saved: ' + String((e && e.message) || e) + '. Your files are still open.', '#ef4444'); return false; });
  }

  // For the main process, before the window closes or reloads: finish the queued writes, then say what would still be lost.
  function leaveState() {
    var pending = function () { return FS().__pending ? FS().__pending() : 0; };
    var drain = function () { return Promise.resolve(FS().__flush && FS().__flush()).then(function () { return pending() ? drain() : null; }); };
    return drain().then(function () { return { unsaved: unsaved() }; });
  }

  window.addEventListener('beforeunload', function (e) {
    if (allowed) return;
    if (unsaved().length || (FS().__pending && FS().__pending() > 0)) { e.preventDefault(); e.returnValue = ''; }
  });

  window.CSPersist = {
    scratch: scratch, unsaved: unsaved, confirmDiscard: confirmDiscard, saveProject: saveProject, leaveState: leaveState,
    allowLeave: function () { allowed = true; }, markBaseline: markBaseline,
    // reads the copy on disk, for the conflict check; null for a scratch project
    diskReader: function () {
      if (scratch() || !D.fs.read) return null;
      return function (p) {
        return Promise.resolve(FS().__flush()).then(function () { return D.fs.read(p); }).then(function (r) {
          if (!r || r.ok === false) throw new Error((r && r.error) || 'read failed');
          return r.content;
        });
      };
    }
  };
})();
