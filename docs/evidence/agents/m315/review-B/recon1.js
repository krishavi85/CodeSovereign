const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const ops=require('C:/RecoveredProjects/CodeSovereign-mind-m315/agents/sovereignmind/broker/fileops.js');
const fwd=(p)=>p.split(String.fromCharCode(92)).join('/');
const KEY='k'.repeat(32), OTHER='z'.repeat(32);
const tag=(k,n)=>crypto.createHmac('sha256',k).update('m37-tmp|'+n).digest('hex').slice(0,12);
const name=(k,n)=>'.m37-'+n+'-'+tag(k,n)+'.tmp';
const base=fs.mkdtempSync(path.join(os.tmpdir(),'m315rc-'));
const rb=fwd(fs.realpathSync.native(base)); const ws=rb+'/ws', out=rb+'/outside';
fs.mkdirSync(ws+'/sub',{recursive:true}); fs.mkdirSync(out);
const old=new Date(Date.now()-3600e3);
const mk=(p,c='x')=>{fs.writeFileSync(p,c); fs.utimesSync(p,old,old);};
mk(out+'/'+name(KEY,'111111111111'),'OUTSIDE victim (valid name, outside)');
fs.symlinkSync(out,ws+'/jct','junction');                     // junction into outside
mk(ws+'/sub/'+name(KEY,'222222222222'),'orphan in sub');       // legit orphan
mk(ws+'/sub/'+name(OTHER,'333333333333'),'other key');         // another installation
mk(ws+'/sub/'+name(KEY,'444444444444').replace('.tmp','.TMP'),'upper ext');
mk(ws+'/sub/'+name(KEY,'555555555555').toUpperCase(),'uppercase whole');
mk(ws+'/sub/'+('.m37-666666666666-'+tag(KEY,'666666666666').slice(0,11)+'.tmp'),'truncated tag');
mk(ws+'/sub/'+('.m37-777777777777-'+tag(KEY,'777777777777')+'0.tmp'),'long tag');
mk(ws+'/sub/'+name(KEY,'888888888888').replace('m37','m3\u0037'),'lookalike');
mk(ws+'/sub/'+name(KEY,'99999999999\u0430'),'cyrillic a in nonce');
// a victim user file hard-linked under a valid name (attacker who can see one valid name and has write access in the workspace)
mk(ws+'/important.txt','USER DATA that must survive');
fs.linkSync(ws+'/important.txt',ws+'/sub/'+name(KEY,'aaaaaaaaaaaa'));
fs.utimesSync(ws+'/important.txt',old,old);
// a directory that has a valid temp name
fs.mkdirSync(ws+'/'+name(KEY,'bbbbbbbbbbbb')); mk(ws+'/'+name(KEY,'bbbbbbbbbbbb')+'/'+name(KEY,'cccccccccccc'),'inside dir named like temp');
const rep=ops.reconcileTemps({workspace:ws,tempKey:KEY,dryRun:false,maxBytes:1000});
console.log(JSON.stringify({removed:rep.removed.map(r=>fwd(r.path).replace(ws,'')+' ['+r.kind.slice(0,20)+']'),kept:rep.kept.map(k=>fwd(k.path).replace(ws,'')+' : '+k.why),truncated:rep.truncated},null,1));
console.log('outside victim still there:',fs.existsSync(out+'/'+name(KEY,'111111111111')));
console.log('important.txt content:',fs.readFileSync(ws+'/important.txt','utf8'));
