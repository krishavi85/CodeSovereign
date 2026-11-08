const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const ops=require('C:/RecoveredProjects/CodeSovereign-mind-m315/agents/sovereignmind/broker/fileops.js');
const fwd=(p)=>p.split(String.fromCharCode(92)).join('/');
const base=fs.mkdtempSync(path.join(os.tmpdir(),'m315pin-'));
const rbase=fwd(fs.realpathSync.native(base));
const root=rbase+'/ws', gp=root+'/a', ws=gp+'/b';
fs.mkdirSync(ws,{recursive:true});
const attacker=`
const fs=require('fs');const [,ws,gp,root,base]=process.argv;const R={};
const t=(n,f)=>{try{f();R[n]='SUCCEEDED';}catch(e){R[n]=e.code}};
t('rename parent',()=>fs.renameSync(ws,ws+'_x'));
t('rename grandparent',()=>fs.renameSync(gp,gp+'_x'));
t('rename workspace root',()=>fs.renameSync(root,root+'_x'));
t('rename base tmp dir',()=>fs.renameSync(base,base+'_x'));
t('rmdir parent',()=>fs.rmdirSync(ws));
const pin=fs.readdirSync(ws).filter(n=>n.startsWith('.m37-'));
R.listing=pin.length;
for(const n of pin){t('unlink '+n.slice(0,12),()=>fs.unlinkSync(ws+'/'+n));t('rename '+n.slice(0,12),()=>fs.renameSync(ws+'/'+n,ws+'/zz'));t('open '+n.slice(0,12),()=>fs.closeSync(fs.openSync(ws+'/'+n,'r')));}
console.log(JSON.stringify(R));`;
let res;
let r; try { r=ops.safeWrite({workspace:ws,path:'f.txt',content:'hello',mode:'create',maxBytes:1000,extensions:['.txt'],tempKey:'k'.repeat(32),hooks:{beforeCommit:()=>{res=cp.spawnSync(process.execPath,['-e',attacker,ws,gp,root,rbase]).stdout.toString();}}}); 
} catch(e){ r=e.code } console.log('write result',JSON.stringify(r)); console.log('attacker results',res);
console.log('after:',fs.readdirSync(ws));
