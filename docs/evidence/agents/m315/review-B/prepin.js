// swap of the target folder (and of an ancestor) for a junction in the window BEFORE the pin is placed (hooks.beforePin), and between pin and temp (hooks.beforeTemp)
const fs=require('fs'),path=require('path'),os=require('os');
const ops=require('C:/RecoveredProjects/CodeSovereign-mind-m315/agents/sovereignmind/broker/fileops.js');
const fwd=(p)=>p.split(String.fromCharCode(92)).join('/');
function run(label, hookName, victim, mode){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'m315pp-'));
  const rb=fwd(fs.realpathSync.native(base)); const ws=rb+'/ws', out=rb+'/outside';
  fs.mkdirSync(ws+'/a/b',{recursive:true}); fs.mkdirSync(out+'/b',{recursive:true});
  if(mode==='overwrite'){ fs.writeFileSync(ws+'/a/b/f.txt','old'); fs.writeFileSync(out+'/b/f.txt','OUTSIDE-OLD'); }
  const swap=()=>{ const v=ws+victim; fs.renameSync(v,v+'_moved'); fs.symlinkSync(victim==='/a'?out:out+'/b', v, 'junction'); };
  let res;
  try{ const r=ops.safeWrite({workspace:ws,path:'a/b/f.txt',content:'approved',mode,maxBytes:1000,extensions:['.txt'],tempKey:'k'.repeat(32),hooks:{[hookName]:()=>{ try{swap();}catch(e){ console.log('   swap blocked:',e.code); } }}}); res='OK '+(r.path); }
  catch(e){ res='ERR '+e.code+' stage='+e.stage; }
  const list=(d)=>{ try{return fs.readdirSync(d).join(',')}catch(_){return '-'} };
  console.log(label.padEnd(34),mode.padEnd(10),res);
  console.log('     outside/b:',list(out+'/b'),'| outside:',list(out),'| outside f.txt:',fs.existsSync(out+'/b/f.txt')?fs.readFileSync(out+'/b/f.txt','utf8'):'none','| ws/a/b real:',list(ws+'/a/b'),'| moved:',list(ws+(victim==='/a'?'/a_moved/b':'/a/b_moved')));
}
for(const m of ['create','overwrite']){
  run('beforePin: swap target folder','beforePin','/a/b',m);
  run('beforePin: swap ancestor','beforePin','/a',m);
  run('beforeTemp: swap target folder','beforeTemp','/a/b',m);
  run('beforeTemp: swap ancestor','beforeTemp','/a',m);
}
