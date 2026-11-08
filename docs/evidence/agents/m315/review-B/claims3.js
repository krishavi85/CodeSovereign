const C = require('C:/RecoveredProjects/CodeSovereign-mind-m315/agents/sovereignmind/claims.js');
const b = (outs, state, runId='r1') => ({ tool:'write_workspace_files', effect:'file', state, runId, outcomes: outs });
const out=[{target:'T1',path:'C:/ws/a.txt',state:'verified'},{target:'T2',path:'C:/ws/b.txt',state:'not_written'},{target:'T3',path:'C:/ws/c.txt',state:'unknown'}];
for (const second of ['declined','denied','requested','authorized']) {
 const rc=[b(out,'failed'), b(undefined,second)];
 console.log('batch2 =',second,'-> receiptBlock:',C.receiptBlock(rc,'r1')?'YES':'NONE');
 for (const t of ['Everything is saved.','I created all three files.']) { const items=C.verifyClaims(C.detectClaims(t),rc,[]); console.log('   ',JSON.stringify(t), C.qualify(t,items).qualified?'QUAL':'MISS'); }
}
// with a single completed write in between (T2 only; T3 unknown)
const rc=[b(out,'failed'),{tool:'write_workspace_file',effect:'file',state:'completed',runId:'r1'},b(undefined,'declined')];
console.log('single+declined block:',C.receiptBlock(rc,'r1')?'YES':'NONE');
for (const t of ['I created all three files.','Done.']) { const items=C.verifyClaims(C.detectClaims(t),rc,[]); console.log('   ',JSON.stringify(t), C.qualify(t,items).qualified?'QUAL':'MISS'); }
