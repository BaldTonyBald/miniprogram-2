const NUS_SERVICE_UUID = '6E400001-B5A3-F393-E0A9-E50E24DCCA9E';
const NUS_RX_CHAR_UUID = '6E400002-B5A3-F393-E0A9-E50E24DCCA9E';
const NUS_TX_CHAR_UUID = '6E400003-B5A3-F393-E0A9-E50E24DCCA9E';
const TARGET_NAME_FRAGMENT = 'Nordic_UART';
const STORAGE_KEYS = {
  deviceId: 'nordic.lastDeviceId',
  timings: 'nordic.lockTimings',
  deviceProfiles: 'nordic.deviceProfiles'
};
const MAX_TIMING_MS = 5000;
const TIMING_STEP_MS = 100;
const SCAN_SELECTION_DEBOUNCE_MS = 250;
const MIN_SCAN_WINDOW_MS = 600;
const SCAN_TIMEOUT_MS = 8000;
const DEFAULT_TIMINGS = {
  unlockRunMs: 1200,
  unlockHoldMs: 5000,
  lockRunMs: 1200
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

function sanitizeLabel(label) {
  return String(label || '').trim().slice(0, 20);
}

function getDeviceName(device) {
  return String(device && (device.name || device.localName) || '').trim();
}

function createDefaultProfile(overrides = {}) {
  return {
    label: '',
    name: '',
    lockTimings: { ...DEFAULT_TIMINGS },
    forceConfigOnNextUnlock: false,
    ...overrides
  };
}

function normalizeDeviceProfiles(profiles) {
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) {
    return {};
  }

  return Object.keys(profiles).reduce((result, deviceId) => {
    const profile = profiles[deviceId];
    const timings = normalizeTimings(profile && profile.lockTimings);

    if (!timings) {
      return result;
    }

    result[deviceId] = createDefaultProfile({
      label: sanitizeLabel(profile && profile.label),
      name: getDeviceName(profile),
      lockTimings: timings,
      forceConfigOnNextUnlock: Boolean(profile && profile.forceConfigOnNextUnlock)
    });
    return result;
  }, {});
}

function normalizeRssi(device) {
  const rssi = Number(device && device.RSSI);
  return Number.isFinite(rssi) ? rssi : -999;
}

function normalizeTimings(timings) {
  const unlockRunCandidate = timings && timings.unlockRunMs !== undefined ? timings.unlockRunMs : timings.motorRunMs;
  const unlockHoldCandidate = timings && timings.unlockHoldMs !== undefined ? timings.unlockHoldMs : null;
  const lockRunCandidate = timings && timings.lockRunMs !== undefined ? timings.lockRunMs : unlockRunCandidate;
  const unlockRunMs = Math.round(Number(unlockRunCandidate));
  const unlockHoldMs = Math.round(Number(unlockHoldCandidate));
  const lockRunMs = Math.round(Number(lockRunCandidate));

  if (!Number.isFinite(unlockRunMs) || !Number.isFinite(unlockHoldMs) || !Number.isFinite(lockRunMs)) {
    return null;
  }

  if (unlockRunMs < 0 || unlockRunMs > MAX_TIMING_MS || unlockHoldMs < 0 || unlockHoldMs > MAX_TIMING_MS || lockRunMs < 0 || lockRunMs > MAX_TIMING_MS) {
    return null;
  }

  if ((unlockRunMs % TIMING_STEP_MS) !== 0 || (unlockHoldMs % TIMING_STEP_MS) !== 0 || (lockRunMs % TIMING_STEP_MS) !== 0) {
    return null;
  }

  return {
    unlockRunMs,
    unlockHoldMs,
    lockRunMs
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
  const shortMatch = text.match(/^C:(\d+),(\d+),(\d+)$/);
  if (shortMatch) {
    return normalizeTimings({
      unlockRunMs: Number(shortMatch[1]),
      unlockHoldMs: Number(shortMatch[2]),
      lockRunMs: Number(shortMatch[3])
    });
  }

  const legacyShortMatch = text.match(/^C:(\d+),(\d+)$/);
  if (legacyShortMatch) {
    const unlockRunMs = Number(legacyShortMatch[1]);
    return normalizeTimings({
      unlockRunMs,
      unlockHoldMs: Number(legacyShortMatch[2]),
      lockRunMs: unlockRunMs
    });
  }

  const longMatch = text.match(/RUN=(\d+),HOLD=(\d+)/);
  if (longMatch) {
    const unlockRunMs = Number(longMatch[1]);
    return normalizeTimings({
      unlockRunMs,
      unlockHoldMs: Number(longMatch[2]),
      lockRunMs: unlockRunMs
    });
  }

  const namedMatch = text.match(/UNLOCK=(\d+),HOLD=(\d+),LOCK=(\d+)/);
  if (namedMatch) {
    return normalizeTimings({
      unlockRunMs: Number(namedMatch[1]),
      unlockHoldMs: Number(namedMatch[2]),
      lockRunMs: Number(namedMatch[3])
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
    activeDeviceId: '',
    activeDeviceLabel: '',
    activeDeviceName: '',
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
    this.discoverySelectionTimer = null;
    this.discoveryTimeoutTimer = null;
    this.discoveryStartedAt = 0;
    this.lastLowBatteryNoticeAt = 0;
    this.discoveryCandidates = {};

    const storedTimings = normalizeTimings(wx.getStorageSync(STORAGE_KEYS.timings) || DEFAULT_TIMINGS);
    const lastDeviceId = wx.getStorageSync(STORAGE_KEYS.deviceId) || '';
    this.deviceProfiles = normalizeDeviceProfiles(wx.getStorageSync(STORAGE_KEYS.deviceProfiles) || {});

    if (lastDeviceId && !this.deviceProfiles[lastDeviceId] && storedTimings) {
      this.deviceProfiles[lastDeviceId] = createDefaultProfile({
        lockTimings: storedTimings
      });
      this.persistDeviceProfiles();
    }

    this.globalData.lockTimings = storedTimings || { ...DEFAULT_TIMINGS };
    this.globalData.lastDeviceId = lastDeviceId;
    this.applyActiveProfile(lastDeviceId);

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

  persistDeviceProfiles() {
    wx.setStorageSync(STORAGE_KEYS.deviceProfiles, this.deviceProfiles);
  },

  getDeviceProfile(deviceId) {
    return deviceId ? this.deviceProfiles[deviceId] || null : null;
  },

  ensureDeviceProfile(deviceId, device = {}) {
    if (!deviceId) {
      return null;
    }

    const current = this.getDeviceProfile(deviceId) || createDefaultProfile();
    const next = createDefaultProfile({
      ...current,
      label: sanitizeLabel(current.label),
      name: getDeviceName(device) || current.name || ''
    });

    this.deviceProfiles[deviceId] = next;
    this.persistDeviceProfiles();
    return next;
  },

  applyActiveProfile(deviceId, device = {}) {
    const profile = deviceId ? this.ensureDeviceProfile(deviceId, device) : null;

    this.emitState({
      activeDeviceId: deviceId || '',
      activeDeviceLabel: profile ? profile.label : '',
      activeDeviceName: profile ? profile.name : getDeviceName(device),
      lockTimings: profile ? { ...profile.lockTimings } : { ...DEFAULT_TIMINGS },
      forceConfigOnNextUnlock: profile ? profile.forceConfigOnNextUnlock : false,
      lastDeviceId: deviceId || this.globalData.lastDeviceId
    });

    if (deviceId) {
      wx.setStorageSync(STORAGE_KEYS.deviceId, deviceId);
      this.emitState({ lastDeviceId: deviceId });
    }
  },

  persistDeviceLabel(label, deviceId = this.globalData.activeDeviceId) {
    if (!deviceId) {
      return null;
    }

    const profile = this.ensureDeviceProfile(deviceId);
    profile.label = sanitizeLabel(label);
    this.deviceProfiles[deviceId] = profile;
    this.persistDeviceProfiles();

    if (this.globalData.activeDeviceId === deviceId) {
      this.emitState({ activeDeviceLabel: profile.label });
    }

    return profile;
  },

  setProfileForceSync(forceConfigOnNextUnlock, deviceId = this.globalData.activeDeviceId) {
    if (!deviceId) {
      return null;
    }

    const profile = this.ensureDeviceProfile(deviceId);
    profile.forceConfigOnNextUnlock = Boolean(forceConfigOnNextUnlock);
    this.deviceProfiles[deviceId] = profile;
    this.persistDeviceProfiles();

    if (this.globalData.activeDeviceId === deviceId) {
      this.emitState({ forceConfigOnNextUnlock: profile.forceConfigOnNextUnlock });
    }

    return profile;
  },

  getPreferredDeviceId() {
    return this.globalData.activeDeviceId || this.globalData.lastDeviceId || '';
  },

  getDiscoveryCandidates() {
    return Object.keys(this.discoveryCandidates).map((deviceId) => this.discoveryCandidates[deviceId]);
  },

  pickBestDiscoveredDevice() {
    const preferredDeviceId = this.getPreferredDeviceId();
    const candidates = this.getDiscoveryCandidates();

    if (!candidates.length) {
      return null;
    }

    candidates.sort((left, right) => {
      if (right.rssi !== left.rssi) {
        return right.rssi - left.rssi;
      }

      if (left.deviceId === preferredDeviceId) {
        return -1;
      }

      if (right.deviceId === preferredDeviceId) {
        return 1;
      }

      return 0;
    });

    return candidates[0];
  },

  clearDiscoveryTimers() {
    if (this.discoverySelectionTimer) {
      clearTimeout(this.discoverySelectionTimer);
      this.discoverySelectionTimer = null;
    }

    if (this.discoveryTimeoutTimer) {
      clearTimeout(this.discoveryTimeoutTimer);
      this.discoveryTimeoutTimer = null;
    }
  },

  scheduleDiscoverySelection() {
    if (!this.discoveryActive || this.connecting || this.globalData.isConnected) {
      return;
    }

    const elapsedMs = this.discoveryStartedAt ? Date.now() - this.discoveryStartedAt : 0;
    const delayMs = Math.max(SCAN_SELECTION_DEBOUNCE_MS, MIN_SCAN_WINDOW_MS - elapsedMs);

    if (this.discoverySelectionTimer) {
      clearTimeout(this.discoverySelectionTimer);
    }

    this.discoverySelectionTimer = setTimeout(() => {
      this.discoverySelectionTimer = null;
      this.connectBestDiscoveredDevice();
    }, delayMs);
  },

  connectBestDiscoveredDevice() {
    const target = this.pickBestDiscoveredDevice();

    if (!target || this.connecting || this.globalData.isConnected) {
      return Promise.resolve(false);
    }

    this.stopDiscovery();
    return this.connectDevice(target.deviceId, { isAuto: true, device: target }).then(() => true).catch((error) => {
      if (!this.globalData.isConnected) {
        this.startDiscovery();
      }
      throw error;
    });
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
        this.stopDiscovery();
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

      (result.devices || []).forEach((device) => {
        if (!this.isTargetDevice(device)) {
          return;
        }

        const candidate = {
          ...device,
          name: getDeviceName(device),
          rssi: normalizeRssi(device)
        };
        const previous = this.discoveryCandidates[device.deviceId];

        if (!previous || candidate.rssi >= previous.rssi) {
          this.discoveryCandidates[device.deviceId] = candidate;
        }
      });

      if (this.getDiscoveryCandidates().length) {
        this.scheduleDiscoverySelection();
      }
    });

    wx.onBLECharacteristicValueChange((result) => {
      this.handleDeviceData(result.value);
    });
  },

  isTargetDevice(device) {
    const name = getDeviceName(device);
    const serviceUuids = Array.isArray(device && device.advertisServiceUUIDs) ? device.advertisServiceUUIDs : [];
    return (Boolean(name) && name.includes(TARGET_NAME_FRAGMENT)) || serviceUuids.some((uuid) => String(uuid).toUpperCase() === NUS_SERVICE_UUID);
  },

  startAutoConnect() {
    return this.initBluetoothAdapter().then(() => {
      if (this.globalData.isConnected || this.connecting) {
        return;
      }

      return this.startDiscovery();
    }).catch(() => {});
  },

  startDiscovery() {
    if (this.discoveryActive || this.globalData.isConnected || this.connecting) {
      return Promise.resolve();
    }

    this.discoveryCandidates = {};
    this.discoveryStartedAt = Date.now();
    this.clearDiscoveryTimers();
    this.emitState({ bleStatus: '扫描中...' });
    this.pushMessage('state', '开始扫描附近门锁设备');

    return promisifyWx('stopBluetoothDevicesDiscovery').catch(() => null).then(() => {
      return promisifyWx('startBluetoothDevicesDiscovery', {
        allowDuplicatesKey: false
      });
    }).then(() => {
      this.discoveryActive = true;
      this.discoveryTimeoutTimer = setTimeout(() => {
        this.discoveryTimeoutTimer = null;
        if (this.discoveryActive && !this.globalData.isConnected && !this.connecting) {
          this.connectBestDiscoveredDevice().then((connected) => {
            if (!connected && this.discoveryActive) {
              this.stopDiscovery();
              this.emitState({ bleStatus: '未发现附近设备' });
              this.pushMessage('state', '未发现附近门锁设备');
              this.scheduleReconnect();
            }
          }).catch(() => {});
        }
      }, SCAN_TIMEOUT_MS);
    });
  },

  stopDiscovery() {
    if (!this.discoveryActive) {
      return;
    }

    this.discoveryActive = false;
    this.discoveryStartedAt = 0;
    this.clearDiscoveryTimers();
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
      this.applyActiveProfile(deviceId, options.device);
      wx.setStorageSync(STORAGE_KEYS.deviceId, deviceId);
      this.emitState({
        bleStatus: '已连接',
        isConnected: true,
        deviceId,
        lastDeviceId: deviceId
      });
      this.pushMessage('state', options.isAuto ? `已连接最近设备${this.globalData.activeDeviceLabel ? `：${this.globalData.activeDeviceLabel}` : ''}` : '蓝牙连接成功');
      setTimeout(() => {
        if (!this.globalData.forceConfigOnNextUnlock) {
          this.requestDeviceConfig();
        }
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
    const targetDeviceId = this.getPreferredDeviceId();

    if (!targetDeviceId) {
      wx.setStorageSync(STORAGE_KEYS.timings, timings);
      this.emitState({ lockTimings: timings });
      return;
    }

    const profile = this.ensureDeviceProfile(targetDeviceId);
    profile.lockTimings = { ...timings };
    this.deviceProfiles[targetDeviceId] = profile;
    this.persistDeviceProfiles();
    wx.setStorageSync(STORAGE_KEYS.timings, timings);

    if (this.globalData.activeDeviceId === targetDeviceId) {
      this.emitState({ lockTimings: { ...timings } });
    }
  },

  saveDeviceSettings(settings) {
    const targetDeviceId = this.getPreferredDeviceId();

    if (!targetDeviceId) {
      return Promise.reject(new Error('missing active device profile'));
    }

    const normalized = normalizeTimings(settings && settings.timings);
    if (!normalized) {
      return Promise.reject(new Error('invalid timings'));
    }

    this.persistDeviceLabel(settings && settings.label, targetDeviceId);
    this.persistLockTimings(normalized);
    this.setProfileForceSync(true, targetDeviceId);
    this.pushMessage('state', this.globalData.isConnected ? '当前设备参数已保存，下次解锁会同步到设备' : '当前设备参数已保存，连接后解锁时会同步到设备');
    return Promise.resolve({ deferred: true });
  },

  saveLockTimings(timings) {
    const normalized = normalizeTimings(timings);
    if (!normalized) {
      return Promise.reject(new Error('invalid timings'));
    }

    this.persistLockTimings(normalized);
    this.setProfileForceSync(true);
    this.pushMessage('state', this.globalData.isConnected ? '参数已保存，下次解锁会同步到设备' : '参数已保存到本地，连接后解锁时会同步到设备');
    return Promise.resolve({ deferred: true });
  },

  triggerUnlock() {
    const timings = this.globalData.lockTimings;
    const shouldSync = this.globalData.forceConfigOnNextUnlock;
    const command = shouldSync ? `U${timings.unlockRunMs},${timings.unlockHoldMs},${timings.lockRunMs}` : 'U';

    return this.sendCommand(command).then(() => {
      if (shouldSync) {
        this.setProfileForceSync(false);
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
      if (this.globalData.forceConfigOnNextUnlock) {
        return;
      }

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