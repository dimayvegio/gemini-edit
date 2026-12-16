'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {contributes}=require('../extensions/vscode/package.json');
test('editor menu visibility settings are independent and preserve existing defaults',()=>{
  const props=contributes.configuration.properties;
  const menu=contributes.menus['editor/context'];
  const keys=new Set();
  for(const {command,when} of menu){
    const key='geminiEdit.visibility.editorMenu.'+command.split('.')[1];
    assert.ok(when.includes('config.geminiEdit.visibility.editorMenu.enabled'));
    assert.ok(when.includes('config.'+key));
    assert.equal(props[key].default,true);
    keys.add(key);
  }
  assert.equal(keys.size,8);
  for(const id of ['editorIcon','explorerAttach','lightbulb.enabled','editorMenu.enabled']){
    assert.equal(props['geminiEdit.visibility.'+id].default,true);
  }
});
test('chat is registered as a secondary sidebar webview with a settings shortcut',()=>{
  const container=contributes.viewsContainers.secondarySidebar.find(c=>c.id==='geminiEditSidebar');
  const view=contributes.views[container.id][0];
  assert.equal(view.type,'webview');
  assert.equal(view.id,'geminiEdit.chatView');
  assert.ok(contributes.menus['view/title'].some(m=>m.when==='view == '+view.id && m.command==='geminiEdit.configureVisibility'));
});
test('Gemini star is available in the editor navigation group even without a file',()=>{
  const action=contributes.menus['editor/title'].find(m=>m.command==='geminiEdit.openChat');
  assert.equal(action.when,'config.geminiEdit.visibility.editorIcon');
  assert.equal(action.group,'navigation@0.1');
  const icon=contributes.commands.find(c=>c.command===action.command).icon;
  assert.equal(icon,'logo.svg');
  assert.ok(require('node:fs').existsSync(require('node:path').join(__dirname,'../extensions/vscode',icon)));
});
