'use strict';

function errorCounts(list) {
  const counts = new Map();
  for (const d of list || []) {
    if (d?.severity !== 0) continue;
    const msg = String(d.message || '').slice(0, 240);
    counts.set(msg, (counts.get(msg) || 0) + 1);
  }
  return counts;
}

function diffErrors(preCounts, nowList, max = 15) {
  const seenPre = preCounts instanceof Map ? preCounts : new Map();
  const nowCounts = new Map();
  const out = [];
  for (const d of nowList || []) {
    if (out.length >= max) break;
    if (d?.severity !== 0) continue;
    const msg = String(d.message || '').slice(0, 240);
    const n = (nowCounts.get(msg) || 0) + 1;
    nowCounts.set(msg, n);
    if (n <= (seenPre.get(msg) || 0)) continue;
    out.push({ line: (d.range?.start?.line ?? 0) + 1, message: msg });
  }
  return out;
}

module.exports = { errorCounts, diffErrors };
