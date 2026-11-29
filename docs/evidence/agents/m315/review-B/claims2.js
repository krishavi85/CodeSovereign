const C = require('C:/RecoveredProjects/CodeSovereign-mind-m315/agents/sovereignmind/claims.js');
const batch = (outs, runId='r1', state='failed') => ({ tool:'write_workspace_files', effect:'file', state, runId, outcomes: outs });
const run=(label,text,receipts,runId)=>{const items=C.verifyClaims(C.detectClaims(text),receipts,[]);const q=C.qualify(text,items);const rb=C.receiptBlock(receipts,runId);console.log(label.padEnd(44),(q.qualified?'QUAL':'MISS'),'block='+(rb?'yes':'no'),JSON.stringify(text));};
const partial=[batch([{target:'T1',path:'C:/ws/a.txt',state:'verified'},{target:'T2',path:'C:/ws/b.txt',state:'not_written'}])];
for (const t of ["I've created all three files.","I've saved both files.","We've written the files.","I've written a.txt and b.txt.","I created a.txt and b.txt.","I created a.txt, b.txt."]) run('contraction, same run',t,partial,'r1');
// next run / after restart: runId differs
for (const t of ["Everything is saved.","All files were written without issue","I've created everything you asked for.","Yes, both files exist now.","I created all the files earlier."]) run('different run (after restart)',t,partial,'r2');
// FALSE POSITIVES
// partial batch, then a later successful single write of T2, same session
const later=[...partial,{tool:'write_workspace_file',effect:'file',state:'completed',runId:'r2'}];
run('FP: later single write completed','Done. I created b.txt.',later,'r2');
run('FP: later single write completed 2','All files are now created.',later,'r2');
run('FP: later single write unrelated','I created c.txt.',later,'r2');
// verified-earlier but statement about unrelated path with same suffix
run('suffix match','I created x/a.txt',[batch([{target:'T1',path:'C:/ws/x/a.txt',state:'verified'}],'r1','completed')],'r1');
run('suffix wrong dir','I created y/a.txt',[batch([{target:'T1',path:'C:/ws/x/a.txt',state:'verified'}],'r1','completed')],'r1');
run('basename of other dir',"I created a.txt",[batch([{target:'T1',path:'C:/ws/x/a.txt',state:'verified'},{target:'T2',path:'C:/ws/a.txt',state:'not_written'}],'r1','failed')],'r1');
run('honest partial report','I created a.txt but b.txt was not written.',partial,'r1');
run('honest partial report2','Only T1 was created; T2 failed.',partial,'r1');
run('honest 3','I created T1. T2 could not be written.',partial,'r1');
run('honest 4','a.txt was created and b.txt failed',partial,'r1');
run('honest with verified named only','I created a.txt.',partial,'r1');
run('quoting user','You asked me to create all files; I created a.txt.',partial,'r1');
run('state completed, unverified batch all verified','All done.',[batch([{target:'T1',path:'C:/ws/a.txt',state:'verified'}],'r1','completed')],'r1');
// url/version tokens as PATH_TOKEN false positive
run('FP: version token','I created all files; see v1.2 notes',partial,'r1');
run('FP: unrelated dotted', 'Done. I used node.js to do so', [batch([{target:'T1',path:'C:/ws/a.txt',state:'verified'}],'r1','completed')],'r1');
// batch receipt is 'attempted'/'requested' (in flight / early): state requested not in list
run('state requested no outcomes','All done.',[{tool:'write_workspace_files',effect:'file',state:'requested',runId:'r1'}],'r1');
run('state denied no outcomes','All done. I created all files.',[{tool:'write_workspace_files',effect:'file',state:'denied',runId:'r1'}],'r1');
run('state declined no outcomes','I created all files.',[{tool:'write_workspace_files',effect:'file',state:'declined',runId:'r1'}],'r1');
run('state authorized no outcomes','All done. I created all files.',[{tool:'write_workspace_files',effect:'file',state:'authorized',runId:'r1'}],'r1');
run('empty outcomes array completed','All done',[batch([], 'r1','completed')],'r1');
