'use strict';

// Invoked only after an explicit remote deletion request. Never retry the confirmation.
(function(root){
  const matchesDelete = /^(?:delete(?: chat| conversation)?|xóa|xoá|xóa cuộc trò chuyện|xoá cuộc trò chuyện)$/;
  async function run({doc,item,deadline,openItemMenu,findConversations,available,visible,labels,waitUntil,waitForDialogClose,dialogSelector}){
    const dialogs=()=>[...doc.querySelectorAll(dialogSelector)].filter(visible);
    if(dialogs().length)throw Error('Close the existing Gemini dialog before deleting a chat.');
    const target=()=>findConversations(doc).find(c=>c.id===item.id);
    const menu=await openItemMenu(item,doc,deadline,true);
    const current=target();
    if(!current || current.link!==item.link || current.title!==item.title)
      throw Error('The selected conversation changed before deletion.');
    const buttons=scope=>[...scope.querySelectorAll('button,[role="button"],[role="menuitem"],[data-test-id="delete-button"],[tabindex="0"]')]
      .filter(el=>available(el) && labels(el).some(label=>matchesDelete.test(label)));
    let scope=menu.renameAction?.parentElement || menu;
    let actions=[];
    for(let depth=0;scope && depth<4 && scope!==doc.body;depth++,scope=scope.parentElement){
      actions=buttons(scope);
      if(actions.length || !menu.renameAction || scope.matches('[role="menu"],.cdk-overlay-pane,.mat-mdc-menu-panel'))break;
    }
    if(actions.length!==1 || dialogs().length)throw Error('Cannot identify a unique Delete action for this chat.');
    actions[0].click();
    const dialog=await waitUntil(()=>dialogs().length===1 && dialogs()[0], Math.min(deadline,Date.now()+2200));
    if(!dialog)throw Error('Gemini did not open the delete confirmation.');
    const confirm=await waitUntil(()=>{
      const choices=buttons(dialog);
      return choices.length===1 && choices[0];
    },Math.min(deadline,Date.now()+1200));
    if(!confirm || dialogs().length!==1 || !item.link.isConnected)
      throw Error('Could not verify the Delete confirmation button.');
    confirm.click();
    await waitForDialogClose(dialog,deadline);
    const removed=await waitUntil(()=>!item.link.isConnected && !target(),Math.min(deadline,Date.now()+2000));
    if(!removed)throw Error('Could not verify conversation deletion.');
    return {deleted:true,id:item.id,title:item.title};
  }
  root.GeminiEditDeleteChat={run};
})(globalThis);
