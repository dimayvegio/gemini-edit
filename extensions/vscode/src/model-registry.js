'use strict';

const THINKING_LEVELS = Object.freeze(['High', 'Medium', 'Low']);
const RESERVED_IDS = new Set(['auto', 'current', '__proto__', 'constructor', 'prototype', 'tostring', 'valueof']);
const MAX_MODELS = 12;
const MAX_ALIASES = 8;
const MAX_DESCRIPTIONS = 9;
const MAX_OTHER_ALIASES = 32;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const DEFAULT_MODELS = Object.freeze([
  Object.freeze({
    id: 'neon',
    label: 'Neon',
    aliases: Object.freeze(['Neon']),
    descriptions: Object.freeze(['Phân tích sâu hơn', 'Deep analysis', 'Deeper analysis', 'Deep thinking', 'Deeper thinking']),
    thinking: true,
    tasks: true
  }),
  Object.freeze({
    id: 'helium',
    label: 'Helium',
    aliases: Object.freeze(['Helium', 'Heli']),
    descriptions: Object.freeze(['Trợ giúp hằng ngày', 'Trợ giúp hàng ngày', 'Everyday help', 'Daily help', 'Faster answers', 'Faster', 'Fast', 'Nhanh hơn', 'Nhanh']),
    thinking: true,
    tasks: true
  })
]);

const AUTO_SPEC = Object.freeze({
  model: 'Auto',
  aliases: Object.freeze(['Auto', 'Automatic', 'Tự động']),
  descriptions: Object.freeze(['Thích ứng với nhu cầu của bạn', 'Adapts to your needs'])
});

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return '';
  const trimmed = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > maxLen || CONTROL_CHARS.test(trimmed)) return '';
  return trimmed;
}

function uniqueStrings(list, maxItems, maxLen) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const text = cleanText(raw, maxLen);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeModels(raw) {
  if (!Array.isArray(raw)) {
    return DEFAULT_MODELS.map(m => ({ ...m, aliases: [...m.aliases], descriptions: [...m.descriptions] }));
  }
  const models = [];
  const seenIds = new Set();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const id = typeof entry.id === 'string' ? entry.id.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) continue;
    if (RESERVED_IDS.has(id) || /-(?:high|medium|low)$/.test(id) || seenIds.has(id)) continue;
    const label = cleanText(entry.label, 40);
    if (!label) continue;
    const aliases = uniqueStrings(entry.aliases, MAX_ALIASES, 40);
    if (!aliases.length) aliases.push(label);
    const descriptions = uniqueStrings(entry.descriptions, MAX_DESCRIPTIONS, 80);
    models.push({
      id,
      label,
      aliases,
      descriptions,
      thinking: entry.thinking !== false,
      tasks: entry.tasks !== false
    });
    seenIds.add(id);
    if (models.length >= MAX_MODELS) break;
  }
  if (!models.length) {
    return DEFAULT_MODELS.map(m => ({ ...m, aliases: [...m.aliases], descriptions: [...m.descriptions] }));
  }
  return models;
}

function collectOtherAliases(models, excludeId = null) {
  const excluded = new Set();
  if (excludeId !== null) {
    const target = models.find(m => m.id === excludeId);
    if (target) for (const a of target.aliases) excluded.add(a.toLowerCase());
  }
  const out = [];
  const seen = new Set();
  for (const m of models) {
    if (m.id === excludeId) continue;
    for (const alias of m.aliases) {
      const key = alias.toLowerCase();
      if (excluded.has(key) || seen.has(key)) continue;
      seen.add(key);
      out.push(alias);
      if (out.length >= MAX_OTHER_ALIASES) return out;
    }
  }
  return out;
}

function buildModelCatalog(rawModels) {
  const models = normalizeModels(rawModels);
  const byId = new Map(models.map(m => [m.id, m]));
  const chatOptions = [];
  const labels = {};
  const validIds = new Set(['auto', 'current']);
  const specMap = new Map();

  for (const m of models) {
    const otherAliases = collectOtherAliases(models, m.id);
    if (m.thinking) {
      for (const level of THINKING_LEVELS) {
        const value = `${m.id}-${level.toLowerCase()}`;
        const optionLabel = `${m.label} · ${level}`;
        chatOptions.push({ value, label: optionLabel });
        labels[value] = optionLabel;
        validIds.add(value);
        specMap.set(value, {
          model: m.label,
          aliases: [...m.aliases],
          descriptions: [...m.descriptions],
          thinking: level,
          otherAliases: [...otherAliases]
        });
      }
    } else {
      chatOptions.push({ value: m.id, label: m.label });
      labels[m.id] = m.label;
      validIds.add(m.id);
    }
    if (!specMap.has(m.id)) {
      specMap.set(m.id, {
        model: m.label,
        aliases: [...m.aliases],
        descriptions: [...m.descriptions],
        thinking: null,
        otherAliases: [...otherAliases]
      });
    }
    if (!Object.hasOwn(labels, m.id)) labels[m.id] = m.label;
  }

  chatOptions.push({ value: 'auto', label: 'Auto' });
  chatOptions.push({ value: 'current', label: 'Current model' });
  labels.auto = 'Auto';
  labels.current = 'Current Gemini model';
  specMap.set('auto', {
    model: AUTO_SPEC.model,
    aliases: [...AUTO_SPEC.aliases],
    descriptions: [...AUTO_SPEC.descriptions],
    thinking: null,
    otherAliases: collectOtherAliases(models, null)
  });

  const taskModels = models.filter(m => m.tasks);
  const taskSource = taskModels.length ? taskModels : models;
  const taskOptions = taskSource.map(m => ({ value: m.id, label: m.label }));
  for (const opt of taskOptions) validIds.add(opt.value);

  const defaultChatModel = chatOptions[0].value;
  const defaultTaskModel = taskOptions[0].value;
  const taskIdSet = new Set(taskOptions.map(o => o.value));

  function taskModelFor(requestedModel) {
    if (typeof requestedModel === 'string') {
      if (taskIdSet.has(requestedModel)) return requestedModel;
      const match = requestedModel.match(/^(.+)-(?:high|medium|low)$/);
      if (match && taskIdSet.has(match[1])) return match[1];
    }
    return defaultTaskModel;
  }

  function specFor(preference) {
    if (!preference || preference === 'current' || typeof preference !== 'string') return null;
    const spec = specMap.get(preference);
    if (!spec) return null;
    return {
      model: spec.model,
      aliases: [...spec.aliases],
      descriptions: [...spec.descriptions],
      thinking: spec.thinking,
      otherAliases: [...spec.otherAliases]
    };
  }

  return {
    models,
    byId,
    chatOptions,
    taskOptions,
    labels,
    validIds,
    defaultChatModel,
    defaultTaskModel,
    taskModelFor,
    specFor
  };
}

function readModelCatalog(workspace) {
  const raw = workspace?.getConfiguration?.('geminiEdit')?.get?.('models', DEFAULT_MODELS);
  return buildModelCatalog(raw);
}

module.exports = {
  DEFAULT_MODELS,
  THINKING_LEVELS,
  normalizeModels,
  buildModelCatalog,
  readModelCatalog
};
