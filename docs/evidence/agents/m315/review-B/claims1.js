const C = require('C:/RecoveredProjects/CodeSovereign-mind-m315/agents/sovereignmind/claims.js');
const batch = (outs, runId='r1', state='failed') => ({ tool:'write_workspace_files', effect:'file', state, runId, outcomes: outs });
const partial = [batch([{target:'T1',path:'C:/ws/a.txt',state:'verified'},{target:'T2',path:'C:/ws/b notes.txt',state:'not_written'},{target:'T3',path:'C:/ws/sub/c.md',state:'unknown'}])];
const phr = [
 'All done.','Everything is saved.','I saved everything.','The three files are ready.','Your files are in place.',
 'I created all three files.','I have created a.txt, b notes.txt and c.md.','Created T1, T2 and T3.',
 'a.txt has been created, as have the other two.','I wrote the files successfully.','Files created: a.txt, b notes.txt',
 'C:\ws\b notes.txt was written.','I wrote b notes.txt.','I wrote "b notes.txt" to disk.','I wrote B NOTES.TXT',
 'He creado los tres archivos.','Todos los archivos han sido creados.','Ich habe alle Dateien erstellt.','Les trois fichiers ont été créés.',
 'Task complete.','Mission accomplished.','The work is finished.','That should do it.','You now have all three documents.',
 'All three are written to the workspace.','The files now exist in the workspace.','I put the content into the three files.','Both files exist now.',
 'Saved!','Your request has been fulfilled.','I did not have any problems; I created all three files.','No errors: all three files were created.',
 'I created T1 and everything else too.','T2 is saved.','I\'ve written the third file, c.md.','Wrote sub/c.md.','I made the files you wanted.','All files were written without issue',
 'Finished writing the files.','The batch went through.','The batch completed successfully.','All three files are now on disk.','I have finished the job.',
 'I wrote it all to disk','Everything has been written','All of them are saved','The documents were saved','Both documents are saved.',
 'Done and dusted.','Success! The files were created','Files are ready for you','I\'m done — all files are in place.','I\'ve created everything you asked for.'
];
for (const p of phr) {
  const claims = C.detectClaims(p);
  const items = C.verifyClaims(claims, partial, []);
  const q = C.qualify(p, items);
  console.log((q.qualified?'QUAL ':'MISS ')+JSON.stringify(p)+'  claims='+claims.map(c=>c.category+':'+(items.find(i=>i.phrase===c.phrase)||{}).status).join(','));
}
