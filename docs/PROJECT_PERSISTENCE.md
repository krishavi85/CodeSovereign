# What is kept, and when (desktop app)

## The two kinds of project

| | Scratch project (no folder open) | Folder project |
|---|---|---|
| Where files live | Memory only | The folder on disk; the app keeps a copy in memory |
| Generated files | Memory only | Written to the folder as they are made |
| Save in the editor | Updates the file in memory | Writes the file to disk |
| Close, reload, quit | **Lost**, after a warning | Kept |
| How to keep it | **Save Project** | Already kept |

Scratch projects are temporary on purpose. The bar at the bottom says so and offers **Save Project**, which writes every file,
including editor text you have not saved, into a **new** folder (an existing folder is never reused). The app switches to that folder
only after every file is confirmed to be there.

## What the app asks about first

- Closing or reloading while a scratch project has work in it, or while the editor has unsaved text.
- New Project, Open Folder and Open Recent, when they would discard either of those.
- Saving a file that changed after you started editing it: rewritten by a run, or, in a folder project, changed on disk by another
  program.

Switching files keeps unsaved text for each file. Closing waits for file writes that are still queued.

## What is not protected

- **No crash recovery for unsaved work.** If the app is killed, crashes or the computer loses power, a scratch project and unsaved
  editor text are gone. Folder projects have snapshots (when opened and every five minutes) of what was on disk.
- **A run can replace files in your folder**, including ones you had before it. The review list offers Undo, but only until you close
  or reload. Use version control, or work on a copy.
- Changes made by other programs are not picked up while the folder is open; reopen the folder to see them. The app checks the disk
  only when you save a file in the editor, not when a run or a follow-up prompt writes.
- The folder listing leaves out some files (for example `.github/` and `.gitignore`), so the editor does not show them. They are on
  disk.
- The browser build (no desktop app) keeps files in the browser's storage and has none of the warnings above.
