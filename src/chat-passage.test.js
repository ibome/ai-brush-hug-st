import { normalizeBackupChats } from '../server/linghuashi-storage/backup-records.mjs';
import { passageHint, passageOptions } from './chat-passage.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindAssistantSlot, bindImageSlots, bindSmartSlot, bindingIsCurrent, isPassage } from './chat.js';
import { freePassageSlot, passageLocation, passageNumbers, passageReaderEnd, pinPassage, rememberPassage, selectedPassage } from './chat-passage.js';
import { findBoundMessage, collectAssistantContext } from './assistant-host.js';
import { buildAssistantMessages, parseAssistantResult } from './prompt-assistant.js';
import { buildReadingSnapshot } from './chat-reader.js';
import { storedAssistantPlan } from '../server/linghuashi-storage/assistant-plan.mjs';
import { checkAssistantPlan } from './assistant-lint.js';
import { selectedIllustration } from './assistant-workflow.js';

function sample() {
  const message = { mes: '旧场景\n候鸟落在灯塔。\n后文image###boats###', name: '小文', send_date: 'today', swipe_id: 0 };
  const ctx = { chatId: 'trip', chat: [{ mes: '不应发送的历史', is_user: true }, message], characterId: 0,
    characters: [{ avatar: 'w.png', data: { description: '不应发送的角色卡' } }],
    getWorldInfoPrompt() { throw Error('不应读取世界书'); } };
  return { message, ctx };
}

test('passage selection takes only checked text and anchors to the last selected line', () => {
  const rows = ['灯塔', '旧场景', '灯塔', '海面'].map((text, i) => ({ number: i + 1, text }));
  const picked = selectedPassage([rows[0], rows[2]]);
  assert.equal(picked.text, '灯塔\n灯塔');
  assert.equal(passageLocation(rows, picked.anchor), rows[2]);
  assert.equal(passageReaderEnd('灯塔\n旧场景\n灯塔\n海面', picked.anchor), '灯塔\n旧场景\n灯塔'.length);
  assert.equal(passageLocation(rows.slice(1), '第4段：旧场景'), rows[1]);
  assert.equal(passageLocation(rows, '第5段：灯塔'), null);
  assert.equal(passageReaderEnd('未找到', picked.anchor), 3);
  assert.throws(() => selectedPassage([]), /选择/);
  assert.throws(() => selectedPassage([{ number: 2, text: 'x'.repeat(32001) }]), /32000/);
});

test('passages cannot consume normal assistant or tag slots and are checked against the original swipe', async () => {
  const { ctx, message } = sample();
  const slots = await Promise.all(Array.from({length: 16}, (_, i) => bindAssistantSlot(ctx, message, i)));
  const tags = await bindImageSlots(ctx, message);
  assert.equal(new Set([...tags, ...slots].map((s) => s.binding.id)).size, 17);
  assert.equal(isPassage(slots[3].binding), false);
  assert.equal(isPassage(slots[4].binding), true);
  assert.equal(await bindSmartSlot(ctx, message, 4), null);
  assert.equal(await bindAssistantSlot(ctx, message, 16), null);
  assert.equal((await freePassageSlot((i) => slots[i], (row) => row.index <= 7)).index, 8);
  await assert.rejects(freePassageSlot((i) => slots[i], () => true), /12/);
  const entry = { ...slots[4], message, text: message.mes };
  assert.equal(await findBoundMessage(ctx, entry.binding), message);
  assert.equal(bindingIsCurrent(entry, ctx, { enabled: true }), true);
  assert.equal(bindingIsCurrent(entry, { ...ctx, chatId: 'other' }, { enabled: true }), false);
  message.swipe_id++;
  assert.equal(await findBoundMessage(ctx, entry.binding), null);
  message.swipe_id--; message.mes += '新内容';
  assert.equal(await findBoundMessage(ctx, entry.binding), null);
});

test('selected-only context keeps active profile identities, never collects other story, cards or world info', async () => {
  const { ctx, message } = sample();
  const { binding } = await bindAssistantSlot(ctx, message, 4);
  const options = { includeWorld: true, rememberState: true, includeCharacters: true };
  const context = await collectAssistantContext(ctx, options, binding, { scene: '旧草稿' }, null, { messages: [] }, '候鸟落在灯塔。');
  assert.equal(context.target, '候鸟落在灯塔。');
  assert.deepEqual(context.characterAvatars, ['w.png']);
  assert.deepEqual(context.contextSelection, { chatKey: binding.chatKey, messages: [] });
  assert.equal(context.targetBinding, binding);
  assert.deepEqual(context.drawingState, []);
  const result = buildAssistantMessages({ settings: options, operation: 'illustrate', context, input: '' });
  const text = JSON.stringify(result);
  assert.match(text, /候鸟落在灯塔/);
  assert.doesNotMatch(text, /旧场景|不应发送|后文|boats|旧草稿/);
  assert.equal((await collectAssistantContext(ctx, options, binding)).target, '');
  await assert.rejects(collectAssistantContext(ctx, options, binding, null, null, null, 'x'.repeat(32001)), /32000/);
  ctx.chatId = 'new';
  await assert.rejects(collectAssistantContext(ctx, options, binding), /原消息已变化/);
});

test('selection anchor survives a model-supplied locator, editor roundtrip and server storage', () => {
  const anchor = selectedPassage([{ text: '候鸟', number: 2 }]).anchor;
  const plan = pinPassage({ shouldDraw: true, illustrations: [{ anchor: 'wrong', positive: 'bird' }] }, anchor);
  const restored = parseAssistantResult(JSON.stringify(storedAssistantPlan(plan)), { stored: true });
  assert.equal(selectedIllustration(restored).anchor, anchor);
  assert.equal(checkAssistantPlan(restored).some((r) => r.code.startsWith('anchor')), false);
});

test('passage index merges local and inherited slots and ignores ordinary tag numbers', async () => {
  const { ctx, message } = sample();
  const { binding } = await bindAssistantSlot(ctx, message, 4);
  const local = new Map(), inherited = new Map();
  rememberPassage(local, binding); rememberPassage(local, { ...binding, slot: 11 });
  rememberPassage(inherited, { ...binding, slot: 9 }); rememberPassage(inherited, binding);
  rememberPassage(local, { ...binding, kind: undefined, slot: 12 });
  assert.deepEqual(passageNumbers(binding.branch, local, inherited), [4, 9, 11]);
});

test('reading and export place the selected image and the original tagged image independently', async () => {
  const { ctx, message } = sample();
  const [{binding: tagged}] = await bindImageSlots(ctx, message);
  const { binding } = await bindAssistantSlot(ctx, message, 4);
  const images = [binding, tagged].map((chatBinding, i) => ({ id: 'pic'+i, chatBinding, blob: new Blob(['x']),
    storageLocation: 'browser', width: 10, height: 20, versionCurrent: true }));
  const records = [{ binding, storageLocation: 'browser', savedIds: ['pic0'], assistant: { anchor: '第2段：候鸟' } }];
  const snapshot = await buildReadingSnapshot(ctx, {}, { images, records, warnings: [] });
  assert.deepEqual(snapshot.messages.at(-1).parts.map((part) => part.text ?? part.images[0].id),
    ['旧场景\n候鸟落在灯塔。', 'pic0', '\n后文', 'pic1']);
});

test('passage settings isolate a single shot without changing the normal preset and chat settings', () => {
  const original = { presetMode: 'current', inputOnly: true, rememberState: true, illustrationCount: 3, source: 'tavern' };
  const copy = structuredClone(original);
  assert.deepEqual(passageOptions(original), { presetMode: 'none', inputOnly: false, rememberState: false,
    illustrationCount: 1, source: 'tavern' });
  assert.deepEqual(original, copy);
});

test('backup preserves selection binding and locator, index contains no conversation text', async () => {
  const { ctx, message } = sample();
  const { binding } = await bindAssistantSlot(ctx, message, 12);
  const { anchor } = selectedPassage([{ number: 2, text: '候鸟落在灯塔。' }]);
  const [restored] = normalizeBackupChats([{ binding, requestId: 'test', savedIds: ['picture'],
    assistant: { shouldDraw: true, positive: 'bird', anchor } }], new Set(['picture']));
  assert.equal(isPassage(restored.binding), true);
  assert.equal(restored.assistant.anchor, anchor);
  assert.equal(restored.status, 'completed');
  assert.equal(passageHint(restored.binding).key, `chat-passage:${binding.branch}:12`);
  assert.equal(await findBoundMessage(ctx, restored.binding), message);
});
