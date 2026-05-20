const app = getApp();

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

Page({
  data: {
    bleStatus: '未连接',
    isConnected: false,
    deviceLabel: '未标记设备',
    deviceName: '等待发现附近设备',
    batteryVoltage: '--',
    batteryCaption: '点击查询电压',
    lowBattery: false,
    isUnlocking: false,
    lockSummary: '解 1.2 s · 保 5.0 s · 锁 1.2 s',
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
      if (!app.globalData.forceConfigOnNextUnlock) {
        app.requestDeviceConfig();
      }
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
    const lockSummary = `解 ${formatSeconds(state.lockTimings.unlockRunMs)} · 保 ${formatSeconds(state.lockTimings.unlockHoldMs)} · 锁 ${formatSeconds(state.lockTimings.lockRunMs)}`;
    const deviceLabel = state.activeDeviceLabel || '未标记设备';
    const deviceName = state.activeDeviceName || '等待发现附近设备';

    this.setData({
      bleStatus: state.bleStatus,
      isConnected: state.isConnected,
      deviceLabel,
      deviceName,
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
    const totalDuration = timings.unlockRunMs + timings.unlockHoldMs + timings.lockRunMs + 800;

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