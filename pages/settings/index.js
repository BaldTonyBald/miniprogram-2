const app = getApp();

Page({
  data: {
    motorRunMs: 1200,
    unlockHoldMs: 5000,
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
    if (app.globalData.isConnected) {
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
        motorRunMs: state.lockTimings.motorRunMs,
        unlockHoldMs: state.lockTimings.unlockHoldMs
      });
    }

    this.setData({
      isConnected: state.isConnected,
      syncPending: state.forceConfigOnNextUnlock,
      saveHint: state.isConnected ? '保存后会立即下发到设备，并在下次解锁再次带参同步。' : '当前未连接，保存后将在下次连接/解锁时同步。'
    });
  },

  handleMotorSliderChange(event) {
    this.formDirty = true;
    this.setData({ motorRunMs: Number(event.detail.value) });
  },

  handleHoldSliderChange(event) {
    this.formDirty = true;
    this.setData({ unlockHoldMs: Number(event.detail.value) });
  },

  handleMotorInput(event) {
    this.formDirty = true;
    this.setData({ motorRunMs: Number(event.detail.value || 0) });
  },

  handleHoldInput(event) {
    this.formDirty = true;
    this.setData({ unlockHoldMs: Number(event.detail.value || 0) });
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
      motorRunMs: this.data.motorRunMs,
      unlockHoldMs: this.data.unlockHoldMs
    };

    this.setData({ saving: true });
    app.saveLockTimings(payload).then((result) => {
      this.formDirty = false;
      this.setData({ saving: false });
      wx.showToast({
        title: result.deferred ? '已保存，待同步' : '参数已保存',
        icon: 'success'
      });
    }).catch(() => {
      this.setData({ saving: false });
      wx.showToast({ title: '参数范围无效', icon: 'none' });
    });
  }
});