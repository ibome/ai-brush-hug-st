// Only the host supplies the account. Preserve its exact spelling across the
// allowlist, vault and directory lookup; do not slugify distinct user names.
export const validAccountHandle = value => typeof value === 'string'
  && /^[\p{L}\p{N}_-][\p{L}\p{N}\p{M}_-]{0,79}$/u.test(value)
  && !['__proto__', 'constructor', 'prototype', 'toString'].includes(value);
