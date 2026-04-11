const app = getApp();

Page({
  data: {
    bleStatus: '未连接',
    isConnected: false,
    batteryVoltage: '--',
    batteryCaption: '点击查询电压',
    lowBattery: false,
    isUnlocking: false,
    lockSummary: '1200 ms / 5000 ms',
    syncPending: false,
    actionLogs: []
  },

  onLoad() {
    this.lowBatteryShown = false;
    this.unlockTimer = null;

    this.unsubscribeState = app.subscribeState((state) => {
      this.applyState(state);
    });

    this.unsubscribeMessage = app.subscribeMessage((message) => {
      this.appendLog(message.text);
      if (message.kind === 'error') {
        this.stopUnlocking();
      }
    });
  },

  onShow() {
    app.startAutoConnect();
    if (app.globalData.isConnected) {
      app.requestDeviceConfig();
      app.requestVoltage();
    }
  },

  onUnload() {
    if (this.unsubscribeState) {
      this.unsubscribeState();
    }
    if (this.unsubscribeMessage) {
      this.unsubscribeMessage();
    }
    this.stopUnlocking();
  },

  applyState(state) {
    const batteryVoltage = state.batteryVoltageMv ? `${(state.batteryVoltageMv / 1000).toFixed(2)} V` : '--';
    const batteryCaption = state.batteryVoltageMv ? `${state.batteryVoltageMv} mV` : '点击查询电压';
    const lockSummary = `${state.lockTimings.motorRunMs} ms / ${state.lockTimings.unlockHoldMs} ms`;

    this.setData({
      bleStatus: state.bleStatus,
      isConnected: state.isConnected,
      batteryVoltage,
      batteryCaption,
      lowBattery: state.lowBattery,
      lockSummary,
      syncPending: state.forceConfigOnNextUnlock
    });

    if (state.lowBattery && !this.lowBatteryShown) {
      this.lowBatteryShown = true;
      wx.showModal({
        title: '请及时充电',
        content: '当前电池电压低于 3.25V，建议尽快充电。',
        showCancel: false
      });
    }

    if (!state.lowBattery) {
      this.lowBatteryShown = false;
    }
  },

  appendLog(text) {
    const time = new Date().toLocaleTimeString();
    const nextLogs = [`${time}  ${text}`, ...this.data.actionLogs].slice(0, 18);
    this.setData({ actionLogs: nextLogs });
  },

  startScanAndConnect() {
    app.startAutoConnect().catch(() => {
      wx.showToast({ title: '连接失败', icon: 'none' });
    });
  },

  sendUnlockCmd() {
    if (!this.data.isConnected || this.data.isUnlocking) {
      return;
    }

    const timings = app.globalData.lockTimings;
    const totalDuration = timings.motorRunMs * 2 + timings.unlockHoldMs + 800;

    this.setData({ isUnlocking: true });
    this.unlockTimer = setTimeout(() => {
      this.stopUnlocking();
    }, totalDuration);

    app.triggerUnlock().catch(() => {
      this.stopUnlocking();
      wx.showToast({ title: '发送失败', icon: 'none' });
    });
  },

  stopUnlocking() {
    if (this.unlockTimer) {
      clearTimeout(this.unlockTimer);
      this.unlockTimer = null;
    }
    this.setData({ isUnlocking: false });
  },

  manualQueryVoltage() {
    app.requestVoltage().catch(() => {
      wx.showToast({ title: '请先连接设备', icon: 'none' });
    });
  },

  openSettings() {
    wx.navigateTo({
      url: '/pages/settings/index'
    });
  },

  clearLog() {
    this.setData({ actionLogs: [] });
  }
});