import test from 'node:test';
import assert from 'node:assert/strict';
import { profileCardSources, characterDirectory } from './assistant-host.js';
import { buildProfileMessages, discardProfileSuggestions, parseProfileResult } from './profile-ai.js';

globalThis.window ||= { addEventListener() {} };
const { currentProfileCard, profileCardChoices } = await import('./ui/characters.js');
const { ProfileAIPanel } = await import('./ui/profile-ai.js');

function fixture() {
  return { characterId: 0, getCurrentChatId: () => 'qa', chat: [],
    characters: [{ avatar: 'a.png', data: { name: '阿青', description: '黑发' } },
      { avatar: 'b.png', data: { name: '云岫', description: '蓝眼睛' } }] };
}

test('current card wins over the directory limit; group members are first but never auto-bound', () => {
  const ctx = fixture();
  ctx.characters.unshift(...Array.from({ length: 1001 }, (_, i) => ({ avatar: `f${i}`, name: `N${i}` })));
  ctx.characterId = 1002;
  const one = characterDirectory(ctx);
  assert.equal(one.characters[0].avatar, 'b.png');
  assert.equal(currentProfileCard({ key: one.chatKey, avatars: one.avatars }, one.characters).name, '云岫');
  ctx.groupId = 'g'; ctx.groups = [{ id: 'g', members: ['a.png', 'b.png'] }];
  const group = characterDirectory(ctx);
  assert.deepEqual(group.characters.slice(0, 2).map(row => row.avatar), ['a.png', 'b.png']);
  assert.equal(currentProfileCard({ key: group.chatKey, avatars: ['b.png'], group: true }, group.characters), null);
  assert.equal(currentProfileCard({ key: group.chatKey, avatars: group.avatars }, group.characters), null);
  assert.equal(currentProfileCard({ key: '', avatars: ['a.png'] }, []), null);
});

test('search keeps the chosen card and disambiguates names by filename without accepting HTML', () => {
  const ui = { characters: [...characterDirectory(fixture()).characters, { avatar: 'other.png', name: '<云岫>' }],
    draft: { avatar: 'a.png' }, cardQuery: 'B.PNG' };
  const first = profileCardChoices(ui, { avatars: ['a.png'] });
  assert.match(first, /value="a.png" selected/);
  assert.match(first, /云岫（b.png）/); assert.doesNotMatch(first, /other.png/);
  ui.cardQuery = '云岫';
  assert.match(profileCardChoices(ui), /&lt;云岫&gt;（other.png）/);
});

test('shallow card is read by id and looked up again by avatar, never by stale position', async () => {
  const ctx = fixture();
  ctx.characters[1] = { avatar: 'b.png', shallow: true };
  await assert.rejects(profileCardSources(ctx, ['b.png']), /摘要/);
  ctx.unshallowCharacter = async id => {
    assert.equal(id, 1);
    ctx.characters = [{ avatar: 'b.png', description: '补读成功' }, ctx.characters[0]];
  };
  assert.equal((await profileCardSources(ctx, ['b.png'])).sources[0].description, '补读成功');
});

test('extra material is opt-in, scoped to the current card, bounded, and revision checked', async () => {
  const ctx = fixture(), card = ctx.characters[0].data;
  card.first_mes = '开场白内容'; card.extensions = { world: '阿青传' };
  let loads = 0;
  ctx.loadWorldInfo = async name => {
    assert.equal(name, '阿青传'); loads++;
    return { entries: [{ content: '隐藏', disable: true }, { content: '不启用', enabled: false }, { content: '银簪' }] };
  };
  ctx.chat = [{ mes: '开头' }, { mes: '第一个' }, { is_user: true, mes: '用户消息' },
    { mes: '第二个' }, { is_system: true, mes: '系统' }, { mes: '第三个' }, { mes: '第四个' }];
  const sources = (opts) => profileCardSources(ctx, ['a.png'], opts).then(res => res.sources);
  const plain = await sources();
  assert.equal(loads, 0); assert.equal(plain[0].supplement, undefined);
  const opts = { greeting: true, world: true, chat: true };
  const extra = await sources(opts);
  const text = buildProfileMessages(extra)[1].content;
  for (const term of ['银簪', '开场白内容', '第二个', '第三个', '第四个']) assert.ok(text.includes(term));
  assert.doesNotMatch(text, /开头|第一个|用户消息|系统|隐藏|不启用/);
  ctx.chat.push({ mes: '五'.repeat(4000) });
  const next = await sources(opts);
  assert.notEqual(next[0].revision, extra[0].revision);
  assert(!next[0].supplement.includes('五'.repeat(1001)));
  await assert.rejects(profileCardSources(ctx, ['b.png'], { chat: true }), /当前单聊/);
  ctx.groupId = 'g';
  await assert.rejects(sources(opts), /当前单聊/);
});

test('empty cards can be rescued by greeting or embedded enabled book; missing sources fail before AI', async () => {
  const ctx = fixture();
  ctx.characters[0].data = { first_mes: '风吹起长发', character_book: { entries: [{ content: '灰眼睛' }] } };
  await assert.rejects(profileCardSources(ctx, ['a.png']), /粘贴设定/);
  const read = async extras => (await profileCardSources(ctx, ['a.png'], extras)).sources[0];
  assert.match((await read({ greeting: true })).supplement, /长发/);
  assert.match((await read({ world: true })).supplement, /灰眼睛/);
});

test('AI proposals never replace facts or custom edits and strict mode ignores creative material', async () => {
  const { sources } = await profileCardSources(fixture(), ['a.png']);
  const response = JSON.stringify({ profiles: [{ sourceId: 'card-0', hair: 'black hair', eyes: '', body: '', features: '',
    tags: '', negative: '', outfits: [], notes: [], suggestions: { hair: 'red hair', eyes: 'green eyes', body: 'tall',
      features: 'a'.repeat(1601), avatar: 'b.png' } }] });
  const parse = mode => parseProfileResult(response, sources, undefined, mode)[0];
  assert.equal(parse('strict').draft.eyes, '');
  for (const mode of ['smart', 'creative']) {
    assert.match(buildProfileMessages(sources, {}, mode)[0].content, /"suggestions"/);
    const row = parse(mode);
    assert.equal(row.draft.avatar, 'a.png');
    assert.equal(row.draft.hair, 'black hair'); assert.equal(row.draft.eyes, 'green eyes');
    assert.equal(row.draft.features, '');
    row.draft.body = 'slim'; discardProfileSuggestions(row);
    assert.equal(row.draft.eyes, ''); assert.equal(row.draft.body, 'slim');
  }
});

test('an updated preview requires a second confirmation before any text request', async () => {
  const ctx = fixture();
  ctx.characters[0].data.first_mes = '原开场';
  let calls = 0;
  const panel = new ProfileAIPanel({
    readSources: (avatars, signal, extras) => profileCardSources(ctx, avatars, extras, signal),
    settings: () => ({}), library: () => ({ profiles: [] }), chatKey: () => 'test',
    generate: async () => { calls++; return []; },
  });
  panel.dialog = {}; panel.render = () => {};
  panel.ui = { selected: new Set(['a.png']), extras: { greeting: true }, source: 'cards', mode: 'smart' };
  await panel.run('review'); assert.equal(calls, 0);
  ctx.characters[0].data.first_mes = '修改开场';
  await panel.run('generate'); assert.equal(calls, 0); assert.match(panel.ui.error, /重新核对/);
  await panel.run('generate'); assert.equal(calls, 1);
});
