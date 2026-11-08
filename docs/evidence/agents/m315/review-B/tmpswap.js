// Attack: while the pin is held, a same-user process deletes the (unlocked) temp file and puts its own object in that name.
// Variants: hardlink to an outside file, symlink to an outside file. Create mode publishes via link(tmp,target), overwrite via rename(tmp,target).
const fs=require('fs'),path=require('path'),os=require('os');
const ops=require('C:/RecoveredProjects/CodeSovereign-mind-m315/agents/sovereignmind/broker/fileops.js');
const fwd=(p)=>p.split(String.fromCharCode(92)).join('/');
function run(variant, mode){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'m315sw-'));
  const rb=fwd(fs.realpathSync.native(base)); const ws=rb+'/ws', out=rb+'/outside';
  fs.mkdirSync(ws+'/d',{recursive:true}); fs.mkdirSync(out);
  fs.writeFileSync(out+'/secret.txt','OUTSIDE-CONTENT');
  if(mode==='overwrite') fs.writeFileSync(ws+'/d/f.txt','old');
  let res;
  try{
    const r=ops.safeWrite({workspace:ws,path:'d/f.txt',content:'approved',mode,maxBytes:1000,extensions:['.txt'],tempKey:'k'.repeat(32),hooks:{beforeCommit:(tmp)=>{
      fs.unlinkSync(tmp);
      if(variant==='hardlink') fs.linkSync(out+'/secret.txt',tmp);
      else if(variant==='symlink') fs.symlinkSync(out+'/secret.txt',tmp,'file');
      else if(variant==='dirlink') fs.symlinkSync(out,tmp,'junction');
    }}}); res='OK '+JSON.stringify(r);
  }catch(e){res='ERR '+e.code+' stage='+e.stage+' ('+e.message.slice(0,90)+')';}
  let st=null; try{st=fs.lstatSync(ws+'/d/f.txt');}catch(_){}
  console.log(variant.padEnd(9),mode.padEnd(10),res,'| target now:',st?(st.isSymbolicLink()?'SYMLINK':st.isFile()?'file nlink='+st.nlink+' content='+fs.readFileSync(ws+'/d/f.txt','utf8'):'dir'):'absent','| outside intact:',fs.readFileSync(out+'/secret.txt','utf8'));
}
for(const v of ['hardlink','symlink','dirlink']) for(const m of ['create','overwrite']) { try{run(v,m)}catch(e){console.log(v,m,'setup fail',e.code,e.message)} }
