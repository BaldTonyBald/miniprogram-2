const app = getApp();

function parseTenthsSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) {
    return 0;
  }

  return Math.max(0, Math.min(5000, Math.round(seconds * 10) * 100));
}

function formatSeconds(ms) {
  return (ms / 1000).toFixed(1);
}

Page({
  data: {
    deviceLabel: '',
    deviceName: '',
    deviceHint: '请先连接需要设置的设备，再给它标记楼层名称。',
    unlockRunMs: 1200,
    unlockHoldMs: 5000,
    lockRunMs: 1200,
    unlockRunDisplay: '1.2',
    unlockHoldDisplay: '5.0',
    lockRunDisplay: '1.2',
    isConnected: false,
    syncPending: false,
    saving: false,
    saveHint: '已连接时会同步到设备，离线时先保存到本地。'
  },

  onLoad() {
    wx.setNavigationBarTitle({ title: '电机参数' });
    this.formDirty = false;

    this.unsubscribeState = app.subscribeState((state) => {
      this.applyState(state);
    });
  },

  onShow() {
    if (app.globalData.isConnected && !app.globalData.forceConfigOnNextUnlock) {
      app.requestDeviceConfig();
    }
  },

  onUnload() {
    if (this.unsubscribeState) {
      this.unsubscribeState();
    }
  },

  applyState(state) {
    if (!this.formDirty) {
      this.setData({
        deviceLabel: state.activeDeviceLabel || '',
        deviceName: state.activeDeviceName || '',
        unlockRunMs: state.lockTimings.unlockRunMs,
        unlockHoldMs: state.lockTimings.unlockHoldMs,
        lockRunMs: state.lockTimings.lockRunMs,
        unlockRunDisplay: formatSeconds(state.lockTimings.unlockRunMs),
        unlockHoldDisplay: formatSeconds(state.lockTimings.unlockHoldMs),
        lockRunDisplay: formatSeconds(state.lockTimings.lockRunMs)
      });
    }

    this.setData({
      isConnected: state.isConnected,
      syncPending: state.forceConfigOnNextUnlock,
      deviceHint: state.activeDeviceId ? '可以把当前设备标记为 3 楼设备、4 楼设备等，参数会按设备分别保存。' : '请先连接附近设备，再保存它的独立标签和参数。',
      saveHint: state.isConnected ? '保存后将在下次一键解锁时与解锁命令一起同步到设备。' : '当前未连接，保存后将在下次连接并解锁时同步。'
    });
  },

  handleLabelInput(event) {
    this.formDirty = true;
    this.setData({
      deviceLabel: (event.detail.value || '').slice(0, 20)
    });
  },

  handleUnlockRunSliderChange(event) {
    const unlockRunMs = Number(event.detail.value);
    this.formDirty = true;
    this.setData({
      unlockRunMs,
      unlockRunDisplay: formatSeconds(unlockRunMs)
    });
  },

  handleHoldSliderChange(event) {
    const unlockHoldMs = Number(event.detail.value);
    this.formDirty = true;
    this.setData({
      unlockHoldMs,
      unlockHoldDisplay: formatSeconds(unlockHoldMs)
    });
  },

  handleLockRunSliderChange(event) {
    const lockRunMs = Number(event.detail.value);
    this.formDirty = true;
    this.setData({
      lockRunMs,
      lockRunDisplay: formatSeconds(lockRunMs)
    });
  },

  handleUnlockRunInput(event) {
    const unlockRunMs = parseTenthsSeconds(event.detail.value || 0);
    this.formDirty = true;
    this.setData({
      unlockRunMs,
      unlockRunDisplay: event.detail.value || '0'
    });
  },

  handleHoldInput(event) {
    const unlockHoldMs = parseTenthsSeconds(event.detail.value || 0);
    this.formDirty = true;
    this.setData({
      unlockHoldMs,
      unlockHoldDisplay: event.detail.value || '0'
    });
  },

  handleLockRunInput(event) {
    const lockRunMs = parseTenthsSeconds(event.detail.value || 0);
    this.formDirty = true;
    this.setData({
      lockRunMs,
      lockRunDisplay: event.detail.value || '0'
    });
  },

  pullDeviceConfig() {
    if (!this.data.isConnected) {
      wx.showToast({ title: '请先连接设备', icon: 'none' });
      return;
    }

    app.requestDeviceConfig().catch(() => {
      wx.showToast({ title: '读取失败', icon: 'none' });
    });
  },

  saveTimings() {
    const payload = {
      label: this.data.deviceLabel,
      timings: {
        unlockRunMs: this.data.unlockRunMs,
        unlockHoldMs: this.data.unlockHoldMs,
        lockRunMs: this.data.lockRunMs
      }
    };

    this.setData({ saving: true });
    app.saveDeviceSettings(payload).then((result) => {
      this.formDirty = false;
      this.setData({
        saving: false,
        unlockRunDisplay: formatSeconds(this.data.unlockRunMs),
        unlockHoldDisplay: formatSeconds(this.data.unlockHoldMs),
        lockRunDisplay: formatSeconds(this.data.lockRunMs)
      });
      wx.showToast({
        title: result.deferred ? '已保存，待解锁同步' : '参数已保存',
        icon: 'success'
      });
    }).catch(() => {
      this.setData({ saving: false });
      wx.showToast({ title: '请先连接设备并检查参数范围', icon: 'none' });
    });
  }
});