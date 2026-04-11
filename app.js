const NUS_SERVICE_UUID = '6E400001-B5A3-F393-E0A9-E50E24DCCA9E';
const NUS_RX_CHAR_UUID = '6E400002-B5A3-F393-E0A9-E50E24DCCA9E';
const NUS_TX_CHAR_UUID = '6E400003-B5A3-F393-E0A9-E50E24DCCA9E';
const TARGET_NAME_FRAGMENT = 'Nordic_UART';
const STORAGE_KEYS = {
  deviceId: 'nordic.lastDeviceId',
  timings: 'nordic.lockTimings'
};
const DEFAULT_TIMINGS = {
  motorRunMs: 1200,
  unlockHoldMs: 5000
};
const LOW_BATTERY_THRESHOLD_MV = 3250;

function promisifyWx(method, options = {}) {
  return new Promise((resolve, reject) => {
    wx[method]({
      ...options,
      success: resolve,
      fail: reject
    });
  });
}

function str2ab(str) {
  const buffer = new ArrayBuffer(str.length);
  const view = new Uint8Array(buffer);
  for (let i = 0; i < str.length; i += 1) {
    view[i] = str.charCodeAt(i);
  }
  return buffer;
}

function ab2str(buffer) {
  const bytes = new Uint8Array(buffer);
  let value = '';
  for (let i = 0; i < bytes.length; i += 1) {
    value += String.fromCharCode(bytes[i]);
  }
  return value;
}

function normalizeTimings(timings) {
  const motorRunMs = Number(timings.motorRunMs);
  const unlockHoldMs = Number(timings.unlockHoldMs);

  if (!Number.isFinite(motorRunMs) || !Number.isFinite(unlockHoldMs)) {
    return null;
  }

  if (motorRunMs < 100 || motorRunMs > 10000 || unlockHoldMs < 100 || unlockHoldMs > 60000) {
    return null;
  }

  return {
    motorRunMs: Math.round(motorRunMs),
    unlockHoldMs: Math.round(unlockHoldMs)
  };
}

function parseVoltageMv(text) {
  const shortMatch = text.match(/^V:(\d+)$/);
  if (shortMatch) {
    return Number(shortMatch[1]);
  }

  const intMatch = text.match(/^VOLTAGE:(\d+)$/);
  if (intMatch) {
    return Number(intMatch[1]);
  }

  const floatMatch = text.match(/^VOLTAGE:(\d+\.\d+)V$/);
  if (floatMatch) {
    return Math.round(Number(floatMatch[1]) * 1000);
  }

  return null;
}

function parseConfigText(text) {
  const shortMatch = text.match(/^C:(\d+),(\d+)$/);
  if (shortMatch) {
    return normalizeTimings({
      motorRunMs: Number(shortMatch[1]),
      unlockHoldMs: Number(shortMatch[2])
    });
  }

  const longMatch = text.match(/RUN=(\d+),HOLD=(\d+)/);
  if (longMatch) {
    return normalizeTimings({
      motorRunMs: Number(longMatch[1]),
      unlockHoldMs: Number(longMatch[2])
    });
  }

  return null;
}

App({
  globalData: {
    adapterAvailable: false,
    bleStatus: '未连接',
    isConnected: false,
    deviceId: '',
    lastDeviceId: '',
    batteryVoltageMv: null,
    lowBattery: false,
    lockTimings: { ...DEFAULT_TIMINGS },
    forceConfigOnNextUnlock: false
  },

  onLaunch() {
    this.stateSubscribers = [];
    this.messageSubscribers = [];
    this.listenersRegistered = false;
    this.discoveryActive = false;
    this.connecting = false;
    this.reconnectTimer = null;
    this.lastLowBatteryNoticeAt = 0;

    const storedTimings = normalizeTimings(wx.getStorageSync(STORAGE_KEYS.timings) || DEFAULT_TIMINGS);
    const lastDeviceId = wx.getStorageSync(STORAGE_KEYS.deviceId) || '';

    this.globalData.lockTimings = storedTimings || { ...DEFAULT_TIMINGS };
    this.globalData.lastDeviceId = lastDeviceId;

    this.registerBluetoothListeners();
    this.initBluetoothAdapter().then(() => {
      this.startAutoConnect();
    }).catch(() => {
      this.pushMessage('state', '蓝牙适配器初始化失败');
    });
  },

  subscribeState(listener) {
    this.stateSubscribers.push(listener);
    listener({ ...this.globalData });
    return () => {
      this.stateSubscribers = this.stateSubscribers.filter((item) => item !== listener);
    };
  },

  subscribeMessage(listener) {
    this.messageSubscribers.push(listener);
    return () => {
      this.messageSubscribers = this.messageSubscribers.filter((item) => item !== listener);
    };
  },

  emitState(partial) {
    this.globalData = {
      ...this.globalData,
      ...partial
    };
    this.stateSubscribers.forEach((listener) => listener({ ...this.globalData }));
  },

  pushMessage(kind, text, extra = {}) {
    const payload = {
      kind,
      text,
      time: Date.now(),
      ...extra
    };
    this.messageSubscribers.forEach((listener) => listener(payload));
  },

  initBluetoothAdapter() {
    if (this.adapterPromise) {
      return this.adapterPromise;
    }

    this.adapterPromise = promisifyWx('openBluetoothAdapter').then(() => {
      this.emitState({ adapterAvailable: true, bleStatus: this.globalData.isConnected ? '已连接' : '未连接' });
      return true;
    }).catch((error) => {
      this.adapterPromise = null;
      this.emitState({ adapterAvailable: false, bleStatus: '蓝牙不可用' });
      throw error;
    });

    return this.adapterPromise;
  },

  registerBluetoothListeners() {
    if (this.listenersRegistered) {
      return;
    }

    this.listenersRegistered = true;

    wx.onBluetoothAdapterStateChange((result) => {
      this.emitState({ adapterAvailable: result.available });
      if (!result.available) {
        this.emitState({
          bleStatus: '蓝牙已关闭',
          isConnected: false,
          deviceId: ''
        });
        return;
      }

      if (!this.globalData.isConnected && !this.connecting) {
        this.startAutoConnect();
      }
    });

    wx.onBLEConnectionStateChange((result) => {
      if (result.connected) {
        return;
      }

      this.connecting = false;
      this.stopDiscovery();
      this.emitState({
        bleStatus: '已断开',
        isConnected: false,
        deviceId: ''
      });
      this.pushMessage('state', '蓝牙连接已断开');
      this.scheduleReconnect();
    });

    wx.onBluetoothDeviceFound((result) => {
      if (!this.discoveryActive || this.connecting || this.globalData.isConnected) {
        return;
      }

      const target = (result.devices || []).find((device) => this.isTargetDevice(device));
      if (!target) {
        return;
      }

      this.stopDiscovery();
      this.connectDevice(target.deviceId, { isAuto: true });
    });

    wx.onBLECharacteristicValueChange((result) => {
      this.handleDeviceData(result.value);
    });
  },

  isTargetDevice(device) {
    const name = (device.name || device.localName || '').trim();
    return Boolean(name) && name.includes(TARGET_NAME_FRAGMENT);
  },

  startAutoConnect() {
    return this.initBluetoothAdapter().then(() => {
      if (this.globalData.isConnected || this.connecting) {
        return;
      }

      if (this.globalData.lastDeviceId) {
        return this.connectDevice(this.globalData.lastDeviceId, { isAuto: true }).catch(() => this.startDiscovery());
      }

      return this.startDiscovery();
    }).catch(() => {});
  },

  startDiscovery() {
    if (this.discoveryActive || this.globalData.isConnected || this.connecting) {
      return Promise.resolve();
    }

    this.emitState({ bleStatus: '扫描中...' });
    this.pushMessage('state', '开始扫描蓝牙设备');

    return promisifyWx('stopBluetoothDevicesDiscovery').catch(() => null).then(() => {
      return promisifyWx('startBluetoothDevicesDiscovery', {
        services: [NUS_SERVICE_UUID],
        allowDuplicatesKey: false
      });
    }).then(() => {
      this.discoveryActive = true;
    });
  },

  stopDiscovery() {
    if (!this.discoveryActive) {
      return;
    }

    this.discoveryActive = false;
    wx.stopBluetoothDevicesDiscovery({});
  },

  scheduleReconnect() {
    if (this.reconnectTimer) {
      return;
    }

    this.emitState({ bleStatus: '重连中...' });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.startAutoConnect();
    }, 1500);
  },

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  },

  connectDevice(deviceId, options = {}) {
    if (!deviceId) {
      return Promise.reject(new Error('missing device id'));
    }

    if (this.globalData.isConnected && this.globalData.deviceId === deviceId) {
      return Promise.resolve();
    }

    if (this.connecting) {
      return Promise.resolve();
    }

    this.clearReconnectTimer();
    this.stopDiscovery();
    this.connecting = true;
    this.emitState({ bleStatus: options.isAuto ? '自动连接中...' : '连接中...' });

    return promisifyWx('createBLEConnection', {
      deviceId,
      timeout: 5000
    }).then(() => {
      return promisifyWx('getBLEDeviceServices', { deviceId });
    }).then(() => {
      return promisifyWx('getBLEDeviceCharacteristics', {
        deviceId,
        serviceId: NUS_SERVICE_UUID
      });
    }).then(() => {
      return promisifyWx('notifyBLECharacteristicValueChange', {
        deviceId,
        serviceId: NUS_SERVICE_UUID,
        characteristicId: NUS_TX_CHAR_UUID,
        state: true
      });
    }).then(() => {
      this.connecting = false;
      wx.setStorageSync(STORAGE_KEYS.deviceId, deviceId);
      this.emitState({
        bleStatus: '已连接',
        isConnected: true,
        deviceId,
        lastDeviceId: deviceId
      });
      this.pushMessage('state', options.isAuto ? '蓝牙已自动连接' : '蓝牙连接成功');
      setTimeout(() => {
        this.requestDeviceConfig();
        this.requestVoltage();
      }, 250);
    }).catch((error) => {
      this.connecting = false;
      this.emitState({ bleStatus: '未连接', isConnected: false, deviceId: '' });
      if (options.isAuto) {
        this.pushMessage('state', '自动连接失败，尝试重新扫描');
      }
      throw error;
    });
  },

  sendCommand(command) {
    if (!this.globalData.isConnected || !this.globalData.deviceId) {
      return Promise.reject(new Error('device not connected'));
    }

    this.pushMessage('tx', `>>> ${command}`, { raw: command });
    return promisifyWx('writeBLECharacteristicValue', {
      deviceId: this.globalData.deviceId,
      serviceId: NUS_SERVICE_UUID,
      characteristicId: NUS_RX_CHAR_UUID,
      value: str2ab(command)
    });
  },

  requestVoltage() {
    return this.sendCommand('V');
  },

  requestDeviceConfig() {
    return this.sendCommand('C?');
  },

  persistLockTimings(timings) {
    wx.setStorageSync(STORAGE_KEYS.timings, timings);
    this.emitState({ lockTimings: timings });
  },

  saveLockTimings(timings) {
    const normalized = normalizeTimings(timings);
    if (!normalized) {
      return Promise.reject(new Error('invalid timings'));
    }

    this.persistLockTimings(normalized);
    this.emitState({ forceConfigOnNextUnlock: true });

    if (!this.globalData.isConnected) {
      this.pushMessage('state', '参数已保存到本地，连接后会同步到设备');
      return Promise.resolve({ deferred: true });
    }

    return this.sendCommand(`C${normalized.motorRunMs},${normalized.unlockHoldMs}`).then(() => ({ deferred: false }));
  },

  triggerUnlock() {
    const timings = this.globalData.lockTimings;
    const shouldSync = this.globalData.forceConfigOnNextUnlock;
    const command = shouldSync ? `U${timings.motorRunMs},${timings.unlockHoldMs}` : 'U';

    return this.sendCommand(command).then(() => {
      if (shouldSync) {
        this.emitState({ forceConfigOnNextUnlock: false });
      }
    });
  },

  handleDeviceData(buffer) {
    const text = ab2str(buffer).trim();
    if (!text) {
      return;
    }

    this.pushMessage('rx', `<<< ${text}`, { raw: text });

    const voltageMv = parseVoltageMv(text);
    if (voltageMv !== null && Number.isFinite(voltageMv)) {
      const lowBattery = voltageMv < LOW_BATTERY_THRESHOLD_MV;
      this.emitState({
        batteryVoltageMv: voltageMv,
        lowBattery
      });

      if (lowBattery) {
        const now = Date.now();
        if (now - this.lastLowBatteryNoticeAt > 30000) {
          this.lastLowBatteryNoticeAt = now;
          this.pushMessage('alert', '电池电压低于 3.25V，请及时充电');
        }
      }
      return;
    }

    const config = parseConfigText(text);
    if (config) {
      this.persistLockTimings(config);
      return;
    }

    if (text === 'U:OK' || text === 'OK:UNLOCKED') {
      this.pushMessage('state', '解锁指令已下发');
      return;
    }

    if (text === 'E:BUSY') {
      this.pushMessage('error', '电机正在运行，请稍后再试');
      return;
    }

    if (text === 'E:CFG') {
      this.pushMessage('error', '电机参数不合法');
      return;
    }

    if (text === 'E:SAVE') {
      this.pushMessage('error', '参数保存失败');
      return;
    }

    if (text === 'E:CMD') {
      this.pushMessage('error', '设备不识别该指令');
    }
  }
})