const storage = require('./utils/storage');

App({
  globalData: {
    userInfo: null,
    lastCloudSyncAt: 0,
  },
  onLaunch() {
    storage.initCloudAndSync();
    this.globalData.lastCloudSyncAt = Date.now();
  },
  onShow() {
    const now = Date.now();
    if (now - (this.globalData.lastCloudSyncAt || 0) > 30000) {
      this.globalData.lastCloudSyncAt = now;
      storage.syncFromCloudOnLaunch();
    }
  },
});
