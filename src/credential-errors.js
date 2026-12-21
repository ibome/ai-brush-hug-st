const messages = {
  CREDENTIAL_QUOTA: '浏览器秘钥存储空间不足，请先导出备份，再到「调试工具」检查存储；不要清空站点数据',
  CREDENTIAL_BLOCKED: '浏览器限制了秘钥存储，请检查站点存储权限或隐私模式，允许后重新保存',
  CREDENTIAL_CORRUPT: '原秘钥缓存格式异常，且备用存储不可用；请先导出备份，再到「调试工具」检查存储',
  CREDENTIAL_TIMEOUT: '秘钥存储响应超时，请关闭重复的酒馆页面后重试',
  CREDENTIAL_UNAVAILABLE: '当前浏览器的秘钥存储不可用，请到「调试工具」检查存储后重试',
  CREDENTIAL_MISSING: '无法读取此秘钥。如果它只保存在旧设备，请回原设备保存迁移；否则请在接口配置重新填写并保存',
  CREDENTIAL_ACCOUNT_MISSING: '当前酒馆账号中没有这条秘钥记录，重置账号后可能出现此情况。请核对接口地址并重新填写秘钥。',
  CREDENTIAL_ACCOUNT_SESSION: '酒馆登录已失效或账号已切换，请确认登录账号后刷新酒馆。',
  CREDENTIAL_ACCOUNT_COMPONENT: '酒馆秘钥库接口不可用，请在「扩展组件」检测服务器组件。原绑定已保留。',
  CREDENTIAL_ACCOUNT_NETWORK: '暂时连不上酒馆秘钥库，请检查网络后重试。原绑定已保留。',
  CREDENTIAL_READ: '暂时无法读取秘钥，请稍后重试。原绑定已保留。',
  CREDENTIAL_SYNC: '秘钥已通过回读校验，但酒馆尚未确认接收接口设置。请重试保存。',
  CREDENTIAL_REQUIRED: '此接口需要秘钥，请先填写；如只需保存画风等参数，请选择「仅保存参数」',
  CREDENTIAL_VERIFY: '秘钥回读校验失败，未更新接口绑定。请检查酒馆账号和存储状态后重试',
  CREDENTIAL_DENIED: '当前账号无权访问酒馆秘钥库。请在「扩展组件」检测授权，联系管理员后重试',
  CREDENTIAL_ACCOUNT_STORAGE: '暂时无法访问酒馆账号秘钥库，请稍后重试。如果刚重置了账号且反复失败，请管理员检查账号目录和服务器增强组件（建议 0.22.2 或以上）',
  CREDENTIAL_LEGACY_ACCOUNT: '旧版增强组件无法为此账号保存秘钥。请管理员更新服务器组件至 0.22.1 或以上并重启酒馆，然后重新保存',
  CREDENTIAL_ACCOUNT_CONFLICT: '酒馆账号秘钥记录冲突或已达上限，请保留原设置并联系管理员检查',
  CREDENTIAL_SERVER: '酒馆秘钥接口暂时无法访问，请核对登录状态后重试',
  CREDENTIAL_INVALID: '秘钥或秘钥引用格式无效，请重新填写',
};

export function credentialError(code) {
  return Object.assign(new Error(messages[code] || messages.CREDENTIAL_UNAVAILABLE), { code });
}

export function credentialFailure(error, action = 'write') {
  const code = Object.hasOwn(messages, error?.code) ? error.code
    : ['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED'].includes(error?.name) ? 'CREDENTIAL_QUOTA'
      : error?.name === 'SecurityError' ? 'CREDENTIAL_BLOCKED'
        : error?.name === 'TimeoutError' ? 'CREDENTIAL_TIMEOUT'
          : action === 'read' ? 'CREDENTIAL_READ' : 'CREDENTIAL_UNAVAILABLE';
  return { code, message: messages[code] };
}

export const credentialSavedMessage = (ref) => ref?.startsWith('browser:')
  ? '秘钥已保存在当前浏览器，请使用同一浏览器与酒馆地址读取'
  : ref?.startsWith('account:') ? '秘钥已加密保存在酒馆账号，支持同账号换设备读取'
    : ref ? '秘钥已保存在酒馆账号' : '当前秘钥已清空';

export function credentialLocation(ref) {
  if (ref?.startsWith('account:')) return '酒馆账号（加密）';
  if (ref?.startsWith('tavern:')) return '酒馆原生秘钥库';
  if (ref?.startsWith('browser:')) return '当前浏览器（仅本机）';
  return '';
}
