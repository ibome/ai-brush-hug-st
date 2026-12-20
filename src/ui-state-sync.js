export class UIStateSync {
  constructor({ timeout = 8000, changed = () => {} } = {}) {
    Object.assign(this, { timeout, changed });
    this.value = { status: 'idle', requestId: '', error: '' };
    this.waiters = new Set();
  }
  set(value) {
    this.value = value;
    if (value.status !== 'pending') {
      for (const done of this.waiters) done(value);
    }
    this.changed({ ...value });
  }
  // A newer full settings snapshot also contains the edit. Ignore stale replies
  // and bound the wait even when unrelated background saves keep arriving.
  async waitForReceipt() {
    const result = this.value.status === 'pending' ? await new Promise((resolve) => {
      const done = (value) => { clearTimeout(timer); this.waiters.delete(done); resolve(value); };
      const timer = setTimeout(() => done({ status: 'unconfirmed' }), this.timeout);
      this.waiters.add(done);
    }) : this.value;
    if (result.status !== 'received') throw new Error(result.error || '酒馆尚未确认接收，请重试保存');
  }
  begin(requestId) {
    clearTimeout(this.timer);
    this.set({ status: 'pending', requestId, error: '' });
    this.timer = setTimeout(() => this.set({ status: 'unconfirmed', requestId, error: '酒馆尚未确认接收，请重试保存' }), this.timeout);
    this.timer?.unref?.();
  }
  receive(requestId, error = '') {
    if (!requestId || requestId !== this.value.requestId) return;
    clearTimeout(this.timer);
    this.set({ status: error ? 'error' : 'received', requestId, error: error ? '酒馆未能接收设置，请重试保存' : '' });
  }
}
