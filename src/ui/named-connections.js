import { escapeHtml as esc } from '../config.js';
import { icon } from '../icons.js';
import { AUTO_BIND, currentPreset, matchesCurrent, normalizeConnection, presetBinding, resolvePresetConnection } from '../connections.js';
import { credentialLocation } from '../credential-errors.js';

export function renderNamedConnections(state, manage = false) {
  const provider = state.provider, entries = state.connectionProfiles[provider], id = state.connectionProfileIds[provider];
  const selected = entries.find((entry) => entry.id === id);
  const dirty = selected && !matchesCurrent(state, provider, selected);
  const command = (name, title, action, disabled = false) => `<button type="button" class="ui-icon-button" data-action="${action}" title="${title}" aria-label="${title}" ${disabled ? 'disabled' : ''}>${icon(name)}</button>`;
  return `<div class="named-connections">
    <label class="ui-field"><span>命名接口${dirty ? '<small> · 当前连接有修改</small>' : ''}</span><select data-connection-profile><option value="" ${!selected ? 'selected' : ''}>未保存的当前接口</option>${entries.map((entry) => `<option value="${esc(entry.id)}" ${entry.id === id ? 'selected' : ''}>${esc(entry.name)}</option>`).join('')}</select></label>
    ${manage ? `<div class="named-connection-actions">${command('plus', '新增接口', 'connection-new')}${command('save', '保存当前接口', 'connection-save', !selected)}${command('copy-plus', '复制当前连接', 'connection-copy')}${command('pencil', '重命名接口', 'connection-rename', !selected)}${command('trash-2', '删除接口配置', 'connection-delete', !selected)}</div>` : ''}
  </div>`;
}

export function bindingHint(state, preset = currentPreset(state, state.provider)) {
  const provider = state.provider, binding = state.presetBindings[provider];
  if (binding === '') {
    const upgrade = preset && preset.id !== 'default' && presetBinding(preset) === ''
      ? '<button type="button" class="ui-button secondary" data-action="preset-bind-current">绑定当前接口并保存</button>' : '';
    return `只保存出图参数，载入时不会切换接口或秘钥。${upgrade}`;
  }
  const target = state.connectionProfiles[provider].find((row) => row.id === (binding === AUTO_BIND ? preset?.connectionProfileId : binding));
  if (binding !== AUTO_BIND && binding !== 'legacy' && !target) return '原命名接口不存在，请重新选择关联方式。';
  if (binding === AUTO_BIND) {
    if (target && presetBinding(preset) === AUTO_BIND) {
      return matchesCurrent(state, provider, target)
        ? `已关联「${esc(target.name)}」。载入预设时一起恢复接口和秘钥。`
        : '当前接口与预设不同。保存将关联当前接口；点「载入预设」可恢复原接口。';
    }
    return '配置好接口后点「保存预设」即可，下次载入会一起恢复接口和秘钥。';
  }
  const changed = binding === presetBinding(preset) && JSON.stringify(resolvePresetConnection(state, provider, preset))
    !== JSON.stringify(normalizeConnection(provider, state.connections[provider]));
  const prefix = changed ? '当前使用接口配置中的接口。' : '';
  return prefix + (binding === 'legacy' ? '保存当前接口快照，不跟随命名接口的后续修改。'
    : '载入时使用指定的命名接口，保存预设不会修改它。要一起保存新秘钥，请选「自动关联」。');
}

export function presetSavedMessage(state, provider) {
  const preset = currentPreset(state, provider);
  const connection = resolvePresetConnection(state, provider, preset);
  if (!connection) return '仅保存了出图参数，未关联接口和秘钥';
  const location = credentialLocation(connection.keyRef);
  const mode = presetBinding(preset);
  if (mode !== 'legacy' && mode !== AUTO_BIND && !matchesCurrent(state, provider, { connection })) {
    return '已绑定指定的命名接口，未带入当前修改。如需一起保存新秘钥，请改选「自动关联」。';
  }
  const detail = mode === 'legacy' ? '接口快照' : mode === AUTO_BIND ? '当前接口' : '指定的命名接口';
  return `预设已保存并关联${detail}${location ? ` · 秘钥已回读：${location}` : ' · 无需秘钥'}`;
}

export function renderPresetBinding(state, preset) {
  const provider = state.provider, binding = state.presetBindings[provider];
  return `<label class="ui-field preset-binding"><span>预设关联接口</span><select data-preset-binding>
    <option value="${AUTO_BIND}" ${binding === AUTO_BIND ? 'selected' : ''}>自动关联当前接口与秘钥（推荐）</option>
    <option value="" ${binding === '' ? 'selected' : ''}>仅保存参数 · 保留当前接口</option>
    <option value="legacy" ${binding === 'legacy' ? 'selected' : ''}>保存当前接口与秘钥快照</option>
    ${state.connectionProfiles[provider].map((entry) => `<option value="${esc(entry.id)}" ${binding === entry.id ? 'selected' : ''}>绑定：${esc(entry.name)}</option>`).join('')}</select></label>
    <div class="preset-binding-note" data-binding-note role="status">${bindingHint(state, preset)}</div>`;
}
