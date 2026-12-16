'use strict';

const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { requestAuthorization } = require('../../extensions/vscode/src/auth');

async function run() {
  const temp = process.env.GEMINI_EDIT_TEST_DIR;
  const report = (value) => fs.writeFileSync(path.join(temp, 'results.json'), JSON.stringify(value));
  const previousClipboard = await vscode.env.clipboard.readText();
  try {
    const extension = vscode.extensions.getExtension('gemini-edit-local.gemini-edit');
    assert.ok(extension, 'The extension was not discovered.');
    const api = await extension.activate();
    assert.ok(api.getStatus().port, 'The bridge did not start.');
    await vscode.commands.executeCommand('geminiEdit.openChat');
    assert.ok(api.getStatus().chatInSidebar, 'Chat did not resolve as a sidebar WebviewView');
    let pairing = '';
    for (let attempt=0;attempt<3;attempt++) {
      await vscode.commands.executeCommand('geminiEdit.pair');
      pairing = await vscode.env.clipboard.readText();
      if (pairing.startsWith('gemini-edit:')) break;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    assert.ok(pairing.startsWith('gemini-edit:'),'Pairing code unavailable on clipboard');
    const connection = JSON.parse(Buffer.from(pairing.slice('gemini-edit:'.length), 'base64url'));
    const request = async (route, body) => {
      const response = await fetch(`http://127.0.0.1:${connection.port}${route}`, { method: 'POST', headers: { Authorization: requestAuthorization(connection.token, 'POST', route, JSON.stringify(body)), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: response.status, data: await response.json() };
    };
    const stage = async (id, text) => {
      const delivery = await request(`/v1/jobs/${id}/delivery`, { tabId: 42, url: 'https://gemini.google.com/app/test' });
      assert.equal(delivery.status, 200);
      const response = await request(`/v1/jobs/${id}/response`, { deliveryId: delivery.data.delivery.id, tabId: 42, url: 'https://gemini.google.com/app/test', text });
      assert.equal(response.status, 200, JSON.stringify(response.data));
    };
    const captureAndSend = async (instruction) => {
      const id = await vscode.commands.executeCommand('geminiEdit.edit', instruction);
      assert.ok(id, 'Prompt was captured.');
      assert.ok(!api.getStatus().jobs.some(job => job.id === id), 'Unapproved prompt must remain outside the bridge.');
      await vscode.commands.executeCommand('geminiEdit.sendPrompt');
      assert.ok(api.getStatus().jobs.some(job => job.id === id), 'Reviewed prompt was queued.');
      return id;
    };
    const filename = path.join(temp, 'workspace/example.js');
    const original = 'const greeting = "old";\n';
    fs.writeFileSync(filename, original);
    const document = await vscode.workspace.openTextDocument(filename);
    let editor = await vscode.window.showTextDocument(document);
    const start = original.indexOf('"old"');
    function select() { editor.selection = new vscode.Selection(document.positionAt(start), document.positionAt(start + 5)); }
    select();
    await vscode.commands.executeCommand('geminiEdit.addContext');
    assert.equal(api.getStatus().attachments, 1);
    const id = await captureAndSend('Replace the greeting.');
    assert.ok(id);
    assert.equal(api.getStatus().jobs.find((job) => job.id === id).sendRequested, true, 'Submitting a VS Code prompt must request Gemini Send.');
    assert.match(api.getStatus().jobs.find((job) => job.id === id).prompt, /READ-ONLY attachment/);
    await stage(id, '"new"');
    await vscode.commands.executeCommand('geminiEdit.openSource');
    assert.equal(vscode.window.activeTextEditor.document.uri.toString(), document.uri.toString());
    assert.equal(document.getText(vscode.window.activeTextEditor.selection), '"old"');
    await vscode.commands.executeCommand('geminiEdit.nextDiff');
    assert.equal(new URLSearchParams(vscode.window.activeTextEditor.document.uri.query).get('id'), id);
    assert.equal(document.getText(), original, 'A proposal must not edit the file.');
    assert.equal(vscode.window.activeTextEditor.document.uri.scheme, 'gemini-edit');
    await vscode.commands.executeCommand('geminiEdit.accept');
    assert.equal(document.getText(), 'const greeting = "new";\n');
    assert.equal(api.getStatus().jobs.find((job) => job.id === id).status, 'applied');
    await vscode.window.showTextDocument(document,{preview:false});
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    assert.equal(vscode.window.activeTextEditor.document.uri.toString(),document.uri.toString());
    await vscode.commands.executeCommand('undo',document.uri);
    for(let i=0;i<40&&document.getText()!==original;i++)await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(document.getText(), original, 'Accept must support Undo.');

    editor = await vscode.window.showTextDocument(document);
    select();
    const rejectedId = await captureAndSend('Try a different greeting.');
    await stage(rejectedId, '"rejected"');
    const rejectedUri = vscode.window.activeTextEditor.document.uri;
    await vscode.commands.executeCommand('geminiEdit.reject');
    assert.equal(document.getText(), original);
    assert.equal(api.getStatus().jobs.find((job) => job.id === rejectedId).status, 'rejected');

    editor = await vscode.window.showTextDocument(document);
    select();
    const separateId = await captureAndSend('A separate proposal.');
    await stage(separateId, '"separate"');
    await vscode.commands.executeCommand('geminiEdit.accept', rejectedUri);
    assert.equal(document.getText(), original, 'An old diff must never accept a different proposal.');
    assert.equal(api.getStatus().jobs.find((job) => job.id === separateId).status, 'review');
    await vscode.commands.executeCommand('geminiEdit.reject');

    editor = await vscode.window.showTextDocument(document);
    select();
    const staleId = await captureAndSend('Change it again.');
    const delivery = await request(`/v1/jobs/${staleId}/delivery`, { tabId: 42, url: 'https://gemini.google.com/app/test' });
    // Opening the chat can dispose the original editor while the document stays open.
    const newerWork = new vscode.WorkspaceEdit();
    newerWork.insert(document.uri, new vscode.Position(0, 0), '// newer work\n');
    assert.equal(await vscode.workspace.applyEdit(newerWork), true);
    const stale = await request(`/v1/jobs/${staleId}/response`, { deliveryId: delivery.data.delivery.id, tabId: 42, url: 'https://gemini.google.com/app/test', text: '"bad"' });
    assert.equal(stale.status, 409);
    assert.equal(api.getStatus().jobs.find((job) => job.id === staleId).status, 'stale');
    assert.equal(document.getText(), '// newer work\n' + original);

    editor = await vscode.window.showTextDocument(document);
    const end = document.positionAt(document.getText().length);
    editor.selection = new vscode.Selection(end, end);
    const insertId = await captureAndSend('Add a comment.');
    await document.save();
    assert.equal(api.getStatus().jobs.find(job => job.id === insertId).status, 'pending', 'Saving identical editor contents must not cancel the request.');
    await stage(insertId, '// inserted\n');
    await vscode.commands.executeCommand('geminiEdit.accept');
    assert.equal(document.getText(), '// newer work\n' + original + '// inserted\n');

    // Continue entirely from the browser after accepting a selection whose
    // replacement changed its length. The next diff must use the new range.
    editor = await vscode.window.showTextDocument(document);
    const prefix = '// newer work\n' + original;
    editor.selection = new vscode.Selection(document.positionAt(prefix.length), document.positionAt(document.getText().length));
    const browserStartId = await captureAndSend('Rewrite the trailing comment.');
    await stage(browserStartId, '// a much longer accepted comment\n');
    await vscode.commands.executeCommand('geminiEdit.accept');
    assert.equal(document.getText(), prefix + '// a much longer accepted comment\n');
    const parent = api.getStatus().jobs.find((job) => job.id === browserStartId);
    const followup = await request('/v1/import', { sourceJobId: parent.id, deliveryId: parent.delivery.id, tabId: 42, url: 'https://gemini.google.com/app/test',
      text: '// browser follow-up\n', responseKey: 'browser-turn-1:0', chatRequestId: browserStartId });
    assert.equal(followup.status, 200, JSON.stringify(followup.data));
    assert.notEqual(followup.data.job.id, browserStartId);
    assert.equal(followup.data.job.chatRequestId, browserStartId);
    assert.equal(document.getText(), prefix + '// a much longer accepted comment\n', 'A browser follow-up must still require accepting its diff.');
    await vscode.commands.executeCommand('geminiEdit.accept');
    assert.equal(document.getText(), prefix + '// browser follow-up\n', 'The full accepted range must be replaced without leaving old trailing characters.');
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    assert.equal(vscode.window.activeTextEditor.document.uri.toString(),document.uri.toString());
    await vscode.commands.executeCommand('undo',document.uri);
    assert.equal(document.getText(), prefix + '// a much longer accepted comment\n');
    const staleFollowup = await request('/v1/import', { sourceJobId: followup.data.job.id, deliveryId: followup.data.job.delivery.id, tabId: 42,
      url: 'https://gemini.google.com/app/test', text: '// must not overwrite the undo\n', responseKey: 'browser-turn-2:0' });
    assert.equal(staleFollowup.status, 409, 'An undo must invalidate the saved continuation snapshot.');

    // Import code from a chat that has never received a VS Code prompt. The
    // explicit one-shot target command avoids an interactive picker in tests.
    editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(document.positionAt(prefix.length), document.positionAt(document.getText().length));
    await vscode.commands.executeCommand('geminiEdit.setTarget');
    const direct = await request('/v1/import', { tabId: 42, url: 'https://gemini.google.com/app/direct-chat', text: '// direct Gemini prompt\n', responseKey: 'direct-turn:0' });
    assert.equal(direct.status, 200, JSON.stringify(direct.data));
    assert.equal(direct.data.job.chatRequestId, null);
    assert.equal(direct.data.job.origin, 'gemini');
    assert.equal(document.getText(), prefix + '// a much longer accepted comment\n');
    await vscode.commands.executeCommand('geminiEdit.accept');
    assert.equal(document.getText(), prefix + '// direct Gemini prompt\n');
    await vscode.commands.executeCommand('geminiEdit.clearContext');
    assert.equal(api.getStatus().attachments, 0);
    editor=await vscode.window.showTextDocument(document);
    const beforeInline=document.getText();
    const sample='const a = 1;\n// stable\nconst b = 2;\n';
    assert.ok(await editor.edit(edit=>edit.insert(document.positionAt(beforeInline.length),sample)));
    editor.selection=new vscode.Selection(document.positionAt(beforeInline.length),document.positionAt(document.getText().length));
    const inlineId=await captureAndSend('Update both constants');
    await stage(inlineId,sample.replace('1','3').replace('2','4'));
    await vscode.commands.executeCommand('geminiEdit.inlineReview');
    assert.equal(vscode.window.activeTextEditor.document.uri.toString(),document.uri.toString());
    // The editor may cancel read-only providers while refreshing diagnostics or settings.
    async function queryProvider(...args){
      for(let attempt=0;;attempt++){
        try{return await vscode.commands.executeCommand(...args);}
        catch(error){
          if(error.name!=='Canceled' || attempt>=3)throw error;
          await new Promise(resolve=>setTimeout(resolve,150));
        }
      }
    }
    const originalVersion=document.version;
    const lenses=await queryProvider('vscode.executeCodeLensProvider',document.uri,50);
    const undoLenses=lenses.filter(l=>l.command?.command==='geminiEdit.undoHunk');
    assert.equal(undoLenses.length,2);
    assert.equal(lenses.filter(l=>l.command?.command==='geminiEdit.keepHunk').length,2);
    assert.equal(document.getText(),beforeInline+sample,'Inline preview must leave the source untouched');
    await vscode.commands.executeCommand('geminiEdit.nextDiff');
    assert.equal(vscode.window.activeTextEditor.document.uri.scheme,'gemini-edit');
    const inlineDiff = vscode.window.activeTextEditor.document;
    await vscode.commands.executeCommand('geminiEdit.closeInline',inlineId);
    assert.equal(document.version,originalVersion);
    await vscode.commands.executeCommand('geminiEdit.inlineReview');
    const keepLens=lenses.find(l=>l.command?.command==='geminiEdit.keepHunk');
    await vscode.commands.executeCommand(keepLens.command.command,...keepLens.command.arguments);
    const pendingLenses=await queryProvider('vscode.executeCodeLensProvider',document.uri,50);
    const reopen=pendingLenses.find(l=>l.command?.command==='geminiEdit.reopenHunk');
    assert.match(reopen.command.title,/Kept .*pending apply .*1\/2 reviewed/);
    assert.equal(document.version,originalVersion);
    await vscode.commands.executeCommand(reopen.command.command,...reopen.command.arguments);
    assert.equal((await queryProvider('vscode.executeCodeLensProvider',document.uri,50)).filter(l=>l.command?.command==='geminiEdit.keepHunk').length,2);
    await vscode.commands.executeCommand(undoLenses[1].command.command,...undoLenses[1].command.arguments);
    assert.equal(document.version,originalVersion);
    assert.equal(document.getText(),beforeInline+sample);
    const kept=beforeInline+sample.replace('1','3');
    for(let i=0;i<50 && inlineDiff.getText()!==kept;i++)await new Promise(resolve=>setTimeout(resolve,30));
    assert.equal(inlineDiff.getText(),kept,'An open Full diff reflects rejected blocks');
    await vscode.commands.executeCommand('geminiEdit.applySelected');
    assert.equal(document.getText(),kept);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await vscode.commands.executeCommand('undo',document.uri);
    assert.equal(document.getText(),beforeInline+sample);
    await vscode.commands.executeCommand('redo',document.uri);
    assert.equal(document.getText(),kept);
    await vscode.commands.executeCommand('undo',document.uri);
    assert.equal(document.getText(),beforeInline+sample);
    await document.save();
    editor=await vscode.window.showTextDocument(document);
    editor.selection=new vscode.Selection(0,0,0,5);
    await vscode.commands.executeCommand('geminiEdit.editInChat');
    assert.ok(api.getStatus().chatInSidebar);
    assert.ok(!vscode.window.tabGroups.all.some(group=>group.tabs.some(tab=>tab.label==='Gemini Edit Chat')));
    const config=vscode.workspace.getConfiguration('geminiEdit',document.uri);
    const quickActions=async()=>await queryProvider('vscode.executeCodeActionProvider',document.uri,editor.selection);
    assert.ok((await quickActions()).some(action=>action.title.includes('Explain with Gemini')));
    await config.update('visibility.lightbulb.explain',false,vscode.ConfigurationTarget.Workspace);
    const filtered=await quickActions();
    assert.ok(!filtered.some(action=>action.title.includes('Explain with Gemini')));
    assert.ok(filtered.some(action=>action.title.includes('Refactor with Gemini')));
    await config.update('visibility.lightbulb.enabled',false,vscode.ConfigurationTarget.Workspace);
    assert.ok(!(await quickActions()).some(action=>action.title.includes('with Gemini')));
    assert.ok(vscode.window.visibleTextEditors.some(e=>e.document===document),'Quick edit keeps the source visible.');
    await vscode.commands.executeCommand('geminiEdit.attachFile',document.uri);
    const {createEditorSecurity}=require('../../extensions/vscode/src/editor-security');
    const security=createEditorSecurity({vscode});
    const root=vscode.workspace.workspaceFolders[0].uri.toString();
    const created=security.newTarget(root,'generated.js');
    const edit=new vscode.WorkspaceEdit();
    const text='// Tiếng Việt\nexport const answer = 42;\n';
    security.addCreation(edit,{...created,proposal:{text}});
    assert.equal(fs.existsSync(created.canonicalPath),false);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.equal(fs.readFileSync(created.canonicalPath,'utf8'),text);
    assert.throws(()=>security.checkNew(created),/already exists/);
    const {makeConversation,prepareResult}=require('../../extensions/vscode/src/conversation');
    const initial=document.getText();
    const target={uri:document.uri.toString(),canonicalPath:security.assertFile(document.uri),
      filename:'example.js',language:'javascript',fullText:initial,selectedText:initial,
      version:document.version,start:0,end:initial.length,eol:'\n'};
    const group=makeConversation({kind:'agent',instruction:'Update and create files',targets:[target],createRoot:root});
    const snapshot=doc=>({uri:doc.uri.toString(),version:doc.version,text:doc.getText()});
    const {children}=await prepareResult(group,{format:'json',text:JSON.stringify({summary:'mixed',edits:[
      {id:'F1',content:'export const updated = true;'}, {create:'new-folder/lib/second.js',content:text}
    ]})},()=>snapshot(document),name=>security.newTarget(root,name));
    const bridge={jobs:new Map(children.map(job=>[job.id,job])),changed(){}};
    const batch=createEditorSecurity({vscode:{workspace:vscode.workspace,Uri:vscode.Uri,Range:vscode.Range,
      WorkspaceEdit:vscode.WorkspaceEdit,window:{showInformationMessage(){},showQuickPick:async items=>items[0],showWarningMessage:async(msg,opts,button)=>button}},
      requireBridge:()=>bridge,preview:async()=>{},documentSnapshot:snapshot});
    await batch.reviewBatch(children);
    await batch.applyBatch();
    assert.equal(document.getText(),'export const updated = true;');
    assert.equal(fs.readFileSync(children[1].canonicalPath,'utf8'),text);
    assert.ok(children.every(job=>job.status==='applied'));
    await document.save();
    fs.writeFileSync(children[1].canonicalPath,'external changes');
    await assert.rejects(batch.checkpoints.restore(),/changed since/);
    assert.equal(document.getText(),'export const updated = true;');
    fs.writeFileSync(children[1].canonicalPath,text);
    await batch.checkpoints.restore();
    assert.equal(document.getText(),initial);
    assert.equal(fs.existsSync(children[1].canonicalPath),false);
    await document.save();
    // Only the isolated workspace created by scripts/test-vscode.js is used.
    const cwd=path.join(temp,'workspace');
    for(const key of JSON.parse(process.env.GEMINI_EDIT_TEST_EMPTY_CONFIG||'[]')){
      if(/^GIT_CONFIG_VALUE_\d+$/.test(key))process.env[key]??='';
    }
    assert.equal(path.relative(cwd,vscode.workspace.workspaceFolders[0].uri.fsPath),'');
    const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd,windowsHide:true,encoding:'utf8'});
    git('init','-q');
    git('config','user.name','Gemini Test');
    git('config','user.email','test@example.invalid');
    git('config','commit.gpgSign','false');
    git('config','core.hooksPath',path.join(cwd,'no-hooks'));
    git('add','--','generated.js');
    const views=new Map(), subscriptions=[];
    const terminal=require('../../extensions/vscode/src/terminal').createTerminalActions({
      workspace:vscode.workspace,Uri:vscode.Uri,EventEmitter:vscode.EventEmitter,
      window:{createTerminal:options=>vscode.window.createTerminal(options),
        showTextDocument:async()=>assert.match([...views.values()][0],/generated.js/),
        showInformationMessage:async()=> 'Enter commit message',
        showInputBox:async()=> 'Isolated test commit',showWarningMessage:async()=> 'Commit staged'}
    },{subscriptions},views,{fire(){}});
    await terminal.commit();
    assert.equal(git('log','-1','--format=%s').trim(),'Isolated test commit');
    assert.equal(git('ls-tree','--name-only','HEAD').trim(),'generated.js');
    for(const disposable of subscriptions)disposable.dispose();
    report({ ok: true });
  } catch (error) { report({ ok: false, error: error.stack || error.message }); throw error; }
  finally { await vscode.env.clipboard.writeText(previousClipboard); }
}

module.exports = { run };
