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
module.exports = {historyParents, historyEntries, removeHistory};
