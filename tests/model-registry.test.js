'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_MODELS, normalizeModels, buildModelCatalog, readModelCatalog } = require('../extensions/vscode/src/model-registry');
const { makeConversation } = require('../extensions/vscode/src/conversation');
const { publicJob } = require('../extensions/vscode/src/model');

test('DEFAULT_MODELS keeps Neon and Helium with current Chat and Tasks layout', () => {
  const catalog = buildModelCatalog(DEFAULT_MODELS);
  assert.deepEqual(catalog.models.map(m => m.id), ['neon', 'helium']);
  assert.deepEqual(catalog.chatOptions.map(o => o.value), [
    'neon-high', 'neon-medium', 'neon-low',
    'helium-high', 'helium-medium', 'helium-low',
    'auto', 'current'
  ]);
  assert.deepEqual(catalog.taskOptions.map(o => o.value), ['neon', 'helium']);
  assert.equal(catalog.defaultChatModel, 'neon-high');
  assert.equal(catalog.defaultTaskModel, 'neon');
  assert.deepEqual(catalog.specFor('helium-high'), {
    model: 'Helium',
    aliases: ['Helium', 'Heli'],
    descriptions: ['Trợ giúp hằng ngày', 'Trợ giúp hàng ngày', 'Everyday help', 'Daily help', 'Faster answers', 'Faster', 'Fast', 'Nhanh hơn', 'Nhanh'],
    thinking: 'High',
    otherAliases: ['Neon']
  });
  assert.equal(catalog.specFor('current'), null);
  assert.equal(catalog.specFor(null), null);
});

test('custom models normalize safely, skip invalid/reserved entries, and build specs', () => {
  const raw = [
    { id: 'auto', label: 'Bad Auto' },
    { id: '__proto__', label: 'Proto' },
    { id: 'foo-high', label: 'Suffix reserved' },
    { id: 'argon', label: 'Argon', aliases: ['Argon', 'Ar', 'argon'], descriptions: ['Fast reasoning'], thinking: true, tasks: true },
    { id: 'flash', label: 'Flash', aliases: ['Flash'], thinking: false, tasks: false },
    { id: 'argon', label: 'Duplicate' },
    { id: 'bad\nid', label: 'Bad ID' },
    { id: 'ctrl', label: 'Bad\u0007Label' }
  ];
  const catalog = buildModelCatalog(raw);
  assert.deepEqual(catalog.models.map(m => m.id), ['argon', 'flash']);
  assert.deepEqual(catalog.chatOptions.map(o => o.value), [
    'argon-high', 'argon-medium', 'argon-low', 'flash', 'auto', 'current'
  ]);
  assert.deepEqual(catalog.taskOptions.map(o => o.value), ['argon']);
  assert.equal(catalog.taskModelFor('argon-medium'), 'argon');
  assert.equal(catalog.taskModelFor('flash'), 'argon');
  assert.deepEqual(catalog.specFor('argon-low'), {
    model: 'Argon',
    aliases: ['Argon', 'Ar'],
    descriptions: ['Fast reasoning'],
    thinking: 'Low',
    otherAliases: ['Flash']
  });
  assert.deepEqual(catalog.specFor('flash'), {
    model: 'Flash',
    aliases: ['Flash'],
    descriptions: [],
    thinking: null,
    otherAliases: ['Argon', 'Ar']
  });
  assert.equal(catalog.specFor('neon-high'), null);
});

test('empty or invalid model configs fall back cleanly to defaults', () => {
  assert.deepEqual(normalizeModels(null).map(m => m.id), ['neon', 'helium']);
  assert.deepEqual(normalizeModels([]).map(m => m.id), ['neon', 'helium']);
  assert.deepEqual(normalizeModels([{ id: 'auto', label: 'Nope' }]).map(m => m.id), ['neon', 'helium']);
  const catalog = readModelCatalog({ getConfiguration: () => ({ get: () => [{ id: 'krypton', label: 'Krypton', thinking: false, tasks: true }] }) });
  assert.deepEqual(catalog.models.map(m => m.id), ['krypton']);
  const job = makeConversation({ kind: 'chat', instruction: 'Test', requestedModel: 'krypton', modelCatalog: catalog });
  assert.equal(job.requestedModel, 'krypton');
  assert.deepEqual(publicJob(job).requestedModelSpec, {
    model: 'Krypton',
    aliases: ['Krypton'],
    descriptions: [],
    thinking: null,
    otherAliases: []
  });
});

test('tasks fallback to all models when every configured model disables tasks', () => {
  const catalog = buildModelCatalog([{ id: 'solo', label: 'Solo', thinking: true, tasks: false }]);
  assert.deepEqual(catalog.taskOptions.map(o => o.value), ['solo']);
  assert.equal(catalog.defaultTaskModel, 'solo');
});
test('manifest and registry ship the same Helium descriptions',()=>{
  const defaults=require('../extensions/vscode/package.json').contributes.configuration.properties['geminiEdit.models'].default;
  assert.deepEqual(defaults,DEFAULT_MODELS);
  assert.ok(buildModelCatalog(defaults).specFor('helium').descriptions.includes('Nhanh'));
});
