import test from 'node:test';
import assert from 'node:assert/strict';
import { chatDrawingMode, createChatReplyPrompt, selectChatDrawingMode } from './chat-reply-prompt.js';
import { bindImageSlots } from './chat.js';
import { CHAT_REPLY_WORLDBOOK } from './data/chat-reply-prompt-worldbook.js';

function fixture(settings = {}) {
  const state = { connections: { novelai: { keyRef: 'local-ref' } }, assistant: {}, ...settings };
  const calls = [];
  const context = { chatId: 'rain-station', characterId: 0, chat: [],
    setExtensionPrompt: (...args) => calls.push(args) };
  return { prompt: createChatReplyPrompt(() => context, () => state), context, calls, state };
}

test('new installs use the chat model; upgrades and existing assistant users keep their route', () => {
  assert.equal(chatDrawingMode({}), 'tavern');
  assert.equal(chatDrawingMode({ settingsVersion: 1 }), 'tags');
  const { state, prompt, calls } = fixture({ settingsVersion: 1, assistant: { autoPrompt: true, model: 'other' } });
  assert.equal(chatDrawingMode(state), 'assistant');
  prompt.start('normal');
  assert.equal(calls.length, 0);
  selectChatDrawingMode(state, 'tavern');
  assert.equal(state.assistant.model, 'other');
  assert.equal(chatDrawingMode(state), 'tavern');
  prompt.start('normal');
  assert.ok(calls[0][1]);
  selectChatDrawingMode(state, 'tags');
  prompt.start('normal');
  assert.equal(calls.at(-1)[1], '');
});

test('selecting the visible chat modes switches between built-in rules, worldbook tags and assistant analysis', () => {
  const { state } = fixture({ settingsVersion: 1, chatTagSource: 'tags' });
  selectChatDrawingMode(state, 'tavern');
  assert.equal(chatDrawingMode(state), 'tavern');
  assert.equal(state.assistant.autoPrompt, false);
  selectChatDrawingMode(state, 'tags');
  assert.equal(chatDrawingMode(state), 'tags');
  selectChatDrawingMode(state, 'assistant');
  assert.equal(chatDrawingMode(state), 'assistant');
  assert.equal(state.assistant.autoPrompt, true);
});

test('default delimiters use the built-in worldbook and changing either delimiter selects the custom format', () => {
  const defaults = fixture();
  defaults.prompt.start('normal');
  assert.ok(defaults.calls[0][1] === CHAT_REPLY_WORLDBOOK);
  for (const settings of [{ triggerPrefix: '[画面]' }, { triggerSuffix: '[/画面]' }]) {
    const { prompt, calls } = fixture(settings);
    prompt.start('normal');
    const instruction = calls[0][1];
    assert.ok(instruction !== CHAT_REPLY_WORLDBOOK);
    assert.ok(instruction.includes(JSON.stringify(settings.triggerPrefix || 'image###')));
    assert.ok(instruction.includes(JSON.stringify(settings.triggerSuffix || '###')));
  }
});

test('the normal host generation uses the configured delimiters and its result binds to the chat image slot', async () => {
  const { prompt, calls, context } = fixture({ triggerPrefix: '[画面]', triggerSuffix: '[/画面]' });
  prompt.start('normal', {}, false);
  const [key, text, ...placement] = calls[0];
  assert.match(text, /\[画面\]/);
  assert.match(text, /\[\/画面\]/);
  assert.deepEqual(placement, [1, 1, false, 0]);
  const message = { mes: '雨停了。[画面]adult traveler, folding umbrella, railway platform[/画面]' };
  context.chat.push(message);
  const slots = await bindImageSlots(context, message, '[画面]', '[/画面]');
  assert.deepEqual(slots.map(slot => slot.prompt), ['adult traveler, folding umbrella, railway platform']);
  prompt.clear();
  assert.deepEqual(calls.at(-1), [key, '', ...placement]);
  prompt.start('continue');
  assert.equal(calls.length, 2);
});

test('background calls, disabled settings, and incomplete image connections do not receive the instruction', () => {
  for (const options of [{ enabled: false }, { auto: false }, { connections: {} }, { chatTagSource: 'tags' }]) {
    const { calls, prompt } = fixture(options);
    prompt.start('normal');
    assert.equal(calls.length, 0);
  }
  const { calls, prompt } = fixture();
  for (const type of ['quiet', 'impersonate', 'first_message']) prompt.start(type);
  prompt.start('normal', {}, true);
  prompt.start('normal', { quiet_prompt: 'background' });
  assert.equal(calls.length, 0);
  for (const type of ['normal', 'swipe', 'regenerate', 'continue']) {
    prompt.start(type);
    assert.ok(calls.at(-1)[1]);
    prompt.start('quiet');
    assert.equal(calls.at(-1)[1], '');
  }
});

test('switching to tags clears the previous rule and a normal reply can re-enable it once', () => {
  const { state, prompt, calls } = fixture();
  prompt.start('normal', {}, false);
  selectChatDrawingMode(state, 'tags');
  prompt.start('regenerate', {}, false);
  prompt.clear();
  assert.deepEqual(calls.map(([, text]) => Boolean(text)), [true, false]);
  selectChatDrawingMode(state, 'tavern');
  prompt.start('normal', {}, false);
  prompt.clear();
  prompt.clear();
  assert.deepEqual(calls.map(([, text]) => Boolean(text)), [true, false, true, false]);
});
