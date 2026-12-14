'use strict';
// Extension-test mode uses in-memory storage. Run a disposable development
// extension in a real, isolated profile twice to exercise SecretStorage.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-edit-restart-'));
const dev=path.join(dir,'dev'),workspace=path.join(dir,'workspace');
fs.cpSync(path.join(root,'extensions/vscode'),dev,{recursive:true});
fs.mkdirSync(path.join(workspace,'.vscode'),{recursive:true});
fs.writeFileSync(path.join(workspace,'.vscode/settings.json'),JSON.stringify({'geminiEdit.port':19373}));
const manifest=require(path.join(dev,'package.json'));
manifest.main='./probe.js';
fs.writeFileSync(path.join(dev,'package.json'),JSON.stringify(manifest));
fs.copyFileSync(path.join(root,'tests/vscode/restart.js'),path.join(dev,'probe.js'));
const env={...process.env};
delete env.ELECTRON_RUN_AS_NODE;
for(const phase of ['seed','restore']){
  const result=spawnSync(process.env.VSCODE_PATH||'code',[
    '--wait','--new-window','--disable-extensions','--skip-welcome','--skip-release-notes','--disable-workspace-trust',
    '--user-data-dir',path.join(dir,'user'),'--extensions-dir',path.join(dir,'extensions'),
    '--extensionDevelopmentPath='+dev,workspace
  ],{env,timeout:60000,encoding:'utf8',maxBuffer:16*1024*1024});
  const report=path.join(dir,phase+'.json');
  if(result.error||result.status||!fs.existsSync(report)||!JSON.parse(fs.readFileSync(report)).ok){
    console.error(result.error||'Failed '+phase,dir,fs.existsSync(report)?fs.readFileSync(report,'utf8'):result.stderr?.slice(-300));
    process.exitCode=1;break;
  }
  console.log('PASS VS Code restart '+phase);
}
if(!process.exitCode)fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
