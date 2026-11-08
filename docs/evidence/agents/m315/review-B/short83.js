const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const ops=require('C:/RecoveredProjects/CodeSovereign-mind-m315/agents/sovereignmind/broker/fileops.js');
const fwd=(p)=>p.split(String.fromCharCode(92)).join('/');
const base=fs.mkdtempSync(path.join(os.tmpdir(),'m315s83-'));
const rb=fwd(fs.realpathSync.native(base)); const ws=rb+'/ws';
fs.mkdirSync(ws+'/Longfoldername',{recursive:true});
fs.writeFileSync(ws+'/Longfoldername/report.txtx','ORIGINAL (a type the allowlist does not permit)');
fs.writeFileSync(ws+'/Longfoldername/longfilename.txt','LONGTXT');
const dir=cp.spawnSync('cmd',['/c','dir','/x',ws.split('/').join(String.fromCharCode(92))+String.fromCharCode(92)+'Longfoldername'],{encoding:'utf8'}).stdout;
console.log(dir.split('\n').filter(l=>/REPORT|LONGFI|LONGFO/i.test(l)).join('\n'));
const m=dir.match(/(\S+~\d\.\S*)\s+report\.txtx/i); const alias=m&&m[1]; console.log('alias of report.txtx:',alias);
const m2=dir.match(/(\S+~\d\.\S*)\s+longfilename\.txt/i); console.log('alias of longfilename.txt:',m2&&m2[1]);
function tryw(p,mode){ try{ const r=ops.safeWrite({workspace:ws,path:p,content:'NEW-CONTENT',mode,maxBytes:1000,extensions:['.txt'],tempKey:'k'.repeat(32)}); return 'OK '+r.path;}catch(e){return 'ERR '+e.code+' stage='+e.stage+' '+e.message.slice(0,80);} }
if(alias){ console.log('overwrite via alias',alias,'=>',tryw('Longfoldername/'+alias,'overwrite')); console.log('report.txtx now:',fs.readFileSync(ws+'/Longfoldername/report.txtx','utf8')); }
// 8.3 alias of the FOLDER
const fa=(dir.match(/(\S+~\d)\s+Longfoldername/i)||[])[1];
const pdir=cp.spawnSync('cmd',['/c','dir','/x',ws.split('/').join(String.fromCharCode(92))],{encoding:'utf8'}).stdout; const falias=(pdir.match(/(\S+~\d)\s+Longfoldername/i)||[])[1]; console.log('folder alias:',falias);
if(falias) console.log('create via folder alias =>',tryw(falias+'/new.txt','create'), '| files:',fs.readdirSync(ws+'/Longfoldername').join(','));
// case differences, trailing dot/space, ADS
for (const [p,mode] of [['LONGFOLDERNAME/LONGFILENAME.TXT','overwrite'],['Longfoldername/longfilename.txt.','overwrite'],['Longfoldername/longfilename.txt ','overwrite'],['Longfoldername/longfilename.txt::$DATA','overwrite'],['Longfoldername/longfilename.txt:ads.txt','create'],['Longfoldername./x.txt','create'],['Longfoldername/../Longfoldername/n2.txt','create']]) console.log(JSON.stringify(p).padEnd(52),mode.padEnd(10),tryw(p,mode));
console.log('final listing',fs.readdirSync(ws+'/Longfoldername').join(','));
