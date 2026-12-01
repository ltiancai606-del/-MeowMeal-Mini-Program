const cloudConfig = require('./cloudConfig');

const KEYS = {
  USER: 'meowmeal_prod_user',
  CATS: 'meowmeal_prod_cats',
  INVENTORY: 'meowmeal_prod_inventory',
  RECIPES: 'meowmeal_prod_recipes',
  UPDATED_AT: 'meowmeal_prod_updated_at',
  CLOUD_DOC_ID: 'meowmeal_prod_cloud_doc_id',
};

const LEGACY_DEMO_KEYS = [
  'meowmeal_wx_user',
  'meowmeal_wx_cats',
  'meowmeal_wx_inventory',
  'meowmeal_wx_recipes',
];

let cloudReady = false;
let cloudInitAttempted = false;
let cloudSyncPromise = null;
let pushTimer = null;
let pushing = false;
let pendingPush = false;
const syncListeners = [];

function getTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function generateShortId() {
  return String(100000 + Math.floor(Math.random() * 900000));
}

function computeDaysUsed(firstUseDate) {
  if (!firstUseDate) return 1;
  const start = new Date(String(firstUseDate).replace(/-/g, '/'));
  if (isNaN(start.getTime())) return 1;
  const now = new Date();
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.max(1, Math.floor((today - startDay) / (24 * 60 * 60 * 1000)) + 1);
}

function createDefaultUser() {
  return {
    nickname: '铲屎官',
    firstUseDate: getTodayStr(),
    daysUsed: 1,
    shortId: generateShortId(),
  };
}

function safeGet(key, fallback) {
  try {
    if (typeof wx !== 'undefined' && wx.getStorageSync) {
      const val = wx.getStorageSync(key);
      if (val !== '' && val !== null && val !== undefined) {
        return val;
      }
    }
  } catch (e) {
    console.error('wx.getStorageSync failed:', e);
  }
  return JSON.parse(JSON.stringify(fallback));
}

function safeSet(key, value) {
  try {
    if (typeof wx !== 'undefined' && wx.setStorageSync) {
      wx.setStorageSync(key, value);
    }
  } catch (e) {
    console.error('wx.setStorageSync failed:', e);
  }
}

function getLocalUpdatedAt() {
  const val = safeGet(KEYS.UPDATED_AT, 0);
  const num = Number(val);
  return isNaN(num) ? 0 : num;
}

function setLocalUpdatedAt(ts) {
  safeSet(KEYS.UPDATED_AT, Number(ts) || Date.now());
}

function getCachedCloudDocId() {
  const val = safeGet(KEYS.CLOUD_DOC_ID, '');
  return typeof val === 'string' ? val : '';
}

function setCachedCloudDocId(docId) {
  safeSet(KEYS.CLOUD_DOC_ID, docId || '');
}

function hasMeaningfulLocalData() {
  const cats = getCats();
  const recipes = getRecipes();
  const inventory = getInventory();
  const user = getUser();
  return (
    cats.length > 0 ||
    recipes.length > 0 ||
    inventory.length > 0 ||
    (user.nickname && user.nickname !== '铲屎官')
  );
}

function notifySyncListeners() {
  syncListeners.slice().forEach((fn) => {
    try {
      fn();
    } catch (e) {
      console.error('sync listener error:', e);
    }
  });
}

function onSyncUpdate(listener) {
  if (typeof listener !== 'function') return function () {};
  syncListeners.push(listener);
  return function unsubscribe() {
    const idx = syncListeners.indexOf(listener);
    if (idx !== -1) syncListeners.splice(idx, 1);
  };
}

function ensureInitialized() {
  if (typeof wx === 'undefined' || !wx.getStorageSync) return;
  // 清理旧版演示初始化缓存，确保上线为纯净空状态
  LEGACY_DEMO_KEYS.forEach((legacyKey) => {
    try {
      if (wx.removeStorageSync) wx.removeStorageSync(legacyKey);
    } catch (e) {
      // ignore
    }
  });

  const existingUser = wx.getStorageSync(KEYS.USER);
  if (!existingUser) {
    safeSet(KEYS.USER, createDefaultUser());
  } else if (!existingUser.shortId) {
    safeSet(
      KEYS.USER,
      Object.assign({}, existingUser, {
        shortId: generateShortId(),
        firstUseDate: existingUser.firstUseDate || getTodayStr(),
      })
    );
  }

  if (wx.getStorageSync(KEYS.CATS) === '') safeSet(KEYS.CATS, []);
  if (wx.getStorageSync(KEYS.INVENTORY) === '') safeSet(KEYS.INVENTORY, []);
  if (wx.getStorageSync(KEYS.RECIPES) === '') safeSet(KEYS.RECIPES, []);
}

function getUser() {
  const raw = safeGet(KEYS.USER, null);
  let user = raw && typeof raw === 'object' ? raw : createDefaultUser();
  let needsPersist = !raw;

  if (!user.shortId) {
    user = Object.assign({}, user, { shortId: generateShortId() });
    needsPersist = true;
  }
  if (!user.firstUseDate) {
    user = Object.assign({}, user, { firstUseDate: getTodayStr() });
    needsPersist = true;
  }
  if (needsPersist) {
    safeSet(KEYS.USER, user);
  }

  const firstUseDate = user.firstUseDate || getTodayStr();
  return Object.assign({}, user, {
    nickname: user.nickname || '铲屎官',
    shortId: String(user.shortId),
    firstUseDate,
    daysUsed: computeDaysUsed(firstUseDate),
  });
}

function saveUser(user) {
  const current = getUser();
  const next = Object.assign({}, current, user, {
    nickname: (user && user.nickname) || current.nickname || '铲屎官',
    shortId: (user && user.shortId) || current.shortId || generateShortId(),
    firstUseDate: (user && user.firstUseDate) || current.firstUseDate || getTodayStr(),
  });
  safeSet(KEYS.USER, next);
  setLocalUpdatedAt(Date.now());
  scheduleCloudPush();
}

function getCats() {
  const list = safeGet(KEYS.CATS, []);
  return Array.isArray(list) ? list : [];
}

function saveCats(cats) {
  safeSet(KEYS.CATS, Array.isArray(cats) ? cats : []);
  setLocalUpdatedAt(Date.now());
  scheduleCloudPush();
}

function getInventory() {
  const list = safeGet(KEYS.INVENTORY, []);
  return Array.isArray(list) ? list : [];
}

function saveInventory(items) {
  safeSet(KEYS.INVENTORY, Array.isArray(items) ? items : []);
  setLocalUpdatedAt(Date.now());
  scheduleCloudPush();
}

function getRecipes() {
  const list = safeGet(KEYS.RECIPES, []);
  return Array.isArray(list) ? list : [];
}

function saveRecipes(recipes) {
  safeSet(KEYS.RECIPES, Array.isArray(recipes) ? recipes : []);
  setLocalUpdatedAt(Date.now());
  scheduleCloudPush();
}

function getRecipeById(id) {
  return getRecipes().find((r) => r.id === id) || null;
}

// ==========================================
// 微信云开发（基于 _openid 自动隔离，零登录静默同步）
// ==========================================

function initCloud() {
  if (cloudReady) return true;
  if (cloudInitAttempted) return cloudReady;
  cloudInitAttempted = true;

  if (!cloudConfig.ENABLED) return false;
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.init) return false;

  try {
    const initOpts = { traceUser: true };
    if (cloudConfig.CLOUD_ENV_ID) {
      initOpts.env = cloudConfig.CLOUD_ENV_ID;
    }
    wx.cloud.init(initOpts);
    cloudReady = true;
    return true;
  } catch (e) {
    console.warn('wx.cloud.init skipped (falling back to local storage):', e);
    cloudReady = false;
    return false;
  }
}

function getCloudCollection() {
  if (!initCloud()) return null;
  try {
    const db = wx.cloud.database(
      cloudConfig.CLOUD_ENV_ID ? { env: cloudConfig.CLOUD_ENV_ID } : undefined
    );
    return db.collection(cloudConfig.COLLECTION || 'user_data');
  } catch (e) {
    console.warn('getCloudCollection failed:', e);
    return null;
  }
}

function buildCloudPayload(updatedAt) {
  const user = getUser();
  const cleanUser = {
    nickname: user.nickname || '铲屎官',
    firstUseDate: user.firstUseDate || getTodayStr(),
    shortId: user.shortId || generateShortId(),
  };
  return {
    shortId: cleanUser.shortId,
    user: cleanUser,
    cats: getCats(),
    inventory: getInventory(),
    recipes: getRecipes(),
    updatedAt: Number(updatedAt) || getLocalUpdatedAt() || Date.now(),
    schemaVersion: 1,
  };
}

function applyCloudDocToLocal(doc) {
  if (!doc || typeof doc !== 'object') return;

  const existingUser = getUser();
  const cloudUser = doc.user && typeof doc.user === 'object' ? doc.user : {};
  const mergedUser = {
    nickname: cloudUser.nickname || existingUser.nickname || '铲屎官',
    firstUseDate: cloudUser.firstUseDate || existingUser.firstUseDate || getTodayStr(),
    shortId: String(doc.shortId || cloudUser.shortId || existingUser.shortId || generateShortId()),
  };

  safeSet(KEYS.USER, mergedUser);
  safeSet(KEYS.CATS, Array.isArray(doc.cats) ? doc.cats : []);
  safeSet(KEYS.INVENTORY, Array.isArray(doc.inventory) ? doc.inventory : []);
  safeSet(KEYS.RECIPES, Array.isArray(doc.recipes) ? doc.recipes : []);
  setLocalUpdatedAt(Number(doc.updatedAt) || Date.now());
  if (doc._id) {
    setCachedCloudDocId(doc._id);
  }
}

function pushLocalToCloud() {
  const col = getCloudCollection();
  if (!col) return Promise.resolve(false);

  if (pushing) {
    pendingPush = true;
    return Promise.resolve(false);
  }

  pushing = true;
  pendingPush = false;

  const ts = getLocalUpdatedAt() || Date.now();
  setLocalUpdatedAt(ts);
  const payload = buildCloudPayload(ts);
  const cachedId = getCachedCloudDocId();

  const finish = (ok) => {
    pushing = false;
    if (pendingPush) {
      pendingPush = false;
      scheduleCloudPush(200);
    }
    return ok;
  };

  const upsertByQuery = () => {
    return col
      .limit(1)
      .get()
      .then((res) => {
        const docs = (res && res.data) || [];
        if (docs.length > 0 && docs[0]._id) {
          const docId = docs[0]._id;
          setCachedCloudDocId(docId);
          return col.doc(docId).update({ data: payload }).then(() => finish(true));
        }
        return col.add({ data: payload }).then((addRes) => {
          if (addRes && addRes._id) {
            setCachedCloudDocId(addRes._id);
          }
          return finish(true);
        });
      })
      .catch((err) => {
        console.warn('Cloud push failed (kept safely in local storage):', err);
        return finish(false);
      });
  };

  if (cachedId) {
    return col
      .doc(cachedId)
      .update({ data: payload })
      .then(() => finish(true))
      .catch(() => {
        // 缓存的 _id 可能被后台清空或切换了环境，重新查询一次
        setCachedCloudDocId('');
        return upsertByQuery();
      });
  }

  return upsertByQuery();
}

function scheduleCloudPush(delayMs) {
  if (!cloudConfig.ENABLED) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    pushLocalToCloud();
  }, typeof delayMs === 'number' ? delayMs : 450);
}

/**
 * 启动时静默同步：微信自动按当前用户 _openid 读取/写入 user_data
 * - 新设备（本地为空、云端有数据）：自动拉取云端数据到本地并刷新界面
 * - 老设备首次上云（本地有数据、云端为空）：自动将本地数据上传并绑定 _openid
 * - 多设备均有数据：按最新 updatedAt 双向同步
 */
function syncFromCloudOnLaunch() {
  if (cloudSyncPromise) return cloudSyncPromise;

  const col = getCloudCollection();
  if (!col) return Promise.resolve({ synced: false, source: 'local' });

  cloudSyncPromise = col
    .limit(1)
    .get()
    .then((res) => {
      const docs = (res && res.data) || [];
      const cloudDoc = docs.length > 0 ? docs[0] : null;
      const localTs = getLocalUpdatedAt();
      const localHasData = hasMeaningfulLocalData();

      if (cloudDoc) {
        if (cloudDoc._id) setCachedCloudDocId(cloudDoc._id);
        const cloudTs = Number(cloudDoc.updatedAt) || 0;

        if (!localHasData || cloudTs > localTs) {
          // 云端更新，或当前为新设备：拉取云端数据到本地
          applyCloudDocToLocal(cloudDoc);
          notifySyncListeners();
          return { synced: true, source: 'cloud' };
        }

        if (localTs > cloudTs) {
          // 本地有离线期间的新修改：推送到云端（保留云端既有 shortId 保持跨端一致）
          if (cloudDoc.shortId) {
            const u = getUser();
            if (u.shortId !== String(cloudDoc.shortId)) {
              safeSet(KEYS.USER, Object.assign({}, u, { shortId: String(cloudDoc.shortId) }));
            }
          }
          return pushLocalToCloud().then(() => ({ synced: true, source: 'local_pushed' }));
        }

        return { synced: true, source: 'in_sync' };
      }

      // 云端尚无该 _openid 记录：立即初始化一条云端文档（包含自动生成的 shortId 与现有本地数据）
      return pushLocalToCloud().then((ok) => ({
        synced: ok,
        source: ok ? 'cloud_created' : 'local',
      }));
    })
    .catch((err) => {
      // 未开通云开发或尚未创建 user_data 集合时静默降级为本地模式，不影响任何使用
      console.warn('Cloud sync skipped (using local storage):', err);
      return { synced: false, source: 'local' };
    })
    .finally(() => {
      cloudSyncPromise = null;
    });

  return cloudSyncPromise;
}

function initCloudAndSync() {
  ensureInitialized();
  if (initCloud()) {
    return syncFromCloudOnLaunch();
  }
  return Promise.resolve({ synced: false, source: 'local' });
}

module.exports = {
  ensureInitialized,
  initCloudAndSync,
  syncFromCloudOnLaunch,
  pushLocalToCloud,
  onSyncUpdate,
  getUser,
  saveUser,
  getCats,
  saveCats,
  getInventory,
  saveInventory,
  getRecipes,
  saveRecipes,
  getRecipeById,
};
