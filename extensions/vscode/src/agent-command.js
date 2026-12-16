'use strict';
const {execFile,spawn}=require('node:child_process');

function stopTree(child){
  if(!child.pid || child.exitCode!=null || child.signalCode!=null)return;
  if(process.platform==='win32'){
    execFile('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:5000},error=>{
      if(error && child.exitCode==null && child.signalCode==null)child.kill();
    });
  }else{
    try{process.kill(-child.pid,'SIGKILL');}catch{child.kill();}
  }
}

function runTool(vscode,command,cwd,timeoutMs,launch=spawn,stop=stopTree){
  return new Promise((resolve,reject)=>{
    const child=launch(command,{cwd,shell:true,windowsHide:true,detached:process.platform!=='win32',stdio:['ignore','pipe','pipe']});
    let buffer='',settled=false,write,exit;
    function finish(code,error,terminate=false){
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      try{
        if(terminate)stop(child);
        exit?.fire(error?1:code);
      }finally{
        write?.dispose();
        exit?.dispose();
        if(error)reject(error);
        else resolve({exitCode:code,output:buffer.slice(-12000)});
      }
    }
    const timer=setTimeout(()=>finish(null,Error('Command timed out after '+timeoutMs/1000+' seconds.'),true),timeoutMs);
    child.once('error',error=>finish(null,error));
    child.once('close',(code,signal)=>{
      if(signal || code==null)finish(null,Error('Command interrupted'+(signal?' ('+signal+')':'')+'.'));
      else finish(code);
    });
    const print=text=>write?.fire(text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'').replace(/\r?\n/g,'\r\n'));
    for(const stream of [child.stdout,child.stderr]){
      stream?.setEncoding?.('utf8');
      stream?.on('data',chunk=>{
        if(settled)return;
        buffer=(buffer+chunk).slice(-24000);
        print(String(chunk));
      });
    }
    if(vscode.window?.createTerminal && vscode.EventEmitter){
      try{
        write=new vscode.EventEmitter();
        exit=new vscode.EventEmitter();
        const pty={onDidWrite:write.event,onDidClose:exit.event,
          open(){if(!settled)print('$ '+command+'\n'+buffer);},
          close(){finish(null,Error('Command cancelled.'),true);}
        };
        vscode.window.createTerminal({name:'Gemini Edit · Tool',pty}).show?.();
      }catch(error){finish(null,error,true);}
    }
  });
}
module.exports={runTool};
