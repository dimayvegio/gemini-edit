'use strict';
const {isConversation} = require('./conversation');

function historyParents(jobs) {
  return [...new Set([...jobs.values()].flatMap(job => isConversation(job) ? [job.id] : job.agentParentId ? [job.agentParentId] : []))];
}
function historyEntries(jobs, parents) {
  const selected = new Set(parents);
  return [...jobs.values()].filter(job => (isConversation(job) && selected.has(job.id)) || (job.agentParentId && selected.has(job.agentParentId)));
}
function removeHistory(bridge, parents, forgetSnapshots = () => {}) {
  const entries = historyEntries(bridge.jobs, parents);
  if (entries.some(job => job.status === 'applying')) throw new Error('Wait for the file edit to finish before clearing history.');
  const ids = new Set(entries.map(job => job.id));
  // Invalidate captured review references before removing their jobs.
  for (const job of entries) {
    if (['pending', 'delivered'].includes(job.status)) job.status = 'cancelled';
    if (job.status === 'review') job.status = 'rejected';
    bridge.jobs.delete(job.id);
  }
  forgetSnapshots(ids);
  if (ids.size) bridge.changed();
  return ids.size;
}
async function deleteConversation(bridge,sessions,id,expectedUrl,remote,forget,current=()=>true){
  if(remote){
    // Force an actual encrypted write while local history is still intact.
    const pairing=bridge.auth?.token;
    const original=sessions.get(id);
    if(await bridge.persistDeletion?.(true)!==true)
      throw Error('Encrypted storage unavailable. Chat kept. Check storage or choose Delete in VS Code only.');
    if(pairing!==bridge.auth?.token || !current() || sessions.get(id)!==original)
      throw Error('Chat or pairing changed. No deletion requested.');
  }
  const item=sessions.get(id);
  const jobs=[...bridge.jobs.values()].filter(j=>j.sessionId===id);
  if(item.url!==expectedUrl || jobs.some(j=>j.status==='delivered' || (remote && ['pending','tool-confirm'].includes(j.status))))
    throw Error('Chat changed or has an active request. Finish or cancel it before deleting.');
  if(remote && (!expectedUrl || item.uncertain || bridge.sessionRoutes.get(id)!==expectedUrl ||
    bridge.remoteDeletions.length>=30 || bridge.remoteDeletions.some(r=>r.url===expectedUrl)))
    throw Error('Cannot verify the chat or deletion queue. No deletion was requested.');
  const parents=historyParents(new Map(jobs.map(j=>[j.id,j])));
  removeHistory(bridge,parents,forget);
  sessions.remove(id);
  if(remote && !bridge.queueRemoteDelete(expectedUrl,id,item.anchor))throw Error('Local chat removed. Gemini deletion not queued.');
  return parents;
}
module.exports = {deleteConversation,historyParents, historyEntries, removeHistory};
