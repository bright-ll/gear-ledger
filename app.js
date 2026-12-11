/* =========================================================
   我的物品 · 日均成本台账
   纯前端，数据存 localStorage
   ========================================================= */
(function () {
  'use strict';

  /* ---------- 常量 ---------- */
  var LS = 'gearLedger.v2';
  var DEMO_TIP_KEY = 'gearLedger.v2.demoTipClosed';
  /* OPT-06A：4MB 设计目标与 80%/100% 提示阈值 */
  var STORAGE_TARGET_BYTES = 4194304;
  var STORAGE_WARN_BYTES = 3355444;
  var STORAGE_TARGET_PHOTOS = 80;
  var STORAGE_WARN_PHOTOS = 64;
  var LS_STORAGE_WARN = 'gearLedger.storageWarn';
  var storageWarnMemory = '';
  var FIRST_RUN_KEY = 'gearLedger.firstRunDone';
  var LS_CATS = 'gearLedger.cats';
  var LS_OUTDOOR_CATS = 'gearLedger.outdoorCats';
  /* OPT-07：导入安全标记，属于同步安全元数据，不进入六类业务数据。 */
  var LS_IMPORT_RECOVERY = 'gearLedger.importRecovery';
  var LS_STATS_SCOPE = 'gear-ledger-stats-scope';
  var LS_USAGE_SCOPE = 'gear-ledger-usage-scope';
  var LS_CUR = 'gearLedger.cur';
  var LS_THEME = 'gearLedger.theme';
  /* 阶段2：v2 数据模型版本标记，独立 key，不进入六类同步数据。 */
  var LS_DATA_MODEL = 'gearLedger.dataModelVersion';
  var DATA_MODEL_SUPPORTED = 2;
  var dataModelWarned = false;
  var stage3V2WriteWarned = false;
  /* 阶段3 M2：迁移完成标记只存本机，不进入六类业务数据，也不参与云同步。 */
  var LS_V2_MIGRATION_DONE = 'gearLedger.v2MigrationDone';
  var LS_V2_MIGRATION_LEDGER = 'gearLedger.v2MigrationLedger';
  var LS_V2_MIGRATION_BACKUP = 'gearLedger.v2MigrationBackup';
  var LS_V2_MIGRATION_ACTIVE = 'gearLedger.v2MigrationActive';
  var LS_V2_MIGRATION_ACK = 'gearLedger.v2MigrationBackupAck';
  var migrationFrozenWarned = false;
  var V2_MIGRATION_DONE = (function () {
    try { return localStorage.getItem(LS_V2_MIGRATION_DONE) === '1'; } catch (e) { return false; }
  })();
  var v2MigrationWriteActive = false;
  var V2_MIGRATION_ACTIVE = (function () {
    try { return localStorage.getItem(LS_V2_MIGRATION_ACTIVE) === '1'; } catch (e) { return false; }
  })();
  /* 阶段3 B1：真实 8765 不设置该全局，新建仍走 v1；隔离测试在 app.js 前注入 true。
     M2：迁移完成标记也只在本机生效，另一台设备不会因为本机标记而提前启用 V2。 */
  var STAGE3_V2_CREATE_BASE = glStage3CanCreateV2(
    typeof window !== 'undefined' ? window.__GL_STAGE3_V2_CREATE__ : undefined
  );
  var STAGE3_V2_CREATE = STAGE3_V2_CREATE_BASE || V2_MIGRATION_DONE;
  /* OPT-06B：本地保存失败状态。savePending 用 sessionStorage，刷新后只提示一次；
     不写入业务数据，不参与同步。 */
  var LS_SAVE_PENDING = 'gearLedger.savePending';
  var localSaveState = 'ok';
  /* 同步已写远端但本地写失败时，记住“远端实际拥有的那份数据”；
     本地恢复后按这份快照补交基线，不能把失败期间的新改动一起算进基线。 */
  var pendingBaselineDB = null;
  var pendingBaselineToken = null;
  /* 同一轮提交的持久身份；补交必须与 dirty 中的 commitId/snapshotHash 完全一致。 */
  var pendingBaselineCommitId = '';
  var pendingBaselineSnapshotHash = '';
  /* 快照不可安全补交（克隆失败/目标失效）时保持阻断，等显式失效/恢复清理。 */
  var pendingBaselineUnavailable = false;
  var pendingSaveNotice = (function () {
    try { return sessionStorage.getItem(LS_SAVE_PENDING) === '1'; } catch (e) { return false; }
  })();
  /* OPT-02：冲突状态只存本机，不进入六类同步数据。 */
  var LS_CONFLICTS = 'gear.sync.conflicts';
  var conflictItems = loadConflictItems();
  var lastConflictToastKey = conflictKeyOf(conflictItems);
  var DEFAULT_CATS = ['户外', '数码', '家电', '生活用品', '家具', '其他'];

  /* ---------- OPT-07：导入/恢复安全状态 ---------- */
  var importSyncHeld = false;
  var importRecoveryUnsafe = false;
  var importRecoveryMode = false;
  var importRecoveryReason = '';
  var priorLocalSaveState = 'ok';
  var priorCloudBlocked = false;
  var pendingImportPlan = null;

  function readImportRecoveryAtBoot() {
    var raw;
    try { raw = localStorage.getItem(LS_IMPORT_RECOVERY); }
    catch (e) { return { active: true, reason: 'read_error', state: '', raw: null }; }
    if (raw == null) return { active: false, reason: '', state: '', raw: null };
    try {
      var o = JSON.parse(raw);
      if (!o || typeof o !== 'object') {
        return { active: true, reason: 'invalid', state: '', raw: raw };
      }
      var st = String(o.state || '');
      if (st !== 'committing' && st !== 'partial' && st !== 'baseline') {
        return { active: true, reason: 'invalid', state: st, raw: raw };
      }
      return { active: true, reason: 'marker', state: st, raw: raw };
    } catch (e) {
      return { active: true, reason: 'invalid', state: '', raw: raw };
    }
  }

  var importBootState = readImportRecoveryAtBoot();
  if (importBootState.active) {
    importRecoveryMode = true;
    importRecoveryUnsafe = true;
    importSyncHeld = true;
    importRecoveryReason = importBootState.reason;
  }

  function isImportSyncHeld() {
    return importSyncHeld || importRecoveryUnsafe || importRecoveryMode;
  }
  var CATS = loadCats();
  var CURS = ['¥', '$', '€', '£', '₩'];
  var CUR = (function () {
    try {
      var v = localStorage.getItem(LS_CUR);
      return CURS.indexOf(v) >= 0 ? v : '¥';
    } catch (e) { return '¥'; }
  })();
  var STATES = ['全部', '服役中', '已超期', '已退役', '预备役'];
  var PRICE_RANGES = [
    { k: '全部', label: '全部' },
    { k: 'lt500', label: '500 以下' },
    { k: '500to1500', label: '500–1500' },
    { k: '1500to3000', label: '1500–3000' },
    { k: 'gt3000', label: '3000 以上' }
  ];
  /* ---------- 行程 / 使用记录 / 打包模板 ---------- */
  var TRIP_TYPES = ['轻装一日', '重装露营', '多日穿越', '雪山', '城市周边'];
  var TRIP_STATUSES = ['计划中', '进行中', '已完成', '已取消'];
  var SEASONS = ['通用', '春', '夏', '秋', '冬'];
  var USAGE_SOURCES = ['行程生成', '手动补录'];
  var TRIP_TYPE_ICON = {
    '轻装一日': '🥾', '重装露营': '⛺', '多日穿越': '🏔️',
    '雪山': '❄️', '城市周边': '🏙️'
  };
  var TRIP_STATUS_CLASS = {
    '计划中': 'plan', '进行中': 'doing', '已完成': 'done', '已取消': 'cancel'
  };
  var EXPENSE_CATS = ['交通', '住宿', '餐饮', '其他'];
  var EXPENSE_SUBS = ['地铁', '公交', '高铁', '火车', '飞机', '自驾', '出租车', '网约车', '拼车', '过路费', '停车费', '其他'];
  var LS_TPL_SEED = 'gearLedger.tplSeeded';
  var LS_TRIP_SEED = 'gearLedger.tripSeeded';
  /* 装备库分类：固定 8 类，界面不提供增删入口，不从 storage 读取 */
  var GEAR_CATS = ['背负', '穿着', '鞋袜', '睡眠', '饮食', '行进', '安全', '数码'];
  var GEAR_CAT_ICON = {
    '背负': '🎒', '穿着': '🧥', '鞋袜': '🥾', '睡眠': '🛌',
    '饮食': '🍳', '行进': '🧭', '安全': '🛡️', '数码': '📱'
  };
  /* 仅用于兼容历史数据：旧分类 → 新分类的兜底 */
  var GEAR_CAT_LEGACY = {
    '户外': '行进', '睡眠': '睡眠', '背负': '背负', '鞋靴': '鞋袜',
    '照明': '行进', '炊具': '饮食', '其他': '行进'
  };
  /* ---------- 工具 ---------- */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function loadCats() {
    try {
      var raw = localStorage.getItem('gearLedger.cats');
      if (!raw) return DEFAULT_CATS.slice();
      var a = JSON.parse(raw);
      if (!Array.isArray(a)) return DEFAULT_CATS.slice();
      a = a.filter(function (c) { return typeof c === 'string' && c.trim(); });
      return a.length ? a : DEFAULT_CATS.slice();
    } catch (e) { return DEFAULT_CATS.slice(); }
  }
  function saveCats() {
    if (importRecoveryMode || importRecoveryUnsafe || importSyncHeld) return false;
    try { localStorage.setItem(LS_CATS, JSON.stringify(CATS)); } catch (e) { return false; }
    return true;
  }
  /* 分类的完整来源 = 分类列表 + 已有物品里出现过的分类。
     物品分类会跟着云端数据走，所以换设备后也能自动补齐。 */
  function allCats() {
    var list = CATS.slice();
    (DB.items || []).forEach(function (it) {
      if (it.deleted || !it.cat) return;
      if (list.indexOf(it.cat) < 0) list.push(it.cat);
    });
    return list;
  }
  /* 把物品里的历史分类并进分类列表，统一各处的下拉框 */
  function syncCatsFromItems() {
    var before = CATS.length;
    (DB.items || []).forEach(function (it) {
      if (!it.deleted && it.cat && CATS.indexOf(it.cat) < 0) CATS.push(it.cat);
    });
    if (CATS.length !== before) saveCats();
  }

  /* ---------- 户外范围 ----------
     分类级默认 + 物品级覆盖，决定分析页算不算这件物品。
     分类归属只存本地（和分类列表一致），物品级覆盖跟着记录同步。 */
  var OUTDOOR_CATS = loadOutdoorCats();
  function loadOutdoorCats() {
    try {
      var raw = localStorage.getItem(LS_OUTDOOR_CATS);
      if (!raw) return null;
      var o = JSON.parse(raw);
      return (o && typeof o === 'object') ? o : null;
    } catch (e) { return null; }
  }
  function saveOutdoorCats() {
    if (importRecoveryMode || importRecoveryUnsafe || importSyncHeld) return false;
    try { localStorage.setItem(LS_OUTDOOR_CATS, JSON.stringify(OUTDOOR_CATS || {})); } catch (e) { return false; }
    return true;
  }
  /* 首次升级按历史数据推测：只有「整类物品都带装备资料」才算户外，
     避免数码里一个头灯把整类数码都算进来。 */
  function ensureOutdoorCats() {
    if (OUTDOOR_CATS) return;
    var map = {}, total = {}, evidence = {};
    (DB.items || []).forEach(function (it) {
      if (!it || it.deleted || !it.cat) return;
      total[it.cat] = (total[it.cat] || 0) + 1;
      if (it.gearCat || it.catalogId) evidence[it.cat] = (evidence[it.cat] || 0) + 1;
    });
    allCats().forEach(function (c) {
      map[c] = (c === '户外') || (total[c] > 0 && evidence[c] === total[c]);
    });
    OUTDOOR_CATS = map;
    saveOutdoorCats();
  }
  function isOutdoorCat(name) {
    if (!name) return false;
    if (OUTDOOR_CATS && OUTDOOR_CATS[name] != null) return !!OUTDOOR_CATS[name];
    return name === '户外';
  }
  function isOutdoorItem(it) {
    if (!it || it.deleted) return false;
    return isOutdoorItemIncludingDeleted(it);
  }
  /* 记录中心的历史 usage：资产已软删除时仍按资产原有户外归属显示 */
  function isOutdoorItemIncludingDeleted(it) {
    if (!it) return false;
    if (it.outdoor === true) return true;
    if (it.outdoor === false) return false;
    return isOutdoorCat(it.cat);
  }

  /* ---------- 使用计数方式 ----------
     none 不统计 / daily 常用按天折算 / trip 户外专用按行程 / manual 偶尔使用手动 +1 */
  var USE_MODE_LABEL = {
    none: '不统计',
    daily: '常用（每天）',
    trip: '户外专用（按行程）',
    manual: '偶尔使用（手动 +1）'
  };
  function useModeOf(it) {
    if (!it) return 'none';
    var m = it.useMode;
    if (m === 'daily' || m === 'trip' || m === 'manual' || m === 'none') return m;
    /* 兼容旧数据：trackPerUse 为真时，户外物品按行程、其余按手动 */
    return it.trackPerUse ? (isOutdoorItem(it) ? 'trip' : 'manual') : 'none';
  }
  function tracksUse(it) { return useModeOf(it) !== 'none'; }

  /* 常用设备：按自然日折算，含首尾；不写 usage 记录 */
  function dailyUseDays(it) {
    if (!it || useModeOf(it) !== 'daily') return 0;
    var from = parseDate(it.dailyFrom || it.purchaseDate);
    var end = it.dailyTo ? parseDate(it.dailyTo) : parseDate(todayStr());
    var today = parseDate(todayStr());
    if (!from || !end || !today) return 0;
    if (end > today) end = today;
    if (end < from) return 0;
    return Math.round((end - from) / 86400000) + 1;
  }

  /* 统计某天及之后的使用次数，用于常用设备避免和按天折算重复 */
  function usageCountSince(assetId, from, realOnly) {
    var n = 0;
    usageRecordsOf(assetId, realOnly).forEach(function (u) {
      if (!from || !u.date || u.date >= from) n += Number(u.count) || 1;
    });
    return n;
  }

  /* 首次升级：把老的 trackPerUse 推断成使用计数方式 */
  function ensureUseModes() {
    var changed = false;
    (DB.items || []).forEach(function (it) {
      if (!it || it.deleted || it.useMode) return;
      it.useMode = it.trackPerUse ? (isOutdoorItem(it) ? 'trip' : 'manual') : 'none';
      it.trackPerUse = it.useMode !== 'none';
      changed = true;
    });
    if (changed) { invalidateSyncBaseline('migration'); saveAll(); }
  }

  /* 日常分类的物品默认按天折算，户外默认按行程，其余默认手动 */
  var DAILY_USE_CATS = { '数码': 1, '家电': 1, '家具': 1, '生活用品': 1 };
  function defaultUseMode(d) {
    if (d && (d.gearCat || d.catalogId)) return 'trip';
    if (d && d.cat && isOutdoorCat(d.cat)) return 'trip';
    if (d && d.cat && DAILY_USE_CATS[d.cat]) return 'daily';
    return 'manual';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  /* 图标：内置 SVG 图标 id、上传的图片（data URL）或旧版 emoji 都兼容 */
  function isImgIcon(v) { return typeof v === 'string' && v.indexOf('data:image/') === 0; }
  function svgIcon(v) { return (window.GL_ICONS && typeof v === 'string') ? window.GL_ICONS[v] : ''; }
  function iconMarkup(v) {
    var three = (window.GL_ICON3D && typeof v === 'string') ? window.GL_ICON3D[v] : '';
    if (three) return '<img class="ico-img ico-3d" src="' + three + '" alt="">';
    if (isImgIcon(v)) return '<img class="ico-img" src="' + esc(v) + '" alt="">';
    var s = svgIcon(v);
    if (s) return '<svg class="ico-svg" viewBox="0 0 24 24" aria-hidden="true">' + s + '</svg>';
    return esc(v || '📦');
  }
  function emojiIcon(v, cat) {
    if (typeof v === 'string' && v && !isImgIcon(v) && !svgIcon(v) &&
        !(window.GL_ICON3D && window.GL_ICON3D[v])) return v;
    return catIcon(cat);
  }
  function group(n, dropZero) {
    var s = (Number(n) || 0).toFixed(2);
    if (dropZero) s = s.replace(/\.00$/, '');
    var p = s.split('.');
    p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return p.join('.');
  }
  function money(n) { return group(n, true); }
  function money2(n) { return group(n, true); }
  function cash(n) { return '<em class="cur">' + CUR + '</em>' + money(n); }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function parseDate(s) {
    if (!s) return null;
    var p = String(s).split('-');
    if (p.length !== 3) return null;
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return isNaN(d) ? null : d;
  }
  function diffDays(from, to) {
    var a = parseDate(from), b = parseDate(to || todayStr());
    if (!a || !b) return 0;
    return Math.max(0, Math.round((b - a) / 86400000));
  }
  function addDays(s, n) {
    var d = parseDate(s);
    if (!d) return '';
    d.setDate(d.getDate() + n);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function fmtDate(s) {
    var d = parseDate(s);
    if (!d) return '—';
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  function uid() { return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  var usageCountCache = null;
  var usageRealCountCache = null;
  var toastTimer;
  var toastAction = null;
  function toast(msg, opts) {
    var t = $('#toast');
    var action = opts && opts.action;
    t.innerHTML = '<span class="toast-msg">' + esc(msg) + '</span>' +
      (action ? '<button class="toast-act" type="button">' + esc(action) + '</button>' : '');
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastAction = (action && opts.onAction) ? opts.onAction : null;
    toastTimer = setTimeout(function () {
      t.classList.remove('on');
      toastAction = null;
    }, action ? 6000 : 1900);
  }
  function runToastAction() {
    var fn = toastAction;
    if (!fn) return;
    toastAction = null;
    clearTimeout(toastTimer);
    $('#toast').classList.remove('on');
    fn();
  }

  /* ---------- 存储 ---------- */
  function load(key, fallback) {
    try {
      var raw = localStorage.getItem(LS);
      if (!raw) return fallback;
      var obj = JSON.parse(raw);
      return obj[key] == null ? fallback : obj[key];
    } catch (e) { return fallback; }
  }
  function loadArr(key) {
    var v = load(key, null);
    return Array.isArray(v) ? v : [];
  }
  /* ---------- OPT-06B：本地保存失败反馈 ---------- */
  function isQuotaError(e) {
    if (!e) return false;
    var name = String(e.name || '');
    var msg = String(e.message || '');
    return name === 'QuotaExceededError' ||
      name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      /quota|storage full|空间/i.test(msg);
  }

  function rememberSavePending() {
    try { sessionStorage.setItem(LS_SAVE_PENDING, '1'); } catch (e) {}
  }

  function clearSavePending() {
    try { sessionStorage.removeItem(LS_SAVE_PENDING); } catch (e) {}
  }

  function showSaveBanner(kind) {
    if (!document.body) return;
    var el = $('#local-save-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'local-save-banner';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);' +
        'bottom:calc(78px + var(--safe-b,0px));z-index:70;width:calc(100% - 32px);max-width:528px;' +
        'box-sizing:border-box;display:none;align-items:center;gap:10px;padding:10px 12px;' +
        'border-radius:12px;background:#7a2e2e;color:#fff;font-size:12.5px;line-height:1.45;' +
        'box-shadow:0 8px 24px rgba(0,0,0,.28)';
      el.innerHTML = '<span id="local-save-text" style="flex:1;min-width:0"></span>' +
        '<button id="local-save-retry" type="button" style="flex:none;border:1px solid rgba(255,255,255,.55);' +
        'color:#fff;background:transparent;border-radius:999px;padding:5px 10px;font-size:12px;font-weight:700">重试</button>';
      document.body.appendChild(el);
      $('#local-save-retry').addEventListener('click', function () {
        if (saveAll()) toast('已保存到本机');
      });
    }
    var text = $('#local-save-text');
    if (text) {
      text.textContent = kind === 'quota'
        ? '本地未保存：空间不足。删掉几张照片后点“重试”；刷新会丢失本次修改。'
        : '本地未保存：本地存储不可用。刷新会丢失本次修改。';
    }
    el.setAttribute('data-kind', kind);
    el.style.display = 'flex';
  }

  function hideSaveBanner() {
    var el = $('#local-save-banner');
    if (el) el.style.display = 'none';
  }

  /* 保存失败时，调用方用它压掉“已添加/已更新”等成功提示，避免虚假成功。 */
  function toastIfSaved(msg, opts) {
    if (localSaveState === 'ok') toast(msg, opts);
  }

  /* OPT-02：数据迁移/导入等改变本地数据后，旧基线不能继续使用。 */
  function invalidateSyncBaseline(reason) {
    try {
      if (!window.Cloud || !Cloud.invalidateBaseline) return 'skipped';
      return Cloud.invalidateBaseline(reason || 'migration') ? 'ok' : 'failed';
    } catch (e) { return 'failed'; }
  }

  /* OPT-06C：基线失效时只丢弃失败轮快照，不解除 blocked、不清 dirty、不调度同步。 */
  function clearPendingBaselineSnapshot() {
    pendingBaselineDB = null;
    pendingBaselineToken = null;
    pendingBaselineCommitId = '';
    pendingBaselineSnapshotHash = '';
    pendingBaselineUnavailable = false;
  }

  /* OPT-06C：本地保存安全门。失败时不再调度同步，并通知 Cloud 暂停。 */
  function markLocalSaveFailure(e) {
    var kind = isQuotaError(e) ? 'quota' : 'unavailable';
    localSaveState = kind;
    rememberSavePending();
    showSaveBanner(kind);
    toast(kind === 'quota'
      ? '本地空间不够了，删掉几张照片再试'
      : '本地存储不可用，刷新后会丢失');
    try {
      if (window.Cloud) {
        if (Cloud.setLocalSaveBlocked) Cloud.setLocalSaveBlocked(true);
        if (Cloud.cancelScheduledSync) Cloud.cancelScheduledSync();
      }
    } catch (x) {}
  }

  function isLocalSaveBlocked() {
    if (localSaveState !== 'ok') return true;
    try { return !!(window.Cloud && Cloud.isLocalSaveBlocked && Cloud.isLocalSaveBlocked()); } catch (e) { return false; }
  }

  function markLocalWriteOk() {
    localSaveState = 'ok';
    clearSavePending();
    hideSaveBanner();
  }

  function finishLocalSaveSuccess(opts) {
    var preserve = !!(opts && opts.preserveExistingBlock);
    if (!preserve) markLocalWriteOk();

    /* 同步过程中本地写失败后的首次成功保存：按失败轮的远端快照补交基线，
       避免旧 dirty 让后续同步 fail-closed，也避免把失败期间的新改动误记为已同步。 */
    var baselineOk = true;
    if (preserve) {
      baselineOk = false;
    } else if (importRecoveryUnsafe || importSyncHeld) {
      /* 导入安全闸存在时不允许补交旧快照或解除阻断。 */
      baselineOk = false;
    } else {
      if (pendingBaselineUnavailable) {
        baselineOk = false;
        toast('同步基线快照不可用，请导出备份后重新连接');
        try { if (window.Cloud && Cloud.setLocalSaveBlocked) Cloud.setLocalSaveBlocked(true); } catch (x) {}
      }
      if (!pendingBaselineUnavailable && pendingBaselineDB && window.Cloud && Cloud.commitBaseline) {
        if (!pendingBaselineToken || !pendingBaselineCommitId || !pendingBaselineSnapshotHash) {
          /* 没有创建时令牌/提交身份，绝不允许走无身份补交。 */
          clearPendingBaselineSnapshot();
          pendingBaselineUnavailable = true;
          baselineOk = false;
          toast('同步提交身份缺失，旧基线快照已丢弃，请重新连接');
          try { if (window.Cloud && Cloud.setLocalSaveBlocked) Cloud.setLocalSaveBlocked(true); } catch (x) {}
        } else if (Cloud.isBaselineTokenCurrent &&
            !Cloud.isBaselineTokenCurrent(pendingBaselineToken)) {
          /* 目标已变化但没收到失效回调：旧快照直接丢弃，绝不提交给新目标。 */
          clearPendingBaselineSnapshot();
          pendingBaselineUnavailable = true;
          baselineOk = false;
          toast('同步目标已变化，旧基线快照已丢弃，请重新连接');
          try { if (window.Cloud && Cloud.setLocalSaveBlocked) Cloud.setLocalSaveBlocked(true); } catch (x) {}
        } else {
          baselineOk = !!Cloud.commitBaseline(pendingBaselineDB, pendingBaselineToken,
            { requireToken: true, allowPending: true,
              commitId: pendingBaselineCommitId, snapshotHash: pendingBaselineSnapshotHash });
          if (baselineOk) {
            pendingBaselineDB = null;
            pendingBaselineToken = null;
            pendingBaselineCommitId = '';
            pendingBaselineSnapshotHash = '';
            pendingBaselineUnavailable = false;
          } else {
            toast('冲突基线未能安全保存，请导出备份后重新连接');
            try { if (window.Cloud && Cloud.setLocalSaveBlocked) Cloud.setLocalSaveBlocked(true); } catch (x) {}
          }
        }
      }
    }
    if (baselineOk && !preserve && !v2MigrationWriteActive && !v2MigrationFreezeNeeded()) {
      try { if (window.Cloud && Cloud.setLocalSaveBlocked) Cloud.setLocalSaveBlocked(false); } catch (x) {}
      if (window.Cloud && Cloud.enabled() && Cloud.isReady()) {
        Cloud.scheduleSync(DB);
      }
    }
    try { storageAfterSave(); } catch (e) {}
    return { localOk: true, syncOk: baselineOk };
  }

  /* 阶段2：数据模型版本只读保护与标记 */
  function dataModelTooNew() {
    try { return Number(localStorage.getItem(LS_DATA_MODEL) || 0) > DATA_MODEL_SUPPORTED; }
    catch (e) { return false; }
  }

  function syncDataModelMarker() {
    if (!STAGE3_V2_CREATE) return;
    try {
      if (glStage3HasV2(DB.trips)) {
        localStorage.setItem(LS_DATA_MODEL, '2');
      }
    } catch (e) {}
  }

  function restoreDBFromPersisted() {
    try {
      var raw = localStorage.getItem(LS);
      if (raw == null) return false;
      var o = JSON.parse(raw);
      if (!o || typeof o !== 'object') return false;
      DB.items = Array.isArray(o.items) ? o.items : [];
      DB.gear = Array.isArray(o.gear) ? o.gear : [];
      DB.trips = Array.isArray(o.trips) ? o.trips : [];
      DB.tripGear = Array.isArray(o.tripGear) ? o.tripGear : [];
      DB.usage = Array.isArray(o.usage) ? o.usage : [];
      DB.templates = Array.isArray(o.templates) ? o.templates : [];
      usageCountCache = null;
      usageRealCountCache = null;
      return true;
    } catch (e) { return false; }
  }

  function saveAll() {
    if (importRecoveryMode || importRecoveryUnsafe || importSyncHeld) return false;
    /* 阶段5：迁移冻结期间，统一业务写入层拒绝持久化，并回滚未保存的内存修改 */
    if (v2MigrationBusinessFrozen()) {
      restoreDBFromPersisted();
      if (!migrationFrozenWarned) {
        migrationFrozenWarned = true;
        try { toast('迁移进行中，保存已暂停；未保存的修改已撤销'); } catch (e) {}
      }
      return false;
    }
    /* 阶段3真实环境：本机一旦存在 v2 数据，整体禁止持久化，避免任何 v2 写入 */
    if (!STAGE3_V2_CREATE && !v2MigrationWriteActive && glStage3HasV2(DB.trips)) {
      if (!stage3V2WriteWarned) {
        stage3V2WriteWarned = true;
        try { toast('真实环境阶段3禁止写入 v2 数据；请在隔离测试环境操作'); } catch (e) {}
      }
      return false;
    }
    if (dataModelTooNew()) {
      if (!dataModelWarned) {
        dataModelWarned = true;
        try { toast('本机数据来自更新版本，已进入只读保护；请升级客户端后再保存'); } catch (e) {}
      }
      return false;
    }
    usageCountCache = null;
    usageRealCountCache = null;
    try {
      localStorage.setItem(LS, JSON.stringify({
        items: DB.items,
        gear: DB.gear,
        trips: DB.trips,
        tripGear: DB.tripGear,
        usage: DB.usage,
        templates: DB.templates
      }));
    } catch (e) {
      markLocalSaveFailure(e);
      return false;
    }
    syncDataModelMarker();
    finishLocalSaveSuccess();
    return true;
  }

  /* ---------- OPT-07：导入同步安全闸 ---------- */
  function applyImportSyncHold() {
    if (!isImportSyncHeld()) return;
    try {
      if (window.Cloud && Cloud.setImportSyncBlocked) Cloud.setImportSyncBlocked(true);
      if (window.Cloud && Cloud.cancelScheduledSync) Cloud.cancelScheduledSync();
    } catch (e) {}
    try { refreshConflictUi(); } catch (e) {}
  }

  function importRecoveryRaw() {
    try { return localStorage.getItem(LS_IMPORT_RECOVERY); }
    catch (e) { return undefined; }
  }

  function writeImportRecoveryMarker(state, keys) {
    var o = { v: 1, state: state || 'committing', at: Date.now(), txId: 'tx' + Date.now().toString(36) };
    if (keys) o.keys = keys;
    var raw = JSON.stringify(o);
    try {
      localStorage.setItem(LS_IMPORT_RECOVERY, raw);
      return localStorage.getItem(LS_IMPORT_RECOVERY) === raw;
    } catch (e) { return false; }
  }

  function removeImportRecoveryMarker() {
    try {
      localStorage.removeItem(LS_IMPORT_RECOVERY);
      return localStorage.getItem(LS_IMPORT_RECOVERY) == null;
    } catch (e) { return false; }
  }

  function clearImportRecoveryUnsafe() {
    if (!removeImportRecoveryMarker()) return false;
    importRecoveryUnsafe = false;
    importSyncHeld = false;
    importRecoveryMode = false;
    try {
      if (window.Cloud && Cloud.setImportSyncBlocked) Cloud.setImportSyncBlocked(false);
    } catch (e) {}
    return true;
  }

  function restoreImportRecoveryRaw(raw) {
    try {
      if (raw == null) return removeImportRecoveryMarker();
      localStorage.setItem(LS_IMPORT_RECOVERY, raw);
      return localStorage.getItem(LS_IMPORT_RECOVERY) === raw;
    } catch (e) { return false; }
  }

  /* ---------- 示例数据 ---------- */
  function seedItems() {
    return [
      { id: 's1', name: '充电宝', cat: '数码', icon: '🔋', purchaseDate: '2026-11-10',
        price: 178, qty: 1, extra: 0, lifeValue: 0, lifeUnit: '年', hasExpiry: false,
        status: '服役中', subtractResale: false, resale: 0, trackPerUse: false, baseCount: 0, useLog: [], notes: '' },
      { id: 's2', name: '排骨鹅绒服', cat: '户外', icon: '🧥', purchaseDate: '2026-11-01',
        price: 400, qty: 1, extra: 0, lifeValue: 5, lifeUnit: '年', hasExpiry: true,
        status: '服役中', subtractResale: false, resale: 0, trackPerUse: true, baseCount: 3, useLog: [], notes: '700蓬，约 380g' },
      { id: 's3', name: '鞋垫', cat: '户外', icon: '👟', purchaseDate: '2026-10-26',
        price: 84, qty: 1, extra: 0, lifeValue: 2, lifeUnit: '年', hasExpiry: true,
        status: '服役中', subtractResale: false, resale: 0, trackPerUse: false, baseCount: 0, useLog: [], notes: '' },
      { id: 's4', name: '存钱罐', cat: '生活用品', icon: '🏺', purchaseDate: '2026-10-12',
        price: 28, qty: 1, extra: 0, lifeValue: 0, lifeUnit: '年', hasExpiry: false,
        status: '服役中', subtractResale: false, resale: 0, trackPerUse: false, baseCount: 0, useLog: [], notes: '' },
      { id: 's5', name: '美利羊毛袜子', cat: '户外', icon: '🧦', purchaseDate: '2026-10-18',
        price: 148, qty: 2, extra: 0, lifeValue: 3, lifeUnit: '年', hasExpiry: true,
        status: '服役中', subtractResale: false, resale: 0, trackPerUse: true, baseCount: 8, useLog: [], notes: '两双轮换' },
      { id: 's6', name: '三层压胶冲锋衣', cat: '户外', icon: '🧥', catalogId: 'g1', purchaseDate: '2025-03-15',
        price: 2899, qty: 1, extra: 0, lifeValue: 5, lifeUnit: '年', hasExpiry: true,
        status: '服役中', subtractResale: true, resale: 800, trackPerUse: true, baseCount: 21, useLog: [], notes: 'GORE-TEX 3L' },
      { id: 's7', name: '65L 重装背包', cat: '户外', icon: '🎒', catalogId: 'g8', purchaseDate: '2024-09-20',
        price: 1699, qty: 1, extra: 0, lifeValue: 8, lifeUnit: '年', hasExpiry: true,
        status: '服役中', subtractResale: false, resale: 0, trackPerUse: true, baseCount: 12, useLog: [], notes: '' },
      { id: 's8', name: '旧款头灯', cat: '户外', icon: '🔦', purchaseDate: '2021-06-01',
        price: 259, qty: 1, extra: 0, lifeValue: 3, lifeUnit: '年', hasExpiry: true,
        status: '服役中', subtractResale: false, resale: 0, trackPerUse: false, baseCount: 0, useLog: [], notes: '已超期，考虑换新' }
    ];
  }

  function seedGear() {
    return [
      { id: 'g1', name: '三层压胶冲锋衣', brand: '山野', cat: '户外', type: '硬壳冲锋衣',
        refPrice: 2899, icon: '🧥', fav: false,
        tags: ['GORE-TEX 3L', '20000mm', '420g'],
        specs: [{ k: '面料', v: 'GORE-TEX 3L' }, { k: '压胶工艺', v: '全压胶' },
                { k: '整衣重量', v: '420 g' }, { k: '版型', v: '常规' }],
        perf: [
          { k: '防水指数', v: '20000 mmH2O', grade: '专业暴雨防护', level: 'excellent', desc: '可应对持续暴雨、高海拔降雪等极端恶劣天气，性能顶尖。' },
          { k: '防风指数', v: '1 CFM', grade: '优秀', level: 'good', desc: '几乎完全阻断风寒，适合大风山脊线。' },
          { k: '透气性', v: 'RET < 6', grade: '良好', level: 'good', desc: '高强度爬升时湿气排出较快，不至于闷汗。' }
        ] },
      { id: 'g2', name: '超轻双人帐', brand: '云居', cat: '户外', type: '三季帐',
        refPrice: 3299, icon: '⛺', fav: false,
        tags: ['1.2kg', '15D', '双人'],
        specs: [{ k: '面料', v: '15D 硅涂层尼龙' }, { k: '整帐重量', v: '1.2 kg' },
                { k: '人数', v: '2 人' }, { k: '季节', v: '三季' }],
        perf: [
          { k: '防水指数', v: '3000 mm', grade: '良好', level: 'good', desc: '常规中雨无压力，长时间暴雨需注意底部积水。' },
          { k: '抗风性', v: '8 级', grade: '优秀', level: 'good', desc: '交叉杆结构，山脊线过夜表现稳定。' },
          { k: '打包体积', v: '4.5 L', grade: '优秀', level: 'excellent', desc: '可轻松塞进 50L 背包底部。' }
        ] },
      { id: 'g3', name: '鹅绒睡袋 -10℃', brand: '暖山', cat: '睡眠', type: '羽绒睡袋',
        refPrice: 1299, icon: '🛌', fav: false,
        tags: ['700FP', '1050g', '-10℃'],
        specs: [{ k: '填充物', v: '90/10 白鹅绒' }, { k: '蓬松度', v: '700 FP' },
                { k: '总重', v: '1050 g' }, { k: '舒适温标', v: '-10 ℃' }],
        perf: [
          { k: '保暖性', v: '舒适 -10℃', grade: '优秀', level: 'good', desc: '四姑娘山大本营、冬季露营够用。' },
          { k: '收纳体积', v: '6.8 L', grade: '良好', level: 'mid', desc: '压缩后偏大，重装背负更合适。' }
        ] },
      { id: 'g4', name: '碳纤维登山杖', brand: '岩行', cat: '户外', type: '登山杖',
        refPrice: 399, icon: '🥾', fav: false,
        tags: ['420g/对', '三节', '快扣'],
        specs: [{ k: '材质', v: '3K 碳纤维' }, { k: '单支重量', v: '210 g' },
                { k: '收缩长度', v: '62 cm' }, { k: '锁扣', v: '外锁快扣' }],
        perf: [
          { k: '减震', v: '无', grade: '一般', level: 'mid', desc: '硬杖设计，下坡冲击直接传导，习惯软杖的需适应。' },
          { k: '承重', v: '≤120 kg', grade: '优秀', level: 'good', desc: '重装下坡大量依赖时依然稳定。' }
        ] },
      { id: 'g5', name: '中帮徒步鞋', brand: '野径', cat: '鞋靴', type: '徒步鞋',
        refPrice: 1099, icon: '👟', fav: false,
        tags: ['GTX', '620g', '中帮'],
        specs: [{ k: '鞋面', v: '翻毛皮 + GTX 内衬' }, { k: '单只重量', v: '620 g' },
                { k: '大底', v: 'Vibram Megagrip' }, { k: '鞋帮', v: '中帮' }],
        perf: [
          { k: '防滑性', v: '湿滑岩石良好', grade: '优秀', level: 'good', desc: 'Megagrip 配方在湿石上表现稳定。' },
          { k: '防水性', v: '短时间涉水', grade: '良好', level: 'good', desc: '小雨无压力，连续涉水会从鞋口进水。' }
        ] },
      { id: 'g6', name: '400 流明头灯', brand: '星野', cat: '照明', type: '头灯',
        refPrice: 259, icon: '🔦', fav: false,
        tags: ['400lm', '78g', 'IPX6'],
        specs: [{ k: '最大亮度', v: '400 lm' }, { k: '重量', v: '78 g' },
                { k: '防水等级', v: 'IPX6' }, { k: '续航', v: '高亮 4h' }],
        perf: [
          { k: '亮度', v: '400 lm', grade: '优秀', level: 'good', desc: '夜爬找路足够，营地使用需调低档。' },
          { k: '续航', v: '高亮 4 h', grade: '一般', level: 'mid', desc: '长线建议带备用电池。' }
        ] },
      { id: 'g7', name: '气罐炉头', brand: '火石', cat: '炊具', type: '炉头',
        refPrice: 189, icon: '🍳', fav: false,
        tags: ['96g', '2800W', '一体式'],
        specs: [{ k: '重量', v: '96 g' }, { k: '功率', v: '2800 W' },
                { k: '点火', v: '压电点火' }, { k: '燃料', v: '扁气罐' }],
        perf: [
          { k: '抗风', v: '一般', grade: '一般', level: 'mid', desc: '大风天需配挡风板。' },
          { k: '烧水速度', v: '1L / 3.5min', grade: '优秀', level: 'good', desc: '海拔 4000m 以内表现稳定。' }
        ] },
      { id: 'g8', name: '65L 重装背包', brand: '山野', cat: '背负', type: '重装包',
        refPrice: 1699, icon: '🎒', fav: false,
        tags: ['1.45kg', '65L', '210D'],
        specs: [{ k: '面料', v: '210D 尼龙' }, { k: '容量', v: '65 L' },
                { k: '自重', v: '1.45 kg' }, { k: '背负系统', v: '铝条 + 腰封' }],
        perf: [
          { k: '承重舒适区', v: '15-20 kg', grade: '优秀', level: 'excellent', desc: '重装长线主力包，腰封传力充分。' },
          { k: '耐磨性', v: '210D', grade: '良好', level: 'good', desc: '常规使用足够，岩壁蹭挂仍需注意。' }
        ] }
    ];
  }

  /* ---------- 状态 ---------- */
  function markDemo(list) {
    (list || []).forEach(function (x) { x.demo = true; });
    return list;
  }

  var hasLocal = !!load('items', null);
  var DB = {
    items: hasLocal ? load('items', null) : (importRecoveryMode ? [] : markDemo(seedItems())),
    gear: load('gear', null) || (importRecoveryMode ? [] : markDemo(seedGear())),
    trips: loadArr('trips'),
    tripGear: loadArr('tripGear'),
    usage: loadArr('usage'),
    templates: loadArr('templates')
  };
  if (!hasLocal && !importRecoveryMode) {
    // 示例数据打上标记：永远不会被同步到云端
    saveAll();
  }

  /* ---------- 系统预置打包模板 ---------- */
  function tplItem(id, name, required) {
    return { id: id, assetId: '', gearId: '', name: name, required: !!required, notes: '' };
  }
  function seedTemplates() {
    var dayItems = [
      tplItem('ti_day_1', '背包', true), tplItem('ti_day_2', '徒步鞋', true),
      tplItem('ti_day_3', '冲锋衣', true), tplItem('ti_day_4', '饮水', true),
      tplItem('ti_day_5', '路餐', true), tplItem('ti_day_6', '头灯', true),
      tplItem('ti_day_7', '雨衣', false), tplItem('ti_day_8', '急救包', true),
      tplItem('ti_day_9', '手机', true)
    ];
    var campItems = [
      tplItem('ti_camp_1', '重装背包', true), tplItem('ti_camp_2', '帐篷', true),
      tplItem('ti_camp_3', '睡袋', true), tplItem('ti_camp_4', '睡垫', true),
      tplItem('ti_camp_5', '炉头', true), tplItem('ti_camp_6', '气罐', true),
      tplItem('ti_camp_7', '锅具', true), tplItem('ti_camp_8', '头灯', true),
      tplItem('ti_camp_9', '徒步鞋', true), tplItem('ti_camp_10', '冲锋衣', true),
      tplItem('ti_camp_11', '路餐', true), tplItem('ti_camp_12', '水袋', true),
      tplItem('ti_camp_13', '急救包', true)
    ];
    var thruItems = [
      tplItem('ti_thru_1', '重装背包', true), tplItem('ti_thru_2', '帐篷', true),
      tplItem('ti_thru_3', '睡袋', true), tplItem('ti_thru_4', '睡垫', true),
      tplItem('ti_thru_5', '炉头', true), tplItem('ti_thru_6', '气罐', true),
      tplItem('ti_thru_7', '锅具', true), tplItem('ti_thru_8', '头灯', true),
      tplItem('ti_thru_9', '徒步鞋', true), tplItem('ti_thru_10', '冲锋衣', true),
      tplItem('ti_thru_11', '换洗衣物', true), tplItem('ti_thru_12', '防晒', false),
      tplItem('ti_thru_13', '充电宝', false), tplItem('ti_thru_14', '急救包', true),
      tplItem('ti_thru_15', '路餐', true)
    ];
    var snowItems = [
      tplItem('ti_snow_1', '重装背包', true), tplItem('ti_snow_2', '冰爪', true),
      tplItem('ti_snow_3', '冰镐', true), tplItem('ti_snow_4', '头盔', true),
      tplItem('ti_snow_5', '安全带', true), tplItem('ti_snow_6', '羽绒服', true),
      tplItem('ti_snow_7', '冲锋衣', true), tplItem('ti_snow_8', '雪套', true),
      tplItem('ti_snow_9', '墨镜', true), tplItem('ti_snow_10', '手套', true),
      tplItem('ti_snow_11', '睡袋', true), tplItem('ti_snow_12', '急救包', true)
    ];
    var cityItems = [
      tplItem('ti_city_1', '小背包', true), tplItem('ti_city_2', '运动鞋', true),
      tplItem('ti_city_3', '水壶', true), tplItem('ti_city_4', '雨伞', false),
      tplItem('ti_city_5', '充电宝', false), tplItem('ti_city_6', '手机', true)
    ];
    var stamp = 1;
    return [
      { id: 'tpl_sys_day', name: '轻装一日', tripType: '轻装一日', season: '通用',
        system: true, notes: '轻装快走：只带当天必需的装备。', items: dayItems, updatedAt: stamp, deleted: false },
      { id: 'tpl_sys_camp', name: '重装露营', tripType: '重装露营', season: '通用',
        system: true, notes: '重装过夜：帐篷、睡眠和炊事系统要带全。', items: campItems, updatedAt: stamp, deleted: false },
      { id: 'tpl_sys_thru', name: '多日穿越', tripType: '多日穿越', season: '通用',
        system: true, notes: '多日无补给：按天数准备路餐和换洗衣物。', items: thruItems, updatedAt: stamp, deleted: false },
      { id: 'tpl_sys_snow', name: '雪山攀登', tripType: '雪山', season: '冬',
        system: true, notes: '雪山线路：冰雪技术和保暖装备优先。', items: snowItems, updatedAt: stamp, deleted: false },
      { id: 'tpl_sys_city', name: '城市周边', tripType: '城市周边', season: '通用',
        system: true, notes: '城市周边：轻便、补给方便，少带冗余。', items: cityItems, updatedAt: stamp, deleted: false }
    ];
  }
  function ensureTemplates() {
    var seeded = false;
    try { seeded = localStorage.getItem(LS_TPL_SEED) === '1'; } catch (e) {}
    if (seeded) return false;
    var have = {};
    DB.templates.forEach(function (t) { if (t && t.id) have[t.id] = true; });
    var added = false;
    seedTemplates().forEach(function (t) {
      if (!have[t.id]) { DB.templates.push(t); added = true; }
    });
    try { localStorage.setItem(LS_TPL_SEED, '1'); } catch (e) {}
    return added;
  }
  if (!importRecoveryMode && ensureTemplates()) { invalidateSyncBaseline('migration'); saveAll(); }

  /* ---------- 示例行程（演示用，demo 不参与同步） ---------- */
  /* 只在从没有生成过、且本机一条行程都没有时生成 6 条示例；
     已经记过行程的用户不会被塞入假数据。想撤掉：删掉本段代码即可。 */
  function seedTripPlans() {
    var t = todayStr();
    function mk(o) {
      return {
        id: o.id, name: o.name, type: o.type,
        startDate: addDays(t, o.from), endDate: addDays(t, o.to),
        location: o.location || '', route: o.route || '',
        weather: o.weather || '', transport: o.transport || '',
        transportCost: o.transportCost || 0,
        lodging: o.lodging || '', lodgingCost: o.lodgingCost || 0,
        otherCost: o.otherCost || 0, companions: o.companions || 0,
        notes: '示例行程，可直接删除。' + (o.notes ? ' ' + o.notes : ''),
        status: o.status, gear: o.gear || [], unused: o.unused || []
      };
    }
    return [
      mk({ id: 'tdemo_1', name: '徽杭古道三日穿越', type: '多日穿越', from: -74, to: -71,
        location: '安徽绩溪', route: '鱼川 → 江南第一关 → 蓝天凹 → 浙基田',
        weather: '多云 12℃', transport: '高铁 + 包车', transportCost: 320,
        lodging: '农家客栈', lodgingCost: 180, otherCost: 60, companions: 3,
        status: '已完成', notes: '第二天爬升最多，早点出发。',
        gear: ['背包', '帐篷', '睡袋', '头灯', '徒步鞋', '冲锋衣', '袜子', '雨衣'],
        unused: ['帐篷'] }),
      mk({ id: 'tdemo_2', name: '天目山重装露营', type: '重装露营', from: -38, to: -37,
        location: '浙江临安', route: '西天目山 → 大树王 → 营地过夜',
        weather: '晴 8℃', transport: '自驾', transportCost: 260,
        lodging: '营地费', lodgingCost: 80, otherCost: 120, companions: 2,
        status: '已完成', notes: '夜里降到 0℃，睡袋够用。',
        gear: ['背包', '帐篷', '睡袋', '头灯', '徒步鞋', '冲锋衣', '袜子', '羽绒服', '充电宝'] }),
      mk({ id: 'tdemo_3', name: '莫干山冬季拉练', type: '重装露营', from: -1, to: 1,
        location: '浙江湖州', route: '庾村 → 芦花荡 → 塔山营地',
        weather: '小雨 6℃', transport: '自驾', transportCost: 180,
        lodging: '营地费', lodgingCost: 60, otherCost: 90, companions: 2,
        status: '进行中', notes: '',
        gear: ['背包', '帐篷', '睡袋', '头灯', '徒步鞋', '冲锋衣', '羽绒服'] }),
      mk({ id: 'tdemo_4', name: '西湖群山单日轻装', type: '轻装一日', from: 6, to: 6,
        location: '浙江杭州', route: '九溪 → 十里琅珰 → 龙井',
        weather: '晴 10℃', transport: '公交 + 步行', transportCost: 12,
        otherCost: 40, companions: 1,
        status: '计划中', notes: '',
        gear: ['背包', '徒步鞋', '冲锋衣', '雨衣', '充电宝', '头灯'] }),
      mk({ id: 'tdemo_5', name: '四姑娘山大峰', type: '雪山', from: 18, to: 21,
        location: '四川小金', route: '日隆 → 大本营 → 冲顶 → 下撤',
        weather: '晴 -5℃', transport: '包车', transportCost: 800,
        lodging: '大本营通铺', lodgingCost: 300, otherCost: 1200, companions: 4,
        status: '计划中', notes: '看天气定冲顶日。',
        gear: ['背包', '羽绒服', '冲锋衣', '冰爪', '手套', '头灯', '登山杖', '速干衣', '睡袋'] }),
      mk({ id: 'tdemo_6', name: '环湖骑行', type: '城市周边', from: -20, to: -20,
        location: '浙江嘉兴', route: '南湖环线 40 公里',
        weather: '阴 15℃', transport: '骑车', otherCost: 0, companions: 1,
        status: '已取消', notes: '下雨改期。',
        gear: ['背包', '充电宝', '雨衣'] })
    ];
  }

  function ensureDemoTrips() {
    if (importRecoveryMode) return false;
    try { if (localStorage.getItem(LS_TRIP_SEED) === '1') return false; } catch (e) {}
    try { localStorage.setItem(LS_TRIP_SEED, '1'); } catch (e) {}
    if ((DB.trips || []).some(function (x) { return x && !x.deleted; })) return false;

    var now = Date.now();
    var added = 0;
    seedTripPlans().forEach(function (p) {
      DB.trips.push({
        id: p.id, name: p.name, type: p.type,
        startDate: p.startDate, endDate: p.endDate,
        location: p.location, route: p.route, weather: p.weather,
        transport: p.transport, transportCost: p.transportCost,
        lodging: p.lodging, lodgingCost: p.lodgingCost, otherCost: p.otherCost,
        companions: p.companions, notes: p.notes, status: p.status,
        templateMisses: [], templateAdded: 0,
        createdAt: now, updatedAt: now, deleted: false, demo: true
      });
      added++;
      var seen = {};
      (p.gear || []).forEach(function (name) {
        var asset = templateResolveAsset({ name: name });
        if (!asset || seen[asset.id]) return;
        seen[asset.id] = true;
        var done = p.status === '已完成';
        var used = done && (p.unused || []).indexOf(name) < 0;
        DB.tripGear.push({
          id: 'tg_' + p.id + '_' + asset.id,
          tripId: p.id, assetId: asset.id, assetName: asset.name,
          source: '手动添加', planned: true,
          actualCarry: done ? true : null,
          actualUse: done ? used : null,
          useIncrement: 1, notes: '', updatedAt: now, deleted: false, demo: true
        });
        if (used) {
          DB.usage.push({
            id: 'ud_' + p.id + '_' + asset.id,
            assetId: asset.id, assetName: asset.name, tripId: p.id,
            date: p.endDate, count: 1, source: '行程生成',
            notes: '', updatedAt: now, deleted: false, demo: true
          });
        }
      });
    });
    if (added) saveAll();
    return added > 0;
  }
  if (!importRecoveryMode) {
    try { ensureDemoTrips(); } catch (e) { /* 示例数据失败不影响主流程 */ }
  }

  /* ---------- 旧数据迁移：baseCount / useLog → 使用记录 ---------- */
  function normalizeUsageRecord(u) {
    if (!u || typeof u !== 'object') return null;
    if (!u.id) u.id = uid();
    u.assetId = u.assetId || '';
    u.assetName = u.assetName || '';
    u.tripId = u.tripId || null;
    u.date = u.date ? String(u.date).slice(0, 10) : todayStr();
    u.count = Math.max(1, Number(u.count) || 1);
    u.source = USAGE_SOURCES.indexOf(u.source) >= 0 ? u.source : '手动补录';
    u.notes = u.notes || '';
    u.updatedAt = Number(u.updatedAt) || Date.now();
    u.deleted = !!u.deleted;
    return u;
  }
  function ensureUsageData(db, opts) {
    db = db || DB;
    var changed = false;
    var now = Date.now();
    if (!Array.isArray(db.items)) db.items = [];
    if (!Array.isArray(db.gear)) db.gear = [];
    if (!Array.isArray(db.trips)) db.trips = [];
    if (!Array.isArray(db.tripGear)) db.tripGear = [];
    if (!Array.isArray(db.usage)) db.usage = [];
    if (!Array.isArray(db.templates)) db.templates = [];
    /* 未知模型行程保持原样；真实环境 v2 数据只读，不归一化、不降级 */
    var stage3V2Writes = STAGE3_V2_CREATE;
    var stage3UnknownTripIds = {};
    var stage3V2TripIds = {};
    (db.trips || []).forEach(function (t) {
      if (!t) return;
      var m = glStage3TripModel(t.costModel);
      if (m === 99) stage3UnknownTripIds[t.id] = 1;
      if (m === 2) stage3V2TripIds[t.id] = 1;
    });
    var byId = {};
    db.usage = (db.usage || []).map(function (u) {
      if (u && u.tripId && stage3UnknownTripIds[u.tripId]) return u;
      if (!stage3V2Writes && u && u.tripId && stage3V2TripIds[u.tripId]) return u;
      var n = normalizeUsageRecord(u);
      if (n) byId[n.id] = n;
      return n;
    }).filter(Boolean);

    db.items.forEach(function (it) {
      if (!Array.isArray(it.useLog)) it.useLog = [];
      var base = Number(it.baseCount) || 0;
      if (base > 0) {
        var baseId = 'ub_' + it.id;
        if (!byId[baseId]) {
          var rec = normalizeUsageRecord({
            id: baseId, assetId: it.id, assetName: it.name,
            tripId: null, date: it.purchaseDate || todayStr(), count: base,
            source: '手动补录', notes: '升级前累计使用', demo: !!it.demo,
            updatedAt: now, deleted: false
          });
          db.usage.push(rec); byId[baseId] = rec;
        }
        it.baseCount = 0;
        it.updatedAt = now;
        changed = true;
      }
      it.useLog.forEach(function (log, i) {
        var d = typeof log === 'string' ? log : (log && log.date);
        if (!d) return;
        var lid = 'ul_' + it.id + '_' + i;
        if (!byId[lid]) {
          var rec2 = normalizeUsageRecord({
            id: lid, assetId: it.id, assetName: it.name,
            tripId: null, date: d, count: 1, source: '手动补录',
            notes: '旧版使用记录', demo: !!it.demo, updatedAt: now, deleted: false
          });
          db.usage.push(rec2); byId[lid] = rec2;
          changed = true;
        }
      });
      if (it.useLog.length) {
        it.useLog = [];
        it.updatedAt = now;
        changed = true;
      }
    });

    (db.tripGear || []).forEach(function (g) {
      if (g && stage3UnknownTripIds[g.tripId]) return;
      if (!stage3V2Writes && g && stage3V2TripIds[g.tripId]) return;
      if (!g.id) g.id = uid();
      g.tripId = g.tripId || '';
      g.assetId = g.assetId || '';
      g.assetName = g.assetName || '';
      g.source = g.source === '模板带入' ? '模板带入' : '手动添加';
      g.planned = g.planned !== false;
      g.actualCarry = g.actualCarry == null ? null : !!g.actualCarry;
      g.actualUse = g.actualUse == null ? null : !!g.actualUse;
      g.useIncrement = Math.max(1, Number(g.useIncrement) || 1);
      g.notes = g.notes || '';
      g.updatedAt = Number(g.updatedAt) || now;
      g.deleted = !!g.deleted;
    });
    (db.trips || []).forEach(function (t) {
      if (t && glStage3TripModel(t.costModel) === 99) return;
      if (!stage3V2Writes && t && glStage3TripModel(t.costModel) === 2) return;
      if (!t.id) t.id = uid();
      t.name = t.name || '未命名行程';
      t.startDate = t.startDate || todayStr();
      t.endDate = t.endDate || t.startDate;
      t.type = TRIP_TYPES.indexOf(t.type) >= 0 ? t.type : '轻装一日';
      t.status = TRIP_STATUSES.indexOf(t.status) >= 0 ? t.status : '计划中';
      t.companions = Math.max(0, Number(t.companions) || 0);
      t.transportCost = Number(t.transportCost) || 0;
      t.lodgingCost = Number(t.lodgingCost) || 0;
      t.otherCost = Number(t.otherCost) || 0;
      t.createdAt = Number(t.createdAt) || now;
      t.updatedAt = Number(t.updatedAt) || now;
      t.deleted = !!t.deleted;
      /* 阶段2：只对 costModel===2 的行程做结构归一；v1 不补任何 v2 字段 */
      if (t.costModel === 2) {
        var v2t = glV2NormalizeTrip(t, { uid: uid, now: now });
        if (v2t.changed) changed = true;
      }
    });
    /* 阶段2：v2 行程装备的承担方式默认值 */
    var v2TripMap = {};
    if (stage3V2Writes) {
      (db.trips || []).forEach(function (t) {
        if (t && t.costModel === 2) v2TripMap[t.id] = t;
      });
    }
    (db.tripGear || []).forEach(function (g) {
      if (!stage3V2Writes) return;
      var vt = g && v2TripMap[g.tripId];
      if (!vt) return;
      var v2g = glV2NormalizeGear(g, vt.members, { uid: uid, now: now });
      if (v2g.changed) changed = true;
    });

    // 约束兜底：同一行程同一资产只保留一条；同一资产同一行程只保留一条使用记录
    var tgSeen = {};
    (db.tripGear || []).forEach(function (g) {
      if (g && stage3UnknownTripIds[g.tripId]) return;
      if (!stage3V2Writes && g && stage3V2TripIds[g.tripId]) return;
      if (g.deleted || !g.tripId || !g.assetId) return;
      var key = g.tripId + '|' + g.assetId;
      var old = tgSeen[key];
      if (!old) { tgSeen[key] = g; return; }
      if ((g.updatedAt || 0) > (old.updatedAt || 0)) {
        old.deleted = true; old.updatedAt = now; tgSeen[key] = g;
      } else {
        g.deleted = true; g.updatedAt = now;
      }
      changed = true;
    });
    var usageSeen = {};
    (db.usage || []).forEach(function (u) {
      if (u && u.tripId && stage3UnknownTripIds[u.tripId]) return;
      if (!stage3V2Writes && u && u.tripId && stage3V2TripIds[u.tripId]) return;
      if (u.deleted || !u.tripId || !u.assetId) return;
      var key = u.assetId + '|' + u.tripId;
      var old = usageSeen[key];
      if (!old) { usageSeen[key] = u; return; }
      if ((u.updatedAt || 0) > (old.updatedAt || 0)) {
        old.deleted = true; old.updatedAt = now; usageSeen[key] = u;
      } else {
        u.deleted = true; u.updatedAt = now;
      }
      changed = true;
    });
    (db.templates || []).forEach(function (t) {
      if (!t.id) t.id = uid();
      t.name = t.name || '未命名模板';
      t.tripType = TRIP_TYPES.indexOf(t.tripType) >= 0 ? t.tripType : '轻装一日';
      t.season = SEASONS.indexOf(t.season) >= 0 ? t.season : '通用';
      t.system = !!t.system;
      t.notes = t.notes || '';
      t.items = (t.items || []).filter(function (x) { return x && (x.name || x.assetId || x.gearId); });
      t.items.forEach(function (x) {
        if (!x.id) x.id = uid();
        x.name = x.name || '';
        x.assetId = x.assetId || '';
        x.gearId = x.gearId || '';
        x.required = !!x.required;
        x.notes = x.notes || '';
      });
      t.updatedAt = Number(t.updatedAt) || now;
      t.deleted = !!t.deleted;
    });
    usageCountCache = null;
    usageRealCountCache = null;
    if (changed && !(opts && opts.noSave)) {
      invalidateSyncBaseline('migration');
      saveAll();
    }
    return changed;
  }

  if (!importRecoveryMode) ensureUsageData();

  // 老数据里的「设置有效期」之前没生效，一次性给有年限的记录打开，
  // 避免升级后这些物品突然不再提示超期
  if (!importRecoveryMode) (function migrateExpiry() {
    var FLAG = 'gearLedger.v2.expiryFixed';
    try {
      if (localStorage.getItem(FLAG)) return;
    } catch (e) { return; }
    var changed = false;
    DB.items.forEach(function (x) {
      if (!x.hasExpiry && Number(x.lifeValue) > 0) { x.hasExpiry = true; changed = true; }
    });
    try { localStorage.setItem(FLAG, '1'); } catch (e) {}
    if (changed) { invalidateSyncBaseline('migration'); saveAll(); }
  })();

  /* ---------- 装备分类归一 ---------- */
  /* 新数据直接用 8 类；历史数据（户外/照明/炊具…）按名称猜一次，兜底归到「行进」 */
  function mapGearCat(g) {
    var cat = g && g.cat;
    if (GEAR_CATS.indexOf(cat) >= 0) return cat;
    var hay = [g && g.name, g && g.type, (g && g.tags || []).join(' ')].join(' ').toLowerCase();
    if (/帐|篷|睡袋|睡垫|枕头/.test(hay)) return '睡眠';
    if (/背包|重装包|腰包|驮包|背负/.test(hay)) return '背负';
    if (/鞋|靴|袜|鞋垫|雪套|冰爪/.test(hay)) return '鞋袜';
    if (/冲锋衣|软壳|硬壳|羽绒|抓绒|衣|裤|帽|手套|围脖/.test(hay)) return '穿着';
    if (/炉|锅|杯|餐具|水壶|气罐|净水/.test(hay)) return '饮食';
    if (/杖|灯|导航|表|水袋|头巾|墨镜/.test(hay)) return '行进';
    if (/急救|头盔|安全带|主锁|绳索|哨/.test(hay)) return '安全';
    if (/相机|手机|对讲|gps|充电|电池/.test(hay)) return '数码';
    return GEAR_CAT_LEGACY[cat] || '行进';
  }

  /* 旧数据一次性升级：分类归一 + 补 weight / gearCat / officialPrice 字段。
     幂等，重置示例数据后也会再跑一次。 */
  function normalizeGearData(gearList, itemList) {
    var changed = false;
    (gearList || []).forEach(function (g) {
      if (g.deleted) return;
      if (GEAR_CATS.indexOf(g.cat) < 0) { g.cat = mapGearCat(g); changed = true; }
      if (g.weight == null) {
        var w = gearWeight(g);
        if (w) { g.weight = w; changed = true; }
      }
    });
    (itemList || []).forEach(function (it) {
      if (it.deleted) return;
      if (it.gearCat == null) { it.gearCat = ''; changed = true; }
      if (it.weight == null) { it.weight = 0; changed = true; }
      if (it.officialPrice == null) { it.officialPrice = 0; changed = true; }
      if (it.catalogId) {
        var g = (gearList || []).find(function (x) { return x.id === it.catalogId; });
        if (g && !g.deleted) {
          if (!it.gearCat) { it.gearCat = g.cat; changed = true; }
          if (!it.weight) { it.weight = Number(g.weight) || 0; changed = true; }
          if (!it.officialPrice) { it.officialPrice = Number(g.refPrice) || 0; changed = true; }
        }
      }
    });
    return changed;
  }

  if (!importRecoveryMode && normalizeGearData(DB.gear, DB.items)) { invalidateSyncBaseline('migration'); saveAll(); }

  /* 旧数据补齐 tags：已关联装备的从装备库带过来，其他给空数组 */
  if (!importRecoveryMode) {
    var tagsMigrated = false;
    DB.items.forEach(function (it) {
      if (!it.tags) {
        var linkedGear = it.catalogId
          ? DB.gear.find(function (g) { return g.id === it.catalogId && !g.deleted; })
          : null;
        it.tags = linkedGear && linkedGear.tags ? linkedGear.tags.slice() : [];
        tagsMigrated = true;
      }
    });
    if (tagsMigrated) { invalidateSyncBaseline('migration'); saveAll(); }
  }

  /* 老数据 / 云端同步回来的记录可能没有 order：按当前默认顺序补一个显式位。
     用 x.5 插在相邻整数之间，不挤动已有顺序；下次拖动时再统一重编号。 */
  if (!importRecoveryMode) {
    var orderFilled = fillMissingOrder('asset');
    if (fillMissingOrder('gear')) orderFilled = true;
    if (orderFilled) { invalidateSyncBaseline('migration'); saveAll(); }
    syncCatsFromItems();
    ensureOutdoorCats();
    ensureUseModes();
  }

  var state = {
    tab: 'assets',
    status: '全部',
    cat: '全部分类',
    sort: 'date',
    assetSorting: false,
    gearSorting: false,
    statsRange: 'all',
    statsScope: (function () {
      try { return localStorage.getItem(LS_STATS_SCOPE) === 'all' ? 'all' : 'outdoor'; } catch (e) { return 'outdoor'; }
    })(),
    statsData: null,
    statsDetailType: '',
    statsDetailPeruseDesc: false,
    scrollPos: {},
    q: '',
    assetView: (function () {
      try {
        var v = localStorage.getItem('gear-ledger-asset-view');
        return (v === 'text' || v === 'grid') ? v : 'list';
      } catch (e) { return 'list'; }
    })(),
    gearCat: '全部',
    gearQ: '',
    gearBrand: '全部',
    gearType: '全部',
    gearPrice: '全部',
    gearFav: false,
    gearView: (function () {
      try {
        var v = localStorage.getItem('gear-ledger-view');
        return (v === 'text' || v === 'list') ? v : 'grid';
      } catch (e) { return 'grid'; }
    })(),
    gearCollapsed: {},
    detailId: null,
    gearId: null,
    tripSub: 'trips',
    tripStatus: '全部',
    tripId: null,
    tripEditingId: null,
    v2MigrationBasis: {},
    v2MigrationPreview: null,
    v2MigrationBatchRunning: false,
    v2MigrationBatchDone: 0,
    v2MigrationBatchTotal: 0,
    tripExpenseEditingId: null,
    tripExpenseDraft: null,
    tripGearCostEditingId: null,
    tripGearCostDraft: null,
    usageAssetId: null,
    usageQ: '',
    usageRange: 'all',
    usageScope: (function () {
      try { return localStorage.getItem(LS_USAGE_SCOPE) === 'all' ? 'all' : 'outdoor'; } catch (e) { return 'outdoor'; }
    })(),
    pickerMode: null,
    pickerTripId: null,
    pickerSelected: {},
    pickerScope: 'outdoor',
    pickerQ: '',
    tplEditingId: null,
    tplViewId: null,
    tplItems: [],
    confirmTripId: null,
    tripDeleteId: null,
    editingId: null,
    editingGearId: null,
    editingCatalogId: null,
    formIcon: '📦',
    formIconImg: null,
    formPhoto: null,
    gearFormIcon: '📦',
    gearFormIconImg: null,
    gearFormPhoto: null
  };

  /* ---------- 编辑器：图标与照片 ---------- */
  function formIconValue(kind) {
    return kind === 'gear'
      ? (state.gearFormIconImg || state.gearFormIcon)
      : (state.formIconImg || state.formIcon);
  }
  function renderFormIcon(kind) {
    var gear = kind === 'gear';
    var preview = $(gear ? '#gicon-preview' : '#icon-preview');
    if (preview) preview.innerHTML = iconMarkup(formIconValue(kind)) + ' <small>选择</small>';
    markIconPicker(kind);
  }
  function markIconPicker(kind) {
    var gear = kind === 'gear';
    var box = $(gear ? '#gicon-picker' : '#icon-picker');
    if (!box) return;
    var val = gear ? state.gearFormIcon : state.formIcon;
    var img = gear ? state.gearFormIconImg : state.formIconImg;
    $$(gear ? '[data-gicon]' : '[data-icon]', box).forEach(function (b) {
      b.classList.toggle('on', !img && b.getAttribute(gear ? 'data-gicon' : 'data-icon') === val);
    });
    var clear = $('.icon-clear', box);
    if (clear) clear.classList.toggle('hidden', !img);
  }
  function setFormIconImg(kind, url) {
    if (kind === 'gear') state.gearFormIconImg = url || null;
    else state.formIconImg = url || null;
    renderFormIcon(kind);
  }

  /* 内置图标分组 → 资产分类：选图标时自动带出分类，选完仍可手动改。
     不在表里的分组、以及相册/拍照来的图片，都会把分类清空。 */
  var ICON_GROUP_CAT = {
    '徒步': '户外',
    '露营': '户外',
    '数码': '数码',
    '家电': '家电',
    '家居': '生活用品'
  };
  /* 家居组里的家具 / 家电，单独归类 */
  var ICON_ID_CAT = {
    'armchair': '家具', 'sofa': '家具', 'bed': '家具', 'door': '家具', 'home': '家具',
    'chair': '家具', 'couch': '家具', 'wardrobe': '家具', 'file-cabinet': '家具',
    'fridge': '家电', 'washing-machine': '家电', 'microwave': '家电',
    'air-conditioner': '家电', 'television': '家电'
  };
  /* 优先用用户分类列表里存在的名字，没有就退回备选 */
  function pickIconCat(preferred, fallback) {
    var cats = allCats();
    if (preferred && cats.indexOf(preferred) >= 0) return preferred;
    if (fallback && cats.indexOf(fallback) >= 0) return fallback;
    return '';
  }
  function iconCategoryOf(groupName, iconId) {
    if (!groupName) return '';
    /* 穿着：鞋子单独归「鞋子」，其余衣服类都归「衣服」 */
    if (groupName === '穿着') {
      if (iconId === 'shoe' || iconId === 'shoe-off') return pickIconCat('鞋子', '衣服');
      return pickIconCat('衣服', '户外');
    }
    if (groupName === '家电') return pickIconCat('家电', '生活用品');
    if (groupName === '家居' && ICON_ID_CAT[iconId]) return pickIconCat(ICON_ID_CAT[iconId], '生活用品');
    return pickIconCat(ICON_GROUP_CAT[groupName] || '', '');
  }
  function applyIconCategory(groupName, iconId) {
    if (state.editingId) return;   /* 编辑旧物品时不动用户已有分类 */
    var form = $('#editor-form');
    if (!form || !form.elements.cat) return;
    var sel = form.elements.cat;
    var cat = iconCategoryOf(groupName, iconId);
    if (cat && allCats().indexOf(cat) < 0) cat = '';
    sel.value = cat;
    syncGearCatRow(sel.value, true);
    autoFillGearCat();
  }

  /* 图标 → 装备分类：新增户外物品时自动带出装备分类，仍可手动改 */
  var ICON_GEAR_CAT = {
    'backpack': '背负', 'trekking-pole': '行进', 'flashlight': '行进', 'lantern': '行进',
    'compass': '行进', 'map': '行进', 'map-pin': '行进', 'telescope': '行进',
    'kayak': '行进', 'fish-hook': '行进',
    'jacket': '穿着', 'shirt': '穿着', 'jeans': '穿着', 'shorts': '穿着',
    'gloves': '穿着', 'cap': '穿着', 'scarf': '穿着',
    'shoe': '鞋袜', 'sock': '鞋袜',
    'tent': '睡眠', 'sleeping-bag': '睡眠', 'bed': '睡眠',
    'campfire': '饮食',
    'first-aid-kit': '安全', 'sos': '安全', 'lifebuoy': '安全',
    'helmet': '安全', 'safety-vest': '安全',
    'device-watch': '数码', 'camera': '数码', 'battery': '数码', 'satellite': '数码'
  };
  /* 名字推断：和详情/分析的兜底同一套规则，但不匹配时留空，不强塞默认值 */
  function guessGearCatFromName(name) {
    var hay = (name || '').toLowerCase();
    if (/帐|篷|睡袋|睡垫|枕头/.test(hay)) return '睡眠';
    if (/背包|重装包|腰包|驮包|背负/.test(hay)) return '背负';
    if (/鞋|靴|袜|鞋垫|雪套|冰爪/.test(hay)) return '鞋袜';
    if (/冲锋衣|软壳|硬壳|羽绒|抓绒|衣|裤|帽|手套|围脖|袖/.test(hay)) return '穿着';
    if (/炉|锅|杯|餐具|水壶|气罐|净水|餐/.test(hay)) return '饮食';
    if (/杖|灯|导航|表|水袋|头巾|墨镜|太阳镜/.test(hay)) return '行进';
    if (/急救|头盔|安全带|主锁|绳索|哨|护膝/.test(hay)) return '安全';
    if (/相机|手机|对讲|gps|充电|电池|手环/.test(hay)) return '数码';
    return '';
  }
  /* 分类切到户外且装备分类还空着时自动带出；编辑旧物品不动已有值 */
  function autoFillGearCat() {
    if (state.editingId) return;
    var form = $('#editor-form');
    if (!form || !form.elements.gearCat) return;
    if (form.elements.cat.value !== '户外') return;
    if (form.elements.gearCat.value) return;
    var gc = (state.formIcon && ICON_GEAR_CAT[state.formIcon]) || guessGearCatFromName(form.elements.name.value);
    if (gc) form.elements.gearCat.value = gc;
  }

  function renderFormPhoto(kind) {
    var gear = kind === 'gear';
    var src = gear ? state.gearFormPhoto : state.formPhoto;
    var img = $(gear ? '#gphoto-img' : '#photo-img');
    var empty = $(gear ? '#gphoto-empty' : '#photo-empty');
    var rm = $(gear ? '#gphoto-remove' : '#photo-remove');
    if (!img || !empty || !rm) return;
    if (src) {
      img.src = src;
      img.classList.remove('hidden');
      empty.classList.add('hidden');
      rm.classList.remove('hidden');
    } else {
      img.removeAttribute('src');
      img.classList.add('hidden');
      empty.classList.remove('hidden');
      rm.classList.add('hidden');
    }
  }
  function buildIconPicker(box, attr) {
    if (!box) return;
    var use3d = !!(window.GL_ICON3D && window.GL_ICON3D_GROUPS);
    var groups = use3d ? window.GL_ICON3D_GROUPS : (window.GL_ICON_GROUPS || []);
    if (!groups.length) return;
    var tip = '用内置彩色图标，或从相册选一张、拍一张当图标。';
    if (attr === 'icon') tip += ' 选内置图标会自动匹配分类。';
    var html = '<div class="icon-src">' +
      '<button type="button" class="icon-src-btn" data-icon-src="album" data-icon-for="' + attr + '">相册</button>' +
      '<button type="button" class="icon-src-btn" data-icon-src="camera" data-icon-for="' + attr + '">拍照</button>' +
      '<button type="button" class="text-btn danger icon-clear hidden" data-icon-src="clear" data-icon-for="' + attr + '">清除图片</button>' +
      '</div><p class="icon-src-tip">' + tip + '</p>';
    html += groups.map(function (grp) {
      return '<div class="icon-group"><div class="icon-group-t">' + esc(grp.name) + '</div><div class="icon-grid">' +
        grp.ids.map(function (id) {
          if (use3d) {
            var src = window.GL_ICON3D[id];
            if (!src) return '';
            return '<button type="button" data-' + attr + '="' + id + '" data-icon-group="' + esc(grp.name) + '" title="' + esc(id) + '" aria-label="' + esc(id) + '">' +
              '<img class="ico-3d" src="' + src + '" alt="" loading="lazy"></button>';
          }
          var svg = window.GL_ICONS && window.GL_ICONS[id];
          if (!svg) return '';
          return '<button type="button" data-' + attr + '="' + id + '" data-icon-group="' + esc(grp.name) + '" title="' + esc(id) + '" aria-label="' + esc(id) + '">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true">' + svg + '</svg></button>';
        }).join('') + '</div></div>';
    }).join('');
    box.innerHTML = html;
  }

  /* ---------- 计算 ---------- */
  function lifeDays(it) {
    var v = Number(it.lifeValue) || 0;
    if (!v) return 0;
    if (it.lifeUnit === '年') return Math.round(v * 365);
    if (it.lifeUnit === '月') return Math.round(v * 30);
    return Math.round(v);
  }

  /* 使用记录：成本与闲置率统计的唯一数据源 */
  function usageIsDemoIn(u, items) {
    if (!u) return true;
    if (u.demo) return true;
    var owner = u.assetId
      ? (items || []).find(function (x) { return x && x.id === u.assetId; })
      : null;
    return !!(owner && owner.demo);
  }
  function usageIsDemo(u) {
    return usageIsDemoIn(u, DB.items);
  }
  function usageRecordsOf(assetId, realOnly) {
    return (DB.usage || []).filter(function (u) {
      return u && !u.deleted && u.assetId === assetId &&
        (!realOnly || !usageIsDemo(u));
    });
  }
  function usageTotal(assetId, realOnly) {
    var cache = realOnly ? usageRealCountCache : usageCountCache;
    if (!cache) {
      cache = {};
      (DB.usage || []).forEach(function (u) {
        if (!u || u.deleted || !u.assetId) return;
        if (realOnly && usageIsDemo(u)) return;
        cache[u.assetId] = (cache[u.assetId] || 0) + (Number(u.count) || 1);
      });
      if (realOnly) usageRealCountCache = cache;
      else usageCountCache = cache;
    }
    return cache[assetId] || 0;
  }
  function lastUsageDate(assetId) {
    var last = '';
    usageRecordsOf(assetId).forEach(function (u) {
      if (!last || String(u.date) > last) last = String(u.date);
    });
    return last;
  }
  function unitCostOf(it) {
    if (!it) return null;
    var c = calc(it);
    return c.used > 0 ? c.net / c.used : null;
  }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  function calc(it, realOnly) {
    var price = Number(it.price) || 0;
    var qty = Number(it.qty) || 1;
    var total = price * qty + (Number(it.extra) || 0);
    var days = diffDays(it.purchaseDate);
    var life = lifeDays(it);
    var expireAt = life ? addDays(it.purchaseDate, life) : '';
    // 「设置有效期」关闭时只算持有天数和日均，不再提示超期
    var overdue = !!(it.hasExpiry && expireAt && todayStr() > expireAt);
    var net = it.subtractResale ? Math.max(total - (Number(it.resale) || 0), 0) : total;
    var daily = days > 0 ? net / days : null;
    var mode = useModeOf(it);
    var rowUsed = usageTotal(it.id, realOnly);
    if (mode === 'daily') {
      var from = it.dailyFrom || it.purchaseDate;
      /* 按天折算的区间内不再重复算明细记录 */
      if (from) rowUsed = Math.max(0, rowUsed - usageCountSince(it.id, from, realOnly));
      rowUsed += dailyUseDays(it);
    }
    var used = (Number(it.baseCount) || 0) + rowUsed;
    var unitCost = used > 0 ? net / used : null;
    var perUse = tracksUse(it) ? unitCost : null;
    return {
      total: total, net: net, days: days, life: life, expireAt: expireAt, overdue: overdue,
      daily: daily, used: used, unitCost: unitCost, perUse: perUse
    };
  }

  /* =========================================================
     GL_COST_CORE —— 费用纯计算核心（阶段 1）
     约束：只做整数分计算；不读 DB、不碰 DOM、不取当前时间、不引用区外变量。
     自测：node 工具/费用自测.js（截取 BEGIN/END 之间代码在 Node 中执行）
     ========================================================= */
  /* GL_COST_CORE_BEGIN */
  var GL_MAX_AMOUNT_CENTS = 99999999999;   /* ¥999,999,999.99 */
  var GL_EXPENSE_MODES = ['personal', 'sharedMembers', 'actual', 'custom'];

  function glModeValid(mode) {
    for (var i = 0; i < GL_EXPENSE_MODES.length; i++) {
      if (GL_EXPENSE_MODES[i] === mode) return true;
    }
    return false;
  }

  /* 元 → 分：只用于表单输入；读取已存金额用 glIsCents，不得再乘 100 */
  function glYuanToCents(v) {
    var n = Number(v);
    if (!isFinite(n)) return null;
    var c = Math.round(n * 100);
    if (!Number.isSafeInteger(c)) return null;
    if (c < 0 || c > GL_MAX_AMOUNT_CENTS) return null;
    return c;
  }

  /* 已存金额：必须是安全整数分（字符串/空值/布尔一律不合格） */
  function glIsCents(v) {
    return Number.isSafeInteger(v) && v >= 0 && v <= GL_MAX_AMOUNT_CENTS;
  }

  /* 已存比例：整数基点 0..10000 */
  function glIsBp(v) {
    return Number.isSafeInteger(v) && v >= 0 && v <= 10000;
  }

  function glBadAmountCode(v) {
    if (typeof v === 'number' && isFinite(v) && v > GL_MAX_AMOUNT_CENTS) return 'amount_overflow';
    return 'bad_amount';
  }

  /* 对象金额合计；任一值非法或合计溢出返回 null */
  function glSumCents(map) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
    var keys = Object.keys(map), sum = 0;
    for (var i = 0; i < keys.length; i++) {
      var c = map[keys[i]];
      if (!glIsCents(c)) return null;
      sum += c;
      if (!Number.isSafeInteger(sum) || sum > GL_MAX_AMOUNT_CENTS) return null;
    }
    return sum;
  }

  /* 等分：整数分；余数按参与人顺序各补 1 分；重复 id 只计一次 */
  function glSplitEqualCents(totalCents, ids) {
    if (!glIsCents(totalCents)) return null;
    if (!Array.isArray(ids)) return null;
    var list = [], seen = Object.create(null);
    for (var k = 0; k < ids.length; k++) {
      var id = ids[k] == null ? '' : String(ids[k]);
      if (!id || seen[id]) continue;
      seen[id] = 1;
      list.push(id);
    }
    var n = list.length;
    if (!n) return null;
    var base = Math.floor(totalCents / n);
    var rem = totalCents - base * n;
    var out = {};
    for (var i = 0; i < n; i++) out[list[i]] = base + (i < rem ? 1 : 0);
    return out;
  }

  /* 比例：items=[{id,bp}]；最大余数法；合计严格等于 totalCents */
  function glSplitRatioCents(totalCents, items) {
    if (!glIsCents(totalCents) || !Array.isArray(items)) return null;
    var rows = [], seen = Object.create(null), sumBp = 0;
    for (var k = 0; k < items.length; k++) {
      var item = items[k];
      if (!item || typeof item !== 'object') continue;
      var id = item.id == null ? '' : String(item.id);
      if (!id || seen[id]) continue;
      if (!glIsBp(item.bp)) return null;
      seen[id] = 1;
      rows.push({ id: id, bp: item.bp, idx: k, cents: 0, frac: 0 });
      sumBp += item.bp;
    }
    if (!rows.length || !sumBp) return null;
    var used = 0;
    for (var i = 0; i < rows.length; i++) {
      var raw = totalCents * rows[i].bp / sumBp;
      var floor = Math.floor(raw);
      rows[i].cents = floor;
      rows[i].frac = raw - floor;
      used += floor;
    }
    var rem = totalCents - used;
    var order = rows.slice().sort(function (a, b) { return b.frac - a.frac || a.idx - b.idx; });
    for (i = 0; i < rem; i++) order[i % order.length].cents += 1;
    var out = {};
    for (i = 0; i < rows.length; i++) out[rows[i].id] = rows[i].cents;
    return out;
  }

  function glIdSet(ids) {
    var set = Object.create(null);
    if (Array.isArray(ids)) {
      for (var i = 0; i < ids.length; i++) {
        var id = ids[i] == null ? '' : String(ids[i]);
        if (id) set[id] = 1;
      }
    }
    return set;
  }

  /* 参与人数组与明细键集合是否完全一致（用于 mismatch 警告） */
  function glIdsMatchKeys(ids, map) {
    if (!Array.isArray(ids) || !map || typeof map !== 'object' || Array.isArray(map)) return false;
    var set = glIdSet(ids), keys = Object.keys(map), n = 0;
    for (var i = 0; i < keys.length; i++) {
      if (!keys[i] || !set[keys[i]]) return false;
      n++;
    }
    for (var k in set) {
      if (Object.prototype.hasOwnProperty.call(set, k)) n--;
    }
    return n === 0;
  }

  /* 费用分摊：只算金额，不校验成员是否存在；返回 {ok, code, shares, diffCents|diffBp} */
  function glExpenseShares(ex) {
    if (!ex || typeof ex !== 'object') return { ok: false, code: 'bad_expense', shares: null };
    var amount = ex.amountCents;
    if (!glIsCents(amount)) return { ok: false, code: glBadAmountCode(amount), shares: null };
    if (amount === 0) return { ok: false, code: 'bad_amount', shares: null };
    if (!glModeValid(ex.mode)) return { ok: false, code: 'bad_mode', shares: null };

    if (ex.mode === 'personal') {
      var owner = ex.ownerId == null ? '' : String(ex.ownerId);
      if (!owner) return { ok: false, code: 'no_participant', shares: null };
      var one = {};
      one[owner] = amount;
      return { ok: true, code: null, shares: one };
    }

    if (ex.mode === 'sharedMembers') {
      var eq = glSplitEqualCents(amount, ex.participantIds);
      if (!eq) return { ok: false, code: 'no_participant', shares: null };
      return { ok: true, code: null, shares: eq };
    }

    if (ex.mode === 'actual') {
      var actual = ex.actualCents;
      if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
        return { ok: false, code: 'no_participant', shares: null };
      }
      var keys = Object.keys(actual);
      if (!keys.length) return { ok: false, code: 'no_participant', shares: null };
      var out = {}, sum = 0;
      for (var i = 0; i < keys.length; i++) {
        var c = actual[keys[i]];
        if (!glIsCents(c)) return { ok: false, code: glBadAmountCode(c), shares: null };
        sum += c;
        if (!Number.isSafeInteger(sum) || sum > GL_MAX_AMOUNT_CENTS) {
          return { ok: false, code: 'amount_overflow', shares: null };
        }
        out[keys[i]] = c;
      }
      if (sum !== amount) {
        return { ok: false, code: 'actual_sum_mismatch', shares: null, diffCents: sum - amount };
      }
      return { ok: true, code: null, shares: out };
    }

    if (ex.mode === 'custom') {
      if (ex.customType === 'amount') {
        var custom = ex.customCents;
        if (!custom || typeof custom !== 'object' || Array.isArray(custom)) {
          return { ok: false, code: 'no_participant', shares: null };
        }
        var ck = Object.keys(custom);
        if (!ck.length) return { ok: false, code: 'no_participant', shares: null };
        var outC = {}, sumC = 0;
        for (var j = 0; j < ck.length; j++) {
          var cc = custom[ck[j]];
          if (!glIsCents(cc)) return { ok: false, code: glBadAmountCode(cc), shares: null };
          sumC += cc;
          if (!Number.isSafeInteger(sumC) || sumC > GL_MAX_AMOUNT_CENTS) {
            return { ok: false, code: 'amount_overflow', shares: null };
          }
          outC[ck[j]] = cc;
        }
        if (sumC !== amount) {
          return { ok: false, code: 'custom_amount_mismatch', shares: null, diffCents: sumC - amount };
        }
        return { ok: true, code: null, shares: outC };
      }
      if (ex.customType === 'ratio') {
        var ratios = ex.customRatiosBp;
        if (!ratios || typeof ratios !== 'object' || Array.isArray(ratios)) {
          return { ok: false, code: 'no_participant', shares: null };
        }
        var rk = Object.keys(ratios);
        if (!rk.length) return { ok: false, code: 'no_participant', shares: null };
        var items = [], sumBp = 0;
        for (var m = 0; m < rk.length; m++) {
          var bp = ratios[rk[m]];
          if (!glIsBp(bp)) return { ok: false, code: 'bad_ratio', shares: null };
          items.push({ id: rk[m], bp: bp });
          sumBp += bp;
        }
        if (sumBp !== 10000) {
          return { ok: false, code: 'custom_ratio_mismatch', shares: null, diffBp: sumBp - 10000 };
        }
        var rs = glSplitRatioCents(amount, items);
        if (!rs) return { ok: false, code: 'no_participant', shares: null };
        return { ok: true, code: null, shares: rs };
      }
      return { ok: false, code: 'bad_custom_type', shares: null };
    }

    return { ok: false, code: 'bad_mode', shares: null };
  }

  /* 读取时派生异常：不改金额、不改引用、不写库；level=block 不计入统计 */
  function glExpenseIssues(ex, memberIds) {
    var out = [];
    if (!ex || typeof ex !== 'object') {
      out.push({ code: 'bad_expense', level: 'block', detail: '费用记录无效' });
      return out;
    }
    var members = glIdSet(memberIds);
    function add(code, level, detail) {
      out.push({ code: code, level: level, detail: detail || '' });
    }
    var amount = ex.amountCents;
    if (!Number.isSafeInteger(amount) || amount < 0) {
      add('bad_amount', 'block', '金额不是有效的非负整数分');
    } else if (amount > GL_MAX_AMOUNT_CENTS) {
      add('amount_overflow', 'block', '金额超出可记录范围');
    } else if (amount === 0) {
      add('bad_amount', 'block', '金额为 0');
    }
    if (!glModeValid(ex.mode)) add('bad_mode', 'block', '承担方式无效');

    var payer = ex.payerId == null ? '' : String(ex.payerId);
    if (payer && !members[payer]) add('unknown_payer', 'warn', '付款人不存在：' + payer);

    var i;
    if (ex.mode === 'personal') {
      var owner = ex.ownerId == null ? '' : String(ex.ownerId);
      if (!owner) add('no_participant', 'block', '个人承担缺少承担人');
      else if (!members[owner]) add('unknown_member', 'block', '承担人不存在：' + owner);
    } else if (ex.mode === 'sharedMembers') {
      var pids = Array.isArray(ex.participantIds) ? ex.participantIds : [];
      if (!pids.length) add('no_participant', 'block', '未选择参与人');
      for (i = 0; i < pids.length; i++) {
        var pid = pids[i] == null ? '' : String(pids[i]);
        if (!pid) add('no_participant', 'block', '参与人 id 为空');
        else if (!members[pid]) add('unknown_member', 'block', '参与人不存在：' + pid);
      }
    } else if (ex.mode === 'actual') {
      var actual = ex.actualCents;
      if (!actual || typeof actual !== 'object' || Array.isArray(actual) || !Object.keys(actual).length) {
        add('no_participant', 'block', '缺少按人员实际金额明细');
      } else {
        var ak = Object.keys(actual), sumA = 0, badA = false;
        for (i = 0; i < ak.length; i++) {
          if (!ak[i]) add('unknown_member', 'block', '明细成员 id 为空');
          else if (!members[ak[i]]) add('unknown_member', 'block', '明细成员不存在：' + ak[i]);
          var va = actual[ak[i]];
          if (!Number.isSafeInteger(va) || va < 0) {
            add('bad_amount', 'block', '明细金额无效：' + ak[i]);
            badA = true;
          } else if (va > GL_MAX_AMOUNT_CENTS) {
            add('amount_overflow', 'block', '明细金额溢出：' + ak[i]);
            badA = true;
          } else {
            sumA += va;
          }
        }
        if (!badA && Number.isSafeInteger(amount) && amount > 0 &&
            amount <= GL_MAX_AMOUNT_CENTS && sumA !== amount) {
          add('actual_sum_mismatch', 'block', '明细合计与总额不一致');
          out[out.length - 1].diffCents = sumA - amount;
        }
        if (!glIdsMatchKeys(ex.participantIds, actual)) {
          add('participant_actual_mismatch', 'warn', '参与人列表与明细成员不一致');
        }
      }
    } else if (ex.mode === 'custom') {
      var isAmount = ex.customType === 'amount';
      var isRatio = ex.customType === 'ratio';
      if (!isAmount && !isRatio) {
        add('bad_custom_type', 'block', '自定义分摊类型无效');
      } else {
        var map = isAmount ? ex.customCents : ex.customRatiosBp;
        if (!map || typeof map !== 'object' || Array.isArray(map) || !Object.keys(map).length) {
          add('no_participant', 'block', isAmount ? '缺少自定义金额' : '缺少自定义比例');
        } else {
          var mk = Object.keys(map), sumM = 0, badM = false;
          for (i = 0; i < mk.length; i++) {
            if (!mk[i]) add('unknown_member', 'block', '分摊成员 id 为空');
            else if (!members[mk[i]]) add('unknown_member', 'block', '分摊成员不存在：' + mk[i]);
            var vm = map[mk[i]];
            if (isAmount) {
              if (!Number.isSafeInteger(vm) || vm < 0) {
                add('bad_amount', 'block', '分摊金额无效：' + mk[i]);
                badM = true;
              } else if (vm > GL_MAX_AMOUNT_CENTS) {
                add('amount_overflow', 'block', '分摊金额溢出：' + mk[i]);
                badM = true;
              } else {
                sumM += vm;
              }
            } else if (!glIsBp(vm)) {
              add('bad_ratio', 'block', '比例无效：' + mk[i]);
              badM = true;
            } else {
              sumM += vm;
            }
          }
          if (isAmount) {
            if (!badM && Number.isSafeInteger(amount) && amount > 0 &&
                amount <= GL_MAX_AMOUNT_CENTS && sumM !== amount) {
              add('custom_amount_mismatch', 'block', '自定义金额合计与总额不一致');
              out[out.length - 1].diffCents = sumM - amount;
            }
          } else if (!badM && sumM !== 10000) {
            add('custom_ratio_mismatch', 'block', '自定义比例合计不是 100%');
            out[out.length - 1].diffBp = sumM - 10000;
          }
          if (!glIdsMatchKeys(ex.participantIds, map)) {
            add('participant_custom_mismatch', 'warn', '参与人列表与分摊明细成员不一致');
          }
        }
      }
    }
    return out;
  }

  function glIssuesBlock(issues) {
    var list = issues || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].level === 'block') return true;
    }
    return false;
  }

  /* 新保存严格校验：返回 {ok, errors}；有错误即拒绝保存 */
  function glValidateExpense(ex, memberIds) {
    var errors = [];
    function add(code, detail) {
      errors.push({ code: code, detail: detail || '' });
    }
    if (!ex || typeof ex !== 'object') {
      add('bad_expense', '费用记录无效');
      return { ok: false, errors: errors };
    }
    var members = glIdSet(memberIds);
    var amount = ex.amountCents;
    var amountOk = false;
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      add('bad_amount', '金额必须是大于 0 的整数分');
    } else if (amount > GL_MAX_AMOUNT_CENTS) {
      add('amount_overflow', '金额超出可记录范围');
    } else {
      amountOk = true;
    }
    if (!glModeValid(ex.mode)) add('bad_mode', '承担方式无效');
    var payer = ex.payerId == null ? '' : String(ex.payerId);
    if (payer && !members[payer]) add('unknown_payer', '付款人不存在：' + payer);

    function checkIds(ids, label) {
      var list = Array.isArray(ids) ? ids : [];
      if (!list.length) {
        add('no_participant', label + '未选择');
        return;
      }
      var seen = Object.create(null);
      for (var i = 0; i < list.length; i++) {
        var id = list[i] == null ? '' : String(list[i]);
        if (!id) add('no_participant', label + '存在空 id');
        else if (!members[id]) add('unknown_member', label + '不存在：' + id);
        else if (seen[id]) add('no_participant', label + '重复：' + id);
        else seen[id] = 1;
      }
    }

    var i;
    if (ex.mode === 'personal') {
      var owner = ex.ownerId == null ? '' : String(ex.ownerId);
      if (!owner) add('no_participant', '个人承担缺少承担人');
      else if (!members[owner]) add('unknown_member', '承担人不存在：' + owner);
    } else if (ex.mode === 'sharedMembers') {
      checkIds(ex.participantIds, '参与人');
    } else if (ex.mode === 'actual') {
      checkIds(ex.participantIds, '参与人');
      var actual = ex.actualCents;
      if (!actual || typeof actual !== 'object' || Array.isArray(actual) || !Object.keys(actual).length) {
        add('no_participant', '缺少按人员实际金额明细');
      } else {
        var ak = Object.keys(actual), sumA = 0, badA = false;
        for (i = 0; i < ak.length; i++) {
          if (!ak[i]) add('unknown_member', '明细成员 id 为空');
          else if (!members[ak[i]]) add('unknown_member', '明细成员不存在：' + ak[i]);
          var va = actual[ak[i]];
          if (!Number.isSafeInteger(va) || va < 0) {
            add('bad_amount', '明细金额无效：' + ak[i]);
            badA = true;
          } else if (va > GL_MAX_AMOUNT_CENTS) {
            add('amount_overflow', '明细金额溢出：' + ak[i]);
            badA = true;
          } else {
            sumA += va;
          }
        }
        if (!badA && amountOk && sumA !== amount) add('actual_sum_mismatch', '明细合计与总额不一致');
        if (!glIdsMatchKeys(ex.participantIds, actual)) {
          add('participant_actual_mismatch', '参与人列表与明细成员不一致');
        }
      }
    } else if (ex.mode === 'custom') {
      var isAmount = ex.customType === 'amount';
      var isRatio = ex.customType === 'ratio';
      if (!isAmount && !isRatio) {
        add('bad_custom_type', '自定义分摊类型无效');
      } else {
        var map = isAmount ? ex.customCents : ex.customRatiosBp;
        if (!map || typeof map !== 'object' || Array.isArray(map) || !Object.keys(map).length) {
          add('no_participant', isAmount ? '缺少自定义金额' : '缺少自定义比例');
        } else {
          var mk = Object.keys(map), sumM = 0, badM = false;
          for (i = 0; i < mk.length; i++) {
            if (!mk[i]) add('unknown_member', '分摊成员 id 为空');
            else if (!members[mk[i]]) add('unknown_member', '分摊成员不存在：' + mk[i]);
            var vm = map[mk[i]];
            if (isAmount) {
              if (!Number.isSafeInteger(vm) || vm < 0) {
                add('bad_amount', '分摊金额无效：' + mk[i]);
                badM = true;
              } else if (vm > GL_MAX_AMOUNT_CENTS) {
                add('amount_overflow', '分摊金额溢出：' + mk[i]);
                badM = true;
              } else {
                sumM += vm;
              }
            } else if (!glIsBp(vm)) {
              add('bad_ratio', '比例无效：' + mk[i]);
              badM = true;
            } else {
              sumM += vm;
            }
          }
          if (isAmount) {
            if (!badM && amountOk && sumM !== amount) add('custom_amount_mismatch', '自定义金额合计与总额不一致');
          } else if (!badM && sumM !== 10000) {
            add('custom_ratio_mismatch', '自定义比例合计不是 100%');
          }
          if (!glIdsMatchKeys(ex.participantIds, map)) {
            add('participant_custom_mismatch', '参与人列表与分摊明细成员不一致');
          }
        }
      }
    }
    return { ok: !errors.length, errors: errors };
  }

  /* 装备成本分摊：personal → ownerId 全额；shared → shareIds 等分；none → 空 */
  function glGearShares(gear, snapshotCents) {
    if (!gear || typeof gear !== 'object') return null;
    if (!glIsCents(snapshotCents)) return null;
    var mode = gear.costMode || 'personal';
    if (mode === 'none') return {};
    if (mode === 'personal') {
      var owner = gear.ownerId == null ? '' : String(gear.ownerId);
      if (!owner) return null;
      var out = {};
      out[owner] = snapshotCents;
      return out;
    }
    if (mode === 'shared') return glSplitEqualCents(snapshotCents, gear.shareIds);
    return null;
  }

  /* C12 + O1：按最终正数承担人数分类；actual+交通 例外归个人 */
  function glClassifyShareKind(shares, isExpense, cat, mode) {
    if (!shares || typeof shares !== 'object') return 'none';
    var ids = Object.keys(shares), positive = 0;
    for (var i = 0; i < ids.length; i++) {
      if (shares[ids[i]] > 0) positive++;
    }
    if (!positive) return 'none';
    if (positive === 1) return 'individual';
    if (isExpense && mode === 'actual' && cat === '交通') return 'individual';
    return 'multiBearer';
  }

  /* 快照金额 = 单次成本（元）× 计次；计次至少 1；非法或溢出返回 null */
  function glSnapshotCents(unitCostYuan, useIncrement) {
    if (typeof unitCostYuan !== 'number' || !isFinite(unitCostYuan) || unitCostYuan < 0) return null;
    var unit = Math.round(unitCostYuan * 100);
    if (!Number.isSafeInteger(unit) || unit < 0 || unit > GL_MAX_AMOUNT_CENTS) return null;
    var inc = Number(useIncrement);
    if (!isFinite(inc)) inc = 1;
    inc = Math.max(1, Math.floor(inc));
    var sum = unit * inc;
    if (!Number.isSafeInteger(sum) || sum > GL_MAX_AMOUNT_CENTS) return null;
    return sum;
  }

  var GL_COST_CORE = {
    MAX_AMOUNT_CENTS: GL_MAX_AMOUNT_CENTS,
    modes: GL_EXPENSE_MODES.slice(),
    modeValid: glModeValid,
    yuanToCents: glYuanToCents,
    isCents: glIsCents,
    isBp: glIsBp,
    sumCents: glSumCents,
    splitEqualCents: glSplitEqualCents,
    splitRatioCents: glSplitRatioCents,
    idSet: glIdSet,
    idsMatchKeys: glIdsMatchKeys,
    expenseShares: glExpenseShares,
    expenseIssues: glExpenseIssues,
    issuesBlock: glIssuesBlock,
    validateExpense: glValidateExpense,
    gearShares: glGearShares,
    classifyShareKind: glClassifyShareKind,
    snapshotCents: glSnapshotCents
  };
  if (typeof module === 'object' && module && module.exports) {
    module.exports = GL_COST_CORE;
  }
  /* GL_COST_CORE_END */

  /* =========================================================
     GL_TRIP_V2 —— v2 行程数据模型、归一化与成本聚合（阶段 2）
     约束：纯函数；不读 DB / DOM / localStorage / 当前时间。
     uid、now、today、单次成本解析器由调用方传入。
     ========================================================= */
  /* GL_TRIP_V2_BEGIN */
  var GL_V2_DATA_MODEL = 2;

  function glV2Clone(x) {
    return x == null ? x : JSON.parse(JSON.stringify(x));
  }

  function glV2IsTrip(t) {
    return !!(t && typeof t === 'object' && t.costModel === 2);
  }

  function glV2HasAny(trips) {
    var list = trips || [];
    for (var i = 0; i < list.length; i++) {
      if (glV2IsTrip(list[i]) && !list[i].deleted) return true;
    }
    return false;
  }

  function glV2MemberIds(members) {
    var out = [], seen = Object.create(null);
    var list = Array.isArray(members) ? members : [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || typeof m !== 'object') continue;
      var id = m.id == null ? '' : String(m.id);
      if (!id || seen[id]) continue;
      seen[id] = 1;
      out.push(id);
    }
    return out;
  }

  function glV2SelfId(members) {
    var list = Array.isArray(members) ? members : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].self && list[i].id) return String(list[i].id);
    }
    return list.length && list[0] && list[0].id ? String(list[0].id) : '';
  }

  /* 成员结构归一：补 id、只留一个 self、空姓名给默认名；不删除费用/装备里的引用 */
  function glV2NormalizeMembers(members, opts) {
    opts = opts || {};
    var uid = typeof opts.uid === 'function'
      ? opts.uid
      : function () { return 'm' + Math.random().toString(36).slice(2, 8); };
    if (!Array.isArray(members) || !members.length) {
      return { members: [{ id: uid(), name: '我', self: true }], changed: true };
    }
    var out = [], seen = Object.create(null), selfSeen = false, changed = false;
    members.forEach(function (m) {
      if (!m || typeof m !== 'object') { changed = true; return; }
      if (!m.id) { m.id = uid(); changed = true; }
      var id = String(m.id);
      if (seen[id]) { changed = true; return; }
      seen[id] = 1;
      if (m.self) {
        if (selfSeen) { m.self = false; changed = true; }
        else selfSeen = true;
      }
      if (!String(m.name == null ? '' : m.name).trim()) {
        m.name = '同行者' + (out.length + 1);
        changed = true;
      }
      out.push(m);
    });
    if (!out.length) {
      return { members: [{ id: uid(), name: '我', self: true }], changed: true };
    }
    if (!selfSeen) { out[0].self = true; changed = true; }
    return { members: out, changed: changed };
  }

  /* 费用结构归一：补 id/时间戳/软删除/来源/付款人空值；不改金额、模式、引用 */
  function glV2NormalizeExpenses(expenses, opts) {
    opts = opts || {};
    var uid = typeof opts.uid === 'function'
      ? opts.uid
      : function () { return 'e' + Math.random().toString(36).slice(2, 8); };
    var now = Number(opts.now) || 0;
    if (!Array.isArray(expenses)) return { expenses: [], changed: true };
    var out = [], seen = Object.create(null), changed = false;
    expenses.forEach(function (ex) {
      if (!ex || typeof ex !== 'object') { changed = true; return; }
      if (!ex.id) { ex.id = uid(); changed = true; }
      var id = String(ex.id);
      if (seen[id]) { changed = true; return; }
      seen[id] = 1;
      if (ex.deleted == null) { ex.deleted = false; changed = true; }
      if (!Number(ex.createdAt)) { ex.createdAt = now; changed = true; }
      if (!Number(ex.updatedAt)) { ex.updatedAt = now; changed = true; }
      if (ex.source == null) { ex.source = 'manual'; changed = true; }
      if (ex.estimated == null) { ex.estimated = false; changed = true; }
      if (ex.payerId == null) { ex.payerId = ''; changed = true; }
      out.push(ex);
    });
    return { expenses: out, changed: changed };
  }

  function glV2NormalizeTrip(t, opts) {
    if (!glV2IsTrip(t)) return { trip: t, changed: false };
    var changed = false;
    var m = glV2NormalizeMembers(t.members, opts);
    if (m.changed) changed = true;
    t.members = m.members;
    var e = glV2NormalizeExpenses(t.expenses, opts);
    if (e.changed) changed = true;
    t.expenses = e.expenses;
    var n = t.members.length;
    if (Number(t.companions) !== n) { t.companions = n; changed = true; }
    return { trip: t, changed: changed };
  }

  /* 装备承担方式默认值：只补缺省，不删除/不改写已有引用 */
  function glV2NormalizeGear(g, members, opts) {
    if (!g || typeof g !== 'object') return { gear: g, changed: false };
    opts = opts || {};
    var changed = false;
    var self = glV2SelfId(members);
    if (g.costMode !== 'personal' && g.costMode !== 'shared' && g.costMode !== 'none') {
      g.costMode = 'personal';
      changed = true;
    }
    if (g.costMode === 'personal' && !g.ownerId && self) {
      g.ownerId = self;
      changed = true;
    }
    if (g.costMode === 'shared' && (!Array.isArray(g.shareIds) || !g.shareIds.length)) {
      g.shareIds = glV2MemberIds(members);
      changed = true;
    }
    var keys = ['costSnapshotCents', 'costSnapshotUnitCents', 'costSnapshotUseCount',
      'costSnapshotAt', 'costSnapshotSource'];
    keys.forEach(function (k) {
      if (g[k] === undefined) { g[k] = null; changed = true; }
    });
    if (g.costSnapshotEstimated == null) { g.costSnapshotEstimated = false; changed = true; }
    return { gear: g, changed: changed };
  }

  /* 单件装备是否需要重算/是否需要确认；供完成流程与自测共用 */
  function glV2SnapshotDecision(gear, tripStatus, useMode) {
    var g = gear || {};
    if (g.costMode === 'none' || useMode === 'daily' || useMode === 'none') {
      return { recalc: false, confirm: false, reason: 'excluded' };
    }
    var inc = Math.max(1, Math.floor(Number(g.useIncrement) || 1));
    var reusable = g.costSnapshotCents != null && glIsCents(g.costSnapshotCents) &&
      Number(g.costSnapshotUseCount) === inc && !!g.costSnapshotSource;
    if (reusable) return { recalc: false, confirm: false, reason: 'reuse' };
    var attemptedMissing = g.costSnapshotCents == null &&
      (g.costSnapshotAt != null || g.costSnapshotSource != null);
    if (attemptedMissing) return { recalc: false, confirm: false, reason: 'missing' };
    var hasSnapshot = g.costSnapshotCents != null || g.costSnapshotAt != null ||
      g.costSnapshotSource != null;
    return {
      recalc: true,
      confirm: !!(hasSnapshot || tripStatus === '已完成'),
      reason: 'recalc'
    };
  }

  function glV2SnapshotFromUnit(unitCents, useIncrement) {
    if (!glIsCents(unitCents)) return null;
    var inc = Math.max(1, Math.floor(Number(useIncrement) || 1));
    var sum = unitCents * inc;
    if (!Number.isSafeInteger(sum) || sum < 0 || sum > GL_MAX_AMOUNT_CENTS) return null;
    return sum;
  }

  function glV2CatKey(cat) {
    if (cat === '交通') return 'transport';
    if (cat === '住宿') return 'lodging';
    if (cat === '餐饮') return 'food';
    return 'other';
  }

  /* v2 成本聚合：只读；快照优先；异常费用/装备不计入；返回 6.1 扩展字段 */
  function glV2Compute(trip, gears, opts) {
    opts = opts || {};
    var t = trip || {};
    var members = Array.isArray(t.members) ? t.members : [];
    var ids = glV2MemberIds(members);
    var byPerson = {};
    ids.forEach(function (id) {
      byPerson[id] = {
        gear: 0, transport: 0, lodging: 0, food: 0, other: 0,
        individual: 0, multiBearer: 0, total: 0
      };
    });
    var byCategory = { gear: 0, transport: 0, lodging: 0, food: 0, other: 0 };
    var warnings = [], invalidExpenses = [], invalidExpenseCents = 0;
    var complete = true;
    var gearCents = 0, used = 0, missingGearCount = 0;
    var expenseCents = 0, expenseCount = 0;
    var individualTotalCents = 0, multiBearerTotalCents = 0, multiBearerItemCount = 0;
    var completed = t.status === '已完成';

    function warn(code) { warnings.push(code); }
    function fail(code) { complete = false; warn(code); }
    function safeAdd(a, b) {
      var s = a + b;
      if (!Number.isSafeInteger(s) || s < 0 || s > GL_MAX_AMOUNT_CENTS) return null;
      return s;
    }
    function addInvalid(ex) {
      invalidExpenses.push(ex.id || ex.title || '');
      if (glIsCents(ex.amountCents) && ex.amountCents > 0) {
        var next = safeAdd(invalidExpenseCents, ex.amountCents);
        if (next == null) { invalidExpenseCents = 0; fail('invalid_expense_overflow'); }
        else invalidExpenseCents = next;
      }
    }
    function applyShares(shares, kind, catKey, amount, label) {
      var keys = Object.keys(shares || {}), sum = 0, ok = true;
      for (var i = 0; i < keys.length; i++) {
        var v = shares[keys[i]];
        if (!byPerson[keys[i]] || !glIsCents(v)) { ok = false; break; }
        sum += v;
      }
      if (!ok || sum !== amount) { fail('share_mismatch:' + label); return 0; }
      keys.forEach(function (id) {
        var v = shares[id];
        var row = byPerson[id];
        row[catKey] += v;
        row.total += v;
        if (kind === 'individual') row.individual += v;
        else if (kind === 'multiBearer') row.multiBearer += v;
        if (!Number.isSafeInteger(row.total) || row.total > GL_MAX_AMOUNT_CENTS) {
          fail('person_overflow:' + id);
        }
      });
      if (kind === 'individual') {
        var ni = safeAdd(individualTotalCents, amount);
        if (ni == null) fail('individual_total_overflow');
        else individualTotalCents = ni;
      } else if (kind === 'multiBearer') {
        var nm = safeAdd(multiBearerTotalCents, amount);
        if (nm == null) fail('multi_total_overflow');
        else multiBearerTotalCents = nm;
        multiBearerItemCount++;
      }
      return amount;
    }

    (gears || []).forEach(function (g) {
      if (!g || g.deleted || g.actualUse !== true) return;
      var mode = g.costMode || 'personal';
      if (mode !== 'personal' && mode !== 'shared') {
        if (mode !== 'none') fail('gear_bad_mode:' + g.id);
        return;
      }
      var useMode = g.useMode;
      if (!useMode && typeof opts.getUseMode === 'function') useMode = opts.getUseMode(g.assetId);
      useMode = useMode || 'trip';
      if (useMode === 'daily' || useMode === 'none') return;

      var shareIds = null;
      if (mode === 'shared') {
        shareIds = Array.isArray(g.shareIds) ? g.shareIds.map(String) : [];
        if (!shareIds.length) { fail('gear_no_participant:' + g.id); return; }
        for (var si = 0; si < shareIds.length; si++) {
          if (!byPerson[shareIds[si]]) { fail('gear_unknown_member:' + g.id); return; }
        }
      } else {
        var owner = g.ownerId == null ? '' : String(g.ownerId);
        if (!owner) { fail('gear_no_owner:' + g.id); return; }
        if (!byPerson[owner]) { fail('gear_unknown_member:' + g.id); return; }
      }

      var cents = g.costSnapshotCents;
      if (cents == null) {
        if (completed) { missingGearCount++; fail('snapshot_missing:' + g.id); }
        return;
      }
      if (!glIsCents(cents)) {
        if (completed) { missingGearCount++; fail('snapshot_invalid:' + g.id); }
        return;
      }
      var inc = Math.max(1, Math.floor(Number(g.useIncrement) || 1));
      if (Number(g.costSnapshotUseCount) !== inc) warn('snapshot_stale:' + g.id);
      if (g.costSnapshotEstimated) warn('snapshot_estimated:' + g.id);

      var shares = mode === 'shared'
        ? glGearShares({ costMode: 'shared', shareIds: shareIds }, cents)
        : glGearShares({ costMode: 'personal', ownerId: owner }, cents);
      if (!shares) { fail('gear_share_failed:' + g.id); return; }
      var kind = glClassifyShareKind(shares, false, '', mode);
      if (kind === 'none' && cents > 0) { fail('gear_no_positive:' + g.id); return; }

      var nextGear = safeAdd(gearCents, cents);
      if (nextGear == null) { fail('gear_total_overflow'); return; }
      var nextCat = safeAdd(byCategory.gear, cents);
      if (nextCat == null) { fail('gear_cat_overflow'); return; }
      gearCents = nextGear;
      byCategory.gear = nextCat;
      used++;
      applyShares(shares, kind, 'gear', cents, 'gear:' + g.id);
    });

    (t.expenses || []).forEach(function (ex) {
      if (!ex || ex.deleted) return;
      var issues = glExpenseIssues(ex, ids);
      var blocked = glIssuesBlock(issues);
      issues.forEach(function (it) {
        if (it && it.level === 'warn') warn('expense_' + it.code + ':' + (ex.id || ''));
      });
      if (ex.estimated) warn('expense_estimated:' + (ex.id || ''));
      if (blocked) {
        complete = false;
        addInvalid(ex);
        return;
      }
      if (!glIsCents(ex.amountCents) || ex.amountCents <= 0) {
        complete = false;
        addInvalid(ex);
        return;
      }
      var r = glExpenseShares(ex);
      if (!r.ok || !r.shares) {
        complete = false;
        addInvalid(ex);
        return;
      }
      var catKey = glV2CatKey(ex.cat);
      var kind = glClassifyShareKind(r.shares, true, ex.cat, ex.mode);
      if (kind === 'none') {
        complete = false;
        addInvalid(ex);
        return;
      }
      var nextExpense = safeAdd(expenseCents, ex.amountCents);
      if (nextExpense == null) { fail('expense_total_overflow'); return; }
      var nextCat = safeAdd(byCategory[catKey], ex.amountCents);
      if (nextCat == null) { fail('expense_cat_overflow'); return; }
      var applied = applyShares(r.shares, kind, catKey, ex.amountCents, 'expense:' + (ex.id || ''));
      if (applied !== ex.amountCents) return;
      expenseCents = nextExpense;
      byCategory[catKey] = nextCat;
      expenseCount++;
    });

    if (!ids.length) { complete = false; warn('no_members'); }
    var totalCents = safeAdd(gearCents, expenseCents);
    if (totalCents == null) { complete = false; warn('total_overflow'); }
    var allAverageCents = null;
    if (totalCents != null && ids.length) {
      allAverageCents = Math.round(totalCents / ids.length);
      if (!Number.isSafeInteger(allAverageCents) || allAverageCents < 0 ||
          allAverageCents > GL_MAX_AMOUNT_CENTS) {
        allAverageCents = null;
        complete = false;
        warn('average_overflow');
      }
    }
    return {
      model: 2,
      gear: gearCents / 100,
      extra: expenseCents / 100,
      total: totalCents == null ? null : totalCents / 100,
      per: allAverageCents == null ? null : allAverageCents / 100,
      missing: !complete,
      used: used,
      pending: t.status !== '已完成',
      gearCents: gearCents,
      expenseCents: expenseCents,
      totalCents: totalCents,
      knownTotalCents: totalCents == null ? 0 : totalCents,
      complete: complete,
      missingGearCount: missingGearCount,
      expenseCount: expenseCount,
      memberCount: ids.length,
      byCategory: byCategory,
      byPerson: byPerson,
      individualTotalCents: individualTotalCents,
      multiBearerTotalCents: multiBearerTotalCents,
      multiBearerItemCount: multiBearerItemCount,
      allAverageCents: allAverageCents,
      warnings: warnings,
      invalidExpenses: invalidExpenses,
      invalidExpenseCents: invalidExpenseCents
    };
  }

  /* 完成/重算的纯计划：先 upsert usage，再由 resolver 依据更新后的 usage 算单次成本 */
  function glV2PlanCompletion(input) {
    input = input || {};
    var now = Number(input.now) || 0;
    var today = input.today == null ? '' : String(input.today);
    var uid = typeof input.uid === 'function'
      ? input.uid
      : function () { return 'u' + Math.random().toString(36).slice(2, 8); };
    var trip = glV2Clone(input.trip);
    var gears = glV2Clone(input.gears || []);
    var usage = glV2Clone(input.usage || []);
    var recalcIds = input.recalcIds || {};
    var source = input.source === 'recalc' ? 'recalc' : 'complete';
    var errors = [], warnings = [], missingGearIds = [];
    var useModes = {};
    if (!trip || typeof trip !== 'object' || trip.costModel !== 2) {
      return { ok: false, error: new Error('不是 v2 行程'), trip: input.trip, gears: input.gears, usage: input.usage };
    }
    if (!trip.id) {
      return { ok: false, error: new Error('行程缺少 id'), trip: input.trip, gears: input.gears, usage: input.usage };
    }
    var ids = glV2MemberIds(trip.members);
    if (!ids.length) {
      return { ok: false, error: new Error('行程没有成员'), trip: input.trip, gears: input.gears, usage: input.usage };
    }

    try {
      /* 先把同一趟行程的重复 usage 收敛成一条有效记录 */
      var groups = Object.create(null);
      usage.forEach(function (u) {
        if (!u || u.deleted || u.tripId !== trip.id || !u.assetId) return;
        var old = groups[u.assetId];
        if (!old) { groups[u.assetId] = u; return; }
        if ((u.updatedAt || 0) > (old.updatedAt || 0)) {
          old.deleted = true;
          old.updatedAt = now;
          groups[u.assetId] = u;
        } else {
          u.deleted = true;
          u.updatedAt = now;
        }
      });

      function upsertUsage(assetId, assetName, inc, demo) {
        var matches = usage.filter(function (u) {
          return u && u.tripId === trip.id && u.assetId === assetId;
        });
        var rec = null;
        for (var i = 0; i < matches.length; i++) {
          if (!matches[i].deleted) { rec = matches[i]; break; }
        }
        if (!rec) rec = matches[0] || null;
        if (rec) {
          rec.deleted = false;
          rec.count = inc;
          rec.date = today || rec.date || '';
          rec.assetName = assetName;
          rec.source = '行程生成';
          rec.notes = '';
          rec.updatedAt = now;
        } else {
          rec = {
            id: uid(), assetId: assetId, assetName: assetName, tripId: trip.id,
            date: today, count: inc, source: '行程生成', notes: '',
            updatedAt: now, deleted: false, demo: !!demo
          };
          usage.push(rec);
        }
        matches.forEach(function (u) {
          if (u !== rec && !u.deleted) { u.deleted = true; u.updatedAt = now; }
        });
        return rec;
      }

      function dropUsage(assetId) {
        usage.forEach(function (u) {
          if (u && !u.deleted && u.tripId === trip.id && u.assetId === assetId) {
            u.deleted = true;
            u.updatedAt = now;
          }
        });
      }

      gears.forEach(function (g) {
        if (!g || typeof g !== 'object' || g.deleted) return;
        var inc = Math.max(1, Math.floor(Number(g.useIncrement) || 1));
        g.useIncrement = inc;
        var useMode = g.useMode;
        if (!useMode && typeof input.getUseMode === 'function') useMode = input.getUseMode(g.assetId);
        useMode = useMode || 'trip';
        useModes[g.id] = useMode;
        var mode = g.costMode;
        if (mode !== 'personal' && mode !== 'shared' && mode !== 'none') {
          mode = 'personal';
          g.costMode = mode;
        }
        if (g.actualUse !== true) { dropUsage(g.assetId); return; }
        if (useMode === 'daily' || useMode === 'none') { dropUsage(g.assetId); return; }

        var demo = typeof input.getDemo === 'function' ? !!input.getDemo(g.assetId) : !!g.demo;
        upsertUsage(g.assetId, g.assetName || '', inc, demo);
        if (mode === 'none') return;

        var reusable = g.costSnapshotCents != null && glIsCents(g.costSnapshotCents) &&
          Number(g.costSnapshotUseCount) === inc && !!g.costSnapshotSource;
        var force = !!(recalcIds && recalcIds[g.id]);
        if (reusable && !force) return;
        /* 已记录为缺失的快照，只有显式重算/补算才重新取单次成本 */
        var attemptedMissing = g.costSnapshotCents == null &&
          (g.costSnapshotAt != null || g.costSnapshotSource != null);
        if (attemptedMissing && !force) return;

        var unit = null;
        if (typeof input.resolveUnitCents === 'function') {
          unit = input.resolveUnitCents(g.assetId, usage);
        }
        if (unit == null) {
          g.costSnapshotCents = null;
          g.costSnapshotUnitCents = null;
          g.costSnapshotUseCount = inc;
          g.costSnapshotAt = now;
          g.costSnapshotSource = source;
          g.costSnapshotEstimated = false;
          missingGearIds.push(g.id);
          return;
        }
        if (!glIsCents(unit)) throw new Error('单次成本不是安全整数分：' + g.assetId);
        var snap = glV2SnapshotFromUnit(unit, inc);
        if (snap == null) throw new Error('装备快照金额超出可记录范围：' + g.assetId);
        g.costSnapshotCents = snap;
        g.costSnapshotUnitCents = unit;
        g.costSnapshotUseCount = inc;
        g.costSnapshotAt = now;
        g.costSnapshotSource = source;
        g.costSnapshotEstimated = false;
      });

      var usageIds = Object.create(null);
      var activePairs = Object.create(null);
      usage.forEach(function (u) {
        if (!u || typeof u !== 'object') return;
        if (u.id) {
          if (usageIds[u.id]) errors.push('usage id 重复：' + u.id);
          else usageIds[u.id] = 1;
        }
        if (u.deleted || u.tripId !== trip.id) return;
        var key = u.assetId || '';
        if (activePairs[key]) errors.push('同一资产存在多条有效使用记录：' + key);
        else activePairs[key] = 1;
      });
      gears.forEach(function (g) {
        if (!g || g.deleted || g.actualUse !== true) return;
        if (g.costMode === 'none') return;
        var um = useModes[g.id] || 'trip';
        if (um === 'daily' || um === 'none') return;
        if (g.costSnapshotCents != null) {
          if (!glIsCents(g.costSnapshotCents)) errors.push('快照金额非法：' + g.id);
          var inc = Math.max(1, Math.floor(Number(g.useIncrement) || 1));
          if (Number(g.costSnapshotUseCount) !== inc) errors.push('快照计次不一致：' + g.id);
        }
      });
      if (errors.length) {
        return {
          ok: false, error: new Error(errors[0]), errors: errors,
          trip: input.trip, gears: input.gears, usage: input.usage
        };
      }
      trip.status = '已完成';
      trip.updatedAt = now;
      trip.companions = ids.length;
      return { ok: true, trip: trip, gears: gears, usage: usage, missingGearIds: missingGearIds, warnings: warnings };
    } catch (e) {
      return { ok: false, error: e, trip: input.trip, gears: input.gears, usage: input.usage };
    }
  }

  /* 单 key 原子提交的内存层：副本 → 修改 → 保存；失败返回原状态，不产生半更新 */
  function glV2ApplyAtomic(state, mutate, save) {
    var backup = glV2Clone(state);
    var next;
    try {
      next = glV2Clone(state);
      if (typeof mutate === 'function') mutate(next);
    } catch (e) {
      return { ok: false, error: e, state: backup };
    }
    var saved;
    try {
      saved = typeof save === 'function' ? save(next) : true;
    } catch (e) {
      saved = false;
    }
    if (!saved) return { ok: false, error: 'save_failed', state: backup };
    return { ok: true, state: next };
  }

  /* 成员引用检查：任一命中即禁止删除该成员；不修改任何引用 */
  function glV2MemberRefs(trips, tripGearList, memberId) {
    var id = memberId == null ? '' : String(memberId);
    var refs = [];
    if (!id) return refs;
    var v2ById = {};
    (trips || []).forEach(function (t) {
      if (!t || t.deleted || t.costModel !== 2) return;
      v2ById[t.id] = t;
      (t.expenses || []).forEach(function (ex) {
        if (!ex || ex.deleted) return;
        var hit = ex.ownerId === id || ex.payerId === id ||
          (Array.isArray(ex.participantIds) && ex.participantIds.indexOf(id) >= 0);
        if (!hit && ex.actualCents && Object.prototype.hasOwnProperty.call(ex.actualCents, id)) hit = true;
        if (!hit && ex.customCents && Object.prototype.hasOwnProperty.call(ex.customCents, id)) hit = true;
        if (!hit && ex.customRatiosBp && Object.prototype.hasOwnProperty.call(ex.customRatiosBp, id)) hit = true;
        if (hit) {
          refs.push({
            type: 'expense', tripId: t.id, tripName: t.name || '',
            id: ex.id || '', name: ex.title || '费用'
          });
        }
      });
    });
    (tripGearList || []).forEach(function (g) {
      if (!g || g.deleted) return;
      var t = v2ById[g.tripId];
      if (!t) return;
      var hit = g.ownerId === id ||
        (Array.isArray(g.shareIds) && g.shareIds.indexOf(id) >= 0);
      if (hit) {
        refs.push({
          type: 'gear', tripId: t.id, tripName: t.name || '',
          id: g.id || '', name: g.assetName || '装备'
        });
      }
    });
    return refs;
  }

  function glV2BackupMeta() {
    return { version: 4, dataModel: 2 };
  }

  var GL_TRIP_V2 = {
    DATA_MODEL: GL_V2_DATA_MODEL,
    clone: glV2Clone,
    isTrip: glV2IsTrip,
    hasAny: glV2HasAny,
    memberIds: glV2MemberIds,
    selfId: glV2SelfId,
    normalizeMembers: glV2NormalizeMembers,
    normalizeExpenses: glV2NormalizeExpenses,
    normalizeTrip: glV2NormalizeTrip,
    normalizeGear: glV2NormalizeGear,
    snapshotDecision: glV2SnapshotDecision,
    snapshotFromUnit: glV2SnapshotFromUnit,
    catKey: glV2CatKey,
    compute: glV2Compute,
    planCompletion: glV2PlanCompletion,
    applyAtomic: glV2ApplyAtomic,
    memberRefs: glV2MemberRefs,
    backupMeta: glV2BackupMeta
  };
  if (typeof module === 'object' && module && module.exports) {
    module.exports.GL_TRIP_V2 = GL_TRIP_V2;
    if (typeof GL_COST_CORE !== 'undefined') module.exports.GL_COST_CORE = GL_COST_CORE;
  }
  /* GL_TRIP_V2_END */

  /* =========================================================
     GL_STAGE3_CORE —— 阶段3 B1 门禁/模型路由/新建v2 纯辅助
     不读 DB / DOM；只做严格布尔判断、模型分类和初始对象构建。
     ========================================================= */
  /* GL_STAGE3_CORE_BEGIN */
  function glStage3CanCreateV2(flag) {
    return flag === true;
  }

  function glStage3TripModel(costModel) {
    if (costModel === 2) return 2;
    if (costModel == null || costModel === 1) return 1;
    return 99;
  }

  function glStage3MemberName(name) {
    return String(name == null ? '' : name).trim();
  }

  function glStage3MemberIdExists(members, id) {
    var sid = id == null ? '' : String(id);
    var list = Array.isArray(members) ? members : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && String(list[i].id) === sid) return true;
    }
    return false;
  }

  function glStage3HasV2(trips) {
    var list = Array.isArray(trips) ? trips : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].costModel === 2) return true;
    }
    return false;
  }

  /* 备份中任何 v2 痕迹都算 v2；dataModel=2 本身不算（当前 v1-only 导出也带 dataModel:2） */
  function glStage3BackupHasV2(data) {
    if (!data || typeof data !== 'object') return false;
    if (glStage3HasV2(data.trips)) return true;
    var trips = Array.isArray(data.trips) ? data.trips : [];
    for (var i = 0; i < trips.length; i++) {
      var t = trips[i];
      if (!t) continue;
      if (Array.isArray(t.members) || Array.isArray(t.expenses)) return true;
    }
    var gears = Array.isArray(data.tripGear) ? data.tripGear : [];
    for (var j = 0; j < gears.length; j++) {
      var g = gears[j];
      if (!g) continue;
      if (g.costSnapshotCents != null || g.costSnapshotUnitCents != null ||
          g.costSnapshotUseCount != null || g.costSnapshotSource != null) return true;
      if (g.costMode != null || g.ownerId != null || Array.isArray(g.shareIds)) return true;
    }
    return false;
  }

  function glStage3NewTrip(o) {
    o = o || {};
    var now = Number(o.now) || 0;
    var uid = typeof o.uid === 'function'
      ? o.uid
      : function () { return 's' + Math.random().toString(36).slice(2, 8); };
    return {
      id: uid(),
      name: String(o.name || ''),
      type: o.type || '轻装一日',
      status: o.status || '计划中',
      startDate: o.startDate || '',
      endDate: o.endDate || '',
      location: o.location || '',
      route: o.route || '',
      weather: o.weather || '',
      transport: '',
      transportCost: 0,
      lodging: '',
      lodgingCost: 0,
      otherCost: 0,
      companions: 1,
      costModel: 2,
      members: [{ id: uid(), name: '我', self: true }],
      expenses: [],
      notes: o.notes || '',
      createdAt: now,
      updatedAt: now,
      deleted: false
    };
  }

  var GL_STAGE3_CORE = {
    canCreateV2: glStage3CanCreateV2,
    tripModel: glStage3TripModel,
    memberName: glStage3MemberName,
    memberIdExists: glStage3MemberIdExists,
    hasV2: glStage3HasV2,
    backupHasV2: glStage3BackupHasV2,
    newTrip: glStage3NewTrip
  };
  if (typeof module === 'object' && module && module.exports) {
    module.exports.GL_STAGE3_CORE = GL_STAGE3_CORE;
  }
  /* GL_STAGE3_CORE_END */

  /* =========================================================
     M2：V1→V2 迁移（只在本机迁移会话内写；不进入云同步）
     ========================================================= */
  function v2MigrationReadJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }

  function v2MigrationWriteJson(key, obj) {
    try {
      localStorage.setItem(key, JSON.stringify(obj));
      return true;
    } catch (e) { return false; }
  }

  function v2MigrationSha256(text) {
    return new Promise(function (resolve) {
      try {
        if (!window.crypto || !window.crypto.subtle || typeof window.TextEncoder !== 'function') {
          resolve(null);
          return;
        }
        window.crypto.subtle.digest('SHA-256', new window.TextEncoder().encode(String(text))).then(function (buf) {
          var bytes = new Uint8Array(buf);
          var out = '';
          for (var i = 0; i < bytes.length; i++) out += ('0' + bytes[i].toString(16)).slice(-2);
          resolve(out);
        }).catch(function () { resolve(null); });
      } catch (e) { resolve(null); }
    });
  }

  function v2MigrationBackupConfirmed() {
    var b = v2MigrationBackupInfo();
    if (!b || !b.sha256) return false;
    try { return localStorage.getItem(LS_V2_MIGRATION_ACK) === b.sha256; } catch (e) { return false; }
  }

  function v2MigrationSetBackupAck(on) {
    var b = v2MigrationBackupInfo();
    if (!b || !b.sha256) return false;
    try {
      if (on) {
        localStorage.setItem(LS_V2_MIGRATION_ACK, b.sha256);
        return localStorage.getItem(LS_V2_MIGRATION_ACK) === b.sha256;
      }
      localStorage.removeItem(LS_V2_MIGRATION_ACK);
      return true;
    } catch (e) { return false; }
  }

  function v2MigrationClearBackupAck() {
    try { localStorage.removeItem(LS_V2_MIGRATION_ACK); } catch (e) {}
  }

  function v2MigrationLedger() {
    var o = v2MigrationReadJson(LS_V2_MIGRATION_LEDGER, null);
    if (!o || typeof o !== 'object' || o.v !== 1 || !o.entries || typeof o.entries !== 'object') {
      return { v: 1, entries: {} };
    }
    return o;
  }

  function v2MigrationRecord(tripId, entry) {
    var l = v2MigrationLedger();
    l.entries[String(tripId)] = entry;
    v2MigrationWriteJson(LS_V2_MIGRATION_LEDGER, l);
  }

  function v2MigrationBackupInfo() {
    var o = v2MigrationReadJson(LS_V2_MIGRATION_BACKUP, null);
    if (!o || (o.v !== 1 && o.v !== 2) || !Array.isArray(o.trips) || !Array.isArray(o.tripGear) ||
        !Array.isArray(o.usage)) return null;
    return o;
  }

  function v2MigrationHasProgress() {
    var l = v2MigrationLedger();
    return Object.keys(l.entries).length > 0 || V2_MIGRATION_DONE;
  }

  function setV2MigrationActive(on) {
    V2_MIGRATION_ACTIVE = !!on;
    try {
      if (on) localStorage.setItem(LS_V2_MIGRATION_ACTIVE, '1');
      else localStorage.removeItem(LS_V2_MIGRATION_ACTIVE);
    } catch (e) {}
  }

  function v2MigrationSaveBackup(done) {
    done = typeof done === 'function' ? done : function () {};
    if (v2MigrationHasProgress()) {
      toast('已开始迁移，不能覆盖初始备份');
      done(false);
      return false;
    }
    var text;
    try {
      text = exportBackup();
    } catch (e) {
      toast('备份导出失败，未开始迁移');
      done(false);
      return false;
    }
    var snap = {
      v: 2,
      at: Date.now(),
      sha256: '',
      bytes: String(text || '').length,
      trips: glV2Clone(DB.trips || []),
      tripGear: glV2Clone(DB.tripGear || []),
      usage: glV2Clone(DB.usage || []),
      dataModelVersion: (function () {
        try { return localStorage.getItem(LS_DATA_MODEL); } catch (e) { return null; }
      })()
    };
    v2MigrationSha256(text).then(function (hash) {
      if (!hash) {
        toast('备份 SHA-256 计算失败，未开始迁移');
        done(false);
        return;
      }
      snap.sha256 = hash;
      var raw = JSON.stringify(snap);
      try {
        localStorage.setItem(LS_V2_MIGRATION_BACKUP, raw);
        if (localStorage.getItem(LS_V2_MIGRATION_BACKUP) !== raw) throw new Error('readback');
      } catch (e) {
        toast('迁移前备份写入失败，未开始迁移');
        done(false);
        return;
      }
      v2MigrationClearBackupAck();
      toast('已导出备份，SHA-256：' + hash.slice(0, 12) + '…；请确认已保存');
      done(true);
    });
    return true;
  }

  function v2MigrationRestoreBackup() {
    var b = v2MigrationBackupInfo();
    if (!b) { toast('没有可恢复的迁移前备份'); return false; }
    if (!window.confirm('恢复迁移前备份会撤销本机全部迁移结果，确认继续？')) return false;
    var oldDB = DB;
    var oldGate = STAGE3_V2_CREATE;
    var oldDone = V2_MIGRATION_DONE;
    var oldMarker = (function () {
      try { return localStorage.getItem(LS_V2_MIGRATION_DONE); } catch (e) { return null; }
    })();
    DB.trips = glV2Clone(b.trips);
    DB.tripGear = glV2Clone(b.tripGear);
    DB.usage = glV2Clone(b.usage);
    V2_MIGRATION_DONE = false;
    STAGE3_V2_CREATE = STAGE3_V2_CREATE_BASE || glStage3HasV2(DB.trips);
    try {
      if (b.dataModelVersion == null) localStorage.removeItem(LS_DATA_MODEL);
      else localStorage.setItem(LS_DATA_MODEL, String(b.dataModelVersion));
      localStorage.removeItem(LS_V2_MIGRATION_DONE);
    } catch (e) {}
    var ok = false;
    v2MigrationWriteActive = true;
    try { ok = saveAll(); }
    finally { v2MigrationWriteActive = false; }
    if (!ok) {
      DB = oldDB;
      STAGE3_V2_CREATE = oldGate;
      V2_MIGRATION_DONE = oldDone;
      try {
        if (oldMarker == null) localStorage.removeItem(LS_V2_MIGRATION_DONE);
        else localStorage.setItem(LS_V2_MIGRATION_DONE, oldMarker);
      } catch (e) {}
      toast('恢复失败，已保持当前数据');
      return false;
    }
    try { localStorage.removeItem(LS_V2_MIGRATION_LEDGER); } catch (e) {}
    v2MigrationClearBackupAck();
    var restoreInv = invalidateSyncBaseline('migration');
    if (restoreInv === 'failed') {
      toast('已恢复数据，但同步基线失效失败；同步保持暂停');
    } else {
      setV2MigrationActive(false);
    }
    state.v2MigrationPreview = null;
    state.v2MigrationBasis = {};
    state.v2MigrationBatchRunning = false;
    state.v2MigrationBatchDone = 0;
    state.v2MigrationBatchTotal = 0;
    renderTrips();
    renderStats();
    renderMine();
    if ($('#trip-sheet') && $('#trip-sheet').classList.contains('open')) renderTripDetail();
    renderV2MigrationSheet();
    v2MigrationUpdateFreezeBanner();
    toast('已恢复迁移前备份');
    return true;
  }

  function v2MigrationMembers(trip, basis) {
    var comp = Math.max(0, Math.floor(Number(trip.companions) || 0));
    var total = basis === 'excludingSelf' ? Math.max(1, comp + 1) : Math.max(1, comp);
    var out = [{ id: 'm_' + trip.id + '_self', name: '我', self: true }];
    for (var i = 1; i < total; i++) {
      out.push({ id: 'm_' + trip.id + '_' + i, name: '同行者' + i });
    }
    return out;
  }

  function v2MigrationLegacyExpenses(trip, members, now, addIssue) {
    var out = [];
    var ids = members.map(function (m) { return m.id; });
    function add(field, title, cat) {
      var raw = trip[field];
      if (raw == null || raw === '' || Number(raw) === 0) return;
      var cents = glYuanToCents(raw);
      if (cents == null) {
        addIssue('block', title + '金额无法转换为有效金额');
        return;
      }
      out.push({
        id: 'e_legacy_' + trip.id + '_' + field,
        title: title,
        cat: cat,
        sub: '',
        amountCents: cents,
        payerId: '',
        mode: 'sharedMembers',
        participantIds: ids.slice(),
        source: 'legacy',
        estimated: true,
        estimateNote: '由旧版汇总按人数估算',
        notes: '由旧版汇总转换，非历史实际付款记录',
        createdAt: now,
        updatedAt: now,
        deleted: false
      });
    }
    add('transportCost', '交通（旧数据估算）', '交通');
    add('lodgingCost', '住宿（旧数据估算）', '住宿');
    add('otherCost', '其他（旧数据估算）', '其他');
    return out;
  }

  function v2MigrationBuildPlan(trip, basis, now) {
    now = now || Date.now();
    var issues = [];
    function addIssue(level, text) { issues.push({ level: level, text: text }); }
    if (!trip || !v2MigrationIsEligible(trip)) {
      return { ok: false, tripId: trip && trip.id, issues: [{ level: 'block', text: '不是可迁移的真实 V1 行程' }] };
    }
    if (basis !== 'includingSelf' && basis !== 'excludingSelf') {
      addIssue('block', '请先选择同行人数是否包含自己');
    }
    if (Array.isArray(trip.members) && trip.members.length) addIssue('block', 'V1 记录已含成员字段，结构不明确');
    if (Array.isArray(trip.expenses) && trip.expenses.length) addIssue('block', 'V1 记录已含费用数组，结构不明确');
    var members = v2MigrationMembers(trip, basis === 'excludingSelf' ? 'excludingSelf' : 'includingSelf');
    var expenses = v2MigrationLegacyExpenses(trip, members, now, addIssue);
    var gearList = tripGearOf(trip.id);
    var seenAssets = Object.create(null);
    gearList.forEach(function (g) {
      if (g.deleted) return;
      if (seenAssets[g.assetId]) addIssue('block', '同一资产有多条行程装备：' + (g.assetName || g.assetId));
      seenAssets[g.assetId] = true;
      if (!assetById(g.assetId)) addIssue('warn', '装备资产不存在：' + (g.assetName || g.assetId));
    });
    var activeUsage = usageForTrip(trip.id);
    var usagePairs = Object.create(null);
    var usageAssetIds = Object.create(null);
    activeUsage.forEach(function (u) {
      var k = String(u.assetId || '');
      if (usagePairs[k]) addIssue('block', '同一资产有多条有效使用记录：' + k);
      usagePairs[k] = true;
      usageAssetIds[k] = true;
    });
    var selfId = members[0].id;
    var gears = gearList.map(function (g) {
      var out = glV2Clone(g);
      out.costMode = 'personal';
      out.ownerId = selfId;
      out.shareIds = [];
      var inc = Math.max(1, Math.floor(Number(g.useIncrement) || 1));
      if (trip.status === '已完成' && g.actualUse === true) {
        var hasUsage = !!usageAssetIds[String(g.assetId || '')];
        if (!hasUsage) addIssue('warn', '装备缺少使用记录（usage）：' + (g.assetName || g.assetId));
        var unit = v2ResolveUnitCents(g.assetId, DB.usage);
        out.costSnapshotUseCount = inc;
        out.costSnapshotAt = now;
        out.costSnapshotSource = 'upgrade';
        out.costSnapshotEstimated = true;
        if (unit == null) {
          out.costSnapshotCents = null;
          out.costSnapshotUnitCents = null;
          if (hasUsage) addIssue('warn', '装备缺少可用单次成本：' + (g.assetName || g.assetId));
        } else {
          var snap = glV2SnapshotFromUnit(unit, inc);
          if (snap == null) {
            addIssue('block', '装备快照金额超出可记录范围：' + (g.assetName || g.assetId));
          } else {
            out.costSnapshotCents = snap;
            out.costSnapshotUnitCents = unit;
          }
        }
      } else {
        out.costSnapshotCents = null;
        out.costSnapshotUnitCents = null;
        out.costSnapshotUseCount = null;
        out.costSnapshotAt = null;
        out.costSnapshotSource = null;
        out.costSnapshotEstimated = false;
      }
      return out;
    });
    var nextTrip = glV2Clone(trip);
    nextTrip.costModel = 2;
    nextTrip.members = members;
    nextTrip.expenses = expenses;
    nextTrip.memberBasis = basis;
    nextTrip.companions = members.length;
    nextTrip.updatedAt = now;
    var oldCost = tripCost(trip);
    var newCost = glV2Compute(nextTrip, gears, {});
    return {
      ok: issues.filter(function (x) { return x.level === 'block'; }).length === 0,
      tripId: trip.id,
      basis: basis,
      issues: issues,
      trip: nextTrip,
      gears: gears,
      members: members,
      expenses: expenses,
      oldTotal: oldCost && oldCost.total != null ? oldCost.total : null,
      newTotal: newCost && newCost.total != null ? newCost.total : null
    };
  }

  function v2MigrationIsEligible(t) {
    return !!(t && !t.deleted && !t.demo && glStage3TripModel(t.costModel) === 1);
  }

  function v2MigrationCandidates() {
    return (DB.trips || []).filter(v2MigrationIsEligible);
  }

  function v2MigrationLegacyLocked(t) {
    return !!(V2_MIGRATION_DONE && t && glStage3TripModel(t.costModel) === 1);
  }

  function v2MigrationBlockLegacy(t) {
    if (!v2MigrationLegacyLocked(t)) return false;
    toast('历史 V1 行程已只读；请先迁移后再编辑');
    return true;
  }

  function v2MigrationApply(tripId, basis, opts) {
    opts = opts || {};
    var t = (DB.trips || []).filter(function (x) { return x && x.id === tripId && !x.deleted; })[0];
    if (!t) { toast('行程不存在'); return false; }
    if (glStage3TripModel(t.costModel) === 2) { toast('这条行程已经是 V2'); return false; }
    if (!v2MigrationBackupInfo()) { toast('请先导出迁移前备份'); return false; }
    if (!v2MigrationBackupConfirmed()) { toast('请先确认已保存备份文件'); return false; }
    var plan = v2MigrationBuildPlan(t, basis, Date.now());
    if (!plan.ok) {
      var block = plan.issues.filter(function (x) { return x.level === 'block'; })[0];
      toast(block ? block.text : '迁移计划存在阻塞');
      return false;
    }
    if (!opts.batch && !window.confirm('确认把「' + t.name + '」升级为 V2？\n旧汇总会转为带“旧数据估算”标记的费用；历史原始字段会保留。')) return false;
    var ok = false;
    v2MigrationWriteActive = true;
    try {
      ok = v2CommitChange(function (next) {
        var idx = -1;
        for (var i = 0; i < (next.trips || []).length; i++) {
          if (next.trips[i] && next.trips[i].id === tripId) { idx = i; break; }
        }
        if (idx < 0) throw new Error('行程不存在');
        next.trips[idx] = glV2Clone(plan.trip);
        var byId = Object.create(null);
        plan.gears.forEach(function (g) { byId[g.id] = glV2Clone(g); });
        (next.tripGear || []).forEach(function (g) {
          if (g && byId[g.id]) {
            var copy = byId[g.id];
            Object.keys(copy).forEach(function (k) { g[k] = copy[k]; });
            delete byId[g.id];
          }
        });
        Object.keys(byId).forEach(function (id) { next.tripGear.push(byId[id]); });
      });
    } finally {
      v2MigrationWriteActive = false;
    }
    if (!ok) {
      v2MigrationRecord(tripId, { at: Date.now(), basis: basis, status: 'failed', message: '原子提交失败' });
      if (!opts.noRender) renderV2MigrationSheet();
      return false;
    }
    setV2MigrationActive(true);
    v2MigrationRecord(tripId, {
      at: Date.now(), basis: basis, status: 'done',
      oldTotal: plan.oldTotal, newTotal: plan.newTotal
    });
    state.v2MigrationPreview = null;
    if (!opts.noRender) {
      renderTrips();
      renderStats();
      renderMine();
      if ($('#trip-sheet') && $('#trip-sheet').classList.contains('open')) renderTripDetail();
      renderV2MigrationSheet();
      toast('已迁移：' + t.name);
    }
    v2MigrationUpdateFreezeBanner();
    return true;
  }

  function v2MigrationAudit() {
    var all = DB.trips || [];
    var candidates = v2MigrationCandidates();
    var audit = {
      candidates: candidates.length,
      selected: 0,
      missingBasis: 0,
      v2: 0,
      demo: 0,
      deleted: 0,
      unknown: [],
      blocked: [],
      warnings: [],
      failed: [],
      done: 0
    };
    all.forEach(function (t) {
      if (!t) return;
      if (t.deleted) { audit.deleted++; return; }
      if (t.demo) { audit.demo++; return; }
      var m = glStage3TripModel(t.costModel);
      if (m === 2) audit.v2++;
      if (m === 99) audit.unknown.push({ id: t.id, name: t.name || '未命名行程' });
    });
    candidates.forEach(function (t) {
      var basis = state.v2MigrationBasis[t.id] || '';
      if (!basis) { audit.missingBasis++; return; }
      audit.selected++;
      var plan = v2MigrationBuildPlan(t, basis, Date.now());
      (plan.issues || []).forEach(function (x) {
        var item = { id: t.id, name: t.name || '未命名行程', text: x.text };
        if (x.level === 'block') audit.blocked.push(item);
        else audit.warnings.push(item);
      });
    });
    var l = v2MigrationLedger();
    Object.keys(l.entries).forEach(function (id) {
      var e = l.entries[id];
      if (e && e.status === 'failed') audit.failed.push({ id: id, message: e.message || '迁移失败' });
      if (e && e.status === 'done') audit.done++;
    });
    return audit;
  }

  function v2MigrationAuditHtml(a) {
    function stat(label, value, cls) {
      return '<div class="migration-audit-stat' + (cls ? ' ' + cls : '') + '"><b>' + value + '</b><span>' + esc(label) + '</span></div>';
    }
    function issueList(title, items, cls) {
      if (!items.length) return '';
      var out = items.slice(0, 8).map(function (x) {
        return '<div class="migration-audit-item' + (cls ? ' ' + cls : '') + '">' +
          esc(x.name || x.id) + '：' + esc(x.text || x.message || '') + '</div>';
      }).join('');
      if (items.length > 8) out += '<div class="migration-audit-more">还有 ' + (items.length - 8) + ' 项</div>';
      return '<div class="migration-audit-list"><b>' + esc(title) + '</b>' + out + '</div>';
    }
    var unknownNames = a.unknown.slice(0, 8).map(function (x) { return esc(x.name); }).join('、');
    if (a.unknown.length > 8) unknownNames += ' 等 ' + a.unknown.length + ' 条';
    return '<div class="form-card">' +
      '<div class="migration-audit-grid">' +
        stat('待迁移', a.candidates) +
        stat('已选口径', a.selected) +
        stat('未选口径', a.missingBasis, a.missingBasis ? 'danger' : '') +
        stat('已迁移', a.done) +
        stat('失败台账', a.failed.length, a.failed.length ? 'danger' : '') +
        stat('未知模型', a.unknown.length, a.unknown.length ? 'warn' : '') +
      '</div>' +
      (a.missingBasis ? '<p class="form-tip migration-danger">还有 ' + a.missingBasis + ' 条未选人数口径；未选不能批量或启用。</p>' : '') +
      issueList('阻塞项', a.blocked, 'block') +
      issueList('警告项', a.warnings, 'warn') +
      issueList('失败台账', a.failed, 'block') +
      (unknownNames ? '<p class="form-tip">未知模型（只读，不迁移）：' + unknownNames + '</p>' : '') +
      (a.candidates === 0 && !a.failed.length && !a.missingBasis ? '<p class="form-tip">没有待迁移的真实 V1；确认备份后可启用。</p>' : '') +
      '</div>';
  }

  function v2MigrationFreezeNeeded() {
    if (V2_MIGRATION_DONE && STAGE3_V2_CREATE) return false;
    return !!(V2_MIGRATION_ACTIVE || (!STAGE3_V2_CREATE && glStage3HasV2(DB.trips)));
  }

  function v2MigrationBusinessFrozen() {
    if (v2MigrationWriteActive) return false;
    return v2MigrationFreezeNeeded();
  }

  function v2MigrationBlockBusinessWrite() {
    if (!v2MigrationBusinessFrozen()) return false;
    toast('迁移进行中，保存已暂停；请先继续迁移或恢复备份');
    return true;
  }

  function v2MigrationUpdateFreezeBanner() {
    var el = $('#v2-migration-freeze');
    if (!v2MigrationFreezeNeeded()) {
      if (el && el.parentNode) el.parentNode.removeChild(el);
      document.body.classList.remove('migration-frozen');
      migrationFrozenWarned = false;
      return;
    }
    document.body.classList.add('migration-frozen');
    if (!el) {
      el = document.createElement('div');
      el.id = 'v2-migration-freeze';
      el.className = 'migration-freeze';
      el.setAttribute('role', 'alert');
      document.body.appendChild(el);
    }
    var active = V2_MIGRATION_ACTIVE;
    el.innerHTML = '<div class="migration-freeze-main"><b>' +
      (active ? '迁移进行中 · 保存和同步已暂停' : '存在未启用的 V2 数据 · 保存和同步已暂停') +
      '</b><small>为保护数据，迁移完成前不能新增或编辑；可继续迁移或恢复备份。</small></div>' +
      '<div class="migration-freeze-actions">' +
        '<button type="button" data-migration-freeze="continue">继续迁移</button>' +
        '<button type="button" data-migration-freeze="restore">恢复备份</button>' +
      '</div>';
  }

  function v2MigrationBatchRun() {
    if (state.v2MigrationBatchRunning) return false;
    var candidates = v2MigrationCandidates();
    if (!candidates.length) { toast('没有待迁移行程'); return false; }
    if (!v2MigrationBackupConfirmed()) { toast('请先导出并确认已保存备份'); return false; }
    var audit = v2MigrationAudit();
    if (audit.missingBasis) {
      toast('还有 ' + audit.missingBasis + ' 条未选人数口径');
      return false;
    }
    if (audit.blocked.length) {
      toast('有 ' + audit.blocked.length + ' 个阻塞项，先处理后再批量');
      return false;
    }
    var jobs = [];
    for (var i = 0; i < candidates.length; i++) {
      var t = candidates[i];
      var basis = state.v2MigrationBasis[t.id];
      var plan = v2MigrationBuildPlan(t, basis, Date.now());
      if (!plan.ok) {
        var block = plan.issues.filter(function (x) { return x.level === 'block'; })[0];
        toast('「' + t.name + '」' + (block ? block.text : '存在阻塞'));
        return false;
      }
      jobs.push({ id: t.id, basis: basis });
    }
    if (!window.confirm('将按已选口径依次迁移 ' + jobs.length + ' 条行程。\n每条仍单独原子提交；遇到失败会停止。继续？')) return false;
    state.v2MigrationBatchRunning = true;
    state.v2MigrationBatchDone = 0;
    state.v2MigrationBatchTotal = jobs.length;
    renderV2MigrationSheet();
    var idx = 0;
    var okCount = 0;
    function finish(msg) {
      state.v2MigrationBatchRunning = false;
      state.v2MigrationBatchDone = okCount;
      renderTrips();
      renderStats();
      renderMine();
      if ($('#trip-sheet') && $('#trip-sheet').classList.contains('open')) renderTripDetail();
      renderV2MigrationSheet();
      v2MigrationUpdateFreezeBanner();
      toast(msg);
    }
    function step() {
      if (idx >= jobs.length) {
        finish('批量迁移完成：成功 ' + okCount + ' 条');
        return;
      }
      var job = jobs[idx++];
      var ok = v2MigrationApply(job.id, job.basis, { batch: true, noRender: true });
      if (!ok) {
        finish('批量迁移停止：成功 ' + okCount + ' 条，当前条失败/阻塞');
        return;
      }
      okCount++;
      state.v2MigrationBatchDone = okCount;
      renderV2MigrationSheet();
      setTimeout(step, 0);
    }
    setTimeout(step, 0);
    return true;
  }

  function v2MigrationCanEnable() {
    var audit = v2MigrationAudit();
    var b = v2MigrationBackupInfo();
    return audit.candidates === 0 &&
      audit.missingBasis === 0 &&
      audit.blocked.length === 0 &&
      audit.failed.length === 0 &&
      !!b && !!b.sha256 && v2MigrationBackupConfirmed();
  }

  function v2MigrationEnable() {
    var audit = v2MigrationAudit();
    if (!v2MigrationBackupInfo() || !v2MigrationBackupConfirmed()) {
      toast('请先导出并确认已保存备份');
      return false;
    }
    if (!v2MigrationCanEnable()) {
      if (audit.candidates) toast('还有 ' + audit.candidates + ' 条 V1 未迁移');
      else if (audit.failed.length) toast('还有 ' + audit.failed.length + ' 条失败台账未处理');
      else if (audit.blocked.length) toast('还有 ' + audit.blocked.length + ' 个阻塞项未处理');
      else toast('迁移前审计未通过');
      return false;
    }
    var msg = '确认所有合法 V1 已迁移并核对完成？\n' +
      '待迁移：' + audit.candidates + ' 条；失败台账：' + audit.failed.length + ' 条；未知模型：' + audit.unknown.length + ' 条（保留只读）。\n' +
      '启用后新行程默认 V2，V1 只读。';
    if (!window.confirm(msg)) return false;
    if (invalidateSyncBaseline('migration') === 'failed') {
      toast('同步基线失效失败，未启用 V2');
      return false;
    }
    var oldGate = STAGE3_V2_CREATE;
    var oldDone = V2_MIGRATION_DONE;
    try {
      localStorage.setItem(LS_V2_MIGRATION_DONE, '1');
      localStorage.setItem(LS_DATA_MODEL, '2');
    } catch (e) {
      toast('启用标记写入失败');
      return false;
    }
    V2_MIGRATION_DONE = true;
    setV2MigrationActive(false);
    STAGE3_V2_CREATE = true;
    if (!saveAll()) {
      V2_MIGRATION_DONE = oldDone;
      STAGE3_V2_CREATE = oldGate;
      try { localStorage.removeItem(LS_V2_MIGRATION_DONE); } catch (e) {}
      toast('启用保存失败，已保持原状态');
      return false;
    }
    state.v2MigrationBatchRunning = false;
    state.v2MigrationBatchDone = 0;
    state.v2MigrationBatchTotal = 0;
    closeSheet('#v2-migration-sheet');
    renderTrips();
    renderStats();
    renderMine();
    v2MigrationUpdateFreezeBanner();
    toast('V2 已启用；新行程默认使用 V2');
    return true;
  }

  function v2MigrationMoney(v) {
    return v == null ? '数据不足' : cash(v);
  }

  function v2MigrationPreviewHtml(plan) {
    if (!plan) return '<div class="form-tip">选择人数口径后点“预览”，查看迁移差异。</div>';
    var issues = (plan.issues || []).map(function (x) {
      return '<div class="trip-expense-reason' + (x.level === 'warn' ? ' warn' : '') + '">' +
        esc(x.text) + '</div>';
    }).join('');
    var exp = (plan.expenses || []).map(function (e) {
      return '<div class="trip-expense-row"><div class="trip-expense-main"><b>' + esc(e.title) +
        '</b><small class="trip-expense-meta">' + esc(e.mode) + ' · 旧数据估算</small></div>' +
        '<div class="trip-expense-amount">' + cash(e.amountCents / 100) + '</div></div>';
    }).join('') || '<div class="form-tip">没有非零旧汇总费用。</div>';
    var gs = (plan.gears || []).map(function (g) {
      return '<div class="trip-expense-row"><div class="trip-expense-main"><b>' + esc(g.assetName || g.assetId) +
        '</b><small class="trip-expense-meta">' + (g.costSnapshotCents == null ? '无估算快照' : '估算快照 ' + cash(g.costSnapshotCents / 100)) +
        '</small></div></div>';
    }).join('') || '<div class="form-tip">没有装备。</div>';
    var diff = (plan.oldTotal != null && plan.newTotal != null) ? Math.round((plan.newTotal - plan.oldTotal) * 100) / 100 : null;
    return '<div class="expense-preview-head"><span>' + esc(plan.trip.name) + '</span><b>' +
      (plan.ok ? '可迁移' : '有阻塞') + '</b></div>' +
      '<div class="expense-preview-list">旧总额：' + v2MigrationMoney(plan.oldTotal) +
        ' · 新总额：' + v2MigrationMoney(plan.newTotal) +
        ' · 差额：' + (diff == null ? '数据不足' : (diff > 0 ? '+' : '') + diff) + '</div>' +
      '<div class="form-tip">人数口径：' + (plan.basis === 'excludingSelf' ? '不含自己' : '含自己') +
        ' · 成员：' + plan.members.map(function (m) { return esc(m.name); }).join('、') + '</div>' +
      issues + '<div class="form-section">旧费用转估算</div>' + exp +
      '<div class="form-section">装备快照</div>' + gs;
  }

  function renderV2MigrationSheet() {
    var list = $('#v2-migration-list');
    if (!list) return;
    var candidates = v2MigrationCandidates();
    var backup = v2MigrationBackupInfo();
    var ledger = v2MigrationLedger();
    var audit = v2MigrationAudit();
    var ack = v2MigrationBackupConfirmed();
    var skipped = (DB.trips || []).filter(function (t) {
      return t && !t.deleted && (t.demo || glStage3TripModel(t.costModel) === 2 || glStage3TripModel(t.costModel) === 99);
    });
    var html = '';
    if (!candidates.length) {
      html = '<div class="form-card"><b>没有待迁移的真实 V1 行程。</b><p class="form-tip">demo、已删除、未知模型和已迁移 V2 不计入。</p></div>';
    } else {
      candidates.forEach(function (t) {
        var id = esc(t.id);
        var basis = state.v2MigrationBasis[t.id] || '';
        var le = ledger.entries[t.id];
        html += '<div class="form-card">' +
          '<div class="row"><span><b>' + esc(t.name) + '</b><small class="form-tip">' +
            esc(t.startDate || '') + ' → ' + esc(t.endDate || '') + ' · ' + esc(t.status || '') +
            ' · 同行 ' + Math.max(0, Math.floor(Number(t.companions) || 0)) + ' 人</small></span></div>' +
          '<label class="row"><span>人数口径</span><select data-v2-basis="' + id + '">' +
            '<option value=""' + (basis ? '' : ' selected') + '>请选择</option>' +
            '<option value="includingSelf"' + (basis === 'includingSelf' ? ' selected' : '') + '>包含我自己</option>' +
            '<option value="excludingSelf"' + (basis === 'excludingSelf' ? ' selected' : '') + '>不包含我自己</option>' +
          '</select></label>' +
          '<div class="expense-shared-tools">' +
            '<button type="button" class="text-btn" data-v2-preview="' + id + '">预览</button>' +
            '<button type="button" class="text-btn" data-v2-run="' + id + '">迁移这一条</button>' +
          '</div>' +
          (le ? '<p class="form-tip">台账：' + esc(le.status) + ' · ' + new Date(le.at).toLocaleString() + '</p>' : '') +
        '</div>';
      });
    }
    if (skipped.length) {
      html += '<p class="form-tip">跳过：' + skipped.length + ' 条（demo / 已迁移 V2 / 未知模型）。</p>';
    }
    list.innerHTML = html;
    var batchBox = $('#v2-migration-batch');
    if (batchBox) {
      var canBatch = candidates.length > 0 &&
        audit.missingBasis === 0 &&
        audit.blocked.length === 0 &&
        !!backup && !!backup.sha256 && ack &&
        !state.v2MigrationBatchRunning;
      var batchLabel = state.v2MigrationBatchRunning
        ? '批量迁移中… ' + state.v2MigrationBatchDone + '/' + state.v2MigrationBatchTotal
        : '批量迁移已选口径';
      batchBox.innerHTML = '<div class="form-card"><b>批量迁移</b>' +
        '<p class="form-tip">待迁移 ' + candidates.length + ' 条 · 已选口径 ' + audit.selected + ' 条' +
          (audit.missingBasis ? ' · 未选 ' + audit.missingBasis + ' 条' : '') + '</p>' +
        '<button type="button" class="btn-main ghost" id="v2-migration-batch-btn"' +
          (canBatch ? '' : ' disabled') + '>' + esc(batchLabel) + '</button>' +
        (audit.missingBasis ? '<p class="form-tip">每条行程必须先选人数口径；未选不能批量。</p>' : '') +
        (audit.blocked.length ? '<p class="form-tip migration-danger">有 ' + audit.blocked.length + ' 个阻塞项，先处理后再批量。</p>' : '') +
        (audit.failed.length ? '<p class="form-tip">有 ' + audit.failed.length + ' 条失败台账；批量会重试，成功后覆盖台账。</p>' : '') +
        '</div>';
    }
    var auditBox = $('#v2-migration-audit');
    if (auditBox) auditBox.innerHTML = v2MigrationAuditHtml(audit);
    var backupBox = $('#v2-migration-backup');
    if (backupBox) {
      if (!backup) {
        backupBox.innerHTML = '<div class="form-card"><b>尚未建立迁移前备份</b><p class="form-tip">必须先导出完整备份；未建立时不能迁移。</p></div>';
      } else {
        var backupCount = (backup.trips || []).length + ' 条行程 · ' +
          (backup.tripGear || []).length + ' 条装备 · ' + (backup.usage || []).length + ' 条 usage';
        backupBox.innerHTML = '<div class="form-card"><b>迁移前备份已建立</b>' +
          '<p class="form-tip">时间：' + esc(new Date(backup.at).toLocaleString()) + ' · ' + esc(backupCount) + '</p>' +
          (backup.sha256
            ? '<p class="form-tip migration-hash-line">SHA-256：<code class="migration-hash">' + esc(backup.sha256) + '</code></p>' +
              '<label class="migration-ack"><input type="checkbox" data-v2-backup-ack' + (ack ? ' checked' : '') + '> 我已保存备份文件</label>'
            : '<p class="form-tip migration-danger">这份备份没有 SHA-256，请重新导出备份。</p>') +
          '</div>';
      }
    }
    var restoreBtn = $('#v2-migration-restore-btn');
    if (restoreBtn) restoreBtn.classList.toggle('hidden', !backup);
    var enableBtn = $('#v2-migration-enable');
    if (enableBtn) {
      enableBtn.disabled = !v2MigrationCanEnable();
      if (candidates.length) enableBtn.textContent = '完成并启用 V2（还有 ' + candidates.length + ' 条）';
      else if (!backup) enableBtn.textContent = '请先导出备份';
      else if (!backup.sha256) enableBtn.textContent = '备份缺少 SHA-256';
      else if (!ack) enableBtn.textContent = '请先确认已保存备份';
      else if (audit.failed.length) enableBtn.textContent = '先处理失败台账';
      else enableBtn.textContent = '完成并启用 V2';
    }
    var tip = $('#v2-migration-tip');
    if (tip) {
      tip.textContent = V2_MIGRATION_ACTIVE
        ? '迁移进行中：保存和同步已暂停；完成或恢复备份前不能新增/编辑。每条仍需先选人数口径。'
        : 'D1=A：demo 保留 V1；迁移只处理真实 V1。每条先选人数口径并预览，再迁移；备份需 SHA-256 并确认已保存。';
    }
    $('#v2-migration-preview').innerHTML = v2MigrationPreviewHtml(state.v2MigrationPreview);
    v2MigrationUpdateFreezeBanner();
  }

  function openV2MigrationSheet() {
    state.v2MigrationPreview = null;
    renderV2MigrationSheet();
    openSheet('#v2-migration-sheet');
  }


  function statusOf(it, c) {
    if (it.status === '已退役') return '已退役';
    if (it.status === '预备役') return '预备役';
    return c.overdue ? '已超期' : '服役中';
  }

  function iconBg(cat) {
    var map = {
      '户外': 'linear-gradient(150deg,#eef4ff,#e0e9ff)',
      '数码': 'linear-gradient(150deg,#f3efff,#e9e2ff)',
      '家电': 'linear-gradient(150deg,#eefaf4,#ddf3e8)',
      '生活用品': 'linear-gradient(150deg,#fff6ec,#ffe9d6)',
      '家具': 'linear-gradient(150deg,#f7f2ea,#efe3d3)',
      '其他': 'linear-gradient(150deg,#f7f8fc,#eceef8)',
      /* 装备库 8 类 */
      '背负': 'linear-gradient(150deg,#eef4ff,#e0e9ff)',
      '穿着': 'linear-gradient(150deg,#fff1ee,#ffe0d8)',
      '鞋袜': 'linear-gradient(150deg,#eefaf4,#ddf3e8)',
      '睡眠': 'linear-gradient(150deg,#f3efff,#e9e2ff)',
      '饮食': 'linear-gradient(150deg,#fff6ec,#ffe9d6)',
      '行进': 'linear-gradient(150deg,#e8f6ff,#d8ecff)',
      '安全': 'linear-gradient(150deg,#fff0f3,#ffe0e6)'
    };
    return map[cat] || map['其他'];
  }

  function setAssetSort(v) {
    state.sort = v;
  }

  /* ---------- 手动排序 ----------
     每条记录用 order 记位置（数字越小越靠前），跟记录一起同步。
     老数据没有 order 时，按原来的默认顺序算一个「虚拟位」，
     第一次拖动后再统一写成 0、1、2… 的实数位。 */
  function sortOrderOf(rec) {
    return (rec && typeof rec.order === 'number' && isFinite(rec.order)) ? rec.order : null;
  }
  function orderOfAll(recs, baseCmp) {
    var base = recs.slice().sort(baseCmp);
    var rank = {};
    base.forEach(function (r, i) { rank[r.id] = i; });
    return recs.slice().sort(function (a, b) {
      var oa = sortOrderOf(a), ob = sortOrderOf(b);
      if (oa == null) oa = rank[a.id] + 0.5;
      if (ob == null) ob = rank[b.id] + 0.5;
      if (oa !== ob) return oa - ob;
      return rank[a.id] - rank[b.id];
    });
  }
  function assetBaseCmp(a, b) {
    var d = String(b.purchaseDate || '').localeCompare(String(a.purchaseDate || ''));
    if (d) return d;
    /* 同一天购买的按原有记录顺序（新加的在前），跟加入排序功能前的显示一致 */
    var ia = DB.items.indexOf(a), ib = DB.items.indexOf(b);
    if (ia !== ib) return ia - ib;
    return String(a.id) < String(b.id) ? -1 : (String(a.id) > String(b.id) ? 1 : 0);
  }
  function gearBaseCmp(a, b) {
    return DB.gear.indexOf(a) - DB.gear.indexOf(b);
  }
  /* 新条目排到最前：取现有最小 order 再减一 */
  function nextTopOrder(recs) {
    var min = null;
    (recs || []).forEach(function (r) {
      if (!r || r.deleted) return;
      var o = sortOrderOf(r);
      if (o != null && (min == null || o < min)) min = o;
    });
    return min == null ? 0 : min - 1;
  }
  /* 给没有 order 的记录补一个位置，保持当前看到的顺序 */
  function fillMissingOrder(kind) {
    var recs = kind === 'asset' ? DB.items : DB.gear;
    var baseCmp = kind === 'asset' ? assetBaseCmp : gearBaseCmp;
    var live = recs.filter(function (r) { return !r.deleted; });
    var hasMissing = false;
    live.forEach(function (r) { if (sortOrderOf(r) == null) hasMissing = true; });
    if (!hasMissing) return false;
    var ordered = orderOfAll(live, baseCmp);
    var changed = false, last = null;
    for (var i = 0; i < ordered.length; i++) {
      var cur = sortOrderOf(ordered[i]);
      if (cur != null) { last = cur; continue; }
      var next = null;
      for (var j = i + 1; j < ordered.length; j++) {
        var oj = sortOrderOf(ordered[j]);
        if (oj != null) { next = oj; break; }
      }
      var val;
      if (last == null && next == null) val = i;
      else if (last == null) val = next - 1;
      else if (next == null) val = last + 1;
      else val = (last + next) / 2;
      ordered[i].order = val;
      last = val;
      changed = true;
    }
    return changed;
  }

  function filteredItems() {
    var q = state.q.trim().toLowerCase();
    var list = DB.items.filter(function (it) {
      if (it.deleted) return false;
      var c = calc(it);
      if (state.status !== '全部' && statusOf(it, c) !== state.status) return false;
      if (state.cat === '未分类') {
        if (it.cat) return false;
      } else if (state.cat !== '全部分类' && it.cat !== state.cat) return false;
      if (q) {
        var hay = (it.name + ' ' + (it.notes || '') + ' ' + it.cat + ' ' + (it.gearCat || '')).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
    if (state.sort === 'manual') return orderOfAll(list, assetBaseCmp);
    return list.sort(function (a, b) {
      var ca = calc(a), cb = calc(b);
      if (state.sort === 'daily') return (cb.daily == null ? -1e15 : cb.daily) - (ca.daily == null ? -1e15 : ca.daily);
      if (state.sort === 'price') return cb.net - ca.net;
      if (state.sort === 'days') return cb.days - ca.days;
      return assetBaseCmp(a, b);
    });
  }

  /* =========================================================
     渲染：资产列表
     ========================================================= */
  /* ---------- 资产筛选 ---------- */
  function updateAssetFilterBtn() {
    var btn = $('#btn-afilter');
    if (!btn) return;
    var on = state.status !== '全部';
    btn.classList.toggle('on', on);
    var badge = $('#afilter-count');
    if (badge) badge.textContent = on ? '1' : '';
  }

  function renderAssetFilter() {
    var body = $('#afilter-body');
    if (!body) return;
    var statusHtml = STATES.map(function (s) {
      return '<button class="chip ' + (state.status === s ? 'on' : '') + '" data-afstatus="' + s + '">' + s + '</button>';
    }).join('');
    var allCatList = allCats();
    var catHtml = ['全部分类'].concat(allCatList).concat(
      (allCatList.indexOf('未分类') < 0 && DB.items.some(function (it) { return !it.deleted && !it.cat; })) ? ['未分类'] : []
    ).map(function (c) {
      var label = c === '全部分类' ? '全部' : c;
      return '<button class="chip ' + (state.cat === c ? 'on' : '') + '" data-afcat2="' + esc(c) + '">' + esc(label) + '</button>';
    }).join('');
    var sortHtml = [['date', '默认'], ['daily', '按日均'], ['price', '按价格'], ['days', '按天数'], ['manual', '自定义']].map(function (o) {
      return '<button class="chip ' + (state.sort === o[0] ? 'on' : '') + '" data-afsort="' + o[0] + '">' + o[1] + '</button>';
    }).join('');
    body.innerHTML =
      '<div class="fgroup"><h4>使用状态</h4><div class="fchips">' + statusHtml + '</div></div>' +
      '<div class="fgroup"><h4>分类</h4><div class="fchips">' + catHtml + '</div></div>' +
      '<div class="fgroup"><h4>排序</h4><div class="fchips">' + sortHtml + '</div></div>';
    var apply = $('#btn-afilter-apply');
    if (apply) apply.textContent = '查看 ' + filteredItems().length + ' 件';
    updateAssetFilterBtn();
  }

  function openAssetFilter() {
    renderAssetFilter();
    openSheet('#afilter-sheet');
  }

  /* ---------- 横滑筛选条：保持选中项可见 + 右缘提示 ---------- */
  function updateChipsEdge(box) {
    if (!box || !box.clientWidth) return;
    box.classList.toggle('at-end', box.scrollLeft + box.clientWidth >= box.scrollWidth - 2);
  }

  function syncChips(box) {
    if (!box || !box.clientWidth) return;
    var on = box.querySelector('.chip.on');
    if (on) {
      var b = box.getBoundingClientRect();
      var r = on.getBoundingClientRect();
      var padL = 2, padR = 10; /* 右侧留出渐隐宽度，避免选中项糊在边上 */
      if (r.left < b.left + padL) {
        box.scrollLeft = Math.max(0, box.scrollLeft - (b.left + padL - r.left));
      } else if (r.right > b.right - padR) {
        box.scrollLeft = box.scrollLeft + (r.right - b.right + padR);
      }
    }
    updateChipsEdge(box);
  }

  function renderChips(box, html) {
    if (!box) return;
    var keep = box.scrollLeft;   /* 重绘后回到原位置，不要跳回开头 */
    box.innerHTML = html;
    box.scrollLeft = keep;
    syncChips(box);
  }

  /* 桌面端：鼠标按住拖动也能横滑（触屏继续走系统原生滑动） */
  function bindChipsDrag(box) {
    if (!box) return;
    var down = false, moved = false, startX = 0, startLeft = 0;

    box.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      down = true; moved = false;
      startX = e.clientX; startLeft = box.scrollLeft;
      /* 注意：这里不能 setPointerCapture，否则 click 的目标会变成整个筛选条，
         里面的分类按钮就点不动了。只有真正拖起来才捕获。 */
    });

    box.addEventListener('pointermove', function (e) {
      if (!down) return;
      var dx = e.clientX - startX;
      if (!moved && Math.abs(dx) < 8) return;
      if (!moved) {
        moved = true;
        try { box.setPointerCapture(e.pointerId); } catch (err) {}
        box.classList.add('dragging');
      }
      box.scrollLeft = startLeft - dx;
    });

    function endDrag(e) {
      if (!down) return;
      down = false;
      box.classList.remove('dragging');
      try { box.releasePointerCapture(e.pointerId); } catch (err) {}
    }
    box.addEventListener('pointerup', endDrag);
    box.addEventListener('pointercancel', endDrag);

    /* 鼠标滚轮：在筛选条上直接横向滚（滑到头再把滚动交还页面） */
    box.addEventListener('wheel', function (e) {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;      /* 触控板横向交给系统 */
      if (box.scrollWidth <= box.clientWidth + 1) return;       /* 没溢出就不拦 */
      var atStart = box.scrollLeft <= 0 && e.deltaY < 0;
      var atEnd = box.scrollLeft + box.clientWidth >= box.scrollWidth - 1 && e.deltaY > 0;
      if (atStart || atEnd) return;
      box.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });

    /* 拖动结束后吞掉这一次误触的 click，避免选错分类 */
    box.addEventListener('click', function (e) {
      if (moved) {
        e.preventDefault();
        e.stopPropagation();
        moved = false;
      }
    }, true);
  }

  function renderCatChips() {
    var all = ['全部分类'].concat(allCats());
    /* 图标不在任何分组里时分类会留空，给一个「未分类」入口 */
    if (all.indexOf('未分类') < 0 && DB.items.some(function (it) { return !it.deleted && !it.cat; })) {
      all.push('未分类');
    }
    renderChips($('#cat-chips'), all.map(function (c) {
      var label = c === '全部分类' ? '全部' : c;
      return '<button class="chip ' + (state.cat === c ? 'on' : '') + '" data-cat="' + esc(c) + '">' + esc(label) + '</button>';
    }).join(''));
  }

  function renderFirstRun() {
    var el = $('#firstrun');
    if (!el) return;
    var done = false;
    try { done = localStorage.getItem(FIRST_RUN_KEY) === '1'; } catch (e) {}
    var show = !done && !hasRealData();
    el.classList.toggle('hidden', !show);
    var tip = $('#demo-tip');
    if (show && tip) tip.classList.add('hidden');
  }

  function renderDemoTip() {
    var el = $('#demo-tip');
    if (!el) return;
    var phoneLayout = window.matchMedia && window.matchMedia('(max-width: 699px)').matches;
    var tipText = el.querySelector('div');
    if (tipText) {
      tipText.textContent = phoneLayout
        ? '下方是示例数据。点任意一条进去看看，或点右下角的「＋」记下自己的第一件装备。'
        : '下方是示例数据。点任意一条进去看看，或点「新增」记下自己的第一件装备。';
    }
    var closed = false;
    try { closed = localStorage.getItem(DEMO_TIP_KEY) === '1'; } catch (e) {}
    var hasDemo = DB.items.some(function (x) { return x.demo && !x.deleted; });
    el.classList.toggle('hidden', closed || !hasDemo);
  }

  /* ---------- 资产的三种视图 ---------- */
  function assetRowHtml(it, c, badge, sub, stCls) {
    return '<article class="asset' + stCls + '" data-id="' + it.id + '">' +
      '<div class="a-icon" style="background:' + iconBg(it.cat) + '">' + iconMarkup(it.iconImg || it.icon) + '</div>' +
      '<div class="a-body">' +
        '<div class="a-line1">' +
          '<div class="a-name">' + esc(it.name) + badge + '</div>' +
          '<div class="a-days' + (c.overdue ? ' over' : '') + '">' + c.days + '<small>天</small></div>' +
        '</div>' +
        '<div class="a-line2">' +
          ((Number(it.qty) || 1) > 1 ? '<span class="a-qty">×' + it.qty + '</span>' : '') +
          '<span class="a-price">' + cash(c.net) + '</span>' +
          '<span class="a-daily">' + (c.daily == null ? '数据不足' : cash(c.daily) + '<small>/天</small>') + '</span>' +
        '</div>' + sub +
      '</div>' +
    '</article>';
  }

  function assetCardHtml(it, c, badge, stCls) {
    var q = Number(it.qty) || 1;
    return '<article class="acard' + stCls + '" data-id="' + it.id + '">' +
      '<div class="acard-top' + (it.photo ? ' has-photo' : '') + '" style="background:' + iconBg(it.cat) + '">' +
        (it.photo ? '<img class="acard-photo" src="' + esc(it.photo) + '" alt="">' : '') +
        '<span class="acard-ico">' + iconMarkup(it.iconImg || it.icon) + '</span>' +
      '</div>' +
      '<div class="acard-body">' +
        '<div class="acard-name">' + esc(it.name) + badge + '</div>' +
        '<div class="acard-money"><b>' + cash(c.net) + '</b>' +
          (q > 1 ? '<span>×' + q + '</span>' : '') +
          '<span>' + (c.daily == null ? '数据不足' : cash(c.daily) + '/天') + '</span></div>' +
        '<div class="acard-days' + (c.overdue ? ' over' : '') + '">' + c.days + ' 天</div>' +
      '</div>' +
    '</article>';
  }

  function assetTextHtml(it, c, badge, stCls) {
    var q = Number(it.qty) || 1;
    return '<div class="aitem' + stCls + '" data-id="' + it.id + '">' +
      '<span class="at-name">' + esc(it.name) + badge + '</span>' +
      '<span class="at-days' + (c.overdue ? ' over' : '') + '">' + c.days + '天</span>' +
      '<span class="at-price">' + (q > 1 ? '×' + q + ' · ' : '') +  cash(c.net) + '</span>' +
      '<span class="at-daily">' + (c.daily == null ? '数据不足' : cash(c.daily) + '/天') + '</span>' +
    '</div>';
  }

  function syncQClear() {
    var b = $('#btn-q-clear');
    if (!b) return;
    b.classList.toggle('hidden', !(state.q || '').trim());
  }

  /* 保存前给个成本预览：总价怎么来的、计划年限下日均大概多少 */
  function updateCostPreview() {
    var f = $('#editor-form');
    var box = $('#editor-cost');
    if (!f || !box) return;
    var el = f.elements;
    var price = num(el.price.value);
    var qty = Math.max(1, Math.floor(num(el.qty.value)));
    var extra = num(el.extra.value);
    var total = price * qty + extra;
    var life = num(el.lifeValue.value);
    var unit = el.lifeUnit.value;
    var days = 0;
    if (life > 0) days = unit === '年' ? Math.round(life * 365) : (unit === '月' ? Math.round(life * 30) : life);
    if (!price && !extra) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    var txt = '总价 <b>' + cash(total) + '</b>';
    if (qty > 1) txt += '（' + cash(price) + ' × ' + qty + (extra ? ' + ' + cash(extra) : '') + '）';
    else if (extra) txt += '（含附加 ' + cash(extra) + '）';
    if (days > 0) txt += ' · 按计划 ' + life + ' ' + unit + '，日均约 <b>' + cash(total / days) + '/天</b>';
    box.innerHTML = txt;
  }

  function renderAssets() {
    updateAssetFilterBtn();
    renderCatChips();
    renderDemoTip();
    renderFirstRun();

    var list = filteredItems();
    var sumTotal = 0, sumDaily = 0, sumDailyKnown = 0, sumCount = 0;
    var view = state.assetView;
    var box = $('#asset-list');
    box.className = 'asset-box view-' + view;

    var asortBtn = $('#btn-asort');
    if (asortBtn) {
      asortBtn.textContent = state.assetSorting ? '完成' : '排序';
      asortBtn.classList.toggle('on', state.assetSorting);
      asortBtn.setAttribute('aria-pressed', state.assetSorting ? 'true' : 'false');
    }
    var sortHint = $('#asset-sort-hint');
    if (sortHint) sortHint.classList.toggle('hidden', !state.assetSorting);

    box.innerHTML = list.map(function (it) {
      var c = calc(it);
      sumTotal += c.net;
      if (c.daily != null) { sumDaily += c.daily; sumDailyKnown++; }
      sumCount += (Number(it.qty) || 1);

      var st = statusOf(it, c);
      var stCls = st === '已退役' ? ' st-retired' : st === '预备役' ? ' st-reserve' : st === '已超期' ? ' st-overdue' : '';
      var badge = '';
      if (st === '已超期') badge = '<span class="a-badge">已超期</span>';
      else if (st === '已退役') badge = '<span class="a-badge" style="background:#f2f4f9;color:#8b90a0">已退役</span>';
      else if (st === '预备役') badge = '<span class="a-badge" style="background:#eef7ff;color:#3b82f6">预备役</span>';

      var sub = '';
      var useMode = useModeOf(it);
      if (useMode !== 'none') {
        var usedTxt = useMode === 'daily'
          ? '已用 ' + c.used + ' 天 · 按天折算'
          : '已用 ' + c.used + ' 次' + (useMode === 'trip' ? ' · 行程自动' : '');
        var quickBtn = useMode === 'manual'
          ? '<button type="button" class="a-quick" data-quick-use="' + it.id + '">+1 用过</button>'
          : '';
        sub = '<div class="a-sub a-sub-use"><span>次均 ' + (c.unitCost == null ? '数据不足' : '' + cash(c.unitCost)) +
              ' · ' + usedTxt + '</span>' + quickBtn + '</div>';
      }

      if (view === 'grid') return assetCardHtml(it, c, badge, stCls);
      if (view === 'text') return assetTextHtml(it, c, badge, stCls);
      return assetRowHtml(it, c, badge, sub, stCls);
    }).join('');

    if (state.assetSorting) buildSortUi(box, 'asset');

    var vbtns = document.querySelectorAll('#asset-viewswitch [data-aview]');
    for (var i = 0; i < vbtns.length; i++) {
      vbtns[i].classList.toggle('on', vbtns[i].getAttribute('data-aview') === view);
    }

    var isFiltered = state.cat !== '全部分类' || state.status !== '全部' || !!state.q.trim();
    var phoneLayout = window.matchMedia && window.matchMedia('(max-width: 699px)').matches;
    $('#asset-empty-title').textContent = isFiltered ? '这个筛选下没有物品' : '还没有记下第一件装备';
    $('#asset-empty-sub').textContent = isFiltered
      ? '换个分类或状态，也可以点下面回到全部'
      : (phoneLayout ? '点右下角的「＋」，把第一件装备记下来' : '点下面的「新增」，把第一件装备记下来');
    $('#asset-empty-reset').classList.toggle('hidden', !isFiltered);
    $('#asset-empty').classList.toggle('hidden', list.length > 0);
    $('#sum-total').innerHTML = cash(sumTotal);
    $('#sum-daily').innerHTML = (list.length && !sumDailyKnown) ? '数据不足' : cash(sumDaily);
    $('#sum-count').textContent = sumCount;
    var scopeName = state.status !== '全部' ? state.status
      : (state.cat !== '全部分类' ? state.cat
      : (state.q.trim() ? '搜索结果' : ''));
    $('#hero-title').textContent = scopeName || '全部资产';
    var heroScope = $('#hero-scope');
    if (heroScope) heroScope.classList.toggle('hidden', !scopeName);

    /* 户外占比：始终按全量资产算，不受当前筛选影响，方便和「全部资产」对账 */
    var outNet = 0, allNet = 0;
    DB.items.forEach(function (x) {
      if (!x || x.deleted) return;
      var oc = calc(x);
      allNet += oc.net;
      if (isOutdoorItem(x)) outNet += oc.net;
    });
    var heroOut = $('#hero-outdoor');
    if (heroOut) {
      // 只在显示全量时出现：筛选后「其中」会和当前合计对不上
      var showOut = !scopeName && outNet > 0 && outNet < allNet;
      heroOut.classList.toggle('hidden', !showOut);
      if (showOut) {
        heroOut.innerHTML = '其中户外 ' + cash(outNet) + ' · 占 ' + Math.round(outNet / allNet * 100) + '%';
      }
    }

    var assetEnd = $('#asset-end');
    if (assetEnd) {
      assetEnd.classList.toggle('hidden', list.length === 0);
      assetEnd.innerHTML = '共 <b>' + sumCount + '</b> 件 · 已经到底';
    }
  }

  /* =========================================================
     详情
     ========================================================= */
  function openDetail(id) {
    var it = DB.items.find(function (x) { return x.id === id; });
    if (!it) return;
    state.detailId = id;
    var c = calc(it);
    var st = statusOf(it, c);

    var cells = [
      ['物品名称', esc(it.name), ''],
      ['购买时间', fmtDate(it.purchaseDate), ''],
      ['价格', '' + cash(it.price), 'mono'],
      ['数量', String(it.qty || 1), 'mono'],
      ['总价(价格×数量+附加)', '' + cash(c.total), 'mono'],
      ['预计用多久', it.lifeValue ? it.lifeValue + ' ' + it.lifeUnit : '无', ''],
      ['日均费用', c.daily == null ? '数据不足' : '' + cash(c.daily) + '/天', 'mono blue'],
      ['单次成本', c.unitCost == null ? '数据不足' : '' + cash(c.unitCost), 'mono'],
      ['持有天数', c.days + ' 天', 'mono'],
      ['退役时间', c.expireAt ? fmtDate(c.expireAt) : '无', ''],
      ['使用状态', st, c.overdue ? 'red' : ''],
      ['到期提醒', it.hasExpiry ? '开启' : '关闭', ''],
      ['分类', it.cat || '未分类', '']
    ];
    if (it.gearCat) cells.push(['装备分类', it.gearCat, '']);
    if (it.weight) cells.push(['重量', fmtWeight(it.weight), 'mono']);
    if (it.officialPrice) cells.push(['官方价', cash(it.officialPrice), 'mono']);

    var grid = cells.map(function (x) {
      var cls = 'dg';
      return '<div class="' + cls + '"><div class="k">' + x[0] + '</div><div class="v ' + x[2] + '">' + x[1] + '</div></div>';
    }).join('');

    var detailMode = useModeOf(it);
    var modeText = USE_MODE_LABEL[detailMode] || USE_MODE_LABEL.none;
    if (detailMode === 'daily') {
      modeText += ' · ' + fmtDate(it.dailyFrom || it.purchaseDate) + ' 起' +
        (it.dailyTo ? '，' + fmtDate(it.dailyTo) + ' 停' : '');
    }
    var cells2 = [
      ['是否减去二手价值', it.subtractResale ? '是' : '否'],
      ['二手价值', it.resale ? '' + cash(it.resale) : '未填写'],
      ['使用计数', modeText],
      ['累计使用', c.used ? (detailMode === 'daily' ? c.used + ' 天（按天折算）' : c.used + ' 次') : '还没有记录'],
      ['计入户外分析', (isOutdoorItem(it) ? '是' : '否') + (it.outdoor == null ? ' · 跟随分类' : ' · 单独设置')]
    ];
    var grid2 = cells2.map(function (x) {
      return '<div class="dg"><div class="k">' + x[0] + '</div><div class="v">' + x[1] + '</div></div>';
    }).join('');

    var usageList = usageRecordsOf(it.id).sort(function (a, b) {
      return String(b.date || '').localeCompare(String(a.date || '')) ||
        (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    var usageHtml = usageList.map(function (u) {
      var trip = u.tripId ? (DB.trips || []).find(function (t) { return t.id === u.tripId; }) : null;
      return '<div class="usage-mini">' +
        '<div class="usage-mini-main"><b>' + fmtDate(u.date) + ' · ×' + (u.count || 1) + '</b>' +
          '<small>' + esc(u.source || '手动补录') + (trip ? ' · ' + esc(trip.name) : '') +
            (u.notes ? ' · ' + esc(u.notes) : '') + '</small></div>' +
        '<button class="text-btn danger" data-usage-del="' + u.id + '">撤销</button>' +
      '</div>';
    }).join('');
    var canAddUsage = detailMode === 'trip' || detailMode === 'manual';
    var useBlock = '';
    if (detailMode === 'daily') {
      useBlock = '<div class="detail-note usage-block">' +
        '<div class="usage-head"><div><div class="usage-title">使用履历</div>' +
          '<div class="usage-sub">累计 ' + c.used + ' 天 · 单次成本 ' +
            (c.unitCost == null ? '数据不足' : cash(c.unitCost)) +
            ' · ' + fmtDate(it.dailyFrom || it.purchaseDate) + ' 起' +
            (it.dailyTo ? '，' + fmtDate(it.dailyTo) + ' 停' : '') + '</div></div></div>' +
        '<div class="usage-empty">常用设备按天折算，不占用使用记录。</div>' +
      '</div>';
    } else if (detailMode !== 'none' || usageList.length) {
      useBlock = '<div class="detail-note usage-block">' +
        '<div class="usage-head"><div><div class="usage-title">使用履历</div>' +
          '<div class="usage-sub">累计 ' + c.used + ' 次 · 单次成本 ' +
            (c.unitCost == null ? '数据不足' : cash(c.unitCost)) +
            ' · 上次 ' + (usageList.length ? fmtDate(usageList[0].date) : '无') + '</div></div>' +
          (canAddUsage ? '<button class="btn-main usage-add-btn" data-usage-add="' + it.id + '">补录</button>' : '') +
        '</div>' +
        (usageHtml || '<div class="usage-empty">还没有使用记录。' +
          (detailMode === 'trip' ? '完成行程会自动生成，漏记可以补录修正。' : '完成行程会自动生成，也可以手动补录。') +
          '</div>') +
      '</div>';
    }

    var noteBlock = it.notes
      ? '<div class="detail-note"><div style="font-size:12px;color:#9aa0ae;margin-bottom:4px">备注</div>' + esc(it.notes) + '</div>'
      : '';

    // 从装备库带过来的，直接展示参数
    var gearBlock = '';
    if (it.catalogId) {
      var lg = DB.gear.find(function (g) { return g.id === it.catalogId && !g.deleted; });
      if (lg) {
        var gspecs = (lg.specs || []).map(function (s) {
          return '<div class="spec"><div class="k">' + esc(s.k) + '</div><div class="v">' + esc(s.v) + '</div></div>';
        }).join('');
        var gperf = (lg.perf || []).map(function (p) {
          return '<div class="perf"><div class="perf-top"><div>' +
            '<div class="k">' + esc(p.k) + '</div><div class="v">' + esc(p.v) + '</div></div>' +
            '<span class="grade ' + (p.level || '') + '">' + esc(p.grade) + '</span></div>' +
            '<div class="desc">' + esc(p.desc) + '</div></div>';
        }).join('');
        if (gspecs || gperf) {
          gearBlock = '<div class="g-block" style="margin:14px 14px 0">' +
            '<h3>装备参数' + (lg.brand ? ' · ' + esc(lg.brand) : '') + '</h3>' +
            (gspecs ? '<div class="spec-grid">' + gspecs + '</div>' : '') +
            (gperf ? '<div style="height:12px"></div>' + gperf : '') +
          '</div>';
        }
      }
    }

    // 已关联装备库：提供「移出资产」，只断开关系、不删资料卡
    var unlinkBlock = it.catalogId
      ? '<div class="unlink-wrap"><button class="btn-main ghost" data-unlink="' + it.id + '">移出资产（保留装备库资料）</button></div>'
      : '';

    var tagBlock = (it.tags || []).length
      ? '<div class="detail-tags">' + it.tags.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + '</div>'
      : '';

    var heroBadge = '<span class="dh-badge">' + st + '</span>';
    var detailHero =
      '<div class="dh' + (c.overdue ? ' bad' : '') + '">' +
        '<div class="dh-top">' +
          '<span class="dh-ico">' + iconMarkup(it.iconImg || it.icon) + '</span>' +
          '<div class="dh-name">' + esc(it.name) + '</div>' + heroBadge +
        '</div>' +
        '<div class="dh-nums">' +
          '<div><b>' + (c.daily == null ? '—' : cash(c.daily)) + '</b><span>日均' + (c.daily == null ? '' : ' / 天') + '</span></div>' +
          '<div><b>' + (c.unitCost == null ? '—' : cash(c.unitCost)) + '</b><span>单次成本</span></div>' +
          '<div><b>' + c.days + '</b><span>持有天数</span></div>' +
        '</div>' +
        '<div class="dh-foot">总价 ' + cash(c.net) + ' · 已用 ' + c.used + ' 次' +
          (c.daily == null ? ' · 日期缺失，日均暂时算不出' : '') + '</div>' +
      '</div>';

    var detailMore =
      '<div class="detail-toggle-wrap">' +
        '<button type="button" class="detail-toggle" id="detail-toggle" aria-expanded="false">' +
          '<span>全部明细</span><span class="more-chev" aria-hidden="true">›</span></button>' +
      '</div>' +
      '<div class="detail-more hidden" id="detail-more">' +
        '<div class="detail-card"><div class="detail-grid">' + grid + '</div></div>' +
        '<div class="detail-card"><div class="detail-grid">' + grid2 + '</div></div>' +
      '</div>';

    $('#detail-body').innerHTML =
      (it.photo ? '<div class="detail-photo"><img src="' + esc(it.photo) + '" alt="' + esc(it.name) + '"></div>' : '') +
      detailHero + tagBlock + useBlock + detailMore + gearBlock + unlinkBlock + noteBlock + '<div style="height:8px"></div>';

    var linkBtn = $('#btn-to-gear');
    if (linkBtn) {
      // 只有户外资产才显示「加入装备库 / 查看装备资料」
      linkBtn.classList.toggle('hidden', it.cat !== '户外');
      var linkedForBtn = it.catalogId
        ? DB.gear.find(function (g) { return g.id === it.catalogId && !g.deleted; })
        : null;
      linkBtn.textContent = linkedForBtn ? '查看装备资料' : '加入装备库';
      var delBtn = $('#btn-del');
      if (delBtn) delBtn.textContent = linkedForBtn ? '删除并解绑' : '删除这件物品';
    }

    openSheet('#detail-sheet');
  }

  /* 资产 → 装备库：为这件资产建一张资料卡（或关联同名卡片） */
  function gearCatForAsset(it) {
    if (it.gearCat) return it.gearCat;
    var hay = (it.name || '') + ' ' + (it.tags || []).join(' ');
    if (/冲锋衣|软壳|硬壳|羽绒|抓绒|绒|服|衣|裤|帽|手套|围脖/.test(hay)) return '穿着';
    return mapGearCat(it);
  }

  /* 分析页用：物品填的装备分类 → 关联装备库的分类 → 按名字推断 */
  function assetGearCat(it) {
    if (it.gearCat) return it.gearCat;
    if (it.catalogId) {
      var g = DB.gear.find(function (x) { return x.id === it.catalogId && !x.deleted; });
      if (g && g.cat) return g.cat;
    }
    return gearCatForAsset(it);
  }

  function addItemToGear(it) {
    if (v2MigrationBlockBusinessWrite()) return;
    if (!it) return;
    var same = DB.gear.find(function (g) {
      return !g.deleted && g.name.trim() === String(it.name || '').trim();
    });
    if (same) {
      var owner = ownedItem(same.id);
      if (owner && owner.id !== it.id) {
        toast('装备库已有同名装备，且已关联其他资产');
        return;
      }
      it.catalogId = same.id;
      if (!it.gearCat) it.gearCat = same.cat;
      it.updatedAt = Date.now();
      saveAll();
      renderAssets();
      renderGear();
      openDetail(it.id);
      toastIfSaved('已关联装备库里的同名装备');
      return;
    }

    /* 没有同名装备：先弹「加入装备库」表单，让用户补参考价、品牌、类型等，
       点保存后才创建资料卡并关联，取消则什么都不发生 */
    openGearEditor(null, it);
  }

  /* =========================================================
     编辑器
     ========================================================= */
  /* 装备分类只在资产分类为「户外」时显示 */
  function syncGearCatRow(cat, clear) {
    var sel = $('#editor-gearCat');
    if (!sel) return;
    var row = sel.closest('.row');
    if (!row) return;
    var isOutdoor = cat === '户外';
    row.classList.toggle('hidden', !isOutdoor);
    if (!isOutdoor && clear) sel.value = '';
  }

  /* 常用模式才显示起算/停用日期，同时给出计数方式说明 */
  function syncDailyRows() {
    var sel = $('#editor-useMode');
    var box = $('#editor-daily-rows');
    if (!sel || !box) return;
    box.classList.toggle('hidden', sel.value !== 'daily');
    var tip = $('#editor-useMode-tip');
    if (!tip) return;
    if (sel.value === 'daily') {
      tip.textContent = '按天折算：从起算日到今天，每天算 1 次；这段时间的明细记录不重复计。';
    } else if (sel.value === 'trip') {
      tip.textContent = '只在行程确认时自动计次；列表不提供「+1」，漏记可以在详情里补录。';
    } else if (sel.value === 'manual') {
      tip.textContent = '平时点「+1 用过」计次；上行程也会自动记一次。';
    } else {
      tip.textContent = '不统计使用次数，单次成本显示「未开启」。';
    }
  }

  function openEditor(item, preset) {
    var f = $('#editor-form');
    state.editingId = item ? item.id : null;
    state.editingCatalogId = (item && item.catalogId) || (preset && preset.catalogId) || null;
    state.formIcon = (item && item.icon) || (preset && preset.icon) || '📦';
    state.formIconImg = (item && item.iconImg) || (preset && preset.iconImg) || null;
    state.formPhoto = (item && item.photo) || (preset && preset.photo) || null;

    $('#editor-title').textContent = item ? '编辑' : '新增';
    renderFormIcon('asset');
    renderFormPhoto('asset');
    $('#icon-picker').classList.add('hidden');

    var d = item || preset || {};
    f.elements.name.value = d.name || '';
    f.elements.purchaseDate.value = d.purchaseDate || todayStr();
    f.elements.price.value = d.price != null ? d.price : '';
    f.elements.qty.value = d.qty != null ? d.qty : 1;
    f.elements.extra.value = d.extra != null ? d.extra : 0;
    f.elements.tags.value = (d.tags || []).join(', ');
    f.elements.lifeValue.value = d.lifeValue || '';
    f.elements.lifeUnit.value = d.lifeUnit || '年';
    f.elements.hasExpiry.checked = !!d.hasExpiry;
    var cats = allCats();
    if (d.cat && cats.indexOf(d.cat) < 0) cats.push(d.cat);
    f.elements.cat.innerHTML = '<option value="">未分类</option>' + cats.map(function (c) {
      return '<option>' + esc(c) + '</option>';
    }).join('');
    f.elements.cat.value = d.cat != null ? d.cat : cats[0];
    f.elements.status.value = d.status || '服役中';
    f.elements.subtractResale.checked = !!d.subtractResale;
    f.elements.resale.value = d.resale || '';
    var formMode;
    if (item) formMode = useModeOf(d);
    else if (d.useMode) formMode = d.useMode;
    else formMode = defaultUseMode({
      cat: f.elements.cat.value,
      gearCat: d.gearCat || '',
      catalogId: state.editingCatalogId
    });
    if (formMode !== 'daily' && formMode !== 'trip' && formMode !== 'manual') formMode = 'none';
    if (f.elements.useMode) f.elements.useMode.value = formMode;
    state.useModeTouched = false;
    if (f.elements.dailyFrom) {
      f.elements.dailyFrom.value = formMode === 'daily'
        ? (d.dailyFrom || d.purchaseDate || todayStr()) : '';
    }
    if (f.elements.dailyTo) f.elements.dailyTo.value = formMode === 'daily' ? (d.dailyTo || '') : '';
    syncDailyRows();
    if (f.elements.baseCount) f.elements.baseCount.value = d.baseCount || 0;
    f.elements.notes.value = d.notes || '';

    // 装备分类：和装备库共用同一套 8 类，非户外物品可以留空
    var gcatSel = f.elements.gearCat;
    if (gcatSel) {
      gcatSel.innerHTML = '<option value="">不适用</option>' + GEAR_CATS.map(function (c) {
        return '<option>' + c + '</option>';
      }).join('');
      gcatSel.value = d.gearCat || '';
    }
    if (f.elements.outdoor) {
      f.elements.outdoor.value = d.outdoor === true ? '1' : (d.outdoor === false ? '0' : '');
    }
    syncGearCatRow(f.elements.cat.value, false);
    f.elements.weight.value = d.weight ? d.weight : '';
    f.elements.officialPrice.value = d.officialPrice != null ? d.officialPrice : '';

    // 关联关系只能由「加入我的资产」建立，这里只读展示
    var linkRow = $('#editor-link-row');
    if (linkRow) {
      if (state.editingCatalogId) {
        var lg = DB.gear.find(function (g) { return g.id === state.editingCatalogId; });
        linkRow.classList.remove('hidden');
        $('#editor-link-name').textContent = lg
          ? lg.name + (lg.brand ? ' · ' + lg.brand : '')
          : '关联的装备已删除';
      } else {
        linkRow.classList.add('hidden');
      }
    }

    // 新增时提示上次没保存的草稿；编辑时清掉草稿提示
    if (!item) {
      var draft = readDraft();
      renderDraftBar(draft && (String(draft.name || '').trim() || String(draft.price || '').trim()) ? draft : null);
    } else {
      renderDraftBar(null);
    }

    if ($('#editor-more')) $('#editor-more').classList.add('hidden');
    if ($('#editor-more-toggle')) $('#editor-more-toggle').setAttribute('aria-expanded', 'false');
    updateCostPreview();

    openSheet('#editor-sheet');
  }

  /* Q-35：以旧记录为基底，只覆盖表单拥有的字段。
     程序字段、未知字段和 demo 不从表单写入；trackPerUse 由 useMode 派生。 */
  function cloneRecord(src) {
    var out = {};
    if (!src) return out;
    for (var k in src) {
      if (Object.prototype.hasOwnProperty.call(src, k)) out[k] = src[k];
    }
    return out;
  }

  /* 资产 → 装备库：只写共享字段，资产独有的入手价/日期/备注不污染资料卡。
     Q-35：程序字段（id/order/deleted/demo/perf）、未知字段不在这里改动。 */
  function syncGearFromItem(item) {
    if (!item.catalogId) return;
    var g = DB.gear.find(function (x) { return x.id === item.catalogId && !x.deleted; });
    if (!g) return;
    g.name = item.name;
    if (item.gearCat) g.cat = item.gearCat;
    g.weight = Number(item.weight) || 0;
    g.refPrice = Number(item.officialPrice) || 0;
    if (item.icon) g.icon = item.icon;
    g.iconImg = item.iconImg || null;
    g.photo = item.photo || null;
    g.tags = (item.tags || []).slice();
    g.updatedAt = Date.now();
  }

  /* 装备库 → 资产：只写共享字段，不动资产的入手价和成本参数。
     Q-35：id/catalogId/order/baseCount/useLog/deleted/demo 等程序字段与未知字段不在这里改动。 */
  function syncItemFromGear(gear) {
    var it = ownedItem(gear.id);
    if (!it) return;
    it.name = gear.name;
    it.gearCat = gear.cat;
    it.weight = Number(gear.weight) || 0;
    it.officialPrice = Number(gear.refPrice) || 0;
    if (gear.icon) it.icon = gear.icon;
    it.iconImg = gear.iconImg || null;
    it.photo = gear.photo || null;
    it.tags = (gear.tags || []).slice();
    it.updatedAt = Date.now();
  }

  function saveEditor(e) {
    e.preventDefault();
    if (v2MigrationBlockBusinessWrite()) return;
    var f = $('#editor-form');
    var el = f.elements;

    // 从装备库加入的装备必须填实际到手价，参考价只是参考
    if (state.editingCatalogId && String(el.price.value).trim() === '') {
      toast('请填写实际到手价');
      el.price.focus();
      return;
    }

    var prevItem = state.editingId
      ? DB.items.find(function (x) { return x.id === state.editingId; })
      : null;
    var sourceGear = (!prevItem && state.editingCatalogId)
      ? DB.gear.find(function (x) { return x.id === state.editingCatalogId && !x.deleted; })
      : null;

    var useMode = el.useMode ? el.useMode.value : 'none';
    if (useMode !== 'daily' && useMode !== 'trip' && useMode !== 'manual') useMode = 'none';
    var dailyFrom = useMode === 'daily' ? (el.dailyFrom.value || el.purchaseDate.value || todayStr()) : null;
    var dailyTo = useMode === 'daily' ? (el.dailyTo.value || null) : null;
    if (dailyFrom && dailyTo && dailyTo < dailyFrom) {
      toast('停用日期不能早于起算日');
      return;
    }
    if (useMode === 'daily' && el.status.value === '已退役' && !dailyTo) dailyTo = todayStr();

    /* Q-35：以旧记录为基底，只覆盖表单拥有的字段。
       id/catalogId/order/updatedAt/deleted/demo/baseCount/useLog 等程序字段不从表单写入；
       未知字段随基底保留；trackPerUse 由 useMode 派生。 */
    var item = prevItem ? cloneRecord(prevItem) : {};
    item.id = prevItem ? prevItem.id : (state.editingId || uid());
    item.name = el.name.value.trim();
    item.cat = el.cat.value;
    item.gearCat = el.gearCat ? el.gearCat.value : '';
    item.outdoor = el.outdoor ? (el.outdoor.value === '1' ? true : (el.outdoor.value === '0' ? false : null)) : null;
    item.weight = Number(el.weight.value) || 0;
    item.officialPrice = Number(el.officialPrice.value) || 0;
    item.icon = state.formIcon;
    item.iconImg = state.formIconImg || null;
    item.photo = state.formPhoto || null;
    item.purchaseDate = el.purchaseDate.value;
    item.price = Number(el.price.value) || 0;
    item.qty = Number(el.qty.value) || 1;
    item.extra = Number(el.extra.value) || 0;
    item.lifeValue = Number(el.lifeValue.value) || 0;
    item.lifeUnit = el.lifeUnit.value;
    item.hasExpiry = el.hasExpiry.checked;
    item.status = el.status.value;
    item.subtractResale = el.subtractResale.checked;
    item.resale = Number(el.resale.value) || 0;
    item.useMode = useMode;
    item.dailyFrom = dailyFrom;
    item.dailyTo = dailyTo;
    item.tags = parseTags(el.tags.value);
    item.notes = el.notes.value.trim();

    item.trackPerUse = useMode !== 'none';
    item.demo = prevItem ? !!prevItem.demo : !!(sourceGear && sourceGear.demo);
    item.deleted = prevItem ? !!prevItem.deleted : false;
    item.baseCount = prevItem ? (Number(prevItem.baseCount) || 0) : 0;
    item.useLog = prevItem ? (prevItem.useLog || []) : [];
    item.catalogId = prevItem ? prevItem.catalogId : (state.editingCatalogId || null);
    item.order = prevItem ? prevItem.order : nextTopOrder(DB.items);
    item.updatedAt = Date.now();

    var idx = DB.items.findIndex(function (x) { return x.id === item.id; });
    var isNew = idx < 0;
    if (idx >= 0) {
      DB.items[idx] = item;
    } else {
      DB.items.unshift(item);
    }
    syncGearFromItem(item);
    saveAll();
    clearDraft();
    closeSheet('#editor-sheet');
    renderAssets();
    renderGear();
    var modeHint = ' · ' + (USE_MODE_LABEL[useMode] || USE_MODE_LABEL.none);
    if (isNew && item.catalogId) toastIfSaved('已加入资产' + modeHint);
    else toastIfSaved((idx >= 0 ? '已更新' : '已添加') + modeHint);
  }

  /* =========================================================
     装备库
     ========================================================= */
  function filteredGear() {
    var q = state.gearQ.trim().toLowerCase();
    var list = DB.gear.filter(function (g) {
      if (g.deleted) return false;
      if (state.gearCat !== '全部' && mapGearCat(g) !== state.gearCat) return false;
      if (state.gearBrand !== '全部' && g.brand !== state.gearBrand) return false;
      if (state.gearType !== '全部' && g.type !== state.gearType) return false;
      if (state.gearFav && !g.fav) return false;
      var p = gearListPrice(g);
      if (state.gearPrice === 'lt500' && p >= 500) return false;
      if (state.gearPrice === '500to1500' && (p < 500 || p >= 1500)) return false;
      if (state.gearPrice === '1500to3000' && (p < 1500 || p >= 3000)) return false;
      if (state.gearPrice === 'gt3000' && p < 3000) return false;
      if (!q) return true;
      var hay = [g.name, g.brand, g.type, (g.tags || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
    /* 装备库始终按手动顺序排，再按分类分组展示 */
    return orderOfAll(list, gearBaseCmp);
  }

  function catIcon(c) { return GEAR_CAT_ICON[c] || '📦'; }

  /* 从标签/参数里识别重量，取第一个能认的 g / kg；显式 weight 字段优先 */
  function gearWeight(g) {
    var w0 = Number(g && g.weight);
    if (w0 > 0) return w0;
    var hay = (g.tags || []).slice();
    (g.specs || []).forEach(function (s) { hay.push((s.k || '') + ' ' + (s.v || '')); });
    for (var i = 0; i < hay.length; i++) {
      var m = String(hay[i]).match(/(\d+(?:\.\d+)?)\s*(kg|g)\b/i);
      if (m) return Math.round(parseFloat(m[1]) * (m[2].toLowerCase() === 'kg' ? 1000 : 1));
    }
    return 0;
  }

  function fmtWeight(w) {
    if (!w) return '';
    if (w >= 1000) return (Math.round(w / 10) / 100) + 'kg';
    return w + 'g';
  }

  /* 装备库列表用的价：优先参考价（目录价），没有参考价才退回实付。
     详情页另算：以实付为主，参考价只作补充（见 renderGearDetail） */
  function gearListPrice(g) {
    var ref = Number(g.refPrice) || 0;
    if (ref > 0) return ref;
    var own = ownedItem(g.id);
    return own ? calc(own).net : 0;
  }

  function gearMeta(g) {
    var bits = [];
    if (g.brand) bits.push(g.brand);
    if (g.type) bits.push(g.type);
    return bits.join(' · ') || mapGearCat(g);
  }

  /* ---------- 三种视图的单条渲染 ---------- */
  function gearCardHtml(g) {
    var own = ownedItem(g.id);
    var oc = own ? calc(own) : null;
    var w = fmtWeight(gearWeight(g));
    return '<article class="card" data-gid="' + g.id + '">' +
      '<div class="card-media' + (g.photo ? ' has-photo' : '') + '" style="background:' + iconBg(mapGearCat(g)) + '" data-open="' + g.id + '">' +
        (g.photo ? '<img class="card-photo" src="' + esc(g.photo) + '" alt="">' : '') +
        '<span class="card-emoji">' + iconMarkup(g.iconImg || g.icon) + '</span>' +
        '<button class="heart ' + (g.fav ? 'on' : '') + '" data-fav="' + g.id + '">' + (g.fav ? '♥' : '♡') + '</button>' +
        (own ? '<span class="own-badge">已在资产</span>' : '') +
      '</div>' +
      '<div class="card-body">' +
        (g.brand ? '<div class="card-brand">' + esc(g.brand) + '</div>' : '') +
        '<h3 class="card-name" data-open="' + g.id + '">' + esc(g.name) + '</h3>' +
        '<div class="card-badges">' + (g.tags || []).slice(0, 2).map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + '</div>' +
        '<div class="card-foot"><span class="price">' + cash(gearListPrice(g)) + '</span>' +
          (own ? '<span class="own-tag">' + (oc.perUse == null ? oc.days + '天' : '' + cash(oc.perUse) + '/次') + '</span>'
               : (w ? '<span class="card-w">' + w + '</span>' : '')) +
        '</div>' +
        '<button class="card-add' + (own ? ' done' : '') + '" data-gadd="' + g.id + '">' +
          (own ? '已在资产中' : '加入我的资产') + '</button>' +
      '</div>' +
    '</article>';
  }

  function gearTextHtml(g) {
    var w = fmtWeight(gearWeight(g));
    return '<div class="g-text" data-open="' + g.id + '">' +
      '<span class="gt-name">' + esc(g.name) + '</span>' +
      '<span class="gt-w">' + w + '</span>' +
      '<span class="gt-sub">' + esc(gearMeta(g)) + '</span>' +
      '<span class="gt-p">' + cash(gearListPrice(g)) + '</span>' +
    '</div>';
  }

  function gearListHtml(g) {
    var w = fmtWeight(gearWeight(g));
    return '<div class="g-list" data-open="' + g.id + '">' +
      '<span class="gl-ico" style="background:' + iconBg(mapGearCat(g)) + '">' + iconMarkup(g.iconImg || g.icon) + '</span>' +
      '<span class="gl-main"><b>' + esc(g.name) + '</b><small>' + esc(gearMeta(g)) + '</small></span>' +
      '<span class="gl-side"><b>' + cash(gearListPrice(g)) + '</b>' + (w ? '<small>' + w + '</small>' : '') + '</span>' +
    '</div>';
  }

  function renderGear() {
    var cats = ['全部'].concat(GEAR_CATS);
    renderChips($('#gear-chips'), cats.map(function (c) {
      return '<button class="chip ' + (state.gearCat === c ? 'on' : '') + '" data-gcat="' + c + '">' + c + '</button>';
    }).join(''));

    var list = filteredGear();
    var view = state.gearView;

    /* 按分类分组，组顺序与 chips 一致 */
    var groups = {}, order = [];
    list.forEach(function (g) {
      var k = mapGearCat(g);
      if (!groups[k]) { groups[k] = []; order.push(k); }
      groups[k].push(g);
    });
    order.sort(function (a, b) {
      var ia = cats.indexOf(a), ib = cats.indexOf(b);
      if (ia < 0) ia = 999;
      if (ib < 0) ib = 999;
      return ia - ib;
    });

    var rowHtml = view === 'text' ? gearTextHtml : (view === 'list' ? gearListHtml : gearCardHtml);

    var box = $('#gear-grid');
    box.className = 'gear-groups view-' + view;

    var gsortBtn = $('#btn-gsort');
    if (gsortBtn) {
      gsortBtn.textContent = state.gearSorting ? '完成' : '排序';
      gsortBtn.classList.toggle('on', state.gearSorting);
      gsortBtn.setAttribute('aria-pressed', state.gearSorting ? 'true' : 'false');
    }
    var gsortHint = $('#gear-sort-hint');
    if (gsortHint) gsortHint.classList.toggle('hidden', !state.gearSorting);

    box.innerHTML = order.map(function (k) {
      var items = groups[k], sum = 0, wsum = 0, hasW = false;
      items.forEach(function (g) {
        sum += gearListPrice(g);
        var w = gearWeight(g);
        if (w) { wsum += w; hasW = true; }
      });
      var sumTxt = items.length + '件' + (hasW ? ' · ' + fmtWeight(wsum) : '') + ' · ' + cash(sum);
      return '<section class="gear-group' + (state.gearCollapsed[k] ? ' col' : '') + '" data-sort-cat="' + esc(k) + '">' +
        '<button class="gg-head" data-gcol="' + esc(k) + '">' +
          '<span class="gg-ico">' + catIcon(k) + '</span>' +
          '<span class="gg-name">' + esc(k) + '</span>' +
          '<svg class="gg-chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>' +
          '<span class="gg-sum">' + sumTxt + '</span>' +
        '</button>' +
        '<div class="gg-body">' + items.map(rowHtml).join('') + '</div>' +
      '</section>';
    }).join('');

    if (state.gearSorting) buildSortUi(box, 'gear');

    var btns = document.querySelectorAll('#gear-viewswitch [data-gview]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('on', btns[i].getAttribute('data-gview') === view);
    }

    $('#gear-empty').classList.toggle('hidden', list.length > 0);
    var gearEnd = $('#gear-end');
    if (gearEnd) {
      gearEnd.classList.toggle('hidden', list.length === 0);
      gearEnd.innerHTML = '共 <b>' + list.length + '</b> 件装备 · 已经到底';
    }
    // 列表空的时候不显示底部说明，免得空页面上孤零零一行字
    var gearNote = document.querySelector('#view-gear .note');
    if (gearNote) gearNote.classList.toggle('hidden', list.length === 0);
    updateGearFilterBtn();
  }

  /* =========================================================
     拖拽排序
     ========================================================= */
  var ASSET_ITEM_SEL = '.asset, .acard, .aitem';
  var GEAR_ITEM_SEL = '.card, .g-list, .g-text';
  var DRAG_HANDLE_HTML =
    '<button type="button" class="drag-handle" data-drag-handle aria-label="拖动排序" title="按住拖动">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
        '<circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/>' +
        '<circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/>' +
        '<circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/>' +
      '</svg>' +
    '</button>';

  function addDragHandle(el) {
    if (!el || el.querySelector('[data-drag-handle]')) return;
    el.classList.add('sort-item');
    el.insertAdjacentHTML('beforeend', DRAG_HANDLE_HTML);
  }

  function buildSortUi(box, kind) {
    if (!box) return;
    box.classList.add('sorting');
    if (kind === 'asset') {
      if (!$$(ASSET_ITEM_SEL, box).length) return;
      var top = document.createElement('div');
      top.className = 'sort-top';
      top.setAttribute('data-sort-top', '');
      top.textContent = '拖到这里，放到最前面';
      box.insertBefore(top, box.firstChild);
      $$(ASSET_ITEM_SEL, box).forEach(addDragHandle);
      return;
    }
    $$('.gg-body', box).forEach(function (body) {
      var items = $$(GEAR_ITEM_SEL, body);
      if (!items.length) return;
      var group = body.parentNode;
      var cat = group ? (group.getAttribute('data-sort-cat') || '') : '';
      var top = document.createElement('div');
      top.className = 'sort-top';
      top.setAttribute('data-sort-top', cat);
      top.textContent = cat ? '拖到这里，置顶「' + cat + '」' : '拖到这里，放到最前面';
      body.insertBefore(top, body.firstChild);
      items.forEach(addDragHandle);
    });
  }

  function sortItemsOf(kind, scope) {
    return $$(kind === 'asset' ? ASSET_ITEM_SEL : GEAR_ITEM_SEL, scope);
  }
  function sortItemId(kind, el) {
    if (!el) return '';
    return kind === 'asset'
      ? (el.getAttribute('data-id') || '')
      : (el.getAttribute('data-gid') || el.getAttribute('data-open') || '');
  }

  var dragCtx = null;
  var dragRaf = 0;

  function bindSortDrag(box, kind) {
    if (!box || box.getAttribute('data-sort-bound')) return;
    box.setAttribute('data-sort-bound', '1');
    box.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      var sorting = kind === 'asset' ? state.assetSorting : state.gearSorting;
      if (!sorting || dragCtx) return;
      var target = e.target;
      var handle = target && target.closest ? target.closest('[data-drag-handle]') : null;
      if (!handle || !box.contains(handle)) return;
      var item = handle.closest(kind === 'asset' ? ASSET_ITEM_SEL : GEAR_ITEM_SEL);
      if (!item) return;
      e.preventDefault();
      startSortDrag(e, kind, item, handle);
    });
  }

  function findScrollParent(el) {
    var node = el ? el.parentNode : null;
    while (node && node.nodeType === 1) {
      var st = window.getComputedStyle(node);
      if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 2) return node;
      node = node.parentNode;
    }
    return window;
  }

  function startSortDrag(e, kind, item, handle) {
    var rect = item.getBoundingClientRect();
    var box = kind === 'asset' ? $('#asset-list') : $('#gear-grid');
    var section = kind === 'gear' && item.closest ? item.closest('.gear-group') : null;
    dragCtx = {
      kind: kind, box: box, group: kind === 'gear' ? item.parentNode : box,
      item: item, handle: handle, id: sortItemId(kind, item),
      pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY,
      lastX: e.clientX, lastY: e.clientY,
      rect: rect, moved: false, ghost: null, line: null,
      items: [], sourceIndex: -1, insert: -1, topHot: false,
      groupCat: section ? (section.getAttribute('data-sort-cat') || '') : '',
      scrollEl: findScrollParent(item)
    };
    try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    window.addEventListener('pointermove', onSortDragMove, { passive: false });
    window.addEventListener('pointerup', onSortDragEnd);
    window.addEventListener('pointercancel', onSortDragCancel);
    window.addEventListener('keydown', onSortDragKey);
  }

  function onSortDragMove(e) {
    var d = dragCtx;
    if (!d || e.pointerId !== d.pointerId) return;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    if (!d.moved) {
      if (Math.abs(e.clientX - d.startX) < 5 && Math.abs(e.clientY - d.startY) < 5) return;
      beginSortDrag(d);
    }
    e.preventDefault();
  }

  function beginSortDrag(d) {
    d.moved = true;
    d.items = sortItemsOf(d.kind, d.group);
    d.sourceIndex = d.items.indexOf(d.item);
    document.body.classList.add('sort-dragging');
    d.item.classList.add('dragging');

    var ghost = d.item.cloneNode(true);
    ghost.classList.remove('dragging');
    ghost.classList.add('drag-ghost');
    ghost.style.left = d.rect.left + 'px';
    ghost.style.top = d.rect.top + 'px';
    ghost.style.width = d.rect.width + 'px';
    ghost.style.height = d.rect.height + 'px';
    document.body.appendChild(ghost);
    d.ghost = ghost;

    d.line = document.createElement('div');
    d.line.className = 'drop-line';
    document.body.appendChild(d.line);

    dragRaf = requestAnimationFrame(sortDragTick);
  }

  function sortDragTick() {
    var d = dragCtx;
    if (!d || !d.moved) return;
    var dx = d.lastX - d.startX, dy = d.lastY - d.startY;
    d.ghost.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(1.015)';
    autoScrollTick(d);
    updateSortInsert(d, d.lastX, d.lastY);
    dragRaf = requestAnimationFrame(sortDragTick);
  }

  function autoScrollTick(d) {
    var edge = 76;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var delta = 0;
    if (d.lastY < edge) delta = -Math.max(2, Math.ceil((edge - d.lastY) / 5));
    else if (d.lastY > vh - edge) delta = Math.max(2, Math.ceil((d.lastY - (vh - edge)) / 5));
    if (!delta) return;
    if (d.scrollEl === window) window.scrollBy(0, delta);
    else d.scrollEl.scrollTop += delta;
  }

  function updateSortInsert(d, x, y) {
    var items = d.items && d.items.length ? d.items : sortItemsOf(d.kind, d.group);
    d.items = items;
    var idx = items.length;
    var hot = null;
    var strips = $$('[data-sort-top]', d.group);
    for (var s = 0; s < strips.length; s++) {
      var sr = strips[s].getBoundingClientRect();
      if (x >= sr.left - 6 && x <= sr.right + 6 && y >= sr.top - 8 && y <= sr.bottom + 8) {
        hot = strips[s];
        idx = 0;
        break;
      }
    }

    if (!hot && items.length) {
      var gr = d.group.getBoundingClientRect();
      if (d.kind === 'gear' && (y < gr.top - 36 || y > gr.bottom + 72)) {
        return;   /* 拖出本分类：保持上一次的位置 */
      }
      if (window.getComputedStyle(d.group).display === 'grid') {
        var bestIdx = -1, bestDist = Infinity, before = true;
        for (var i = 0; i < items.length; i++) {
          var r = items[i].getBoundingClientRect();
          var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          var dist = Math.abs(x - cx) + Math.abs(y - cy) * 1.35;
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
            before = x < cx;
          }
        }
        idx = before ? bestIdx : bestIdx + 1;
        var lastRect = items[items.length - 1].getBoundingClientRect();
        if (y > lastRect.bottom) idx = items.length;
      } else {
        idx = items.length;
        for (var j = 0; j < items.length; j++) {
          var rr = items[j].getBoundingClientRect();
          if (y < rr.top + rr.height / 2) { idx = j; break; }
        }
      }
    }

    d.insert = idx;
    d.topHot = !!hot;
    strips.forEach(function (el) { el.classList.toggle('hot', el === hot); });
    if (hot) {
      if (d.line) d.line.style.display = 'none';
      return;
    }

    if (!d.line) return;
    var target = null;
    if (idx >= items.length) target = items.length ? items[items.length - 1].getBoundingClientRect() : null;
    else target = items[idx].getBoundingClientRect();
    if (!target) { d.line.style.display = 'none'; return; }
    d.line.style.display = 'block';
    d.line.style.left = Math.round(target.left) + 'px';
    d.line.style.width = Math.round(target.width) + 'px';
    d.line.style.top = Math.round(idx >= items.length ? target.bottom + 2 : target.top - 5) + 'px';
  }

  function onSortDragEnd(e) {
    var d = dragCtx;
    if (!d || e.pointerId !== d.pointerId) return;
    if (d.moved) updateSortInsert(d, d.lastX, d.lastY);   /* 松手瞬间按最后坐标再算一次，避免用上一帧的位置 */
    var moved = d.moved;
    var items = (d.items || []).slice();
    var sourceIndex = d.sourceIndex >= 0 ? d.sourceIndex : items.indexOf(d.item);
    var insert = d.insert;
    var topHot = d.topHot;
    var id = d.id, kind = d.kind, groupCat = d.groupCat;
    cleanupSortDrag();
    if (!moved || !id || sourceIndex < 0 || !items.length) return;

    var finalIdx = insert;
    if (!topHot && insert > sourceIndex) finalIdx = insert - 1;
    if (!topHot && finalIdx === sourceIndex) return;   /* 位置没变 */
    if (topHot && sourceIndex === 0) return;           /* 已经在最前 */

    var opts = { toTop: topHot, groupCat: groupCat };
    if (!topHot) {
      if (insert >= items.length) opts.toEnd = true;
      else opts.beforeId = sortItemId(kind, items[insert]);
      if (!opts.beforeId && !opts.toEnd) return;
    }
    if (reorderRecord(kind, id, opts)) toast('顺序已保存');
  }

  function onSortDragCancel(e) {
    var d = dragCtx;
    if (!d || (e && e.pointerId != null && e.pointerId !== d.pointerId)) return;
    cleanupSortDrag();
  }

  function onSortDragKey(e) {
    if (e.key === 'Escape') cleanupSortDrag();
  }

  function cleanupSortDrag() {
    var d = dragCtx;
    if (!d) return;
    if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
    window.removeEventListener('pointermove', onSortDragMove);
    window.removeEventListener('pointerup', onSortDragEnd);
    window.removeEventListener('pointercancel', onSortDragCancel);
    window.removeEventListener('keydown', onSortDragKey);
    if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
    if (d.line && d.line.parentNode) d.line.parentNode.removeChild(d.line);
    if (d.item) d.item.classList.remove('dragging');
    if (d.box) $$('.sort-top.hot', d.box).forEach(function (el) { el.classList.remove('hot'); });
    document.body.classList.remove('sort-dragging');
    try { if (d.handle && d.handle.releasePointerCapture) d.handle.releasePointerCapture(d.pointerId); } catch (err) {}
    dragCtx = null;
  }

  /* 把拖动结果写成 order 字段：先按当前顺序整理成完整列表，
     再把拖动的条目插到目标位置，最后统一编号 0、1、2… */
  function reorderRecord(kind, dragId, opts) {
    if (v2MigrationBlockBusinessWrite()) return false;
    opts = opts || {};
    var recs = kind === 'asset' ? DB.items : DB.gear;
    var baseCmp = kind === 'asset' ? assetBaseCmp : gearBaseCmp;
    var ordered = orderOfAll(recs.filter(function (r) { return !r.deleted; }), baseCmp);
    var from = -1;
    for (var i = 0; i < ordered.length; i++) {
      if (ordered[i].id === dragId) { from = i; break; }
    }
    if (from < 0) return false;
    var moved = ordered.splice(from, 1)[0];
    var to = ordered.length;
    if (opts.toTop) {
      to = 0;
      if (kind === 'gear' && opts.groupCat) {
        for (var j = 0; j < ordered.length; j++) {
          if (mapGearCat(ordered[j]) === opts.groupCat) { to = j; break; }
        }
      }
    } else if (!opts.toEnd) {
      for (var k = 0; k < ordered.length; k++) {
        if (ordered[k].id === opts.beforeId) { to = k; break; }
      }
    }
    ordered.splice(to, 0, moved);

    var now = Date.now(), changed = false;
    ordered.forEach(function (r, idx) {
      if (sortOrderOf(r) !== idx) {
        r.order = idx;
        r.updatedAt = now;
        changed = true;
      }
    });
    if (changed) {
      saveAll();
      if (kind === 'asset') {
        setAssetSort('manual');
        renderAssets();
      } else {
        renderGear();
      }
      return true;
    }
    return false;
  }

  function toggleAssetSort() {
    state.assetSorting = !state.assetSorting;
    if (state.assetSorting) setAssetSort('manual');
    renderAssets();
    toast(state.assetSorting ? '按住条目上的 ⠿ 拖动，拖到顶部横条可置顶' : '排序已保存');
  }

  function toggleGearSort() {
    state.gearSorting = !state.gearSorting;
    renderGear();
    toast(state.gearSorting ? '按住条目上的 ⠿ 拖动，拖到顶部横条可置顶' : '排序已保存');
  }

  /* ---------- 装备筛选 ---------- */
  function updateGearFilterBtn() {
    var btn = $('#btn-gfilter');
    if (!btn) return;
    var n = 0;
    if (state.gearBrand !== '全部') n++;
    if (state.gearType !== '全部') n++;
    if (state.gearPrice !== '全部') n++;
    if (state.gearFav) n++;
    btn.classList.toggle('on', n > 0);
    var badge = $('#gfilter-count');
    if (badge) badge.textContent = n ? String(n) : '';
  }

  function resetGearFilters() {
    state.gearBrand = '全部';
    state.gearType = '全部';
    state.gearPrice = '全部';
    state.gearFav = false;
  }

  function renderGearFilter() {
    var brands = [], types = [];
    DB.gear.forEach(function (g) {
      if (g.deleted) return;
      if (g.brand && brands.indexOf(g.brand) < 0) brands.push(g.brand);
      if (g.type && types.indexOf(g.type) < 0) types.push(g.type);
    });
    brands.sort(function (a, b) { return a.localeCompare(b, 'zh-Hans-CN'); });
    types.sort(function (a, b) { return a.localeCompare(b, 'zh-Hans-CN'); });
    var resetFilter = false;
    if (state.gearBrand !== '全部' && brands.indexOf(state.gearBrand) < 0) {
      state.gearBrand = '全部'; resetFilter = true;
    }
    if (state.gearType !== '全部' && types.indexOf(state.gearType) < 0) {
      state.gearType = '全部'; resetFilter = true;
    }
    // 选中的品牌/类型可能已经随装备删除而消失，顺手把列表也刷新一下
    if (resetFilter) renderGear();

    function chips(attr, cur, list) {
      return '<button class="chip ' + (cur === '全部' ? 'on' : '') + '" ' + attr + '="全部">全部</button>' +
        list.map(function (v) {
          return '<button class="chip ' + (cur === v ? 'on' : '') + '" ' + attr + '="' + esc(v) + '">' + esc(v) + '</button>';
        }).join('');
    }

    var html =
      '<div class="fgroup"><h4>品牌</h4><div class="fchips">' + chips('data-gfbrand', state.gearBrand, brands) + '</div></div>' +
      '<div class="fgroup"><h4>装备类型</h4><div class="fchips">' + chips('data-gftype', state.gearType, types) + '</div></div>' +
      '<div class="fgroup"><h4>价格（' + CUR + '）</h4><div class="fchips">' +
        PRICE_RANGES.map(function (p) {
          return '<button class="chip ' + (state.gearPrice === p.k ? 'on' : '') + '" data-gfprice="' + p.k + '">' + p.label + '</button>';
        }).join('') +
      '</div></div>' +
      '<div class="fgroup"><h4>收藏</h4><div class="fchips">' +
        '<button class="chip ' + (state.gearFav ? 'on' : '') + '" data-gffav="1">只看收藏</button>' +
      '</div></div>';

    $('#gfilter-body').innerHTML = html;
    $('#btn-gfilter-apply').textContent = '查看 ' + filteredGear().length + ' 件';
    updateGearFilterBtn();
  }

  function openGearFilter() {
    renderGearFilter();
    openSheet('#gfilter-sheet');
  }

  function openGear(id) {
    var g = DB.gear.find(function (x) { return x.id === id; });
    if (!g) return;
    state.gearId = id;

    var specs = (g.specs || []).map(function (s) {
      return '<div class="spec"><div class="k">' + esc(s.k) + '</div><div class="v">' + esc(s.v) + '</div></div>';
    }).join('');

    var perf = (g.perf || []).map(function (p) {
      return '<div class="perf"><div class="perf-top"><div>' +
        '<div class="k">' + esc(p.k) + '</div><div class="v">' + esc(p.v) + '</div></div>' +
        '<span class="grade ' + (p.level || '') + '">' + esc(p.grade) + '</span></div>' +
        '<div class="desc">' + esc(p.desc) + '</div></div>';
    }).join('');

    var own = ownedItem(g.id);
    var oc = own ? calc(own) : null;
    var ownBlock = '';
    if (own && oc) {
      ownBlock = '<div class="g-block"><h3>我的使用情况</h3>' +
        '<div class="kv"><span>持有天数</span><b>' + oc.days + ' 天</b></div>' +
        '<div class="kv"><span>计入成本</span><b>' + cash(oc.net) + '</b></div>' +
        '<div class="kv"><span>日均</span><b>' + (oc.daily == null ? '数据不足' : cash(oc.daily) + ' / 天') + '</b></div>' +
        '<div class="kv"><span>次均</span><b>' + (oc.perUse == null ? (tracksUse(own) ? '数据不足' : '未开启') : '' + cash(oc.perUse)) + '</b></div>' +
      '</div>';
    }

    var gcat = [g.type, mapGearCat(g)].filter(function (x) { return !!x; }).join(' · ');
    var tagBlock = (g.tags || []).length
      ? '<div class="g-chips">' + g.tags.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + '</div>'
      : '';
    var specBlock = specs ? '<div class="g-block"><h3>核心信息</h3><div class="spec-grid">' + specs + '</div></div>' : '';
    var perfBlock = perf ? '<div class="g-block"><h3>核心性能</h3>' + perf + '</div>' : '';

    /* 价格：详情以「实付款」为主（取关联资产的实际成本，含数量/附加/二手净成本）。
       参考价只在真的和实付款不同时才补一行：从资产加入装备库时参考价会被抄成入手价，
       两个数一样还重复显示，看起来就像详情在展示参考价 */
    var paidPrice = oc ? oc.net : null;
    var refPrice = Number(g.refPrice) || 0;
    var mainPrice = paidPrice != null ? paidPrice : refPrice;
    var mainLabel = paidPrice != null ? '实付价' : '参考价';
    var refLine = (paidPrice != null && refPrice > 0 && Math.abs(refPrice - paidPrice) > 0.005)
      ? '<div class="g-price-sub">参考价 ' + cash(refPrice) + '</div>'
      : '';

    $('#gdetail-body').innerHTML =
      '<div class="g-hero">' +
        (g.photo ? '<img class="g-photo" src="' + esc(g.photo) + '" alt="' + esc(g.name) + '">' : '') +
        (gcat ? '<div class="g-cat">' + esc(gcat) + '</div>' : '') +
        '<h2 class="g-name">' + esc(g.name) + '</h2>' +
        '<div class="g-price">' + cash(mainPrice) + '<small>' + mainLabel + '</small></div>' +
        refLine +
        tagBlock +
      '</div>' +
      specBlock + perfBlock +
      ownBlock +
      '<div style="height:8px"></div>';

    $('#gdetail-actions').innerHTML =
      '<div style="display:flex;flex-direction:column;gap:8px">' +
        '<button class="btn-main ghost" data-gedit="' + g.id + '">编辑装备</button>' +
        (own
          ? '<button class="btn-main on" data-goto="' + own.id + '">已在资产中 · 查看成本</button>'
          : '<button class="btn-main" data-gadd="' + g.id + '">加入我的资产</button>') +
      '</div>';

    openSheet('#gsheet');
  }

  /* ---------- 装备新增 / 编辑 ---------- */
  function newGearId() {
    return 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  }

  function parseTags(text) {
    return String(text || '').split(/[,，]/).map(function (s) { return s.trim(); })
      .filter(function (s) { return !!s; });
  }

  function parseSpecs(text) {
    var out = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var i = line.indexOf(':');
      var j = line.indexOf('：');
      if (i < 0 || (j >= 0 && j < i)) i = j;
      if (i < 0) return;
      var k = line.slice(0, i).trim();
      var v = line.slice(i + 1).trim();
      if (k) out.push({ k: k, v: v });
    });
    return out;
  }

  /* gear：编辑已有装备；fromItem：从某条资产「加入装备库」时带入的预填数据，
     打开的是同一个表单，先让用户补参考价等信息，点保存才真正落库 */
  function openGearEditor(gear, fromItem) {
    var f = $('#geditor-form');
    state.editingGearId = gear ? gear.id : null;
    state.gearFormIcon = (gear && gear.icon) || (fromItem && fromItem.icon) || '📦';
    state.gearFormIconImg = (gear && gear.iconImg) || (fromItem && fromItem.iconImg) || null;
    state.gearFormPhoto = (gear && gear.photo) || (fromItem && fromItem.photo) || null;

    $('#geditor-title').textContent = gear ? '编辑装备' : (fromItem ? '加入装备库' : '新增装备');
    renderFormIcon('gear');
    renderFormPhoto('gear');
    $('#gicon-picker').classList.add('hidden');
    $('#btn-gdel').classList.toggle('hidden', !gear);
    var gedDanger = $('#geditor-danger');
    if (gedDanger) gedDanger.classList.toggle('hidden', !gear);

    var d = gear || (fromItem ? {
      name: fromItem.name,
      brand: '',
      cat: gearCatForAsset(fromItem),
      type: '',
      refPrice: Number(fromItem.officialPrice) || 0,
      weight: Number(fromItem.weight) || 0,
      tags: (fromItem.tags || []).slice(),
      specs: []
    } : {});
    f.elements.name.value = d.name || '';
    f.elements.brand.value = d.brand || '';
    f.elements.type.value = d.type || '';
    f.elements.refPrice.value = d.refPrice != null && d.refPrice !== 0 ? d.refPrice : '';
    f.elements.weight.value = d.weight ? d.weight : '';

    var catSel = f.elements.cat;
    catSel.innerHTML = GEAR_CATS.map(function (c) { return '<option>' + c + '</option>'; }).join('');
    catSel.value = GEAR_CATS.indexOf(d.cat) >= 0 ? d.cat
      : (d.cat ? mapGearCat(d) : GEAR_CATS[0]);

    f.elements.fav.checked = !!d.fav;
    f.elements.tags.value = (d.tags || []).join(', ');
    f.elements.specs.value = (d.specs || []).map(function (s) { return s.k + ': ' + s.v; }).join('\n');

    /* 记住这条资产的 id：保存时才建立关联；取消/下次打开会被覆盖，不会残留 */
    f.setAttribute('data-from-item', fromItem ? fromItem.id : '');

    openSheet('#geditor-sheet');
  }

  function saveGearEditor(e) {
    e.preventDefault();
    if (v2MigrationBlockBusinessWrite()) return;
    var el = $('#geditor-form').elements;
    var name = el.name.value.trim();
    if (!name) { toast('请填写装备名称'); return; }
    var prevGear = state.editingGearId
      ? DB.gear.find(function (x) { return x.id === state.editingGearId; })
      : null;
    var fromItemId = $('#geditor-form').getAttribute('data-from-item') || '';
    var fromItem = fromItemId
      ? (DB.items.find(function (x) { return x.id === fromItemId && !x.deleted; }) || null)
      : null;

    /* Q-35：以旧记录为基底，只覆盖表单拥有的字段。
       id/order/updatedAt/deleted/demo/perf 等程序字段不从表单写入；
       未知字段随基底保留。 */
    var gear = prevGear ? cloneRecord(prevGear) : {};
    gear.id = prevGear ? prevGear.id : (state.editingGearId || newGearId());
    gear.name = name;
    gear.brand = el.brand.value.trim();
    gear.cat = el.cat.value;
    gear.type = el.type.value.trim();
    gear.refPrice = Number(el.refPrice.value) || 0;
    gear.weight = Number(el.weight.value) || 0;
    gear.icon = state.gearFormIcon;
    gear.iconImg = state.gearFormIconImg || null;
    gear.photo = state.gearFormPhoto || null;
    gear.fav = el.fav.checked;
    gear.tags = parseTags(el.tags.value);
    gear.specs = parseSpecs(el.specs.value);

    gear.perf = prevGear ? (prevGear.perf || []) : [];
    gear.demo = prevGear ? !!prevGear.demo : !!(fromItem && fromItem.demo);
    gear.deleted = prevGear ? !!prevGear.deleted : false;
    gear.order = prevGear ? prevGear.order : nextTopOrder(DB.gear);
    gear.updatedAt = Date.now();

    var idx = DB.gear.findIndex(function (x) { return x.id === gear.id; });
    var isNew = idx < 0;
    if (!isNew) {
      DB.gear[idx] = gear;
    } else {
      DB.gear.unshift(gear);
    }

    /* 从资产「加入装备库」：确认后才把这条资产和装备关联起来 */
    var linkedItem = null;
    if (isNew && fromItem) {
      linkedItem = fromItem;
      linkedItem.catalogId = gear.id;
      if (!linkedItem.gearCat) linkedItem.gearCat = gear.cat;
      linkedItem.updatedAt = Date.now();
    }
    // 已加入资产的装备：共享字段同步回资产
    syncItemFromGear(gear);
    saveAll();
    closeSheet('#geditor-sheet');
    renderGear();
    renderAssets();
    if (linkedItem && $('#detail-sheet') && $('#detail-sheet').classList.contains('open')) {
      openDetail(linkedItem.id);
    }
    toastIfSaved(!isNew ? '装备已更新' : (linkedItem ? '已加入装备库' : '装备已添加'));
  }

  function gearRefs(gearId) {
    return DB.items.filter(function (it) {
      return !it.deleted && it.catalogId === gearId;
    });
  }

  /* 删除装备资料：只删卡，引用它的资产全部解绑、保留 */
  function removeGear(gearId) {
    if (v2MigrationBlockBusinessWrite()) return;
    var g = DB.gear.find(function (x) { return x.id === gearId; });
    if (!g) return;
    var refs = gearRefs(gearId);
    var now = Date.now();
    g.deleted = true;
    g.updatedAt = now;
    refs.forEach(function (it) {
      it.catalogId = null;
      it.updatedAt = now;
    });
    saveAll();
    closeSheet('#gdelete-sheet');
    closeSheet('#geditor-sheet');
    closeSheet('#gsheet');
    renderGear();
    renderAssets();
    if (refs.length) toastIfSaved('已删除资料卡，' + refs.length + ' 件资产已解绑');
    else toastIfSaved('已删除装备资料');
  }

  function deleteGear() {
    var g = DB.gear.find(function (x) { return x.id === state.editingGearId; });
    if (!g) return;
    var refs = gearRefs(g.id);
    if (!refs.length) {
      if (!confirm('删除「' + g.name + '」这张装备资料卡？')) return;
      removeGear(g.id);
      return;
    }
    $('#gdelete-name').textContent = '「' + g.name + '」';
    $('#gdelete-sub').textContent = '该条目被 ' + refs.length + ' 件资产引用。删除资料卡后，资产会保留，只解除关联。';
    openSheet('#gdelete-sheet');
  }

  /* 移出资产：删掉资产这条记录并解除关联，装备库资料卡保留 */
  function removeFromAssets(id) {
    if (v2MigrationBlockBusinessWrite()) return;
    var it = DB.items.find(function (x) { return x.id === id; });
    if (!it || !it.catalogId) return;
    if (!confirm('把「' + it.name + '」移出资产？\n装备库里的资料卡会保留，之后两侧不再同步。')) return;
    it.deleted = true;
    it.catalogId = null;
    it.updatedAt = Date.now();
    saveAll();
    closeSheet('#detail-sheet');
    renderAssets();
    renderGear();
    toastIfSaved('已移出资产，资料卡保留');
  }

  /* =========================================================
     分析
     ========================================================= */
  var STATS_RANGES = [
    { k: 'all', label: '全部' },
    { k: 'year', label: '今年' },
    { k: '12m', label: '近 12 个月' }
  ];
  function statsScopeHtml() {
    var allN = 0, outN = 0;
    (DB.items || []).forEach(function (x) {
      if (!x || x.deleted) return;
      var q = Number(x.qty) || 1;
      allN += q;
      if (isOutdoorItem(x)) outN += q;
    });
    return '<div class="st-scope">' +
      '<button class="st-scope-btn' + (state.statsScope === 'outdoor' ? ' on' : '') +
        '" data-stats-scope="outdoor">户外装备 <b>' + outN + '</b></button>' +
      '<button class="st-scope-btn' + (state.statsScope === 'all' ? ' on' : '') +
        '" data-stats-scope="all">全部资产 <b>' + allN + '</b></button>' +
    '</div>';
  }
  function statsRangeHtml() {
    return '<div class="st-range">' + STATS_RANGES.map(function (r) {
      return '<button class="chip' + (state.statsRange === r.k ? ' on' : '') +
        '" data-stats-range="' + r.k + '">' + r.label + '</button>';
    }).join('') + '<span class="st-range-note">按购买日期统计</span></div>';
  }
  function statsHeadHtml() {
    return statsScopeHtml() + statsRangeHtml();
  }

  function renderStats() {
    var scope = state.statsScope === 'all' ? 'all' : 'outdoor';
    /* 示例数据不参与任何分析统计，避免污染真实账目 */
    var all = DB.items.filter(function (x) { return !x.deleted && !x.demo; })
      .map(function (it) { return { it: it, c: calc(it, true) }; });
    var scoped = scope === 'outdoor'
      ? all.filter(function (x) { return isOutdoorItem(x.it); })
      : all;
    var scopeNote = scope === 'outdoor' ? ' · 仅户外装备' : ' · 全部资产';

    var range = state.statsRange || 'all';
    var nowYear = new Date().getFullYear();
    function inRange(it) {
      if (range === 'all') return true;
      var d = parseDate(it.purchaseDate);
      if (!d) return false;
      if (range === 'year') return d.getFullYear() === nowYear;
      return diffDays(it.purchaseDate) <= 365;
    }
    var items = scoped.filter(function (x) { return inRange(x.it); });

    if (!items.length) {
      var noOutdoor = scope === 'outdoor' && !scoped.length;
      var msg = noOutdoor ? '还没有计入户外的装备'
        : (all.length ? '这个范围里没有买入的物品' : '还没有可以分析的资产');
      var hint = noOutdoor
        ? '到「我的 → 分类管理」把户外分类点亮，或在物品编辑里单独设置'
        : (all.length ? '换个时间范围，或切到「全部资产」看看' : '先在「资产」里记下第一件');
      $('#stats-body').innerHTML = statsHeadHtml() +
        '<div class="st-empty-card"><div class="st-empty-ico">📊</div>' +
          '<p>' + msg + '</p>' +
          '<span>' + hint + '</span>' +
        '</div>';
      return;
    }

    var total = 0, daily = 0, dailyKnown = 0, count = 0, usedTotal = 0, costForUse = 0;
    var byCat = {}, catQty = {};
    var overdue = [], perUse = [], lifeRows = [];

    items.forEach(function (x) {
      var qty = Number(x.it.qty) || 1;
      /* 户外装备范围按「装备分类」细分，避免只剩一个「户外」看不出结构 */
      var cat = scope === 'outdoor' ? assetGearCat(x.it) : (x.it.cat || '其他');
      total += x.c.net;
      if (x.c.daily != null) { daily += x.c.daily; dailyKnown++; }
      count += qty;
      if (x.c.used > 0) {
        x.c.perUse = x.c.net / x.c.used;
        usedTotal += x.c.used;
        costForUse += x.c.net;
        perUse.push(x);
      }
      byCat[cat] = (byCat[cat] || 0) + x.c.net;
      catQty[cat] = (catQty[cat] || 0) + qty;
      if (x.c.overdue) overdue.push(x);
      if (x.c.life > 0) lifeRows.push(x);
    });

    var avgPerUse = usedTotal ? costForUse / usedTotal : null;

    /* 闲置率：服役超过 30 天，且 180 天内没有使用记录（含从未使用） */
    var idleCandidates = items.filter(function (x) {
      return x.it.status !== '已退役' && x.c.days > 30 && useModeOf(x.it) !== 'daily';
    });
    var idleList = idleCandidates.filter(function (x) {
      var last = lastUsageDate(x.it.id);
      return !last || diffDays(last) > 180;
    });
    var idleRate = idleCandidates.length ? Math.round(idleList.length / idleCandidates.length * 100) : 0;
    var idleRows = idleList.slice().sort(function (a, b) {
      return b.c.net - a.c.net;
    }).slice(0, 5);
    var idleHtml = idleRows.map(function (x) {
      var last = lastUsageDate(x.it.id);
      var when = last ? '上次使用 ' + diffDays(last) + ' 天前' : '从未使用';
      return '<div class="st-idle-row">' +
        '<span class="st-idle-ico" style="background:' + iconBg(x.it.cat) + '">' +
          iconMarkup(x.it.iconImg || x.it.icon) + '</span>' +
        '<div class="st-idle-main"><b>' + esc(x.it.name) + '</b><small>' + when + '</small></div>' +
        '<span class="st-idle-money">' + cash(x.c.net) + '</span>' +
      '</div>';
    }).join('');

    function tripInRange(t) {
      if (range === 'all') return true;
      var td = parseDate(t.startDate);
      if (!td) return false;
      if (range === 'year') return td.getFullYear() === nowYear;
      return diffDays(t.startDate) <= 365;
    }
    var tripRows = (DB.trips || []).filter(function (t) {
      return t && !t.deleted && t.status === '已完成' && tripInRange(t);
    }).map(function (t) {
      return { t: t, c: tripCost(t) };
    }).filter(function (x) {
      return !x.c.pending && x.c.total != null;
    }).sort(function (a, b) {
      return b.c.total - a.c.total;
    }).slice(0, 5);
    var tripRankHtml = tripRows.map(function (x) {
      return '<div class="st-trip-row" data-trip="' + x.t.id + '">' +
        '<span class="st-trip-ico">' + (TRIP_TYPE_ICON[x.t.type] || '🥾') + '</span>' +
        '<div class="st-trip-main"><b>' + esc(x.t.name) + '</b><small>' +
          tripDatesText(x.t) + ' · ' + (x.t.companions ? x.t.companions + ' 人' : '人数未填') + '</small></div>' +
        '<div class="st-trip-side"><b>' + cash(x.c.total) + '</b><small>人均 ' +
          (x.c.per == null ? '数据不足' : cash(x.c.per)) + '</small></div>' +
      '</div>';
    }).join('');

    /* 固定分类用固定色，自定义分类按名称散列，避免每次刷新换颜色。
       户外装备范围按装备分类分组时，8 个装备分类要有各自的颜色 */
    var CAT_COLOR = {
      '户外': 0, '背负': 0, '行进': 0, '穿着': 0,
      '数码': 1, '家电': 2, '鞋袜': 2,
      '生活用品': 3, '饮食': 3,
      '家具': 4, '睡眠': 4,
      '安全': 5, '其他': 6
    };
    var GEAR_CAT_COLOR = {
      '背负': 0, '穿着': 1, '鞋袜': 2, '睡眠': 3,
      '饮食': 4, '行进': 5, '安全': 6
    };
    function colorIdx(name) {
      if (scope === 'outdoor' && Object.prototype.hasOwnProperty.call(GEAR_CAT_COLOR, name)) {
        return GEAR_CAT_COLOR[name];
      }
      if (Object.prototype.hasOwnProperty.call(CAT_COLOR, name)) return CAT_COLOR[name];
      var h = 0;
      for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 7;
      return h;
    }

    var catRows = Object.keys(byCat).filter(function (c) { return byCat[c] > 0; })
      .sort(function (a, b) { return byCat[b] - byCat[a]; })
      .map(function (c) {
        return { name: c, amount: byCat[c], qty: catQty[c] || 0, ci: colorIdx(c) };
      });

    var CIRC = 389.56, acc = 0;
    var segHtml = catRows.map(function (r) {
      var len = total ? r.amount / total * CIRC : 0;
      var one = '<circle class="st-seg cc' + r.ci + '" cx="80" cy="80" r="62" stroke-dasharray="' +
        len.toFixed(2) + ' ' + CIRC + '" stroke-dashoffset="' + (-acc).toFixed(2) + '"></circle>';
      acc += len;
      return one;
    }).join('');

    var top = catRows[0];
    var topPct = top && total ? Math.round(top.amount / total * 100) : 0;
    var donutHtml =
      '<div class="st-donut-wrap">' +
        '<svg class="st-donut" viewBox="0 0 160 160">' +
          '<circle class="st-ring" cx="80" cy="80" r="62"></circle>' + segHtml +
        '</svg>' +
        '<div class="st-dc"><b>' + (top ? topPct + '%' : '0%') + '</b><span>' +
          (top ? esc(top.name) : '暂无数据') + '</span></div>' +
      '</div>';

    var legendHtml = catRows.map(function (r) {
      var raw = total ? r.amount / total * 100 : 0;
      var ptxt = raw >= 0.1 ? raw.toFixed(1) + '%' : (raw > 0 ? '<0.1%' : '0.0%');
      return '<li class="cc' + r.ci + '"><i></i><div><b>' + esc(r.name) + '</b><span>' +
        cash(r.amount) + ' · ' + ptxt + '</span></div></li>';
    }).join('');

    /* 投入价格段：按单件到手价分档，看钱花在什么价位（替换与占比重复的分类明细） */
    var TIERS = [
      { min: 1000, label: '≥1000' },
      { min: 500, label: '500–999' },
      { min: 100, label: '100–499' },
      { min: 0, label: '<100' }
    ];
    var tierAgg = TIERS.map(function () { return { amount: 0, qty: 0 }; });
    items.forEach(function (x) {
      var qty = Number(x.it.qty) || 1;
      var unit = qty ? x.c.net / qty : 0;
      for (var ti = 0; ti < TIERS.length; ti++) {
        if (unit >= TIERS[ti].min) { tierAgg[ti].amount += x.c.net; tierAgg[ti].qty += qty; break; }
      }
    });
    var tierMax = 1;
    tierAgg.forEach(function (t) { if (t.amount > tierMax) tierMax = t.amount; });
    var tierHtml = TIERS.map(function (t, ti) {
      var a = tierAgg[ti];
      var raw = total ? a.amount / total * 100 : 0;
      var pctTxt = raw >= 10 ? Math.round(raw) + '%' : (raw > 0 ? (Math.round(raw * 10) / 10) + '%' : '0%');
      var w = a.amount ? Math.max(2, Math.round(a.amount / tierMax * 100)) : 0;
      return '<div class="st-tier">' +
        '<div class="st-tier-top"><b>' + t.label + '</b><span>' + a.qty + ' 件 · ' + cash(a.amount) + ' · ' + pctTxt + '</span></div>' +
        '<div class="st-tier-bar"><i style="width:' + w + '%"></i></div>' +
      '</div>';
    }).join('');
    var bigQty = tierAgg[0].qty + tierAgg[1].qty;
    var bigAmt = tierAgg[0].amount + tierAgg[1].amount;
    var bigPct = total ? Math.round(bigAmt / total * 100) : 0;

    var pu = perUse.slice().sort(function (a, b) { return a.c.perUse - b.c.perUse; });
    var vsHtml;
    function vsRows(list) {
      return list.map(function (x) {
        return '<div class="st-vs-row"><span>' + esc(x.it.name) +
          (useModeOf(x.it) === 'daily' ? ' <i class="st-mini-tag">日常</i>' : '') +
          '</span><b>' + cash(x.c.perUse) + '</b></div>';
      }).join('');
    }
    if (pu.length >= 2) {
      var n = Math.min(3, Math.floor(pu.length / 2));
      var cheap = pu.slice(0, n);
      var exp = pu.slice(pu.length - n).reverse();
      vsHtml = '<div class="st-vs">' +
        '<div class="st-vs-col"><div class="st-vs-head"><i></i>最划算</div>' + vsRows(cheap) + '</div>' +
        '<div class="st-vs-col bad"><div class="st-vs-head"><i></i>最烧钱</div>' + vsRows(exp) + '</div>' +
      '</div>';
    } else {
      vsHtml = '<div class="st-empty">至少 2 件装备有使用记录，才能做单次成本对比</div>';
    }

    lifeRows.sort(function (a, b) {
      if (a.c.overdue !== b.c.overdue) return a.c.overdue ? -1 : 1;
      return (b.c.days / b.c.life) - (a.c.days / a.c.life);
    });

    function leftText(d) {
      if (d >= 365) {
        var y = d / 365;
        return (y >= 10 ? Math.round(y) : Math.round(y * 10) / 10) + ' 年';
      }
      if (d >= 30) return Math.round(d / 30) + ' 个月';
      return d + ' 天';
    }

    var lifeShown = lifeRows.slice(0, 6);
    var lifeHtml = lifeShown.map(function (x) {
      var it = x.it, c = x.c;
      var pct = Math.min(100, Math.round(c.days / c.life * 100));
      var left = c.life - c.days;
      var fillCls = 'st-life-fill', chipCls = 'st-life-chip', chip;
      if (c.overdue) {
        fillCls += ' over';
        chipCls += ' bad';
        chip = '超 ' + money2(c.days - c.life) + ' 天';
      } else if (left <= 0) {
        chip = '已满计划';
      } else if (left <= 90) {
        fillCls += ' warn';
        chipCls += ' warn';
        chip = '剩 ' + leftText(left);
      } else {
        chipCls += ' ok';
        chip = '剩 ' + leftText(left);
      }
      var plan = it.lifeValue + ' ' + (it.lifeUnit || '天');
      return '<div class="st-life-row">' +
        '<div class="st-life-ic" style="background:' + iconBg(it.cat) + '">' + iconMarkup(it.iconImg || it.icon) + '</div>' +
        '<div class="st-life-body">' +
          '<div class="st-life-top"><b>' + esc(it.name) + '</b><span class="' + chipCls + '">' + chip + '</span></div>' +
          '<div class="st-life-track"><i class="' + fillCls + '" style="width:' + pct + '%"></i></div>' +
          '<div class="st-life-meta"><span>已持有 ' + money2(c.days) + ' 天</span><span>计划 ' + esc(plan) + '</span></div>' +
        '</div>' +
      '</div>';
    }).join('');

    if (!lifeHtml) {
      lifeHtml = '<div class="st-empty">给物品填上「计划用多久」，这里会显示寿命进度</div>';
    } else if (lifeRows.length > lifeShown.length) {
      lifeHtml += '<div class="st-more">还有 ' + (lifeRows.length - lifeShown.length) + ' 件寿命计划未展示</div>';
    }

    var lifeChip = overdue.length
      ? '<span class="st-chip bad">' + overdue.length + ' 件超期</span>'
      : '<span class="st-chip">' + lifeRows.length + ' 件有年限</span>';

    var totalTxt = money(total);
    var dot = totalTxt.lastIndexOf('.');
    var heroMain = dot >= 0 ? totalTxt.slice(0, dot) : totalTxt;
    var heroDec = dot >= 0 ? totalTxt.slice(dot) : '';

    /* 年度投入：固定近 6 个自然年，不受顶部时间筛选影响（装备按年看节奏更真实） */
    var years = [];
    var yi;
    for (yi = 5; yi >= 0; yi--) {
      years.push({ y: nowYear - yi, total: 0, count: 0 });
    }
    scoped.forEach(function (x) {
      var pd = parseDate(x.it.purchaseDate);
      if (!pd) return;
      var yy = pd.getFullYear();
      var yQty = (Number(x.it.qty) || 1);
      for (var yj = 0; yj < years.length; yj++) {
        if (years[yj].y === yy) { years[yj].total += x.c.net; years[yj].count += yQty; break; }
      }
    });
    var yMax = 1, ySum = 0;
    years.forEach(function (yr) {
      if (yr.total > yMax) yMax = yr.total;
      ySum += yr.total;
    });
    var thisYear = years[years.length - 1];
    var avgYear = Math.round(ySum / years.length * 100) / 100;
    var barsHtml = years.map(function (yr) {
      var h = yr.total ? Math.max(4, Math.round(yr.total / yMax * 100)) : 0;
      return '<div class="st-bar-col" title="' + yr.y + '年 · ' + money(yr.total) + ' · ' + yr.count + ' 件">' +
        '<i style="height:' + h + '%"></i>' +
        '<span>' + yr.count + '件<br>' + String(yr.y).slice(2) + '</span></div>';
    }).join('');
    var monthPanel =
      '<div class="panel st-panel-month" data-stats-detail="years">' +
        '<h3>年度投入 ›</h3><p class="sub">' +
          '每年买入金额与件数（已扣二手价值）' + scopeNote + '，固定显示近 6 个自然年</p>' +
        '<div class="st-bars">' + barsHtml + '</div>' +
        '<div class="st-bars-foot"><span>' +
          (thisYear.total ? '今年 ' + cash(thisYear.total) + ' · ' + thisYear.count + ' 件' : '今年还没买入') +
        '</span><span>平均每年 <b>' + cash(avgYear) + '</b></span></div>' +
      '</div>';

    /* 二级页数据快照：面板渲染时顺手存一份，点进「查看全部」直接复用同一份数据 */
    var yearItems = years.map(function (yr) {
      return { y: yr.y, names: items.filter(function (x) {
        var pd = parseDate(x.it.purchaseDate);
        return pd && pd.getFullYear() === yr.y;
      }).map(function (x) { return x.it.name; }) };
    });
    var tierItems = TIERS.map(function (t) { return { label: t.label, names: [] }; });
    items.forEach(function (x) {
      var qty = Number(x.it.qty) || 1;
      var unit = qty ? x.c.net / qty : 0;
      for (var tj = 0; tj < TIERS.length; tj++) {
        if (unit >= TIERS[tj].min) { tierItems[tj].names.push(x.it.name); break; }
      }
    });
    state.statsData = {
      scopeNote: scopeNote,
      total: total,
      catRows: catRows,
      years: years, yearItems: yearItems,
      tierLabels: TIERS.map(function (t) { return t.label; }),
      tierAgg: tierAgg, tierItems: tierItems,
      peruse: pu, idle: idleList, idleRate: idleRate,
      trips: tripRows, life: lifeRows
    };

    $('#stats-body').innerHTML =
      statsHeadHtml() +
      '<div class="st-hero">' +
        '<div class="st-hero-blob"></div>' +
        '<div class="st-hero-top"><span>' + (scope === 'outdoor' ? '户外资产总计' : '资产总计') +
          '</span><span class="st-hero-tag">' + count + ' 件</span></div>' +
        '<div class="st-hero-num">' + '<span class="cur">' + CUR + '</span>' + heroMain + '<small>' + heroDec + '</small></div>' +
        '<div class="st-hero-grid">' +
          '<div><b>' + (dailyKnown ? cash(daily) : '数据不足') + '</b><span>总日均 / 天</span></div>' +
          '<div><b>' + (avgPerUse == null ? '数据不足' : cash(avgPerUse)) + '</b><span>整体次均</span></div>' +
          '<div><b>' + overdue.length + ' 件</b><span>超期物品</span></div>' +
        '</div>' +
      '</div>' +
      monthPanel +
      '<div class="panel" data-stats-detail="cats">' +
        '<h3>' + (scope === 'outdoor' ? '装备分类占比' : '分类占比') + ' ›</h3><p class="sub">按金额（已扣二手价值）' +
        (scope === 'outdoor' ? ' · 按装备分类' : '') + scopeNote + '</p>' +
        '<div class="st-donut-row">' + donutHtml + '<ul class="st-legend">' + legendHtml + '</ul></div>' +
      '</div>' +
      '<div class="panel" data-stats-detail="tiers">' +
        '<h3>投入价格段 ›</h3><p class="sub">按单件到手价分档（已扣二手价值）' + scopeNote + '</p>' +
        tierHtml +
        '<div class="st-bars-foot" style="margin-top:14px"><span>大件（≥500）' + bigQty + ' 件</span>' +
          '<span>金额占 <b>' + bigPct + '%</b></span></div>' +
      '</div>' +
      '<div class="panel st-panel-vs" data-stats-detail="peruse">' +
        '<h3>单次成本排行 ›</h3><p class="sub">按累计使用次数摊薄 · 越少越划算' + scopeNote + '</p>' +
        vsHtml +
      '</div>' +
      '<div class="panel st-panel-idle" data-stats-detail="idle">' +
        '<div class="st-head"><div><h3>闲置率 ›</h3><p class="sub">服役超过 30 天，180 天内没用过' +
          (scope === 'outdoor' ? '（仅户外装备）' : '') + '</p></div>' +
          '<span class="st-chip' + (idleRate >= 50 ? ' bad' : '') + '">' + idleRate + '%</span></div>' +
        '<div class="st-idle-hero"><b>' + idleRate + '%</b><span>' +
          idleList.length + ' / ' + idleCandidates.length + ' 件长期闲置</span></div>' +
        (idleHtml || '<div class="st-empty">' +
          (idleCandidates.length ? '没有长期闲置的物品，状态不错' : '服役超过 30 天的物品还不多，暂时无法统计') +
        '</div>') +
      '</div>' +
      '<div class="panel st-panel-trips" data-stats-detail="trips">' +
        '<h3>行程花费排行 ›</h3><p class="sub">只统计已完成的行程 · 装备按实际使用摊入</p>' +
        (tripRankHtml || '<div class="st-empty">还没有已完成的行程，完成后这里会按花费排名</div>') +
      '</div>' +
      '<div class="panel st-panel-life" data-stats-detail="life">' +
        '<div class="st-head"><div><h3>寿命进度 ›</h3><p class="sub">已持有 / 计划使用年限，超期标红' + scopeNote + '</p></div>' +
          lifeChip + '</div>' +
        lifeHtml +
      '</div>' +
      '<div style="height:8px"></div>';
  }

  /* =========================================================
     分析二级页：点任意面板进入，看该维度的完整排行
     ========================================================= */
  function openStatsDetail(type) {
    state.statsDetailType = type;
    renderStatsDetail();
    openSheet('#stats-detail-sheet');
  }
  function renderStatsDetail() {
    var body = $('#stats-detail-body');
    var d = state.statsData;
    if (!body || !d) return;
    var type = state.statsDetailType;
    var title = '', sub = '', html = '';
    var bar = function (pct) {
      return '<div class="sd-bar"><i style="width:' + Math.max(2, Math.min(100, Math.round(pct))) + '%"></i></div>';
    };
    function remainTxt(dd) {
      if (dd >= 365) { var y = dd / 365; return (y >= 10 ? Math.round(y) : Math.round(y * 10) / 10) + ' 年'; }
      if (dd >= 30) return Math.round(dd / 30) + ' 个月';
      return dd + ' 天';
    }

    if (type === 'cats') {
      title = '分类排行';
      sub = '按金额（已扣二手价值）' + d.scopeNote;
      html = d.catRows.map(function (r) {
        var pct = d.total ? r.amount / d.total * 100 : 0;
        return '<div class="sd-row cc' + r.ci + '">' +
          '<div class="sd-row-top"><i class="sd-dot"></i><b>' + esc(r.name) + '</b><i class="sd-val">' +
            (pct >= 10 ? Math.round(pct) : Math.round(pct * 10) / 10) + '%</i></div>' +
          bar(pct) +
          '<div class="sd-row-sub">' + r.qty + ' 件 · ' + cash(r.amount) + '</div>' +
        '</div>';
      }).join('');
    } else if (type === 'tiers') {
      title = '投入价格段';
      sub = '按单件到手价分档（已扣二手价值）' + d.scopeNote;
      var tMax = 1;
      d.tierAgg.forEach(function (t) { if (t.amount > tMax) tMax = t.amount; });
      html = d.tierLabels.map(function (label, i) {
        var a = d.tierAgg[i];
        var pct = d.total ? a.amount / d.total * 100 : 0;
        return '<div class="sd-row">' +
          '<div class="sd-row-top"><b>' + label + '</b><i class="sd-val">' + a.qty + ' 件 · ' + cash(a.amount) +
            ' · ' + (pct >= 10 ? Math.round(pct) : Math.round(pct * 10) / 10) + '%</i></div>' +
          bar(a.amount / tMax * 100) +
          (d.tierItems[i].names.length
            ? '<div class="sd-group">' + d.tierItems[i].names.map(esc).join('、') + '</div>'
            : '<div class="sd-group">这一档还没有物品</div>') +
        '</div>';
      }).join('');
    } else if (type === 'years') {
      title = '年度投入明细';
      sub = '近 6 个自然年，每年买入的物品' + d.scopeNote;
      var yMax = 1;
      d.years.forEach(function (y) { if (y.total > yMax) yMax = y.total; });
      html = d.years.map(function (yr, i) {
        var pct = d.total ? yr.total / d.total * 100 : 0;
        return '<div class="sd-row">' +
          '<div class="sd-row-top"><b>' + yr.y + ' 年</b><i class="sd-val">' + yr.count + ' 件 · ' + cash(yr.total) +
            ' · ' + (pct >= 10 ? Math.round(pct) : Math.round(pct * 10) / 10) + '%</i></div>' +
          bar(yr.total / yMax * 100) +
          (d.yearItems[i].names.length
            ? '<div class="sd-group">' + d.yearItems[i].names.map(esc).join('、') + '</div>'
            : '<div class="sd-group">这一年没有买入</div>') +
        '</div>';
      }).join('');
    } else if (type === 'peruse') {
      title = '单次成本排行（全部）';
      var list = d.peruse.slice().sort(function (a, b) {
        return state.statsDetailPeruseDesc ? b.c.perUse - a.c.perUse : a.c.perUse - b.c.perUse;
      });
      sub = '共 ' + list.length + ' 件有使用记录' + d.scopeNote;
      html = '<div class="sd-toggle-row"><button type="button" class="chip on" id="sd-peruse-toggle">' +
        (state.statsDetailPeruseDesc ? '当前：最烧钱在前' : '当前：最划算在前') + '</button></div>' +
        list.map(function (x, i) {
          var daily = useModeOf(x.it) === 'daily';
          return '<div class="sd-row">' +
            '<div class="sd-row-top"><span class="sd-idx">' + (i + 1) + '</span><b>' + esc(x.it.name) + '</b>' +
              (daily ? '<i class="st-mini-tag">日常</i>' : '') +
              '<i class="sd-val">' + cash(x.c.perUse) + '</i></div>' +
            '<div class="sd-row-sub">' + (daily ? '已用 ' + x.c.used + ' 天 · 按天折算' : '已用 ' + x.c.used + ' 次') + '</div>' +
          '</div>';
        }).join('');
      if (!list.length) html = '<div class="st-empty">还没有物品产生使用记录，用了之后就能看到单次成本</div>';
    } else if (type === 'idle') {
      title = '长期闲置清单';
      var idleSorted = d.idle.slice().sort(function (a, b) { return b.c.net - a.c.net; });
      var idleSum = idleSorted.reduce(function (s, x) { return s + x.c.net; }, 0);
      sub = '服役超过 30 天，180 天内没用过 · ' + idleSorted.length + ' 件 · 合计 ' + cash(idleSum) + d.scopeNote;
      html = idleSorted.map(function (x) {
        var last = lastUsageDate(x.it.id);
        var when = last ? '上次使用 ' + diffDays(last) + ' 天前' : '从未使用';
        return '<div class="sd-row">' +
          '<div class="sd-row-top"><b>' + esc(x.it.name) + '</b><i class="sd-val">' + cash(x.c.net) + '</i></div>' +
          '<div class="sd-row-sub">' + when + '</div>' +
        '</div>';
      }).join('');
    } else if (type === 'trips') {
      title = '行程花费排行（全部）';
      sub = '只统计已完成的行程 · 装备按实际使用摊入';
      html = d.trips.map(function (x, i) {
        return '<div class="sd-row sd-click" data-sd-trip="' + x.t.id + '">' +
          '<div class="sd-row-top"><span class="sd-idx">' + (i + 1) + '</span><b>' + esc(x.t.name) + '</b><i class="sd-val">' + cash(x.c.total) + '</i></div>' +
          '<div class="sd-row-sub">' + tripDatesText(x.t) + ' · 人均 ' + (x.c.per == null ? '数据不足' : cash(x.c.per)) + '</div>' +
        '</div>';
      }).join('');
    } else if (type === 'life') {
      title = '寿命进度（全部）';
      sub = '已持有 / 计划使用年限，超期标红' + d.scopeNote;
      html = d.life.map(function (x) {
        var it = x.it, c = x.c;
        var pct = Math.min(100, Math.round(c.days / c.life * 100));
        var left = c.life - c.days;
        var chip;
        if (c.overdue) chip = '<span class="st-life-chip bad">超 ' + money2(c.days - c.life) + ' 天</span>';
        else if (left <= 0) chip = '<span class="st-life-chip">已满计划</span>';
        else if (left <= 90) chip = '<span class="st-life-chip warn">剩 ' + remainTxt(left) + '</span>';
        else chip = '<span class="st-life-chip ok">剩 ' + remainTxt(left) + '</span>';
        return '<div class="sd-row">' +
          '<div class="sd-row-top"><b>' + esc(it.name) + '</b>' + chip + '</div>' +
          bar(pct) +
          '<div class="sd-row-sub">已持有 ' + money2(c.days) + ' 天 · 计划 ' + esc(it.lifeValue + ' ' + (it.lifeUnit || '天')) + '</div>' +
        '</div>';
      }).join('');
    }

    $('#stats-detail-title').textContent = title;
    $('#stats-detail-sub').innerHTML = sub;
    body.innerHTML = html || '<div class="st-empty">这个范围下暂时没有数据</div>';
    body.scrollTop = 0;
  }

  /* =========================================================
     我的：外观 / 货币 / 分类 / 备份 / 分享图
     ========================================================= */
  function getTheme() {
    try { return localStorage.getItem(LS_THEME) || 'auto'; } catch (e) { return 'auto'; }
  }
  function applyTheme() {
    var t = getTheme();
    var dark = t === 'dark' || (t === 'auto' && window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#17130e' : '#f7f1e3');
  }
  function setTheme(v) {
    try { localStorage.setItem(LS_THEME, v); } catch (e) {}
    applyTheme();
    renderMine();
  }
  function applyCur() {
    $$('[data-cur]').forEach(function (n) { n.textContent = CUR; });
  }
  function setCur(v) {
    if (CURS.indexOf(v) < 0) return;
    CUR = v;
    try { localStorage.setItem(LS_CUR, v); } catch (e) {}
    applyCur();
    renderAssets(); renderGear(); renderStats(); renderMine();
  }

  function mineRow(icon, title, sub, attrs, tail) {
    return '<button class="mine-row" ' + (attrs || '') + '>' +
      '<span class="mine-ico">' + icon + '</span>' +
      '<span class="mine-main"><b>' + title + '</b><small>' + sub + '</small></span>' +
      (tail || '<span class="mine-chev">›</span>') +
    '</button>';
  }

  /* ---------- OPT-06A：本地容量提示 ---------- */
  function storagePhotoCount() {
    var n = 0;
    (DB.items || []).forEach(function (x) { if (x && x.photo) n++; });
    (DB.gear || []).forEach(function (x) { if (x && x.photo) n++; });
    return n;
  }

  function storageInfo() {
    var photos = storagePhotoCount();
    var bytes;
    try {
      var raw = localStorage.getItem(LS);
      /* 键不存在按空数据计算；只有读取抛异常才算不可用 */
      bytes = raw == null ? 0 : raw.length * 2;
    } catch (e) {
      return { available: false, bytes: 0, photos: photos, level: 0 };
    }
    var level = 0;
    if (bytes >= STORAGE_TARGET_BYTES || photos >= STORAGE_TARGET_PHOTOS) level = 100;
    else if (bytes >= STORAGE_WARN_BYTES || photos >= STORAGE_WARN_PHOTOS) level = 80;
    return { available: true, bytes: bytes, photos: photos, level: level };
  }

  function storageMBText(bytes) {
    return (Math.round(bytes / 104857.6) / 10).toFixed(1);
  }

  function storagePercent(info) {
    if (!info || !info.available) return null;
    return Math.round(Math.max(info.bytes / STORAGE_TARGET_BYTES,
      info.photos / STORAGE_TARGET_PHOTOS) * 100);
  }

  function storageUsageText(info) {
    if (!info || !info.available) return '无法读取本地占用';
    var base = '已用 ' + storageMBText(info.bytes) + ' MB / 4 MB · 照片 ' +
      info.photos + ' / 80';
    if (info.level === 100) {
      return base + '；已达设计容量，继续添加照片可能保存失败，请删除照片或先导出备份';
    }
    if (info.level === 80) {
      return base + '；建议删除不用的照片（只提示，不影响继续保存）';
    }
    return base;
  }

  function storageWarnMark() {
    try { return sessionStorage.getItem(LS_STORAGE_WARN) || ''; }
    catch (e) { return storageWarnMemory; }
  }

  function setStorageWarnMark(v) {
    storageWarnMemory = v || '';
    try {
      if (v) sessionStorage.setItem(LS_STORAGE_WARN, String(v));
      else sessionStorage.removeItem(LS_STORAGE_WARN);
    } catch (e) {}
  }

  function storageWarn(info) {
    /* 真实保存失败时只保留 OPT-06B 的失败提示，容量提示不替代它 */
    if (isLocalSaveBlocked()) return;
    info = info || storageInfo();
    if (!info.available) return;
    var level = info.level;
    var mark = storageWarnMark();
    if (level < 80) {
      if (mark) setStorageWarnMark('');
      return;
    }
    if (String(level) === mark) return;
    setStorageWarnMark(String(level));
    if (level >= 100) {
      toast('本地空间已达设计容量；继续添加照片可能保存失败，请删除照片或先导出备份（只提示）');
    } else {
      toast('本地空间已用约 ' + storagePercent(info) + '%，建议删除不用的照片（只提示，不影响继续保存）');
    }
  }

  function storageAfterSave() {
    /* 延迟到调用方的成功 Toast 之后，避免容量提示被覆盖；不改变 saveAll 语义 */
    setTimeout(function () {
      try { storageWarn(); } catch (e) {}
    }, 0);
  }

  function renderMine() {
    var body = $('#mine-body');
    if (!body) return;
    var storage = storageInfo();
    var storageCls = storage.level >= 100 ? ' storage-danger' : (storage.level >= 80 ? ' storage-warn' : '');
    var storagePct = storagePercent(storage);

    var curOpts = [
      { v: '¥', t: '¥ 人民币' }, { v: '$', t: '$ 美元' }, { v: '€', t: '€ 欧元' },
      { v: '£', t: '£ 英镑' }, { v: '₩', t: '₩ 韩元' }
    ].map(function (o) {
      return '<option value="' + o.v + '"' + (o.v === CUR ? ' selected' : '') + '>' + o.t + '</option>';
    }).join('');

    var th = getTheme();
    var thOpts = [
      { v: 'auto', t: '跟随系统' }, { v: 'light', t: '浅色' }, { v: 'dark', t: '深色' }
    ].map(function (o) {
      return '<option value="' + o.v + '"' + (o.v === th ? ' selected' : '') + '>' + o.t + '</option>';
    }).join('');

    body.innerHTML =
      '<div class="mine-card">' +
        mineRow('📁', '分类管理', '自定义物品分类，可以增删改', 'id="mine-cats"',
          '<span class="mine-val">' + allCats().length + ' 个</span><span class="mine-chev">›</span>') +
      '</div>' +
      '<div class="mine-title">本地存储</div>' +
      '<div class="mine-card">' +
        '<div class="mine-row storage-row' + storageCls + '" id="mine-storage" role="status">' +
          '<span class="mine-ico">💾</span>' +
          '<span class="mine-main"><b>本地存储</b><small>' + esc(storageUsageText(storage)) + '</small></span>' +
          '<span class="mine-val">' + (storagePct == null ? '—' : storagePct + '%') + '</span>' +
        '</div>' +
      '</div>' +
      '<div class="mine-title">数据导出</div>' +
      '<div class="mine-card">' +
        mineRow('📄', '导出 CSV', 'Excel / WPS 可以直接打开', 'data-mine="csv"') +
        mineRow('🗂', '导出备份', '完整数据，换设备能恢复', 'data-mine="backup"') +
      '</div>' +
      '<div class="mine-title">V2 迁移</div>' +
      '<div class="mine-card">' +
        mineRow('🚚', '升级历史行程', '把真实 V1 行程逐条迁移为 V2', 'data-mine="v2migrate"') +
      '</div>' +
      '<div class="mine-title">通用设置</div>' +
      '<div class="mine-card">' +
        '<div class="mine-row"><span class="mine-ico">💱</span>' +
          '<span class="mine-main"><b>货币单位</b><small>所有金额按这个符号显示</small></span>' +
          '<select class="mine-select" id="mine-cur">' + curOpts + '</select></div>' +
        '<div class="mine-row"><span class="mine-ico">🌙</span>' +
          '<span class="mine-main"><b>深色模式</b><small>夜里看屏幕不刺眼</small></span>' +
          '<select class="mine-select" id="mine-theme">' + thOpts + '</select></div>' +
        mineRow('↩️', '恢复备份', '从 JSON 备份合并回来', 'data-mine="restore"') +
        mineRow('📥', '导入 CSV', '从表格文件补充记录', 'data-mine="importCsv"') +
        mineRow('🧹', '清理重复与示例', '同名同价的多余副本、示例数据', 'data-mine="dedupe"') +
      '</div>' +
      '<div class="mine-title">分享</div>' +
      '<div class="mine-card">' +
        mineRow('🎨', '生成装备图片', '做一张可以发出去的装备海报', 'data-mine="poster"') +
      '</div>' +
      '<div class="mine-foot">' + esc(syncFootText()) + '</div>';
    storageWarn(storage);
  }

  /* ---------- 分类管理 ---------- */
  function catCounts() {
    var counts = {};
    DB.items.forEach(function (it) {
      if (it.deleted) return;
      var c = it.cat || '其他';
      counts[c] = (counts[c] || 0) + (Number(it.qty) || 1);
    });
    return counts;
  }

  function openCats() {
    renderCatsList();
    openSheet('#cats-sheet');
  }

  function renderCatsList() {
    var counts = catCounts();
    var all = allCats();
    $('#cats-list').innerHTML = all.map(function (c) {
      var out = isOutdoorCat(c);
      return '<div class="cat-row">' +
        '<span class="cat-name">' + esc(c) + '</span>' +
        '<span class="cat-count">' + (counts[c] || 0) + ' 件</span>' +
        '<button class="cat-outdoor' + (out ? ' on' : '') + '" data-cat-outdoor="' + esc(c) + '" title="是否计入户外分析">' +
          (out ? '户外' : '非户外') + '</button>' +
        '<button class="cat-act" data-cat-rename="' + esc(c) + '">改名</button>' +
        '<button class="cat-act danger" data-cat-del="' + esc(c) + '">删除</button>' +
      '</div>';
    }).join('');
  }

  function updateEditorCats() {
    var sel = $('#editor-cat');
    if (!sel) return;
    var cur = sel.value;
    var cats = allCats();
    sel.innerHTML = '<option value="">未分类</option>' + cats.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');
    if (cur === '' || cats.indexOf(cur) >= 0) sel.value = cur;
  }

  function refreshAfterCats() {
    saveCats();
    renderCatsList();
    renderCatChips();
    renderAssets();
    renderStats();
    renderMine();
    updateEditorCats();
  }

  function addCat() {
    if (v2MigrationBlockBusinessWrite()) return;
    var input = $('#cat-new');
    var name = input.value.trim();
    if (!name) { toast('先输入分类名称'); input.focus(); return; }
    if (name.length > 8) { toast('分类名最多 8 个字'); return; }
    if (allCats().indexOf(name) >= 0) { toast('已经有这个分类了'); return; }
    CATS.push(name);
    if (!OUTDOOR_CATS) OUTDOOR_CATS = {};
    OUTDOOR_CATS[name] = false;
    saveOutdoorCats();
    input.value = '';
    refreshAfterCats();
    toast('已添加「' + name + '」');
  }

  function renameCat(name) {
    if (v2MigrationBlockBusinessWrite()) return;
    var next = window.prompt('把「' + name + '」改成：', name);
    if (next == null) return;
    next = String(next).trim();
    if (!next || next === name) return;
    if (next.length > 8) { toast('分类名最多 8 个字'); return; }
    if (allCats().indexOf(next) >= 0) { toast('已经有同名分类了'); return; }

    var i = CATS.indexOf(name);
    if (i >= 0) CATS[i] = next;
    else CATS.push(next); /* 历史遗留分类，补进列表 */
    DB.items.forEach(function (it) { if (it.cat === name) it.cat = next; });
    if (OUTDOOR_CATS && OUTDOOR_CATS[name] != null) {
      OUTDOOR_CATS[next] = OUTDOOR_CATS[name];
      delete OUTDOOR_CATS[name];
      saveOutdoorCats();
    }
    if (state.cat === name) state.cat = next;
    saveAll();
    refreshAfterCats();
    toastIfSaved('已改名');
  }

  function deleteCat(name) {
    if (v2MigrationBlockBusinessWrite()) return;
    var all = allCats();
    if (all.length <= 1) { toast('至少保留一个分类'); return; }
    var n = 0;
    DB.items.forEach(function (it) { if (!it.deleted && it.cat === name) n++; });
    var rest = all.filter(function (c) { return c !== name; });
    var fallback = rest.indexOf('其他') >= 0 ? '其他' : rest[0];
    var msg = n
      ? '「' + name + '」下还有 ' + n + ' 件物品，删除后会移到「' + fallback + '」。继续吗？'
      : '删除分类「' + name + '」？';
    if (!window.confirm(msg)) return;

    CATS = CATS.filter(function (c) { return c !== name; });
    var wasOutdoor = isOutdoorCat(name);
    DB.items.forEach(function (it) {
      if (it.cat !== name) return;
      it.cat = fallback;
      // 原来算户外的分类被删掉，移到非户外分类时给物品打上单独的户外标记，避免悄悄掉出分析
      if (wasOutdoor && !isOutdoorCat(fallback) && it.outdoor == null) it.outdoor = true;
    });
    if (OUTDOOR_CATS) {
      delete OUTDOOR_CATS[name];
      saveOutdoorCats();
    }
    if (state.cat === name) state.cat = '全部分类';
    saveAll();
    refreshAfterCats();
    toastIfSaved('已删除「' + name + '」');
  }

  /* ---------- 生成装备图片 ---------- */
  var POSTER_STYLES = [
    { id: 'list', name: '装备清单版', desc: '经典装备图片' },
    { id: 'wild', name: '山野氛围版', desc: '山野背景图片' },
    { id: 'birch', name: '装备白桦版', desc: '白底大图，系统分类' }
  ];
  var POSTER_CONTENTS = [
    { id: 'both', name: '重量+价格' },
    { id: 'weight', name: '仅重量' },
    { id: 'price', name: '仅价格' }
  ];
  var CAT_COLORS = {
    '背负': '#4354f0', '穿着': '#e8602f', '鞋袜': '#0e9f6e', '睡眠': '#7c5cf0',
    '饮食': '#f5a524', '行进': '#0ea5e9', '安全': '#e5484d', '数码': '#8b5cf6'
  };
  var POSTER_SANS = '"PingFang SC","Microsoft YaHei",-apple-system,"Segoe UI",sans-serif';

  var poster = {
    plan: 'all',
    style: 'list',
    content: 'both',
    title: '个人装备清单',
    bgImage: null,
    bgCustom: false,
    result: ''
  };

  function posterData() {
    var list = DB.gear.filter(function (g) { return !g.deleted; });
    var groups = {}, order = [];
    list.forEach(function (g) {
      var k = mapGearCat(g);
      if (!groups[k]) { groups[k] = []; order.push(k); }
      groups[k].push(g);
    });
    order.sort(function (a, b) {
      var ia = GEAR_CATS.indexOf(a), ib = GEAR_CATS.indexOf(b);
      if (ia < 0) ia = 99;
      if (ib < 0) ib = 99;
      return ia - ib;
    });
    var totalW = 0, totalP = 0;
    list.forEach(function (g) {
      totalW += gearWeight(g);
      totalP += gearListPrice(g);
    });
    return { groups: groups, order: order, totalW: totalW, totalP: totalP, count: list.length };
  }

  function openPoster() {
    var d = posterData();
    if (!d.count) { toast('装备库还是空的，先加几件装备'); return; }

    try {
      var saved = localStorage.getItem('gearLedger.posterTitle');
      if (saved) poster.title = saved;
    } catch (e) {}

    renderPosterPlans(d);
    renderPosterStyles();
    renderPosterContent();
    $('#poster-title').value = poster.title;
    renderPosterBg();
    openSheet('#poster-sheet');
  }

  function renderPosterPlans(d) {
    $('#poster-plans').innerHTML =
      '<button class="ps-plan' + (poster.plan === 'all' ? ' on' : '') + '" data-plan="all">' +
        '<span class="ps-check">✓</span>' +
        '全部个人装备<small>' + d.count + ' 件</small>' +
      '</button>';
  }

  function renderPosterStyles() {
    $('#poster-styles').innerHTML = POSTER_STYLES.map(function (s) {
      return '<button class="ps-style' + (poster.style === s.id ? ' on' : '') + '" data-pstyle="' + s.id + '">' +
        '<span class="ps-prev ' + s.id + '"></span>' +
        '<span class="ps-style-name">' + s.name + '</span>' +
        '<span class="ps-style-desc">' + s.desc + '</span>' +
      '</button>';
    }).join('');
  }

  function renderPosterContent() {
    $('#poster-content').innerHTML = POSTER_CONTENTS.map(function (c) {
      return '<button class="' + (poster.content === c.id ? 'on' : '') + '" data-pcontent="' + c.id + '">' +
        c.name + '</button>';
    }).join('');
  }

  function renderPosterBg() {
    var cv = $('#poster-bg-thumb');
    if (cv) {
      var g = cv.getContext('2d');
      g.clearRect(0, 0, cv.width, cv.height);
      if (poster.bgImage) drawCover(g, poster.bgImage, 0, 0, cv.width, cv.height);
      else drawMountain(g, 0, 0, cv.width, cv.height);
    }
    $('#poster-bg-name').textContent = poster.bgCustom ? '自定义图片' : '默认山脉';
    $('#poster-bg-reset').classList.toggle('hidden', !poster.bgCustom);
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  function drawMountain(g, x, y, w, h) {
    var sky = g.createLinearGradient(0, y, 0, y + h);
    sky.addColorStop(0, '#16233a');
    sky.addColorStop(.42, '#3f5a80');
    sky.addColorStop(.72, '#b87a4e');
    sky.addColorStop(1, '#f0c48a');
    g.fillStyle = sky;
    g.fillRect(x, y, w, h);

    // 月亮
    g.fillStyle = 'rgba(255,242,214,.95)';
    g.beginPath();
    g.arc(x + w * .8, y + h * .26, Math.max(6, w * .028), 0, Math.PI * 2);
    g.fill();

    // 远山
    g.fillStyle = '#3d4d68';
    g.beginPath();
    g.moveTo(x, y + h * .68);
    g.lineTo(x + w * .18, y + h * .44);
    g.lineTo(x + w * .36, y + h * .58);
    g.lineTo(x + w * .54, y + h * .4);
    g.lineTo(x + w * .76, y + h * .56);
    g.lineTo(x + w, y + h * .46);
    g.lineTo(x + w, y + h);
    g.lineTo(x, y + h);
    g.closePath();
    g.fill();

    // 近山
    g.fillStyle = '#1b2537';
    g.beginPath();
    g.moveTo(x, y + h * .88);
    g.lineTo(x + w * .15, y + h * .64);
    g.lineTo(x + w * .32, y + h * .78);
    g.lineTo(x + w * .5, y + h * .58);
    g.lineTo(x + w * .7, y + h * .76);
    g.lineTo(x + w, y + h * .62);
    g.lineTo(x + w, y + h);
    g.lineTo(x, y + h);
    g.closePath();
    g.fill();
  }

  function drawCover(g, img, x, y, w, h) {
    var iw = img.naturalWidth || img.width;
    var ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    var scale = Math.max(w / iw, h / ih);
    var dw = iw * scale, dh = ih * scale;
    g.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }

  function drawPosterHead(g, W, headH, d) {
    var birch = poster.style === 'birch';

    if (birch) {
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, W, headH);
      var stripe = ['#4354f0', '#e8602f', '#0e9f6e', '#f5a524', '#7c5cf0', '#0ea5e9'];
      var sw = W / stripe.length;
      stripe.forEach(function (c, i) {
        g.fillStyle = c;
        g.fillRect(i * sw, 0, sw, 8);
      });
    } else {
      if (poster.bgImage) drawCover(g, poster.bgImage, 0, 0, W, headH);
      else drawMountain(g, 0, 0, W, headH);

      var veil = g.createLinearGradient(0, 0, 0, headH);
      veil.addColorStop(0, 'rgba(6,10,18,.52)');
      veil.addColorStop(.45, 'rgba(6,10,18,.12)');
      veil.addColorStop(1, 'rgba(6,10,18,.6)');
      g.fillStyle = veil;
      g.fillRect(0, 0, W, headH);
    }

    var ink = birch ? '#14161c' : '#ffffff';
    var ink2 = birch ? '#8b90a0' : 'rgba(255,255,255,.72)';

    g.textAlign = 'left';
    g.fillStyle = ink2;
    g.font = '600 22px ' + POSTER_SANS;
    g.fillText('装备台账 · 户外装备清单', 44, 64);

    g.fillStyle = ink;
    g.font = '800 54px ' + POSTER_SANS;
    g.fillText(String(poster.title || '个人装备清单').slice(0, 14), 44, 134);

    var dt = new Date();
    g.fillStyle = ink2;
    g.font = '500 22px ' + POSTER_SANS;
    g.fillText(dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate()), 44, 170);

    var stats = [];
    if (poster.content !== 'price') stats.push({ v: fmtWeight(d.totalW) || '—', k: '总重量' });
    if (poster.content !== 'weight') stats.push({ v: CUR + money2(d.totalP), k: '总价值' });
    stats.push({ v: d.count + ' 件', k: '装备数量' });
    stats.push({ v: d.order.length + ' 类', k: '分类' });

    var r = 58, cy = 254, gapX = 18;
    var total = stats.length * r * 2 + (stats.length - 1) * gapX;
    var startX = (W - total) / 2 + r;
    stats.forEach(function (s, i) {
      var cx = startX + i * (r * 2 + gapX);
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fillStyle = birch ? 'rgba(67,84,240,.07)' : 'rgba(255,255,255,.12)';
      g.fill();
      g.lineWidth = 2.5;
      g.strokeStyle = birch ? 'rgba(67,84,240,.3)' : 'rgba(255,255,255,.72)';
      g.stroke();

      g.textAlign = 'center';
      g.fillStyle = ink;
      var val = String(s.v);
      g.font = '800 ' + (val.length > 8 ? 19 : 24) + 'px ' + POSTER_SANS;
      g.fillText(val, cx, cy + 2);
      g.fillStyle = ink2;
      g.font = '500 17px ' + POSTER_SANS;
      g.fillText(s.k, cx, cy + 28);
    });
  }

  function drawPosterBody(g, W, pad, y, rowH, gap, d, st) {
    var x = pad, w = W - pad * 2;
    var ink = st === 'wild' ? '#e9ebf1' : '#14161c';
    var sub = st === 'wild' ? 'rgba(255,255,255,.55)' : '#a0a5b3';

    d.order.forEach(function (cat) {
      var items = d.groups[cat];
      var color = CAT_COLORS[cat] || '#8b90a0';

      g.fillStyle = color;
      roundRect(g, x, y + 2, 7, 24, 3.5);
      g.fill();

      g.fillStyle = ink;
      g.font = '800 26px ' + POSTER_SANS;
      g.textAlign = 'left';
      g.fillText(cat + '系统', x + 18, y + 23);

      g.textAlign = 'right';
      g.fillStyle = sub;
      g.font = '500 19px ' + POSTER_SANS;
      g.fillText(items.length + ' 件', x + w, y + 23);
      y += 42;

      items.forEach(function (item, idx) {
        if (st === 'wild') g.fillStyle = 'rgba(255,255,255,.07)';
        else if (st === 'list') g.fillStyle = '#ffffff';
        else g.fillStyle = idx % 2 ? '#fafbfd' : '#ffffff';
        roundRect(g, x, y, w, 46, 10);
        g.fill();

        g.textAlign = 'left';
        g.font = '22px "Segoe UI Emoji","Apple Color Emoji",sans-serif';
        g.fillStyle = '#000';
        g.fillText(emojiIcon(item.icon, cat), x + 14, y + 31);

        g.fillStyle = ink;
        g.font = '600 21px ' + POSTER_SANS;
        var nm = item.name || '';
        var full = nm;
        while (nm.length > 1 && g.measureText(nm).width > w - 250) nm = nm.slice(0, -1);
        if (nm !== full) nm = nm.slice(0, -1) + '…';
        g.fillText(nm, x + 48, y + 30);

        var bits = [];
        if (poster.content !== 'price') {
          var wt = fmtWeight(gearWeight(item));
          if (wt) bits.push(wt);
        }
        if (poster.content !== 'weight') {
          var gp = gearListPrice(item);
          if (gp) bits.push(CUR + money2(gp));
        }
        g.textAlign = 'right';
        g.fillStyle = st === 'wild' ? 'rgba(255,255,255,.82)' : '#5d6272';
        g.font = '500 19px ' + POSTER_SANS;
        g.fillText(bits.join('    '), x + w - 14, y + 30);

        y += rowH;
      });

      y += gap;
    });
  }

  function drawPosterFoot(g, W, H, pad, d, st) {
    var y = H - 58;
    g.textAlign = 'left';
    g.fillStyle = st === 'wild' ? 'rgba(255,255,255,.45)' : '#a0a5b3';
    g.font = '500 18px ' + POSTER_SANS;
    g.fillText('装备台账 · 记录每一件的重量与价格', pad, y);

    g.textAlign = 'right';
    g.fillText('共 ' + d.count + ' 件装备', W - pad, y);
  }

  function buildPoster(d) {
    var W = 750;
    var pad = 44;
    var headH = poster.style === 'birch' ? 336 : 420;
    var rowH = 54;
    var gap = 22;
    var bodyH = 0;
    d.order.forEach(function (c) { bodyH += 42 + d.groups[c].length * rowH + gap; });
    var footH = 110;
    var H = headH + 24 + bodyH + footH;

    var cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    var g = cv.getContext('2d');
    var st = poster.style;

    if (st === 'wild') g.fillStyle = '#0f1218';
    else if (st === 'birch') g.fillStyle = '#ffffff';
    else g.fillStyle = '#f4f2ed';
    g.fillRect(0, 0, W, H);

    drawPosterHead(g, W, headH, d);
    drawPosterBody(g, W, pad, headH + 26, rowH, gap, d, st);
    drawPosterFoot(g, W, H, pad, d, st);
    return cv;
  }

  function generatePoster() {
    var d = posterData();
    if (!d.count) { toast('装备库里还没有装备'); return; }
    var cv = buildPoster(d);
    poster.result = cv.toDataURL('image/png');
    var img = $('#poster-result-img');
    if (img) img.src = poster.result;
    closeSheet('#poster-sheet');
    openSheet('#poster-view-sheet');
    setTimeout(function () {
      var sc = $('#poster-view-sheet .sheet-scroll');
      if (sc) sc.scrollTop = 0;
    }, 60);
  }

  function dataUrlToBlob(dataUrl) {
    var parts = String(dataUrl).split(',');
    var mime = (parts[0].match(/:(.*?);/) || [])[1] || 'image/png';
    var bin = atob(parts[1]);
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  function savePoster() {
    if (!poster.result) { toast('先点「生成」'); return; }
    var name = String(poster.title || '装备清单').replace(/[\\/:*?"<>|]/g, '');
    try {
      var url = URL.createObjectURL(dataUrlToBlob(poster.result));
      var a = document.createElement('a');
      a.href = url;
      a.download = name + '.png';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
      toast('图片已保存');
    } catch (e) {
      toast('保存失败，可以长按图片保存');
    }
  }

  function zoomPoster() {
    if (!poster.result) return;
    try {
      var url = URL.createObjectURL(dataUrlToBlob(poster.result));
      var w = window.open(url, '_blank');
      if (!w) toast('长按图片可以保存');
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    } catch (e) {
      toast('长按图片可以保存');
    }
  }

  function pickFile(accept, cb, capture) {
    var f = document.createElement('input');
    f.type = 'file';
    f.accept = accept;
    if (capture) f.setAttribute('capture', capture);
    f.style.position = 'fixed';
    f.style.left = '-9999px';
    f.onchange = function () {
      var file = f.files && f.files[0];
      if (file) cb(file);
      setTimeout(function () { if (f.parentNode) f.parentNode.removeChild(f); }, 0);
    };
    document.body.appendChild(f);
    var cleanup = function () {
      setTimeout(function () { if (f.parentNode) f.parentNode.removeChild(f); }, 400);
      window.removeEventListener('focus', cleanup);
    };
    window.addEventListener('focus', cleanup);
    f.click();
  }

  /* 读取图片并压到合适尺寸，避免把原图塞进本地存储 */
  function readImageFile(file, maxEdge, quality, cb) {
    if (!file) return;
    if (file.type && file.type.indexOf('image/') !== 0) { toast('请选择图片文件'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var w = img.width, h = img.height;
        if (!w || !h) { toast('图片无法读取'); return; }
        var scale = Math.min(1, maxEdge / Math.max(w, h));
        var cw = Math.max(1, Math.round(w * scale));
        var ch = Math.max(1, Math.round(h * scale));
        var cv = document.createElement('canvas');
        cv.width = cw; cv.height = ch;
        var ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        try { cb(cv.toDataURL('image/jpeg', quality || 0.7)); }
        catch (e) { toast('图片处理失败，换一张试试'); }
      };
      img.onerror = function () { toast('图片无法读取'); };
      img.src = reader.result;
    };
    reader.onerror = function () { toast('图片读取失败'); };
    reader.readAsDataURL(file);
  }

  function pickPhoto(kind, camera) {
    pickFile('image/*', function (file) {
      readImageFile(file, 520, 0.66, function (url) {
        if (kind === 'gear') state.gearFormPhoto = url;
        else state.formPhoto = url;
        renderFormPhoto(kind);
        toast('照片已添加');
      });
    }, camera ? 'environment' : null);
  }

  /* =========================================================
     弹层控制
     ========================================================= */
  var GUARDED_SHEETS = {
    'editor-sheet': '#editor-form',
    'trip-editor-sheet': '#trip-form',
    'trip-member-sheet': '#member-form',
    'trip-expense-sheet': '#expense-form',
    'trip-gear-cost-sheet': '#gear-cost-form',
    'geditor-sheet': '#geditor-form',
    'tpl-editor-sheet': '#tpl-form'
  };
  var pendingCloseSheet = null;

  function guardFormOf(sheet) {
    var sel = sheet && GUARDED_SHEETS[sheet.id];
    return sel ? $(sel) : null;
  }
  function isFormDirty(sheet) {
    var f = guardFormOf(sheet);
    return !!(f && f.dataset && f.dataset.dirty === '1');
  }
  function requestCloseSheet(sheet) {
    if (!sheet) return;
    if (isFormDirty(sheet)) {
      pendingCloseSheet = sheet;
      openSheet('#discard-sheet');
      return;
    }
    sheet.classList.remove('open');
  }
  function openSheet(sel) {
    var el = $(sel);
    if (!el) return;
    var f = guardFormOf(el);
    if (f) f.dataset.dirty = '';
    el.classList.add('open');
  }
  function closeSheet(sel) {
    var el = $(sel);
    if (!el) return;
    el.classList.remove('open');
    var f = guardFormOf(el);
    if (f) f.dataset.dirty = '';
  }

  /* 新增物品的草稿：防止误关弹层后白填一遍 */
  var DRAFT_KEY = 'gearLedger.draft.asset';
  var draftTimer = 0;
  var DRAFT_FIELDS = ['name', 'purchaseDate', 'price', 'qty', 'extra', 'cat', 'tags',
    'lifeValue', 'lifeUnit', 'weight', 'officialPrice', 'status', 'notes', 'outdoor',
    'useMode', 'dailyFrom', 'dailyTo'];
  function readDraft() {
    try {
      var d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (!d || !d.ts || Date.now() - d.ts > 24 * 3600 * 1000) return null;
      return d;
    } catch (e) { return null; }
  }
  function clearDraft() {
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) {}
    var bar = $('#editor-draft');
    if (bar) bar.classList.add('hidden');
  }
  function saveDraftNow() {
    var f = $('#editor-form');
    if (!f || state.editingId) return;
    var el = f.elements;
    var d = { ts: Date.now() };
    DRAFT_FIELDS.forEach(function (k) {
      if (!el[k]) return;
      d[k] = el[k].type === 'checkbox' ? el[k].checked : el[k].value;
    });
    if (!String(d.name || '').trim() && !String(d.price || '').trim() && !String(d.notes || '').trim()) return;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch (e) {}
  }
  function scheduleDraftSave() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraftNow, 500);
  }
  function renderDraftBar(d) {
    var bar = $('#editor-draft');
    if (!bar) return;
    bar.classList.toggle('hidden', !d);
    if (!d) return;
    var txt = bar.querySelector('.draft-text');
    if (txt) txt.innerHTML = '发现一份没保存的填写：' + (d.name ? '「' + esc(d.name) + '」' : '上次记录');
  }
  function restoreDraft(d) {
    var f = $('#editor-form');
    if (!f || !d) return;
    var el = f.elements;
    DRAFT_FIELDS.forEach(function (k) {
      if (!el[k] || d[k] == null) return;
      if (el[k].type === 'checkbox') el[k].checked = !!d[k];
      else el[k].value = d[k];
    });
    if (d.cat && el.cat.value !== d.cat) {
      var opt = document.createElement('option');
      opt.textContent = d.cat;
      el.cat.appendChild(opt);
      el.cat.value = d.cat;
    }
    f.dataset.dirty = '1';
    renderDraftBar(null);
    syncGearCatRow(el.cat.value, false);
    if (el.useMode && el.useMode.value === 'daily' && el.dailyFrom && !el.dailyFrom.value) {
      el.dailyFrom.value = el.purchaseDate.value || todayStr();
    }
    syncDailyRows();
    updateCostPreview();
    toast('已恢复上次填写');
  }

  function switchTab(name) {
    var prevView = $('#view-' + state.tab);
    var prevSb = prevView ? prevView.querySelector('.scroll-body') : null;
    if (prevSb && state.tab !== name) state.scrollPos[state.tab] = prevSb.scrollTop;
    state.assetSorting = false;
    state.gearSorting = false;
    state.tab = name;
    $$('.tab').forEach(function (t) { t.classList.toggle('on', t.getAttribute('data-tab') === name); });
    $$('.view').forEach(function (v) { v.classList.add('hidden'); });
    var view = $('#view-' + name);
    if (view) view.classList.remove('hidden');
    if (name === 'gear') renderGear();
    if (name === 'trips') renderTrips();
    if (name === 'stats') renderStats();
    if (name === 'assets') renderAssets();
    if (name === 'mine') renderMine();
    var sb = view ? view.querySelector('.scroll-body') : null;
    if (sb) sb.scrollTop = state.scrollPos[name] || 0;
    window.scrollTo(0, 0);
  }

  function ownedItem(gearId) {
    return DB.items.find(function (it) { return it.catalogId === gearId && !it.deleted; }) || null;
  }

  /* ---------- 云同步 ---------- */
  var focusTimer = 0;
  var cloudConnected = false;
  var LS_SYNC = 'gear.sync.lastAt';

  function getLastSync() {
    try { return Number(localStorage.getItem(LS_SYNC)) || 0; } catch (e) { return 0; }
  }
  function setLastSync() {
    try { localStorage.setItem(LS_SYNC, String(Date.now())); } catch (e) {}
  }
  function fmtSyncTime(ts) {
    if (!ts) return '尚未同步';
    var d = new Date(ts);
    var hh = pad(d.getHours()) + ':' + pad(d.getMinutes());
    var day = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    return day === todayStr() ? '今天 ' + hh : (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hh;
  }

  // 同 id 取 updatedAt 大的；这样既保留本地示例数据，
  // 也不会把同步期间刚改完、还没上传的记录覆盖掉
  function mergeById(localList, remoteList) {
    var map = {};
    var out = [];
    (localList || []).forEach(function (x) { if (x && x.id) map[x.id] = x; });
    (remoteList || []).forEach(function (r) {
      if (!r || !r.id) return;
      var l = map[r.id];
      if (!l || (r.updatedAt || 0) > (l.updatedAt || 0)) map[r.id] = r;
    });
    for (var k in map) if (Object.prototype.hasOwnProperty.call(map, k)) out.push(map[k]);
    return out;
  }

  /* OPT-02：Cloud.sync 已经按基线做了三方判定，不能再按 updatedAt 二次覆盖；
     这里只把同步结果覆盖到同 id，保留本地独有记录（示例数据等）。 */
  function adoptMerged(localList, mergedList) {
    var map = {}, out = [];
    (localList || []).forEach(function (x) { if (x && x.id) map[x.id] = x; });
    (mergedList || []).forEach(function (r) { if (r && r.id) map[r.id] = r; });
    for (var k in map) if (Object.prototype.hasOwnProperty.call(map, k)) out.push(map[k]);
    return out;
  }

  /* ---------- OPT-02：冲突状态（本地专用） ---------- */
  function conflictKeyOf(list) {
    return (list || []).map(function (x) { return x.c + ':' + x.id; }).sort().join('|');
  }

  function loadConflictItems() {
    try {
      var raw = localStorage.getItem(LS_CONFLICTS);
      if (!raw) return [];
      var o = JSON.parse(raw);
      if (!o || o.v !== 1 || !Array.isArray(o.items)) return [];
      return o.items.filter(function (x) {
        return x && x.c && x.id;
      }).map(function (x) {
        return { c: String(x.c), id: String(x.id), name: String(x.name || x.id) };
      });
    } catch (e) { return []; }
  }

  function saveConflictItems(list) {
    conflictItems = list || [];
    try {
      if (conflictItems.length) {
        localStorage.setItem(LS_CONFLICTS, JSON.stringify({
          v: 1, at: Date.now(), items: conflictItems
        }));
      } else {
        localStorage.removeItem(LS_CONFLICTS);
      }
      return true;
    } catch (e) { return false; }
  }

  function clearConflictItems() {
    conflictItems = [];
    lastConflictToastKey = '';
    var ok = saveConflictItems([]);
    refreshConflictUi();
    return ok;
  }

  function conflictCount() {
    return (conflictItems || []).length;
  }

  function applySyncConflicts(list, manual) {
    var seen = {};
    var clean = [];
    (list || []).forEach(function (x) {
      if (!x || !x.c || !x.id) return;
      var k = x.c + ':' + x.id;
      if (seen[k]) return;
      seen[k] = true;
      clean.push({ c: String(x.c), id: String(x.id), name: String(x.name || x.id) });
    });
    var key = conflictKeyOf(clean);
    var changed = key !== lastConflictToastKey;
    var saved = saveConflictItems(clean);
    lastConflictToastKey = key;
    refreshConflictUi();
    if (!saved && (manual || changed)) {
      toast(clean.length
        ? '冲突提示未能保存，刷新页面后可能丢失，请先处理或导出备份。'
        : '冲突状态未能清除，刷新页面后可能显示旧冲突。');
    } else if (saved && clean.length && (manual || changed)) {
      toast('发现 ' + clean.length + ' 条同步冲突：已保留本地，未写回远端');
    }
  }

  function renderCloudStatus(s) {
    var dot = $('#sync-dot'), syncText = $('#sync-text'), syncBtn = $('#btn-sync');
    if (!dot || !syncText) return;
    if (isImportSyncHeld() && !isLocalSaveBlocked()) {
      dot.className = 'sync-dot error';
      dot.title = '导入事务/恢复中，同步已暂停';
      syncText.textContent = '同步暂停';
      syncText.classList.add('error');
      if (syncBtn) {
        syncBtn.title = '导入事务/恢复中，同步已暂停';
        syncBtn.classList.remove('syncing');
      }
      return;
    }
    var n = conflictCount();
    var cls = 'sync-dot';
    var label = '待同步';
    var title = '待同步';
    if (s === 'ok') {
      cls += ' ok';
      label = '已同步';
      title = '已同步 · ' + fmtSyncTime(getLastSync());
      setLastSync();
    } else if (s === 'syncing') {
      cls += ' syncing';
      label = '同步中';
      title = '正在同步…';
    } else if (s === 'blocked') {
      cls += ' error';
      label = '同步暂停';
      title = '本地保存失败，同步已暂停';
    } else if (s === 'error') {
      cls += ' error';
      label = '同步失败';
      title = '同步失败：' + ((window.Cloud && Cloud.lastError) ? Cloud.lastError() : '');
    } else {
      label = cloudConnected ? '待同步' : '未连接';
      title = cloudConnected ? '待同步' : '未连接云同步';
    }
    if (n > 0 && s !== 'syncing' && s !== 'blocked') {
      cls += ' error';
      label = '冲突 ' + n;
      title = '有 ' + n + ' 条同步冲突，点开查看';
    }
    dot.className = cls;
    dot.title = title;
    syncText.textContent = label;
    syncText.classList.toggle('error', s === 'error' || s === 'blocked' || n > 0);
    if (syncBtn) {
      syncBtn.title = title;
      syncBtn.classList.toggle('syncing', s === 'syncing');
    }
  }

  function refreshConflictUi() {
    if (window.Cloud && Cloud.status) renderCloudStatus(Cloud.status());
    refreshMineFoot();
    var sheet = $('#sync-sheet');
    if (sheet && sheet.classList.contains('open')) renderSyncSheet();
  }

  function doSync(manual) {
    if (V2_MIGRATION_ACTIVE) {
      if (manual) toast('迁移进行中，同步已暂停');
      return;
    }
    if (isImportSyncHeld()) {
      if (manual) toast('导入事务/恢复中，同步已暂停');
      return;
    }
    if (!STAGE3_V2_CREATE && glStage3HasV2(DB.trips)) {
      if (manual) toast('真实环境阶段3禁止同步 v2 数据；请在隔离测试环境操作');
      return;
    }
    if (!window.Cloud || !Cloud.enabled() || !Cloud.isReady()) {
      if (manual) toast('未配置云端');
      return;
    }
    if (!cloudConnected) {
      if (manual) toast('还没连接云同步，点右上角 ⚙ 连接');
      return;
    }
    if (isLocalSaveBlocked()) {
      if (manual) toast('本地保存失败，同步已暂停');
      return;
    }
    if (Cloud.status() === 'syncing') {
      if (manual) toast('正在同步，完成后会显示「已同步」');
      return;
    }
    if (manual) toast('正在同步…');
    var syncFn = Cloud.syncManaged || Cloud.sync;
    syncFn(DB).then(function (merged) {
      if (!merged) {
        if (!manual) return;
        if (Cloud.status() === 'syncing') { toast('正在同步，请稍候'); return; }
        if (Cloud.status() === 'blocked') { toast('本地保存失败，同步已暂停'); return; }
        var why = Cloud.lastError ? Cloud.lastError() : '';
        toast(why ? '同步已停止：' + why : '同步失败');
        return;
      }
      if (!STAGE3_V2_CREATE && glStage3HasV2(merged.trips)) {
        toast('云端包含 v2 数据，阶段3真实环境禁止写入；请在隔离测试环境处理');
        return;
      }
      var info = Cloud.lastSyncInfo ? Cloud.lastSyncInfo() : null;
      var conflicts = info && info.conflicts ? info.conflicts : [];
      // 云端只有真实记录；合并时本地示例继续留在本机展示、不上传
      // OPT-02：Cloud.sync 已经按基线决定胜负，不能再按 updatedAt 二次覆盖
      DB.items = adoptMerged(DB.items, merged.items);
      DB.gear = adoptMerged(DB.gear, merged.gear);
      DB.trips = adoptMerged(DB.trips, merged.trips);
      DB.tripGear = adoptMerged(DB.tripGear, merged.tripGear);
      DB.usage = adoptMerged(DB.usage, merged.usage);
      DB.templates = adoptMerged(DB.templates, merged.templates);
      /* E-02-44：迁移只改本地，不得让旧基线失效；本轮基线必须用 PATCH 前快照。 */
      ensureUsageData(DB, { noSave: true });
      var localSaved = true;
      var localErr = null;
      try {
        localStorage.setItem(LS, JSON.stringify({
          items: DB.items, gear: DB.gear, trips: DB.trips,
          tripGear: DB.tripGear, usage: DB.usage, templates: DB.templates
        }));
      } catch (e) {
        localSaved = false;
        localErr = e;
        /* 远端可能已写入；记住这一轮远端实际数据，等本地恢复后再补交基线。
           不能直接用当前 DB 补交，否则失败期间新增/删除会被误认为已同步。 */
        if (info && Cloud.commitBaseline) {
          try {
            pendingBaselineDB = info.baselineSnapshot ?
              JSON.parse(JSON.stringify(info.baselineSnapshot)) : null;
            pendingBaselineToken = Cloud.baselineToken ? Cloud.baselineToken() : null;
            pendingBaselineCommitId = info.commitId || '';
            pendingBaselineSnapshotHash = info.snapshotHash || '';
            pendingBaselineUnavailable = !pendingBaselineToken || !pendingBaselineDB ||
              !pendingBaselineCommitId || !pendingBaselineSnapshotHash;
          } catch (x) {
            /* 不能退回 merged 引用：它可能被后续内存修改。保持阻断，等显式恢复。 */
            pendingBaselineDB = null;
            pendingBaselineToken = null;
            pendingBaselineCommitId = '';
            pendingBaselineSnapshotHash = '';
            pendingBaselineUnavailable = true;
          }
        }
      }
      /* 基线只在远端写成功 + 本地写成功后提交；提交的是 PATCH 前快照，不是迁移后 DB。 */
      var baselineOk = true;
      if (info) {
        baselineOk = false;
        if (localSaved && Cloud.commitBaseline) {
          baselineOk = !!Cloud.commitBaseline(
            info.baselineSnapshot,
            Cloud.baselineToken ? Cloud.baselineToken() : null,
            { allowPending: true,
              commitId: info.commitId || '',
              snapshotHash: info.snapshotHash || '' }
          );
        }
      }
      if (info) applySyncConflicts(conflicts, localSaved ? manual : false);
      if (localSaved) {
        localSaveState = 'ok';
        clearSavePending();
        hideSaveBanner();
        try { if (window.Cloud && Cloud.setLocalSaveBlocked) Cloud.setLocalSaveBlocked(false); } catch (x) {}
      }
      usageCountCache = null;
      usageRealCountCache = null;
      renderAssets(); renderGear(); renderTrips(); renderStats();
      if (!localSaved) {
        markLocalSaveFailure(localErr);
      } else if (info && !baselineOk) {
        toast('冲突基线未能安全保存，请导出备份后重新连接');
      } else if (manual && !(info && conflicts.length)) {
        toast('同步完成');
      }
    });
  }

  function providerName() {
    var p = (window.Cloud && Cloud.provider) ? Cloud.provider() : '';
    if (p === 'gist') return 'GitHub Gist（secret，拿到链接可读）';
    if (p === 'cloudbase') return '腾讯云开发';
    return '未配置';
  }

  /* 「我的」页底部：跟着真实同步状态走，不再固定写“只存在你的设备里”。
     只描述数据在哪、同步到哪一步，不宣称加密。 */
  function syncFootText() {
    var p = (window.Cloud && Cloud.provider) ? Cloud.provider() : '';
    var name = p === 'gist' ? 'GitHub Gist' : (p === 'cloudbase' ? '腾讯云开发' : '');
    var usable = !!(window.Cloud && Cloud.enabled && Cloud.enabled());
    var cc = conflictCount();
    if (!p || !usable) return '装备台账 · 未配置同步，数据只存在本机';
    if (isLocalSaveBlocked()) return '装备台账 · 本地保存失败，同步已暂停';
    if (isImportSyncHeld()) return '装备台账 · 导入事务/恢复中，同步已暂停';
    if (cc > 0) return '装备台账 · 有 ' + cc + ' 条同步冲突待处理';
    if (!cloudConnected) return '装备台账 · 未连接同步，数据只存在本机';
    var st = (window.Cloud && Cloud.status) ? Cloud.status() : 'off';
    if (st === 'syncing') return '装备台账 · 正在同步到 ' + name + '…';
    if (st === 'ok') return '装备台账 · 已同步到 ' + name;
    if (st === 'error') return '装备台账 · 同步失败，数据仍在本机';
    return '装备台账 · 已连接 ' + name + '，等待同步';
  }

  /* 只改底部这一行，避免状态变化时整页重绘（下拉框会被打断） */
  function refreshMineFoot() {
    var foot = document.querySelector('.mine-foot');
    if (!foot) return;
    var txt = syncFootText();
    if (foot.textContent !== txt) foot.textContent = txt;
  }

  function recoveryCardHtml() {
    if (!window.Cloud || !Cloud.baselineInfo) return '';
    var ri = Cloud.recoveryInfo ? Cloud.recoveryInfo() : null;
    var bi = null;
    try { bi = Cloud.baselineInfo(); } catch (e) { return ''; }
    var acts = [];
    if (ri && ri.status === 'valid') {
      acts.push({ a: 'resume', t: '继续上次恢复' });
      acts.push({ a: 'discard-unfinished', t: '放弃未完成同步' });
    } else if (ri && (ri.status === 'legacy' || ri.status === 'invalid')) {
      acts.push({ a: 'discard-invalid', t: '重建恢复状态并清理' });
    } else if (bi && bi.unsafe) {
      if (bi.reason === 'gen_conflict') acts.push({ a: 'discard-invalid', t: '清理同代冲突' });
      else if (bi.reason === 'pending_invalid') {
        acts.push({ a: 'preserve-normal', t: '保留有效基线' });
        acts.push({ a: 'discard-invalid', t: '丢弃无效待收敛基线' });
      } else if (String(bi.reason).indexOf('normal_invalid') === 0) {
        acts.push({ a: 'reset-broken', t: '重置损坏基线' });
      } else if (bi.reason === 'dirty' || bi.reason === 'dirty_bad' ||
                 String(bi.reason).indexOf('commit_') === 0 ||
                 String(bi.reason).indexOf('snapshot_') === 0) {
        acts.push({ a: 'discard-unfinished', t: '放弃未完成同步' });
        acts.push({ a: 'reset-valid', t: '只重置比较基线' });
      } else if (bi.needsAction === 'target-change' || bi.reason === 'target_source_changed' ||
                 bi.reason === 'normal_gist_mismatch' || bi.reason === 'pending_gist_mismatch') {
        acts.push({ a: 'target-change', t: '确认切换到当前 Gist' });
      } else if (bi.reason === 'invalid_marker' || bi.reason === 'baseInvalid') {
        acts.push({ a: 'reset-broken', t: '重置损坏基线' });
      }
    }
    if (!acts.length) return '';
    return '<div class="sync-card sync-recovery">' +
      '<div class="sync-row"><span>同步保护恢复</span><b class="bad">需要处理</b></div>' +
      '<p class="sync-tip">同步保护状态不完整或被中断。请先导出备份，再选择下面的恢复方式。' +
      '这些操作只改本机同步保护标记，不会删除台账记录。</p>' +
      '<div class="sync-recovery-actions">' +
      acts.map(function (x) {
        return '<button type="button" class="btn-main ghost" data-recovery="' + x.a + '">' + x.t + '</button>';
      }).join('') +
      '</div></div>';
  }

  function runRecoveryAction(act) {
    if (!window.Cloud) return;
    var tips = {
      'resume': '继续上次未完成的恢复？不会删除台账记录。',
      'discard-unfinished': '放弃未完成同步并清理保护标记？下次会按首次同步处理，可能覆盖远端，请先导出备份。',
      'discard-invalid': '丢弃无效的同步保护基线？不会删除台账记录，但下次同步可能按首次同步处理。',
      'preserve-normal': '保留当前有效基线，只删除无效的待收敛记录？',
      'reset-broken': '重置损坏的同步基线？下次同步会按首次同步处理，请先导出备份。',
      'reset-valid': '只清除当前比较基线？下次同步会重新建立基线。',
      'target-change': '确认切换到当前 Gist 并清理旧目标的保护基线？请先导出备份。'
    };
    if (!window.confirm(tips[act] || '继续恢复同步保护状态？')) return;
    var ok = false;
    if (act === 'resume') ok = Cloud.recoverBaseline('backup-exported');
    else if (act === 'discard-unfinished') ok = Cloud.discardUnfinishedSync(
      'backup-exported-and-abandon-unfinished-sync', { backupAcknowledged: true });
    else if (act === 'discard-invalid') ok = Cloud.discardInvalidPendingBase(
      'backup-exported-and-accept-lost-baseline', { backupAcknowledged: true });
    else if (act === 'preserve-normal') ok = Cloud.discardInvalidPendingPreserveNormal(
      'backup-exported-and-remove-invalid-pending');
    else if (act === 'reset-broken') ok = Cloud.resetBrokenBaseline(
      'backup-exported-and-reset-broken-baseline');
    else if (act === 'reset-valid') ok = Cloud.resetValidBaseline(
      'backup-exported-and-reset-valid-baseline', { backupAcknowledged: true });
    else if (act === 'target-change') ok = Cloud.resolveTargetChange(
      'backup-exported-and-accept-target-change');
    if (ok) {
      toast('同步保护状态已恢复，正在重新同步');
      clearPendingBaselineSnapshot();
      if (Cloud.setLocalSaveBlocked) Cloud.setLocalSaveBlocked(false);
      setTimeout(function () { doSync(false); }, 50);
    } else {
      toast('恢复没有完成：' + ((Cloud.lastError && Cloud.lastError()) || '状态仍不安全'));
    }
    renderSyncSheet();
    refreshMineFoot();
  }

  function renderSyncSheet() {
    var body = $('#sync-body');
    if (!body) return;
    var st = window.Cloud ? Cloud.status() : 'off';
    var err = (window.Cloud && Cloud.lastError) ? Cloud.lastError() : '';
    var last = getLastSync();
    var isGist = !!(window.Cloud && Cloud.provider && Cloud.provider() === 'gist');
    var cc = conflictCount();
    var stateTxt = isImportSyncHeld() && !isLocalSaveBlocked() ? '导入事务/恢复中，同步暂停'
      : (st === 'blocked' ? '本地保存失败，同步已暂停'
      : (st === 'syncing' ? '正在同步…'
      : (st === 'ok' ? (cc > 0 ? '已同步（有 ' + cc + ' 条冲突）' : '已同步')
      : (st === 'error' ? '上次同步失败'
      : (cloudConnected ? '等待同步' : '未连接')))));
    var names = (conflictItems || []).slice(0, 8).map(function (x) {
      return x.name || x.id;
    }).join('、');
    var conflictHtml = cc > 0
      ? '<div class="sync-card">' +
          '<div class="sync-row"><span>并发冲突</span><b class="bad">' + cc + ' 条</b></div>' +
          '<p class="sync-tip">这些记录本地和远端都改过，已保留本地版本，未写回远端。请先导出备份，再决定保留哪边。</p>' +
          (names ? '<p class="sync-tip">' + esc(names) + (cc > 8 ? ' 等' : '') + '</p>' : '') +
        '</div>'
      : '';
    body.innerHTML =
      '<div class="sync-card">' +
        '<div class="sync-row"><span>当前状态</span><b class="' + (st === 'error' || st === 'blocked' || cc > 0 ? 'bad' : '') + '">' + stateTxt + '</b></div>' +
        '<div class="sync-row"><span>上次成功</span><b>' + (last ? fmtSyncTime(last) : '还没有成功同步过') + '</b></div>' +
        '<div class="sync-row"><span>同步方式</span><b>' + providerName() + '</b></div>' +
      '</div>' +
      conflictHtml +
      recoveryCardHtml() +
      ((st === 'error' || st === 'blocked') && err ? '<p class="sync-err">' + esc(err) + '</p>' : '') +
      '<p class="sync-tip">' + (isGist
        ? '数据存在你自己的 GitHub Gist（secret：拿到链接可读，不能写）。Token 只存本机；断开同步只清除本机 Token，不会删除远端 Gist。当前不做端到端加密。'
        : '数据只存在你自己的账号里。换设备后先登录，会自动把两边的记录合并。') + '</p>';
    var rbtns = body.querySelectorAll('[data-recovery]');
    for (var i = 0; i < rbtns.length; i++) {
      rbtns[i].addEventListener('click', function () {
        runRecoveryAction(this.getAttribute('data-recovery'));
      });
    }
  }

  function setupCloud() {
    var syncBtn = $('#btn-sync');
    var syncText = $('#sync-text');
    if (!window.Cloud || !Cloud.enabled()) {
      if (syncBtn) syncBtn.classList.add('hidden');
      return;
    }
    var tokenMode = Cloud.isTokenMode();

    /* 冲突检测只覆盖 Gist；切到 CloudBase/纯本地时不显示遗留的 Gist 冲突。 */
    if (Cloud.provider && Cloud.provider() !== 'gist') clearConflictItems();

    if (isImportSyncHeld()) applyImportSyncHold();

    Cloud.onStatus(function (s) {
      renderCloudStatus(s);
      var syncSheet = $('#sync-sheet');
      if (syncSheet && syncSheet.classList.contains('open')) renderSyncSheet();
      refreshMineFoot();
    });

    /* P1：定时补传/同步中补传都必须回到 app 层，完整走 adopt/冲突/基线。 */
    if (Cloud.onSyncRequest) {
      Cloud.onSyncRequest(function () { doSync(false); });
    }
    /* logout / Gist ID / provider / invalidate / recover 等基线失效时，
       只丢弃失败轮快照；blocked、dirty 与同步状态保持原样。 */
    if (Cloud.onBaselineInvalidated) {
      Cloud.onBaselineInvalidated(clearPendingBaselineSnapshot);
    }

    // Gist 模式：把登录框改造成 Token 输入框
    if (tokenMode) {
      var emailEl = $('#login-email');
      var pwdEl = $('#login-pwd');
      if (emailEl) {
        emailEl.type = 'password';
        emailEl.placeholder = 'GitHub Token（gist 权限）';
      }
      if (pwdEl) pwdEl.classList.add('hidden');
      if ($('#login-btn')) $('#login-btn').textContent = '连接并同步';
      var h2 = $('.login-wrap h2');
      if (h2) h2.textContent = '连接云同步';
      var sub = $('.login-sub');
      if (sub) sub.innerHTML = '数据存进你自己的 GitHub Gist（secret，拿到链接可读）<br>Token 只存本机；当前不做端到端加密';
      var tip = $('.login-tip');
      if (tip) tip.innerHTML = '获取方式：GitHub → Settings → Developer settings<br>→ Personal access tokens (classic) → 只勾选 gist 权限（最小权限）';
      if ($('#login-skip')) $('#login-skip').textContent = '先离线使用，连接后自动同步';
    }

    Cloud.boot().then(function (res) {
      // 后端没配置好（例如 CloudBase 没填 env）：隐藏入口，不弹登录框
      if (res && res.enabled === false) {
        cloudConnected = false;
        if (syncBtn) syncBtn.classList.add('hidden');
        refreshMineFoot();
        return;
      }
      cloudConnected = !!res.loggedIn;
      refreshMineFoot();
      if (!res.loggedIn) {
        // Token 模式不弹窗打扰，等用户主动去 ⚙ 里连接
        if (!tokenMode) openSheet('#login-sheet');
        return;
      }
      if (isImportSyncHeld()) { applyImportSyncHold(); return; }
      doSync(false);
    });

    // 切回页面时补一次同步（30 秒节流）
    window.addEventListener('focus', function () {
      var now = Date.now();
      if (now - focusTimer < 30000) return;
      focusTimer = now;
      doSync(false);
    });
  }

  /* =========================================================
     导入导出
     ========================================================= */
  function csvEscape(v) {
    var s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportCSV() {
    var head = ['名称', '分类', '购买日期', '价格', '数量', '附加', '单位', '数量单位', '状态', '已用次数', '备注'];
    var rows = DB.items.filter(function (it) { return !it.deleted && !it.demo; }).map(function (it) {
      return [it.name, it.cat, it.purchaseDate, it.price, it.qty, it.extra || 0,
              it.lifeValue || 0, it.lifeUnit, it.status, calc(it, true).used, it.notes || ''];
    });
    var csv = '\ufeff' + [head].concat(rows).map(function (r) { return r.map(csvEscape).join(','); }).join('\n');
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '物品台账_' + todayStr() + '.csv';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    toast('已导出 CSV');
  }

  function itemKey(name, date, price, qty) {
    return [String(name).trim(), date || '', Number(price) || 0, Number(qty) || 1].join('|');
  }

  function importTextDate(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return { ok: true, value: todayStr(), empty: true };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { ok: false, value: '', reason: '日期格式应为 YYYY-MM-DD' };
    var d = parseDate(s);
    if (!d || d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) !== s) {
      return { ok: false, value: '', reason: '日期不是有效日历日' };
    }
    return { ok: true, value: s, empty: false };
  }

  function importTextNumber(v, kind) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return { ok: true, value: kind === 'qty' ? 1 : 0, empty: true };
    var intOnly = kind === 'qty' || kind === 'used';
    var re = intOnly ? /^\d+$/ : /^-?\d+(\.\d+)?$/;
    if (!re.test(s)) return { ok: false, value: 0, reason: intOnly ? '必须是整数' : '必须是数字' };
    var n = Number(s);
    if (!isFinite(n)) return { ok: false, value: 0, reason: '必须是有效数字' };
    if (kind === 'qty' && n <= 0) return { ok: false, value: 0, reason: '数量必须大于 0' };
    if (kind === 'used' && n < 0) return { ok: false, value: 0, reason: '已用次数不能为负数' };
    if ((kind === 'price' || kind === 'extra' || kind === 'life') && n < 0) {
      return { ok: false, value: 0, reason: '不能为负数' };
    }
    return { ok: true, value: n, empty: false };
  }

  function importJsonNumber(v, kind) {
    if (v == null || v === '') return { ok: true, value: kind === 'qty' ? 1 : 0, empty: true };
    if (typeof v === 'number') {
      if (!isFinite(v)) return { ok: false, value: 0, reason: '必须是有效数字' };
      if ((kind === 'qty' || kind === 'used') && Math.floor(v) !== v) return { ok: false, value: 0, reason: '必须是整数' };
      if (kind === 'qty' && v <= 0) return { ok: false, value: 0, reason: '数量必须大于 0' };
      if (kind === 'used' && v < 0) return { ok: false, value: 0, reason: '已用次数不能为负数' };
      if ((kind === 'price' || kind === 'extra' || kind === 'life') && v < 0) {
        return { ok: false, value: 0, reason: '不能为负数' };
      }
      return { ok: true, value: v, empty: false };
    }
    return importTextNumber(v, kind);
  }

  function importCloneDB(db) {
    return JSON.parse(JSON.stringify({
      items: (db && db.items) || [],
      gear: (db && db.gear) || [],
      trips: (db && db.trips) || [],
      tripGear: (db && db.tripGear) || [],
      usage: (db && db.usage) || [],
      templates: (db && db.templates) || []
    }));
  }

  function importRawSafe(key) {
    try { return { ok: true, raw: localStorage.getItem(key) }; }
    catch (e) { return { ok: false, raw: null }; }
  }

  function importMemorySignature() {
    return JSON.stringify({ db: DB, cats: CATS, outdoor: OUTDOOR_CATS || null });
  }

  function importOutdoorMap(items, cats) {
    if (OUTDOOR_CATS) {
      var out = {};
      Object.keys(OUTDOOR_CATS).forEach(function (k) { out[k] = !!OUTDOOR_CATS[k]; });
      return out;
    }
    var map = {}, total = {}, evidence = {};
    (items || []).forEach(function (it) {
      if (!it || it.deleted || !it.cat) return;
      total[it.cat] = (total[it.cat] || 0) + 1;
      if (it.gearCat || it.catalogId) evidence[it.cat] = (evidence[it.cat] || 0) + 1;
    });
    (cats || []).forEach(function (c) {
      map[c] = (c === '户外') || (total[c] > 0 && evidence[c] === total[c]);
    });
    return map;
  }

  function importNewCats(items, baseCats) {
    var out = [];
    (items || []).forEach(function (it) {
      if (!it || it.deleted) return;
      var c = String(it.cat || '').trim();
      if (!c || c === '全部分类') return;
      if (baseCats.indexOf(c) < 0 && out.indexOf(c) < 0) out.push(c);
    });
    return out;
  }

  function importGuardNow() {
    var db = importRawSafe(LS), cats = importRawSafe(LS_CATS), outdoor = importRawSafe(LS_OUTDOOR_CATS);
    if (!db.ok || !cats.ok || !outdoor.ok) return null;
    var mem;
    try { mem = importMemorySignature(); } catch (e) { return null; }
    return { dbRaw: db.raw, catsRaw: cats.raw, outdoorRaw: outdoor.raw, memSig: mem };
  }

  function importGuardMatches(guard) {
    if (!guard) return false;
    var now = importGuardNow();
    if (!now) return false;
    return now.dbRaw === guard.dbRaw && now.catsRaw === guard.catsRaw &&
      now.outdoorRaw === guard.outdoorRaw && now.memSig === guard.memSig;
  }

  function readImportText(file, onload) {
    var reader = new FileReader();
    reader.onload = function () {
      try { onload(String(reader.result || '')); }
      catch (e) { toast('导入失败，文件内容无法解析'); }
    };
    reader.onerror = function () { toast('文件读取失败，请重试'); };
    reader.onabort = function () { toast('已取消读取'); };
    try { reader.readAsText(file); }
    catch (e) { toast('文件读取失败，请重试'); }
  }

  function importPreviewNote(plan) {
    if (plan.kind === 'json') {
      var t = '导入备份会和当前数据合并，同一条记录以更新时间新的为准；这不是完整恢复，备份里没有的本机记录会保留。';
      if (plan.demoText) t += '\n' + plan.demoText;
      return t;
    }
    return '导入会按“名称 + 日期 + 价格 + 数量”跳过重复；异常行不会写入。';
  }

  function renderImportPreview(plan) {
    var isJson = plan.kind === 'json';
    $('#import-title').textContent = isJson ? '导入 JSON 备份' : '导入 CSV';
    $('#import-file').textContent = '文件：' + plan.sourceName;
    var stats = [];
    if (isJson) {
      stats.push(['资产', plan.counts.items, '条']);
      stats.push(['装备', plan.counts.gear, '件']);
      stats.push(['行程', plan.counts.trips, '个']);
      stats.push(['行程装备', plan.counts.tripGear, '条']);
      stats.push(['使用记录', plan.counts.usage, '条']);
      stats.push(['模板', plan.counts.templates, '个']);
    } else {
      stats.push(['待导入', plan.counts.items, '条']);
    }
    stats.push(['重复跳过', plan.counts.duplicates, '条']);
    stats.push(['异常', plan.invalid.length, '条']);
    stats.push(['新增分类', plan.newCats.length, '个']);
    $('#import-summary').innerHTML = stats.map(function (x) {
      return '<div class="import-stat"><b>' + x[1] + '</b><span>' + x[0] + ' · ' + x[2] + '</span></div>';
    }).join('');
    $('#import-detail').innerHTML = plan.newCats.length
      ? plan.newCats.map(function (c) { return '<span class="import-chip">新增分类：' + esc(c) + '（非户外）</span>'; }).join('')
      : '';
    var errBox = $('#import-errors');
    if (plan.invalid.length) {
      var shown = plan.invalid.slice(0, 100);
      errBox.innerHTML = shown.map(function (e) {
        return '<div class="import-err">' + esc(e.label) + '：' + esc(e.reasons.join('；')) + '</div>';
      }).join('') + (plan.invalid.length > 100
        ? '<div class="import-err"><small>还有 ' + (plan.invalid.length - 100) + ' 条未展开</small></div>' : '');
    } else {
      errBox.innerHTML = '<div class="form-tip">没有异常行。</div>';
    }
    $('#import-note').textContent = importPreviewNote(plan);
    var btn = $('#btn-import-run');
    var valid = isJson
      ? (plan.counts.items + plan.counts.gear + plan.counts.trips + plan.counts.tripGear + plan.counts.usage + plan.counts.templates)
      : plan.counts.items;
    plan.validTotal = valid;
    btn.disabled = valid <= 0;
    btn.textContent = valid <= 0 ? '没有可导入的数据' : (plan.invalid.length ? '跳过 ' + plan.invalid.length + ' 条异常并导入' : '确认导入');
  }

  function openImportPreview(plan) {
    if (!plan) return;
    pendingImportPlan = plan;
    renderImportPreview(plan);
    openSheet('#import-sheet');
    setTimeout(function () {
      var b = $('#btn-import-cancel');
      if (b) b.focus();
    }, 60);
  }

  function cancelImportPlan() {
    pendingImportPlan = null;
    closeSheet('#import-sheet');
  }

  function confirmImportPlan() {
    if (v2MigrationBlockBusinessWrite()) return;
    if (pendingImportPlan) commitImportPlan(pendingImportPlan);
  }

  function importKeySpecs() {
    return [
      { k: 'db', key: LS, user: '台账数据（gearLedger.v2）' },
      { k: 'cats', key: LS_CATS, user: '分类列表（gearLedger.cats）' },
      { k: 'outdoor', key: LS_OUTDOOR_CATS, user: '户外标记（gearLedger.outdoorCats）' }
    ];
  }

  function importReadKeyState(snapshot, newRaw, key) {
    try {
      var raw = localStorage.getItem(key);
      if (raw === snapshot) return 'old';
      if (raw === newRaw) return 'new';
      return 'unknown';
    } catch (e) { return 'unknown'; }
  }

  function importApplyDiskState(states) {
    if (v2MigrationBlockBusinessWrite()) return;
    if (states.db === 'new') {
      try {
        var raw = localStorage.getItem(LS);
        var obj = raw == null ? null : JSON.parse(raw);
        if (obj && Array.isArray(obj.items) && Array.isArray(obj.gear) && Array.isArray(obj.trips) &&
            Array.isArray(obj.tripGear) && Array.isArray(obj.usage) && Array.isArray(obj.templates)) {
          if (!STAGE3_V2_CREATE && glStage3BackupHasV2(obj)) {
            toast('恢复数据包含 v2，阶段3真实环境禁止写入；请在隔离测试环境处理');
            return;
          }
          DB = obj;
          syncDataModelMarker();
        }
      } catch (e) {}
    }
    if (states.cats === 'new') {
      try {
        var c = JSON.parse(localStorage.getItem(LS_CATS) || '[]');
        if (Array.isArray(c)) CATS = c.filter(function (x) { return typeof x === 'string' && x; });
      } catch (e) {}
    }
    if (states.outdoor === 'new') {
      try {
        var o = JSON.parse(localStorage.getItem(LS_OUTDOOR_CATS) || 'null');
        if (o && typeof o === 'object') OUTDOOR_CATS = o;
      } catch (e) {}
    }
  }

  function importWriteKeyVerified(key, value) {
    try {
      localStorage.setItem(key, value);
      return localStorage.getItem(key) === value;
    } catch (e) { return false; }
  }

  function importRestoreKeyVerified(key, raw) {
    try {
      if (raw == null) {
        localStorage.removeItem(key);
        return localStorage.getItem(key) == null;
      }
      localStorage.setItem(key, raw);
      return localStorage.getItem(key) === raw;
    } catch (e) { return false; }
  }

  function showImportRecoveryBanner(title, body) {
    var el = $('#import-recovery-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'import-recovery-banner';
      el.className = 'import-banner';
      el.setAttribute('role', 'alert');
      document.body.appendChild(el);
    }
    el.innerHTML = '<b>' + esc(title) + '</b>' + esc(body);
  }

  function hideImportRecoveryBanner() {
    var el = $('#import-recovery-banner');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function buildCsvImportPlan(text, sourceName) {
    var records = parseCSVRecords(text);
    if (records.length < 2) { toast('文件里没有可导入的数据'); return null; }
    var seen = {};
    (DB.items || []).forEach(function (it) {
      if (!it.deleted) seen[itemKey(it.name, it.purchaseDate, it.price, it.qty)] = true;
    });
    var next = importCloneDB(DB);
    var importedAt = Date.now();
    var valid = 0, duplicates = 0, invalid = [];
    var validItems = [];
    for (var i = 1; i < records.length; i++) {
      var rec = records[i], cols = rec.cells || [];
      var allEmpty = true;
      for (var a = 0; a < cols.length; a++) if (String(cols[a] == null ? '' : cols[a]).trim()) { allEmpty = false; break; }
      if (allEmpty) continue;
      var name = String(cols[0] || '').trim();
      var d = importTextDate(cols[2]);
      var p = importTextNumber(cols[3], 'price');
      var q = importTextNumber(cols[4], 'qty');
      var ex = importTextNumber(cols[5], 'extra');
      var life = importTextNumber(cols[6], 'life');
      var used = importTextNumber(cols[9], 'used');
      var reasons = [];
      if (!name) reasons.push('名称为空');
      if (!d.ok) reasons.push(d.reason);
      if (!p.ok) reasons.push('价格' + p.reason);
      if (!q.ok) reasons.push(q.reason);
      if (!ex.ok) reasons.push('附加费用' + ex.reason);
      if (!life.ok) reasons.push('计划年限' + life.reason);
      if (!used.ok) reasons.push('已用次数' + used.reason);
      if (reasons.length) { invalid.push({ label: '第 ' + rec.line + ' 行', reasons: reasons }); continue; }
      var key = itemKey(name, d.value, p.value, q.value);
      if (seen[key]) { duplicates++; continue; }
      seen[key] = true;
      var cName = String(cols[1] || '').trim() || '其他';
      var item = {
        id: uid(), name: name, cat: cName, purchaseDate: d.value,
        price: p.value, qty: q.value, extra: ex.value, lifeValue: life.value,
        lifeUnit: ['年', '月', '天'].indexOf(cols[7]) >= 0 ? cols[7] : '年',
        hasExpiry: life.value > 0,
        status: ['服役中', '预备役', '已退役'].indexOf(cols[8]) >= 0 ? cols[8] : '服役中',
        subtractResale: false, resale: 0,
        useMode: used.value > 0 ? (isOutdoorCat(cName) ? 'trip' : 'manual') : 'none',
        trackPerUse: used.value > 0, baseCount: used.value, useLog: [],
        notes: cols[10] || '', icon: '📦', order: nextTopOrder(next.items), updatedAt: importedAt
      };
      next.items.unshift(item);
      validItems.push(item);
      valid++;
    }
    ensureUsageData(next, { noSave: true });
    var newCats = importNewCats(validItems, CATS);
    var nextCats = CATS.slice();
    newCats.forEach(function (c) { nextCats.push(c); });
    var nextOutdoor = importOutdoorMap(DB.items, CATS);
    nextCats.forEach(function (c) { if (nextOutdoor[c] == null) nextOutdoor[c] = false; });
    newCats.forEach(function (c) { nextOutdoor[c] = false; });
    var guard = importGuardNow();
    if (!guard) { toast('无法读取当前本地数据'); return null; }
    return {
      kind: 'csv', sourceName: sourceName,
      counts: { items: valid, duplicates: duplicates, gear: 0, trips: 0, tripGear: 0, usage: 0, templates: 0 },
      invalid: invalid, newCats: newCats, nextDB: next, nextCats: nextCats, nextOutdoor: nextOutdoor,
      guard: guard, demoText: ''
    };
  }

  function buildBackupImportPlan(text, sourceName) {
    var data;
    try { data = JSON.parse(text); } catch (e) { toast('文件格式不对，不是备份文件'); return null; }
    if (!data || typeof data !== 'object' || (!Array.isArray(data.items) && !Array.isArray(data.gear))) {
      toast('文件里没有台账数据'); return null;
    }
    if (Number(data.dataModel || 0) > DATA_MODEL_SUPPORTED) {
      toast('备份来自更新版本的数据模型，请先升级客户端再导入');
      return null;
    }
    /* 阶段3真实环境：含任何 v2 痕迹的备份整包拒绝，不做部分导入 */
    if (!STAGE3_V2_CREATE && glStage3BackupHasV2(data)) {
      toast('当前环境禁止导入 v2 数据（阶段3真实环境只读）；请在隔离测试环境导入');
      return null;
    }
    var keys = ['items', 'gear', 'trips', 'tripGear', 'usage', 'templates'];
    for (var k = 0; k < keys.length; k++) {
      if (data[keys[k]] != null && !Array.isArray(data[keys[k]])) { toast('备份结构不完整'); return null; }
    }
    var invalid = [];
    function arr(name) { return Array.isArray(data[name]) ? data[name] : []; }
    function invalidObj(name, idx) { invalid.push({ label: name + '第 ' + idx + ' 项', reasons: ['不是有效对象'] }); }
    var items = [], gear = [], trips = [], tripGear = [], usage = [], templates = [];
    arr('items').forEach(function (x, idx) {
      if (!x || typeof x !== 'object') { invalidObj('资产', idx + 1); return; }
      var reasons = [];
      if (!x.deleted) {
        if (!String(x.name == null ? '' : x.name).trim()) reasons.push('名称为空');
        if (x.purchaseDate != null && String(x.purchaseDate).trim() !== '') {
          var d = importTextDate(x.purchaseDate); if (!d.ok) reasons.push(d.reason);
        }
        if (x.price != null && x.price !== '') { var p = importJsonNumber(x.price, 'price'); if (!p.ok) reasons.push('价格' + p.reason); }
        if (x.qty != null && x.qty !== '') { var q = importJsonNumber(x.qty, 'qty'); if (!q.ok) reasons.push(q.reason); }
        if (x.extra != null && x.extra !== '') { var ex = importJsonNumber(x.extra, 'extra'); if (!ex.ok) reasons.push('附加费用' + ex.reason); }
        if (x.lifeValue != null && x.lifeValue !== '') { var lf = importJsonNumber(x.lifeValue, 'life'); if (!lf.ok) reasons.push('计划年限' + lf.reason); }
        if (x.baseCount != null && x.baseCount !== '') { var bc = importJsonNumber(x.baseCount, 'used'); if (!bc.ok) reasons.push('已用次数' + bc.reason); }
      }
      if (reasons.length) { invalid.push({ label: '资产第 ' + (idx + 1) + ' 项', reasons: reasons }); return; }
      items.push(x);
    });
    arr('gear').forEach(function (x, idx) {
      if (!x || typeof x !== 'object') { invalidObj('装备', idx + 1); return; }
      if (!x.deleted && !String(x.name == null ? '' : x.name).trim()) {
        invalid.push({ label: '装备第 ' + (idx + 1) + ' 项', reasons: ['名称为空'] }); return;
      }
      gear.push(x);
    });
    [['trips', trips, '行程'], ['tripGear', tripGear, '行程装备'], ['usage', usage, '使用记录'], ['templates', templates, '模板']].forEach(function (d) {
      arr(d[0]).forEach(function (x, idx) {
        if (!x || typeof x !== 'object') { invalidObj(d[2], idx + 1); return; }
        d[1].push(x);
      });
    });
    var importedAt = Date.now();
    items.forEach(function (x) { if (!x.id) x.id = uid(); if (!Array.isArray(x.useLog)) x.useLog = []; fillImportedUpdatedAt(x, importedAt); });
    gear.forEach(function (x) {
      if (!x.id) x.id = newGearId();
      if (!Array.isArray(x.tags)) x.tags = [];
      if (!Array.isArray(x.specs)) x.specs = [];
      if (!Array.isArray(x.perf)) x.perf = [];
      fillImportedUpdatedAt(x, importedAt);
    });
    trips.forEach(function (x) { if (!x.id) x.id = uid(); });
    tripGear.forEach(function (x) { if (!x.id) x.id = uid(); });
    usage.forEach(function (x) { if (!x.id) x.id = uid(); });
    templates.forEach(function (x) { if (!x.id) x.id = uid(); });

    var localIds = {}, existingKeys = {};
    (DB.items || []).forEach(function (x) {
      if (!x) return;
      if (x.id) localIds[x.id] = true;
      if (x.deleted || x.demo) return;
      existingKeys[importDedupeKey(x)] = true;
    });
    var duplicates = 0;
    items = items.filter(function (x) {
      var key = importDedupeKey(x);
      if (!localIds[x.id] && existingKeys[key]) { duplicates++; return false; }
      existingKeys[key] = true;
      return true;
    });
    var base = importCloneDB(DB);
    var next = {
      items: mergeById(base.items, items), gear: mergeById(base.gear, gear),
      trips: mergeById(base.trips, trips), tripGear: mergeById(base.tripGear, tripGear),
      usage: mergeById(base.usage, usage), templates: mergeById(base.templates, templates)
    };
    var willRemoveDemo = items.some(function (x) { return x && !x.demo; });
    var demoPreview = willRemoveDemo ? collectDemoCleanup(next) : emptyDemoCleanup();
    var demoTotal = demoPreview.items.length + demoPreview.gear.length + demoPreview.usage.length;
    var demoRefs = demoPreview.refItems.length + demoPreview.refTemplateItems + demoPreview.refTripGear.length;
    var systemConflict = demoPreview.systemRefTemplates || [];
    if (willRemoveDemo && systemConflict.length) {
      var names = systemConflict.slice(0, 3).map(function (r) { return '「' + (r.tpl.name || '未命名系统模板') + '」'; }).join('、');
      var more = systemConflict.length > 3 ? ' 等 ' + systemConflict.length + ' 个系统模板' : '';
      var abortMsg = '导入已中止，数据未改动：备份中的系统模板 ' + names + more +
        ' 引用了将被物理删除的示例资产或装备（' + demoPreview.systemRefItems +
        ' 处引用）。系统模板不能修改，继续导入会留下悬空引用。请先在模板里移除这些引用，或改用用户模板后再导入。';
      if (window.alert) window.alert(abortMsg); else toast(abortMsg);
      return null;
    }
    if (willRemoveDemo) applyDemoCleanup(next, demoPreview);
    normalizeGearData(next.gear, next.items);
    ensureUsageData(next, { noSave: true });
    var newCats = importNewCats(items, CATS);
    var nextCats = CATS.slice();
    newCats.forEach(function (c) { nextCats.push(c); });
    var nextOutdoor = importOutdoorMap(DB.items, CATS);
    nextCats.forEach(function (c) { if (nextOutdoor[c] == null) nextOutdoor[c] = false; });
    newCats.forEach(function (c) { nextOutdoor[c] = false; });
    var guard = importGuardNow();
    if (!guard) { toast('无法读取当前本地数据'); return null; }
    var demoText = '';
    if (willRemoveDemo && demoTotal) {
      demoText = '备份里有真实资产，导入后会物理删除示例数据：资产 ' + demoPreview.items.length +
        ' 条、装备 ' + demoPreview.gear.length + ' 件、使用记录 ' + demoPreview.usage.length +
        ' 条；相关引用会先解绑' + (demoRefs ? '（' + demoRefs + ' 处）' : '') + '。删除后无法在应用内恢复。';
    }
    return {
      kind: 'json', sourceName: sourceName,
      counts: { items: items.length, gear: gear.length, trips: trips.length, tripGear: tripGear.length, usage: usage.length, templates: templates.length, duplicates: duplicates },
      invalid: invalid, newCats: newCats, nextDB: next, nextCats: nextCats, nextOutdoor: nextOutdoor,
      guard: guard, demoText: demoText, demoRemovedCount: willRemoveDemo ? demoTotal : 0
    };
  }

  function commitImportPlan(plan) {
    if (!plan || !plan.guard) return;
    if (window.Cloud && Cloud.status && Cloud.status() === 'syncing') {
      toast('同步进行中，请稍后再导入');
      return;
    }
    if (!importGuardMatches(plan.guard)) {
      cancelImportPlan();
      toast('数据已变化，请重新选择文件导入');
      return;
    }
    priorLocalSaveState = localSaveState;
    priorCloudBlocked = !!(window.Cloud && Cloud.isLocalSaveBlocked && Cloud.isLocalSaveBlocked());
    var priorMarker = importRawSafe(LS_IMPORT_RECOVERY);
    if (!priorMarker.ok) { toast('无法读取导入安全状态，已中止'); return; }
    var hadPriorUnsafe = priorMarker.raw != null;
    var dbRaw = importRawSafe(LS), catsRaw = importRawSafe(LS_CATS), outdoorRaw = importRawSafe(LS_OUTDOOR_CATS);
    if (!dbRaw.ok || !catsRaw.ok || !outdoorRaw.ok) { toast('无法读取当前本地数据，已中止导入'); return; }
    var snapshot = { db: dbRaw.raw, cats: catsRaw.raw, outdoor: outdoorRaw.raw };
    var newRaw;
    try {
      newRaw = {
        db: JSON.stringify(plan.nextDB),
        cats: JSON.stringify(plan.nextCats),
        outdoor: JSON.stringify(plan.nextOutdoor)
      };
    } catch (e) { toast('导入数据无法序列化，已中止'); return; }

    if (!writeImportRecoveryMarker('committing')) {
      importSyncHeld = true;
      importRecoveryUnsafe = true;
      applyImportSyncHold();
      showImportRecoveryBanner('导入安全状态未确认', '导入未开始，同步已暂停。请刷新检查或重新导入完整备份。');
      closeSheet('#import-sheet');
      pendingImportPlan = null;
      toast('无法确认导入安全状态，已暂停同步');
      return;
    }

    importSyncHeld = true;
    if (window.Cloud && Cloud.setImportSyncBlocked) Cloud.setImportSyncBlocked(true);
    if (window.Cloud && Cloud.cancelScheduledSync) Cloud.cancelScheduledSync();

    var specs = importKeySpecs();
    var values = { db: newRaw.db, cats: newRaw.cats, outdoor: newRaw.outdoor };
    var attempted = [];
    var failed = null;
    for (var i = 0; i < specs.length; i++) {
      var sp = specs[i];
      attempted.push(sp);
      if (!importWriteKeyVerified(sp.key, values[sp.k])) { failed = sp; break; }
    }

    if (failed) {
      var allRolled = true;
      for (var r = attempted.length - 1; r >= 0; r--) {
        if (!importRestoreKeyVerified(attempted[r].key, snapshot[attempted[r].k])) allRolled = false;
      }
      closeSheet('#import-sheet');
      pendingImportPlan = null;
      if (allRolled) {
        if (hadPriorUnsafe) {
          if (restoreImportRecoveryRaw(priorMarker.raw)) {
            showImportRecoveryBanner('导入失败，上次安全状态仍未恢复', '本次失败已回滚；同步继续暂停。请先导出备份，再处理上次导入状态。');
          } else {
            showImportRecoveryBanner('导入失败，安全状态无法确认', '本次失败已回滚，但安全标记恢复失败；同步已暂停，请刷新检查。');
          }
          importSyncHeld = true;
          importRecoveryUnsafe = true;
          toast('导入失败，上次安全状态仍未恢复');
        } else if (clearImportRecoveryUnsafe()) {
          importRecoveryUnsafe = false;
          importSyncHeld = false;
          hideImportRecoveryBanner();
          toast('导入失败，数据未改动');
        } else {
          showImportRecoveryBanner('导入失败，安全状态无法清除', '数据未改动，但安全标记未能清除；同步已暂停，请刷新检查。');
          toast('导入失败，数据未改动');
        }
      } else {
        var states = {
          db: importReadKeyState(snapshot.db, newRaw.db, LS),
          cats: importReadKeyState(snapshot.cats, newRaw.cats, LS_CATS),
          outdoor: importReadKeyState(snapshot.outdoor, newRaw.outdoor, LS_OUTDOOR_CATS)
        };
        importApplyDiskState(states);
        writeImportRecoveryMarker('partial', states);
        importSyncHeld = true;
        importRecoveryUnsafe = true;
        applyImportSyncHold();
        showImportRecoveryBanner('部分数据已写入', '台账、分类或户外标记可能已部分变化；同步已暂停。请先导出备份，再刷新检查。');
        if (window.alert) window.alert('部分数据已写入，涉及：' +
          specs.map(function (x) { return x.user + '（' + states[x.k] + '）'; }).join('；'));
        try { renderAssets(); renderGear(); renderTrips(); renderStats(); } catch (e) {}
        toast('部分数据已写入，同步已暂停');
      }
      return;
    }

    /* 三键全部成功：先应用内存，再失效基线。 */
    DB = plan.nextDB;
    CATS = plan.nextCats;
    OUTDOOR_CATS = plan.nextOutdoor;
    syncDataModelMarker();
    var inv = invalidateSyncBaseline('import');
    clearPendingBaselineSnapshot();
    if (inv === 'failed') {
      if (priorLocalSaveState === 'ok') markLocalWriteOk();
      writeImportRecoveryMarker('baseline');
      importSyncHeld = true;
      importRecoveryUnsafe = true;
      applyImportSyncHold();
      showImportRecoveryBanner('数据已导入本机，同步已暂停', '旧同步基线未能安全失效。请先导出备份并重新连接，恢复前不要继续同步。');
      try { renderAssets(); renderGear(); renderTrips(); renderStats(); } catch (e) {}
      closeSheet('#import-sheet');
      pendingImportPlan = null;
      toast('数据已导入本机，但同步已暂停');
      return;
    }
    if (!clearImportRecoveryUnsafe()) {
      importSyncHeld = true;
      importRecoveryUnsafe = true;
      applyImportSyncHold();
      showImportRecoveryBanner('导入安全标记未能清除', '数据已写入本机，但安全标记清除失败；同步继续暂停，请刷新检查。');
      closeSheet('#import-sheet');
      pendingImportPlan = null;
      toast('导入安全标记未能清除');
      return;
    }
    var preserve = (priorLocalSaveState !== 'ok') || priorCloudBlocked;
    var result = finishLocalSaveSuccess({ preserveExistingBlock: preserve });
    hideImportRecoveryBanner();
    clearConflictItems();
    try { renderAssets(); renderGear(); renderTrips(); renderStats(); renderMine(); } catch (e) {}
    closeSheet('#import-sheet');
    if (result && result.syncOk) {
      toast(plan.kind === 'json'
        ? ('已导入备份：物品 ' + plan.counts.items + ' 条' + (plan.counts.duplicates ? '，跳过重复 ' + plan.counts.duplicates + ' 条' : '') + '，装备 ' + plan.counts.gear + ' 件，行程 ' + plan.counts.trips + ' 条' + (plan.demoRemovedCount ? '，清理示例 ' + plan.demoRemovedCount + ' 条' : ''))
        : ('已导入 ' + plan.counts.items + ' 条' + (plan.counts.duplicates ? '，跳过重复 ' + plan.counts.duplicates + ' 条' : '')));
    } else if (preserve) {
      toast('已导入，但原有本地保存/同步阻断仍在，同步未恢复');
    } else {
      toast('已导入，但同步已暂停');
    }
    pendingImportPlan = null;
  }

  function importCSV(file) {
    readImportText(file, function (text) {
      text = text.replace(/^﻿/, '');
      var plan = buildCsvImportPlan(text, file && file.name ? file.name : 'CSV 文件');
      if (plan) openImportPreview(plan);
    });
  }

  /* 整段解析，支持引号里带换行和逗号；保留物理起始行号 */
  function parseCSVRecords(text) {
    var rows = [], row = [], cur = '', q = false, line = 1, start = 1;
    function finish() { row.push(cur); rows.push({ cells: row, line: start }); row = []; cur = ''; }
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cur += '"'; i++; }
          else q = false;
        } else if (ch === '\n') { cur += ch; line++; }
        else cur += ch;
      } else if (ch === '"') {
        q = true;
      } else if (ch === ',') {
        row.push(cur); cur = '';
      } else if (ch === '\n') {
        finish(); line++; start = line;
      } else if (ch !== '\n') {
        cur += ch;
      }
    }
    if (cur !== '' || row.length) finish();
    return rows;
  }

  /* ---------- 全量备份（JSON） ---------- */
  function buildBackupPayload() {
    return {
      app: 'gear-ledger',
      version: 4,
      dataModel: 2,
      exportedAt: new Date().toISOString(),
      items: DB.items,
      gear: DB.gear,
      trips: DB.trips,
      tripGear: DB.tripGear,
      usage: DB.usage,
      templates: DB.templates
    };
  }

  function exportBackup() {
    var data = buildBackupPayload();
    var text = JSON.stringify(data, null, 2);
    var blob = new Blob([text], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '装备台账_备份_' + todayStr() + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    toast('已导出备份');
    return text;
  }

  /* 导入去重用的指纹：名称去掉所有空格、英文转小写，再加实付总额。
     这样「Uto速干衣」和「Uto 速干衣」会被认成同一件，
     而「探拓冲锋裤 ¥118」和「探拓冲锋裤 ¥69」总额不同，仍然是两条 */
  function importDedupeKey(x) {
    if (!x) return '';
    var name = String(x.name == null ? '' : x.name).replace(/[\s\u3000]+/g, '').toLowerCase();
    var total = Math.round((Number(x.price) || 0) * (Number(x.qty) || 1) + (Number(x.extra) || 0));
    return name + '|' + total;
  }

  /* ---------- OPT-05：清理计划 ---------- */
  /* 重复项保留判据保持原样，OPT-10 再统一调整。 */
  /* ---------- OPT-10：重复项保留判据 ---------- */
  function cleanupNotesScore(x) {
    var s = String(x && x.notes != null ? x.notes : '').replace(/\s+/g, ' ').trim();
    return s ? 1 : 0;
  }

  /* Q-05：有效 usage 数（count 累加，排除 deleted/demo/owner-demo）降序 →
     有备注优先 → updatedAt 升序 → id 字典序升序。
     validUsage 由 buildCleanupPlan 从 DB.usage 现场汇总，避免缓存过期。 */
  function cleanupRetentionSort(a, b, validUsage) {
    var ua = validUsage[a.id] || 0;
    var ub = validUsage[b.id] || 0;
    if (ua !== ub) return ub - ua;

    var na = cleanupNotesScore(a);
    var nb = cleanupNotesScore(b);
    if (na !== nb) return nb - na;

    var ta = Number(a.updatedAt) || 0;
    var tb = Number(b.updatedAt) || 0;
    if (ta !== tb) return ta - tb;

    var ia = String(a.id == null ? '' : a.id);
    var ib = String(b.id == null ? '' : b.id);
    return ia < ib ? -1 : (ia > ib ? 1 : 0);
  }

  function cleanupValidUsageCounts() {
    var counts = {};
    (DB.usage || []).forEach(function (u) {
      if (!u || u.deleted || !u.assetId || usageIsDemo(u)) return;
      var n = Number(u.count);
      if (!isFinite(n) || n <= 0) return;
      counts[u.assetId] = (counts[u.assetId] || 0) + n;
    });
    return counts;
  }

  function emptyDemoCleanup() {
    return {
      items: [], gear: [], usage: [], itemIds: {}, gearIds: {},
      refItems: [], refTemplates: [], refTemplateItems: 0, refTripGear: [],
      systemRefTemplates: [], systemRefItems: 0
    };
  }

  /* 只计算“哪些示例数据要删、哪些引用要解绑”，不修改任何记录。
     usage 的 demo 判定使用 usageIsDemoIn：记录自身 demo 或所属资产 demo。 */
  function collectDemoCleanup(dbObj) {
    var items = (dbObj && dbObj.items) || [];
    var gear = (dbObj && dbObj.gear) || [];
    var usage = (dbObj && dbObj.usage) || [];
    var templates = (dbObj && dbObj.templates) || [];
    var tripGear = (dbObj && dbObj.tripGear) || [];

    var demoItems = items.filter(function (x) { return x && x.demo; });
    var demoGear = gear.filter(function (x) { return x && x.demo; });
    var demoUsage = usage.filter(function (u) { return u && usageIsDemoIn(u, items); });

    var itemIds = {}, gearIds = {};
    demoItems.forEach(function (x) { if (x.id) itemIds[x.id] = true; });
    demoGear.forEach(function (x) { if (x.id) gearIds[x.id] = true; });

    var refItems = items.filter(function (x) {
      return x && !x.deleted && !x.demo && x.catalogId && gearIds[x.catalogId];
    });

    var refTemplates = [], refTemplateItems = 0;
    var systemRefTemplates = [], systemRefItems = 0;
    templates.forEach(function (t) {
      if (!t || t.deleted) return;
      var refs = [];
      (t.items || []).forEach(function (it) {
        if (!it) return;
        if ((it.gearId && gearIds[it.gearId]) || (it.assetId && itemIds[it.assetId])) refs.push(it);
      });
      if (!refs.length) return;
      if (t.system) {
        /* 系统模板只读：不能解绑，只能把冲突交给调用方中止/提示。 */
        systemRefTemplates.push({ tpl: t, items: refs });
        systemRefItems += refs.length;
      } else {
        refTemplates.push({ tpl: t, items: refs });
        refTemplateItems += refs.length;
      }
    });

    var refTripGear = tripGear.filter(function (g) {
      return g && !g.deleted && g.assetId && itemIds[g.assetId];
    });

    return {
      items: demoItems, gear: demoGear, usage: demoUsage,
      itemIds: itemIds, gearIds: gearIds,
      refItems: refItems, refTemplates: refTemplates,
      refTemplateItems: refTemplateItems, refTripGear: refTripGear,
      systemRefTemplates: systemRefTemplates, systemRefItems: systemRefItems
    };
  }

  /* 执行示例数据清理：先解绑引用，再物理移除 demo。
     被修改的真实资产/用户模板/tripGear 都推进 updatedAt，避免同步时被旧版本覆盖。 */
  function applyDemoCleanup(dbObj, plan) {
    var now = Date.now();
    (plan.refItems || []).forEach(function (it) {
      if (it.catalogId && plan.gearIds[it.catalogId]) it.catalogId = null;
      it.updatedAt = now;
    });
    (plan.refTemplates || []).forEach(function (r) {
      (r.items || []).forEach(function (it) {
        if (it.gearId && plan.gearIds[it.gearId]) it.gearId = '';
        if (it.assetId && plan.itemIds[it.assetId]) it.assetId = '';
      });
      r.tpl.updatedAt = now;
    });
    (plan.refTripGear || []).forEach(function (g) {
      if (g.assetId && plan.itemIds[g.assetId]) g.assetId = '';
      g.updatedAt = now;
    });

    var demoUsageIds = {};
    (plan.usage || []).forEach(function (u) { if (u && u.id) demoUsageIds[u.id] = true; });
    var demoUsage = plan.usage || [];

    if ((plan.items || []).length) {
      dbObj.items = (dbObj.items || []).filter(function (x) { return !x || !x.demo; });
    }
    if ((plan.gear || []).length) {
      dbObj.gear = (dbObj.gear || []).filter(function (x) { return !x || !x.demo; });
    }
    if (demoUsage.length) {
      dbObj.usage = (dbObj.usage || []).filter(function (u) {
        if (!u) return false;
        if (u.demo) return false;
        if (u.id && demoUsageIds[u.id]) return false;
        if (!u.id && demoUsage.indexOf(u) >= 0) return false;
        return true;
      });
    }

    return {
      items: (plan.items || []).length,
      gear: (plan.gear || []).length,
      usage: demoUsage.length,
      refs: (plan.refItems || []).length + (plan.refTemplateItems || 0) + (plan.refTripGear || []).length
    };
  }

  function countLiveRecords(list) {
    return (list || []).filter(function (x) { return x && !x.deleted; }).length;
  }

  function buildCleanupPlan() {
    var groups = {};
    (DB.items || []).forEach(function (x) {
      if (!x || x.deleted || x.demo) return;
      var k = importDedupeKey(x);
      (groups[k] = groups[k] || []).push(x);
    });
    var dupGroups = Object.keys(groups).filter(function (k) { return groups[k].length > 1; });
    var validUsage = cleanupValidUsageCounts();
    var dupItems = [];
    dupGroups.forEach(function (k) {
      var list = groups[k].slice().sort(function (a, b) {
        return cleanupRetentionSort(a, b, validUsage);
      });
      dupItems = dupItems.concat(list.slice(1));
    });
    var dupIds = {};
    dupItems.forEach(function (x) { if (x.id) dupIds[x.id] = true; });

    /* 与现状一致：只有台账里已有真实资产时，才提供示例/失效记录清理。 */
    var hasReal = hasRealData();
    var demo = hasReal ? collectDemoCleanup(DB) : emptyDemoCleanup();
    demo.refItems = (demo.refItems || []).filter(function (x) { return !dupIds[x.id]; });

    /* Q-14：只有资产 id 确实不存在才算真孤儿；
       资产已软删除时 usage 仍保留，不能当孤儿清理。 */
    var liveIds = {};
    (DB.items || []).forEach(function (x) { if (x && x.id) liveIds[x.id] = true; });
    var orphanUsage = [];
    if (hasReal) {
      (DB.usage || []).forEach(function (u) {
        if (!u || u.deleted || usageIsDemoIn(u, DB.items)) return;
        if (u.assetId && !liveIds[u.assetId]) orphanUsage.push(u);
      });
    }

    var plan = {
      totals: {
        items: countLiveRecords(DB.items),
        gear: countLiveRecords(DB.gear),
        trips: countLiveRecords(DB.trips),
        tripGear: countLiveRecords(DB.tripGear),
        usage: countLiveRecords(DB.usage),
        templates: countLiveRecords(DB.templates)
      },
      dupItems: dupItems,
      demo: demo,
      orphanUsage: orphanUsage,
      systemConflict: demo.systemRefTemplates || []
    };
    plan.blockedBySystemTemplates = plan.systemConflict.length > 0;
    plan.hasAction = !!(plan.dupItems.length || plan.demo.items.length || plan.demo.gear.length ||
      plan.demo.usage.length || plan.orphanUsage.length || plan.demo.refItems.length ||
      plan.demo.refTripGear.length || plan.demo.refTemplateItems);
    return plan;
  }

  function cleanupPlanSignature(plan) {
    function ids(list) {
      return (list || []).map(function (x) { return x && x.id ? x.id : ''; }).sort().join(',');
    }
    var tpl = (plan.demo.refTemplates || []).map(function (r) {
      return (r.tpl.id || '') + ':' + ids(r.items);
    }).sort().join(';');
    return [
      plan.dupItems.length, plan.demo.items.length, plan.demo.gear.length,
      plan.demo.usage.length, plan.orphanUsage.length, plan.demo.refItems.length,
      plan.demo.refTripGear.length, plan.demo.refTemplateItems,
      ids(plan.dupItems), ids(plan.demo.items), ids(plan.demo.gear), ids(plan.demo.usage),
      ids(plan.orphanUsage), ids(plan.demo.refItems), ids(plan.demo.refTripGear), tpl
    ].join('|');
  }

  function cleanActionText(plan, key) {
    var parts = [];
    if (key === 'items') {
      if (plan.demo.items.length) parts.push('<span class="hard">示例 ' + plan.demo.items.length + ' 条物理删除</span>');
      if (plan.dupItems.length) parts.push('<span class="soft">重复 ' + plan.dupItems.length + ' 条软删除</span>');
      if (plan.demo.refItems.length) parts.push('解绑 ' + plan.demo.refItems.length + ' 条资产记录中的装备引用');
    } else if (key === 'gear') {
      if (plan.demo.gear.length) parts.push('<span class="hard">示例 ' + plan.demo.gear.length + ' 件物理删除</span>');
    } else if (key === 'tripGear') {
      if (plan.demo.refTripGear.length) parts.push('解绑 ' + plan.demo.refTripGear.length + ' 条记录中的资产引用');
    } else if (key === 'usage') {
      if (plan.demo.usage.length) parts.push('<span class="hard">示例 ' + plan.demo.usage.length + ' 条物理删除</span>');
      if (plan.orphanUsage.length) parts.push('<span class="soft">失效 ' + plan.orphanUsage.length + ' 条软删除</span>');
    } else if (key === 'templates') {
      if (plan.demo.refTemplateItems) {
        parts.push('解绑 ' + plan.demo.refTemplateItems + ' 项引用（涉及 ' + plan.demo.refTemplates.length + ' 个模板）');
      }
    }
    return parts.length ? parts.join('；') : '<span class="keep">不改动</span>';
  }

  function renderCleanSheet(plan) {
    var rows = [
      { k: 'items', t: '资产', u: '条' }, { k: 'gear', t: '装备', u: '件' },
      { k: 'trips', t: '行程', u: '个' }, { k: 'tripGear', t: '行程装备', u: '条' },
      { k: 'usage', t: '使用记录', u: '条' }, { k: 'templates', t: '模板', u: '个' }
    ];
    var html = '<div class="clean-row head"><span>类别</span><span class="num">现有</span><span>本次处理</span></div>';
    rows.forEach(function (r) {
      html += '<div class="clean-row"><b>' + r.t + '</b>' +
        '<span class="num">' + plan.totals[r.k] + ' <small>' + r.u + '</small></span>' +
        '<span class="act">' + cleanActionText(plan, r.k) + '</span></div>';
    });
    var box = $('#clean-table');
    if (box) box.innerHTML = html;
    var sub = $('#clean-summary');
    if (sub) sub.textContent = '本应用没有回收站。请确认以下清理范围：';
    var unit = $('#clean-unit-note');
    if (unit) {
      unit.textContent = '现有数量按未删除记录计：资产/行程装备/使用记录为条，装备为件，行程/模板为个。解绑数量是引用数；模板行括号内是涉及的模板数。';
    }
    var note = $('#clean-note');
    if (note) {
      note.textContent = '重复项会被软删除：界面不再显示，但记录仍在本机，并会同步到其他设备。示例数据会被物理删除：本应用内无法恢复。需要留底，请先到「我的 → 导出备份」；导出的是外部文件，需要手动合并导入，不是应用内回滚或恢复功能。';
    }
  }

  var cleanupPlan = null;

  function systemTemplateConflictText(plan) {
    var list = (plan.systemConflict || []).map(function (r) {
      return '「' + (r.tpl.name || '未命名系统模板') + '」' + r.items.length + ' 处引用';
    }).join('、');
    return '清理已中止，数据未改动：系统模板 ' + list +
      ' 引用了将被物理删除的示例资产或装备。系统模板只读，请先移除这些引用或改用用户模板，再执行清理。';
  }

  function openCleanSheet() {
    var plan = buildCleanupPlan();
    if (plan.blockedBySystemTemplates) {
      cleanupPlan = null;
      var blockMsg = systemTemplateConflictText(plan);
      if (window.alert) window.alert(blockMsg); else toast(blockMsg);
      return;
    }
    if (!plan.hasAction) {
      toast('没有发现重复物品、示例数据或失效记录');
      return;
    }
    cleanupPlan = plan;
    renderCleanSheet(plan);
    openSheet('#clean-sheet');
    setTimeout(function () {
      var btn = $('#btn-clean-cancel');
      if (btn) btn.focus();
    }, 60);
  }

  function confirmCleanSheet() {
    if (!cleanupPlan) return;
    var fresh = buildCleanupPlan();
    if (fresh.blockedBySystemTemplates) {
      cleanupPlan = null;
      closeSheet('#clean-sheet');
      var blockMsg = systemTemplateConflictText(fresh);
      if (window.alert) window.alert(blockMsg); else toast(blockMsg);
      return;
    }
    if (!fresh.hasAction) {
      cleanupPlan = null;
      closeSheet('#clean-sheet');
      toast('没有发现重复物品、示例数据或失效记录');
      return;
    }
    if (cleanupPlanSignature(fresh) !== cleanupPlanSignature(cleanupPlan)) {
      cleanupPlan = fresh;
      renderCleanSheet(fresh);
      toast('数据有变化，已更新清理数量，请再确认');
      return;
    }

    var plan = fresh;
    applyCleanupPlan(plan);
    cleanupPlan = null;
    closeSheet('#clean-sheet');
    renderAssets(); renderGear(); renderTrips(); renderStats(); renderUsage(); renderTemplates();

    var parts = [];
    if (plan.dupItems.length) parts.push('重复 ' + plan.dupItems.length + ' 条');
    var demoTotal = plan.demo.items.length + plan.demo.gear.length + plan.demo.usage.length;
    if (demoTotal) parts.push('示例 ' + demoTotal + ' 条');
    if (plan.orphanUsage.length) parts.push('失效记录 ' + plan.orphanUsage.length + ' 条');
    var refTotal = plan.demo.refItems.length + plan.demo.refTemplateItems + plan.demo.refTripGear.length;
    if (refTotal) parts.push('解绑引用 ' + refTotal + ' 处');
    toastIfSaved('已清理：' + parts.join('，'));
  }

  function applyCleanupPlan(plan) {
    if (v2MigrationBlockBusinessWrite()) return false;
    if (plan.blockedBySystemTemplates) return false;
    var now = Date.now();
    applyDemoCleanup(DB, plan.demo);
    plan.dupItems.forEach(function (x) { x.deleted = true; x.updatedAt = now; });
    plan.orphanUsage.forEach(function (u) { u.deleted = true; u.updatedAt = now; });
    saveAll();
    return true;
  }

  /* F-01：导入时只补缺失/无效的 updatedAt，保留已有合法值。
     合法值包括正数时间戳和纯数字字符串；不修改记录的其他字段。 */
  function fillImportedUpdatedAt(rec, fallback) {
    if (!rec || typeof rec !== 'object') return;
    var v = rec.updatedAt;
    if (typeof v === 'number' && isFinite(v) && v > 0) return;
    if (typeof v === 'string' && /^\d+$/.test(v) && Number(v) > 0) return;
    rec.updatedAt = fallback || Date.now();
  }

  function importBackup(file) {
    if (v2MigrationBlockBusinessWrite()) return;
    readImportText(file, function (text) {
      var plan = buildBackupImportPlan(text, file && file.name ? file.name : 'JSON 备份');
      if (plan) openImportPreview(plan);
    });
  }

  function openMenu() {
    var cloudBtns = '';
    var syncInfo = '';
    if (window.Cloud && Cloud.enabled()) {
      var gistMode = !!(Cloud.provider && Cloud.provider() === 'gist');
      syncInfo = '<div class="menu-meta">' +
        (cloudConnected ? '上次同步：' + fmtSyncTime(getLastSync()) : '还没连接云同步') +
        (gistMode ? '<br>Token 只存本机；断开不会删除远端 Gist；当前不做端到端加密。' : '') +
        '</div>';
      if (cloudConnected) {
        cloudBtns =
          '<button class="btn-main ghost" data-menu="sync">立即同步</button>' +
          '<button class="btn-main ghost" data-menu="logout">断开云同步</button>';
      } else {
        cloudBtns = '<button class="btn-main ghost" data-menu="connect">连接云同步</button>';
      }
    }
    var el = document.createElement('div');
    el.className = 'sheet open';
    el.id = 'menu-sheet';
    el.innerHTML =
      '<div class="sheet-panel" style="height:auto;max-height:90vh;overflow-y:auto;border-radius:20px 20px 0 0;margin-top:auto">' +
        '<div class="sheet-head"><span style="width:44px"></span><strong>更多</strong>' +
        '<button class="icon-btn" data-menu-close>✕</button></div>' +
        '<div style="padding:14px 14px calc(22px + var(--safe-b));display:flex;flex-direction:column;gap:10px">' +
          syncInfo +
          cloudBtns +
          '<button class="btn-main ghost" data-menu="backup">导出备份（JSON）</button>' +
          '<button class="btn-main ghost" data-menu="restore">导入备份（JSON）</button>' +
          '<button class="btn-main ghost" data-menu="import">导入 CSV</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(el);
    // 点遮罩关闭
    el.addEventListener('click', function (e) {
      if (e.target === el) el.remove();
    });
  }

  /* =========================================================
     行程
     ========================================================= */
  function tripById(id) {
    return (DB.trips || []).find(function (t) { return t && t.id === id && !t.deleted; }) || null;
  }
  function tripGearOf(tripId) {
    return (DB.tripGear || []).filter(function (g) {
      return g && !g.deleted && g.tripId === tripId;
    });
  }
  function tripGearFor(tripId, assetId) {
    return tripGearOf(tripId).find(function (g) { return g.assetId === assetId; }) || null;
  }
  function usageForTrip(tripId) {
    return (DB.usage || []).filter(function (u) {
      return u && !u.deleted && u.tripId === tripId;
    });
  }
  function assetById(id) {
    return (DB.items || []).find(function (it) { return it && it.id === id; }) || null;
  }
  function assetWeightOf(it) {
    if (!it) return 0;
    if (Number(it.weight)) return Number(it.weight);
    if (it.catalogId) {
      var g = (DB.gear || []).find(function (x) { return x.id === it.catalogId && !x.deleted; });
      if (g && Number(g.weight)) return Number(g.weight);
    }
    return 0;
  }
  function tripWeight(tripId, plannedOnly) {
    return tripGearOf(tripId).filter(function (g) {
      return !plannedOnly || g.planned;
    }).reduce(function (sum, g) {
      return sum + assetWeightOf(assetById(g.assetId));
    }, 0);
  }
  function shortDate(s) {
    var d = parseDate(s);
    if (!d) return '—';
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
  }
  function tripDatesText(t) {
    if (!t) return '—';
    if (t.startDate === t.endDate) return shortDate(t.startDate);
    return shortDate(t.startDate) + ' – ' + shortDate(t.endDate);
  }
  function tripDayCount(t) {
    return diffDays(t.startDate, t.endDate) + 1;
  }
  function costText(v, pending) {
    if (pending) return '待完成';
    if (v == null) return '数据不足';
    return cash(v);
  }
  function tripCost(t) {
    if (!t) {
      return { gear: null, extra: 0, total: null, per: null, missing: true, used: 0, pending: false, model: 1 };
    }
    var stage3Model = glStage3TripModel(t.costModel);
    /* 未知模型只读，不错误降级为 v1 */
    if (stage3Model === 99) {
      return {
        model: 99, gear: null, extra: 0, total: null, per: null,
        missing: true, used: 0, pending: false, complete: false,
        gearCents: 0, expenseCents: 0, totalCents: null, knownTotalCents: 0,
        missingGearCount: 0, expenseCount: 0, memberCount: 0,
        byCategory: { gear: 0, transport: 0, lodging: 0, food: 0, other: 0 },
        byPerson: {}, individualTotalCents: 0, multiBearerTotalCents: 0,
        multiBearerItemCount: 0, allAverageCents: null,
        warnings: ['unknown_model'], invalidExpenses: [], invalidExpenseCents: 0
      };
    }
    /* 阶段2：v2 走整数分聚合；v1 保持原有浮点公式 */
    if (stage3Model === 2) {
      try {
        return glV2Compute(t, tripGearOf(t.id), {
          getUseMode: function (assetId) {
            var asset = assetById(assetId);
            return asset ? useModeOf(asset) : 'trip';
          }
        });
      } catch (e) {
        return {
          model: 2, gear: 0, extra: 0, total: null, per: null,
          missing: true, used: 0, pending: t.status !== '已完成',
          gearCents: 0, expenseCents: 0, totalCents: null, knownTotalCents: 0,
          complete: false, missingGearCount: 0, expenseCount: 0,
          memberCount: Array.isArray(t.members) ? t.members.length : 0,
          byCategory: { gear: 0, transport: 0, lodging: 0, food: 0, other: 0 },
          byPerson: {}, individualTotalCents: 0, multiBearerTotalCents: 0,
          multiBearerItemCount: 0, allAverageCents: null,
          warnings: ['compute_error'], invalidExpenses: [], invalidExpenseCents: 0
        };
      }
    }
    var gear = 0, missing = false, used = 0;
    tripGearOf(t.id).forEach(function (g) {
      if (!g.actualUse) return;
      var it = assetById(g.assetId);
      var uc = unitCostOf(it);
      if (uc == null) { missing = true; }
      else { gear += uc; used++; }
    });
    var extra = num(t.transportCost) + num(t.lodgingCost) + num(t.otherCost);
    var total = missing ? null : gear + extra;
    var companions = Number(t.companions) || 0;
    var per = (companions > 0 && total != null) ? total / companions : null;
    return {
      gear: missing ? null : gear,
      extra: extra,
      total: total,
      per: per,
      missing: missing,
      used: used,
      pending: t.status !== '已完成',
      model: 1
    };
  }

  /* ---------- 阶段2：v2 原子提交与快照 ---------- */
  /* 在临时 usage 列表上调用现有 unitCostOf，保证“先写 usage、清缓存、再算单次成本” */
  function v2ResolveUnitCents(assetId, usageList) {
    var prev = DB.usage;
    DB.usage = usageList;
    usageCountCache = null;
    usageRealCountCache = null;
    try {
      var it = assetById(assetId);
      var uc = unitCostOf(it);
      return uc == null ? null : Math.round(uc * 100);
    } finally {
      DB.usage = prev;
      usageCountCache = null;
      usageRealCountCache = null;
    }
  }

  /* 副本修改 → 一次 saveAll → 失败恢复；v2 的完成/取消/删除 usage/移除装备共用 */
  function v2CommitChange(mutator) {
    if (!STAGE3_V2_CREATE && !v2MigrationWriteActive) {
      toast('真实环境阶段3禁止写入 v2 数据；请在隔离测试环境操作');
      return false;
    }
    var original = DB;
    var result = glV2ApplyAtomic(DB, mutator, function (next) {
      DB = next;
      usageCountCache = null;
      usageRealCountCache = null;
      return saveAll();
    });
    if (result.ok) return true;
    DB = original;
    usageCountCache = null;
    usageRealCountCache = null;
    try {
      renderTrips();
      renderStats();
      if ($('#trip-sheet') && $('#trip-sheet').classList.contains('open')) renderTripDetail();
    } catch (e) {}
    if (result.error === 'save_failed') toast('保存失败，已恢复');
    else toast('保存失败，已恢复：' + (result.error && result.error.message ? result.error.message : '数据校验未通过'));
    return false;
  }

  /* 把完成计划写回副本 DB：替换 trip、同 id 装备和整份 usage */
  function v2ApplyTripPlan(next, tripId, plan) {
    var idx = -1;
    for (var i = 0; i < (next.trips || []).length; i++) {
      if (next.trips[i] && next.trips[i].id === tripId) { idx = i; break; }
    }
    if (idx < 0) throw new Error('行程不存在');
    next.trips[idx] = plan.trip;
    var byId = {};
    (plan.gears || []).forEach(function (g) { if (g && g.id) byId[g.id] = g; });
    next.tripGear = (next.tripGear || []).map(function (g) {
      return g && byId[g.id] ? byId[g.id] : g;
    });
    (plan.gears || []).forEach(function (g) {
      if (!g || !g.id) return;
      var found = false;
      for (var j = 0; j < next.tripGear.length; j++) {
        if (next.tripGear[j] && next.tripGear[j].id === g.id) { found = true; break; }
      }
      if (!found) next.tripGear.push(g);
    });
    next.usage = plan.usage || next.usage;
  }

  function filteredTrips() {
    return (DB.trips || []).filter(function (t) {
      if (!t || t.deleted) return false;
      if (state.tripStatus !== '全部' && t.status !== state.tripStatus) return false;
      return true;
    }).sort(function (a, b) {
      return String(b.startDate || '').localeCompare(String(a.startDate || '')) ||
        (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  function renderTrips() {
    $$('[data-tripsub]').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-tripsub') === state.tripSub);
    });
    var panels = {
      trips: $('#trip-panel-trips'),
      usage: $('#trip-panel-usage'),
      templates: $('#trip-panel-templates')
    };
    Object.keys(panels).forEach(function (k) {
      if (panels[k]) panels[k].classList.toggle('hidden', k !== state.tripSub);
    });
    if (state.tripSub === 'usage') renderUsage();
    else if (state.tripSub === 'templates') renderTemplates();
    else renderTripList();
  }

  function renderTripList() {
    var box = $('#trip-list');
    if (!box) return;
    var chips = ['全部'].concat(TRIP_STATUSES).map(function (s) {
      return '<button class="chip ' + (state.tripStatus === s ? 'on' : '') +
        '" data-tripstatus="' + s + '">' + s + '</button>';
    }).join('');
    var chipsBox = $('#trip-chips');
    if (chipsBox) {
      chipsBox.innerHTML = chips;
      syncChips(chipsBox);
    }

    var list = filteredTrips();
    box.innerHTML = list.map(function (t) {
      var tc = tripCost(t);
      var gearCount = tripGearOf(t.id).length;
      var weight = tripWeight(t.id);
      var cost = tc.pending ? '待核算' : (tc.total == null ? '数据不足' : cash(tc.total));
      return '<article class="trip-card status-' + (TRIP_STATUS_CLASS[t.status] || 'plan') + '" data-trip="' + t.id + '">' +
        '<div class="trip-card-top">' +
          '<span class="trip-card-ico">' + (TRIP_TYPE_ICON[t.type] || '🥾') + '</span>' +
          '<div class="trip-card-main">' +
            '<h3>' + esc(t.name) + '</h3>' +
            '<p>' + tripDatesText(t) + ' · ' + esc(t.type) + '</p>' +
          '</div>' +
          '<span class="trip-status ' + (TRIP_STATUS_CLASS[t.status] || 'plan') + '">' + esc(t.status) + '</span>' +
        '</div>' +
        '<div class="trip-card-foot">' +
          '<span>🎒 ' + gearCount + ' 件' + (weight ? ' · ' + fmtWeight(weight) : '') + '</span>' +
          '<span>总成本 <b>' + cost + '</b></span>' +
        '</div>' +
      '</article>';
    }).join('');

    var empty = $('#trip-empty');
    if (empty) {
      var phoneLayout = window.matchMedia && window.matchMedia('(max-width: 699px)').matches;
      empty.classList.toggle('hidden', list.length > 0);
      empty.innerHTML = '<div class="empty-ico">🥾</div>' +
        '<p>' + ((DB.trips || []).some(function (t) { return t && !t.deleted; }) ? '这个状态没有行程' : '还没有行程') + '</p>' +
        '<span>' + (state.tripStatus !== '全部'
          ? '换个状态看看，或新建一次出行'
          : (phoneLayout ? '点下面的「新建行程」，把下一次出门记下来' : '点右上角的「新建行程」，把下一次出门记下来')) + '</span>';
    }
  }

  function setTripEditorMode(v2) {
    var companionsRow = $('#trip-companions-row');
    if (companionsRow) companionsRow.classList.toggle('hidden', !!v2);
    var costSection = $('#trip-cost-section');
    if (costSection) costSection.classList.toggle('hidden', !!v2);
    var costCard = $('#trip-cost-card');
    if (costCard) costCard.classList.toggle('hidden', !!v2);
    var note = $('#trip-v2-note');
    if (note) note.classList.toggle('hidden', !v2);
  }

  function openTripEditor(t) {
    var model = t ? glStage3TripModel(t.costModel) : (STAGE3_V2_CREATE ? 2 : 1);
    if (v2MigrationBlockLegacy(t)) return;
    if (model === 99) {
      toast('此行程来自更新版本，请升级客户端后再编辑');
      return;
    }
    state.tripEditingId = t ? t.id : null;
    var f = $('#trip-form');
    if (!f) return;
    var el = f.elements;
    el.type.innerHTML = TRIP_TYPES.map(function (x) { return '<option>' + x + '</option>'; }).join('');
    el.status.innerHTML = TRIP_STATUSES.map(function (x) { return '<option>' + x + '</option>'; }).join('');
    $('#trip-editor-title').textContent = t ? '编辑行程' : '新建行程';
    el.name.value = t ? t.name : '';
    el.startDate.value = t ? t.startDate : todayStr();
    el.endDate.value = t ? t.endDate : todayStr();
    el.type.value = t ? t.type : TRIP_TYPES[0];
    el.status.value = t ? t.status : '计划中';
    el.companions.value = t && t.companions ? t.companions : '';
    el.location.value = t ? (t.location || '') : '';
    el.route.value = t ? (t.route || '') : '';
    el.weather.value = t ? (t.weather || '') : '';
    el.transport.value = t ? (t.transport || '') : '';
    el.transportCost.value = t && t.transportCost ? t.transportCost : '';
    el.lodging.value = t ? (t.lodging || '') : '';
    el.lodgingCost.value = t && t.lodgingCost ? t.lodgingCost : '';
    el.otherCost.value = t && t.otherCost ? t.otherCost : '';
    el.notes.value = t ? (t.notes || '') : '';
    renderTripTemplateHint(t ? false : true);
    setTripEditorMode(model === 2);
    openSheet('#trip-editor-sheet');
  }

  function renderTripTemplateHint(defaultChecked) {
    var f = $('#trip-form');
    if (!f) return;
    var sec = $('#trip-template-sec');
    var card = $('#trip-template-card');
    var sel = f.elements.templateId;
    var type = f.elements.type.value;
    var list = (DB.templates || []).filter(function (t) {
      return t && !t.deleted && t.tripType === type;
    });
    if (!list.length) {
      if (sec) sec.classList.add('hidden');
      if (card) card.classList.add('hidden');
      f.elements.applyTemplate.checked = false;
      sel.innerHTML = '';
      return;
    }
    if (sec) sec.classList.remove('hidden');
    if (card) card.classList.remove('hidden');
    var keep = sel.value;
    sel.innerHTML = list.map(function (t) {
      return '<option value="' + t.id + '">' + esc(t.name) + (t.system ? ' · 系统预置' : '') + '</option>';
    }).join('');
    if (list.some(function (t) { return t.id === keep; })) sel.value = keep;
    f.elements.applyTemplate.checked = defaultChecked !== false;
    var tip = $('#trip-template-tip');
    if (tip) {
      tip.textContent = defaultChecked === false
        ? '套用后会补充模板里的物品，已经添加过的不会重复。'
        : '保存后会按模板生成清单；没匹配到资产的物品会提示你。';
    }
  }

  /* 阶段3 B1：在 staged DB 上套模板，避免提前改全局 DB */
  function applyTemplateToTripTo(next, trip, tpl) {
    var now = Date.now();
    var misses = [], added = 0;
    if (!Array.isArray(next.tripGear)) next.tripGear = [];
    (tpl.items || []).forEach(function (item) {
      var asset = templateResolveAsset(item);
      if (!asset) {
        if (item.name) misses.push(item.name);
        return;
      }
      var exists = next.tripGear.some(function (g) {
        return g && !g.deleted && g.tripId === trip.id && g.assetId === asset.id;
      });
      if (exists) return;
      var gear = {
        id: uid(),
        tripId: trip.id,
        assetId: asset.id,
        assetName: asset.name,
        source: '模板带入',
        planned: !!item.required,
        actualCarry: null,
        actualUse: null,
        useIncrement: 1,
        notes: item.notes || '',
        updatedAt: now,
        deleted: false
      };
      if (trip.costModel === 2) {
        glV2NormalizeGear(gear, trip.members, { uid: uid, now: now });
      }
      next.tripGear.push(gear);
      added++;
    });
    trip.templateMisses = misses;
    trip.templateAdded = added;
    trip.updatedAt = now;
    return { added: added, misses: misses };
  }

  /* 阶段3 B1：新建/编辑 v2 行程。门禁只决定新建；已有 v2 路由不受门禁影响 */
  function saveTripEditorV2(e, existing) {
    e.preventDefault();
    var f = $('#trip-form');
    if (!f) return;
    var el = f.elements;
    var name = String(el.name.value || '').trim();
    var start = el.startDate.value;
    var end = el.endDate.value;
    if (!name) { toast('请填写行程名称'); el.name.focus(); return; }
    if (!start || !end) { toast('请选择出发和返回日期'); return; }
    if (end < start) { toast('返回日期不能早于出发日期'); return; }

    var prevStatus = existing ? existing.status : '计划中';
    var selectedStatus = el.status.value;
    var needConfirm = false;
    if (existing && prevStatus === '已完成' && selectedStatus !== '已完成' &&
        usageForTrip(existing.id).length) {
      if (!window.confirm('改成未完成不会自动删除已经生成的使用记录。需要撤销请在行程详情里操作。继续吗？')) return;
    }
    if (selectedStatus === '已完成' && prevStatus !== '已完成') {
      selectedStatus = '进行中';
      needConfirm = true;
    }
    var rollbackCancel = false;
    if (existing && selectedStatus === '已取消' && prevStatus !== '已取消' &&
        usageForTrip(existing.id).length) {
      if (window.confirm('这个行程已经生成过使用记录，要一起回滚吗？')) rollbackCancel = true;
    }

    var now = Date.now();
    var apply = el.applyTemplate && el.applyTemplate.checked;
    var tpl = (apply && el.templateId.value)
      ? (DB.templates || []).find(function (x) { return x.id === el.templateId.value && !x.deleted; })
      : null;
    var newTripId = '';
    var isNew = !existing;
    var ok = v2CommitChange(function (next) {
      var trip;
      if (isNew) {
        trip = glStage3NewTrip({
          uid: uid,
          now: now,
          name: name,
          type: el.type.value,
          status: selectedStatus,
          startDate: start,
          endDate: end,
          location: String(el.location.value || '').trim(),
          route: String(el.route.value || '').trim(),
          weather: String(el.weather.value || '').trim(),
          notes: String(el.notes.value || '').trim()
        });
        next.trips.unshift(trip);
        newTripId = trip.id;
      } else {
        trip = null;
        for (var i = 0; i < (next.trips || []).length; i++) {
          if (next.trips[i] && next.trips[i].id === existing.id) { trip = next.trips[i]; break; }
        }
        if (!trip) throw new Error('行程不存在');
        trip.name = name;
        trip.startDate = start;
        trip.endDate = end;
        trip.type = el.type.value;
        trip.location = String(el.location.value || '').trim();
        trip.route = String(el.route.value || '').trim();
        trip.weather = String(el.weather.value || '').trim();
        trip.notes = String(el.notes.value || '').trim();
        trip.status = selectedStatus;
        trip.companions = Array.isArray(trip.members) ? trip.members.length : 1;
        trip.updatedAt = now;
      }
      if (tpl) applyTemplateToTripTo(next, trip, tpl);
      if (rollbackCancel) {
        (next.usage || []).forEach(function (u) {
          if (u && !u.deleted && u.tripId === trip.id) {
            u.deleted = true;
            u.updatedAt = now;
          }
        });
        (next.tripGear || []).forEach(function (g) {
          if (g && !g.deleted && g.tripId === trip.id) {
            g.actualUse = false;
            g.updatedAt = now;
          }
        });
      }
    });
    if (!ok) return;
    var finalId = newTripId || (existing ? existing.id : '');
    closeSheet('#trip-editor-sheet');
    renderTrips();
    renderStats();
    if (finalId) openTrip(finalId);
    if (needConfirm && finalId) openTripConfirm(finalId);
  }

  function saveTripEditor(e) {
    e.preventDefault();
    if (v2MigrationBlockBusinessWrite()) return;
    var stage3Existing = state.tripEditingId
      ? (DB.trips || []).find(function (t) { return t.id === state.tripEditingId; })
      : null;
    var stage3Model = stage3Existing
      ? glStage3TripModel(stage3Existing.costModel)
      : (STAGE3_V2_CREATE ? 2 : 1);
    if (stage3Existing && stage3Model === 99) {
      toast('此行程来自更新版本，请升级客户端后再保存');
      return;
    }
    if (v2MigrationBlockLegacy(stage3Existing)) return;
    if (stage3Model === 2) {
      saveTripEditorV2(e, stage3Existing);
      return;
    }
    var f = $('#trip-form');
    var el = f.elements;
    var name = String(el.name.value || '').trim();
    var start = el.startDate.value;
    var end = el.endDate.value;
    if (!name) { toast('请填写行程名称'); el.name.focus(); return; }
    if (!start || !end) { toast('请选择出发和返回日期'); return; }
    if (end < start) { toast('返回日期不能早于出发日期'); return; }

    var existing = state.tripEditingId ? (DB.trips || []).find(function (t) { return t.id === state.tripEditingId; }) : null;
    var prevStatus = existing ? existing.status : '计划中';
    var selectedStatus = el.status.value;
    var needConfirm = false;

    if (prevStatus === '已完成' && selectedStatus !== '已完成' && usageForTrip(existing.id).length) {
      if (!window.confirm('改成未完成不会自动删除已经生成的使用记录。需要撤销请在行程详情里操作。继续吗？')) return;
    }
    if (selectedStatus === '已完成' && prevStatus !== '已完成') {
      selectedStatus = '进行中';
      needConfirm = true;
    }

    var now = Date.now();
    var trip = existing || { id: uid(), createdAt: now, deleted: false };
    trip.name = name;
    trip.startDate = start;
    trip.endDate = end;
    trip.type = el.type.value;
    trip.location = String(el.location.value || '').trim();
    trip.route = String(el.route.value || '').trim();
    trip.weather = String(el.weather.value || '').trim();
    trip.transport = String(el.transport.value || '').trim();
    trip.transportCost = num(el.transportCost.value);
    trip.lodging = String(el.lodging.value || '').trim();
    trip.lodgingCost = num(el.lodgingCost.value);
    trip.otherCost = num(el.otherCost.value);
    trip.companions = Math.max(0, Math.floor(num(el.companions.value)));
    /* v2 的 companions 是兼容字段，必须始终等于成员数 */
    if (existing && existing.costModel === 2) {
      trip.companions = Array.isArray(trip.members) ? trip.members.length : trip.companions;
    }
    trip.notes = String(el.notes.value || '').trim();
    trip.status = selectedStatus;
    trip.updatedAt = now;
    if (!existing) DB.trips.unshift(trip);

    var apply = el.applyTemplate && el.applyTemplate.checked;
    if (apply && el.templateId.value) {
      var tpl = (DB.templates || []).find(function (x) { return x.id === el.templateId.value && !x.deleted; });
      if (tpl) {
        var added = applyTemplateToTrip(trip, tpl);
        if (added.misses.length) {
          toast('模板已套用，' + added.misses.length + ' 项没匹配到资产');
        }
      }
    }

    saveAll();
    closeSheet('#trip-editor-sheet');
    renderTrips();
    renderStats();

    if (!needConfirm && selectedStatus === '已取消' && prevStatus !== '已取消' && usageForTrip(trip.id).length) {
      if (window.confirm('这个行程已经生成过使用记录，要一起回滚吗？')) rollbackTripUsage(trip.id);
    }
    openTrip(trip.id);
    if (needConfirm) openTripConfirm(trip.id);
  }

  function templateResolveAsset(item) {
    if (!item) return null;
    if (item.assetId) {
      var a = assetById(item.assetId);
      if (a && !a.deleted) return a;
    }
    if (item.gearId) {
      var owned = (DB.items || []).find(function (it) { return it.catalogId === item.gearId && !it.deleted; });
      if (owned) return owned;
    }
    var name = String(item.name || '').trim();
    if (!name) return null;
    var exact = (DB.items || []).find(function (it) { return !it.deleted && it.name === name; });
    if (exact) return exact;
    var fuzzy = (DB.items || []).find(function (it) {
      return !it.deleted && (it.name.indexOf(name) >= 0 || name.indexOf(it.name) >= 0);
    });
    if (fuzzy) return fuzzy;
    var g = (DB.gear || []).find(function (x) { return !x.deleted && x.name === name; });
    if (g) {
      var linked = (DB.items || []).find(function (it) { return it.catalogId === g.id && !it.deleted; });
      if (linked) return linked;
    }
    return null;
  }

  function applyTemplateToTrip(trip, tpl) {
    var now = Date.now();
    var misses = [], added = 0;
    (tpl.items || []).forEach(function (item) {
      var asset = templateResolveAsset(item);
      if (!asset) {
        if (item.name) misses.push(item.name);
        return;
      }
      if (tripGearFor(trip.id, asset.id)) return;
      DB.tripGear.push({
        id: uid(),
        tripId: trip.id,
        assetId: asset.id,
        assetName: asset.name,
        source: '模板带入',
        planned: !!item.required,
        actualCarry: null,
        actualUse: null,
        useIncrement: 1,
        notes: item.notes || '',
        updatedAt: now,
        deleted: false
      });
      added++;
    });
    trip.templateMisses = misses;
    trip.templateAdded = added;
    trip.updatedAt = now;
    return { added: added, misses: misses };
  }

  function openTrip(id) {
    state.tripId = id;
    renderTripDetail();
    openSheet('#trip-sheet');
  }

  function currentV2Trip() {
    var t = tripById(state.tripId);
    return (t && glStage3TripModel(t.costModel) === 2) ? t : null;
  }

  function openTripMemberEditor(memberId) {
    var t = currentV2Trip();
    if (!t) { toast('当前行程不是 v2 行程'); return; }
    var id = memberId == null ? '' : String(memberId);
    if (id) {
      var member = (t.members || []).find(function (m) { return m && String(m.id) === id; });
      if (!member) return;
      if (member.self) { toast('“我”固定，不能改名'); return; }
    }
    state.tripMemberEditingId = id || null;
    var f = $('#member-form');
    if (!f) return;
    $('#trip-member-title').textContent = id ? '修改成员' : '添加同行者';
    f.elements.name.value = id ? memberNameOf(t, id) : '';
    openSheet('#trip-member-sheet');
    setTimeout(function () { try { f.elements.name.focus(); } catch (e) {} }, 80);
  }

  function saveTripMember(e) {
    e.preventDefault();
    var t = currentV2Trip();
    if (!t) return;
    var f = $('#member-form');
    if (!f) return;
    var name = glStage3MemberName(f.elements.name.value);
    if (!name) { toast('请填写成员姓名'); f.elements.name.focus(); return; }
    var editingId = state.tripMemberEditingId;
    var ok = v2CommitChange(function (next) {
      var trip = null;
      for (var i = 0; i < (next.trips || []).length; i++) {
        if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
      }
      if (!trip) throw new Error('行程不存在');
      if (!Array.isArray(trip.members)) trip.members = [];
      if (editingId) {
        var member = trip.members.find(function (m) { return m && String(m.id) === String(editingId); });
        if (!member) throw new Error('成员不存在');
        if (member.self) throw new Error('“我”固定，不能改名');
        member.name = name;
      } else {
        var id = uid();
        while (glStage3MemberIdExists(trip.members, id)) id = uid();
        trip.members.push({ id: id, name: name });
      }
      trip.companions = trip.members.length;
      trip.updatedAt = Date.now();
    });
    if (!ok) return;
    closeSheet('#trip-member-sheet');
    renderTripDetail();
    renderTrips();
  }

  function renderMemberBlockList(t, member, refs) {
    var title = $('#trip-member-block-title');
    if (title) {
      title.textContent = '「' + (member.name || '成员') + '」被 ' + refs.length + ' 处引用，不能删除';
    }
    var box = $('#trip-member-block-list');
    if (!box) return;
    box.innerHTML = refs.map(function (r) {
      return '<div class="member-block-row"><b>' +
        esc(r.type === 'expense' ? '费用' : '装备') + '：' + esc(r.name || '') + '</b>' +
        '<span class="member-block-type">' + esc(r.tripName || '') + '</span></div>';
    }).join('');
  }

  function deleteTripMember(memberId) {
    var t = currentV2Trip();
    if (!t) return;
    var id = memberId == null ? '' : String(memberId);
    var member = (t.members || []).find(function (m) { return m && String(m.id) === id; });
    if (!member) return;
    if (member.self) { toast('“我”固定，不能删除'); return; }
    var refs = glV2MemberRefs([t], DB.tripGear, id);
    if (refs.length) {
      renderMemberBlockList(t, member, refs);
      openSheet('#trip-member-block-sheet');
      return;
    }
    if (!window.confirm('删除成员「' + (member.name || '') + '」？')) return;
    var now = Date.now();
    var ok = v2CommitChange(function (next) {
      var trip = null;
      for (var i = 0; i < (next.trips || []).length; i++) {
        if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
      }
      if (!trip) throw new Error('行程不存在');
      trip.members = (trip.members || []).filter(function (m) {
        return !m || String(m.id) !== id;
      });
      trip.companions = trip.members.length;
      trip.updatedAt = now;
    });
    if (!ok) return;
    renderTripDetail();
    renderTrips();
  }

  function memberNameOf(t, id) {
    var members = (t && t.members) || [];
    for (var i = 0; i < members.length; i++) {
      if (members[i] && String(members[i].id) === String(id)) {
        return String(members[i].name || '成员');
      }
    }
    return '';
  }

  function renderTripMembersV2(t) {
    var members = Array.isArray(t.members) ? t.members : [];
    var html = members.map(function (m, idx) {
      var name = m.name || ('成员' + (idx + 1));
      var self = !!m.self;
      return '<span class="member-chip' + (self ? ' self' : '') + '">' +
        '<span class="member-name">' + esc(name) + '</span>' +
        (self ? '' :
          '<button class="member-op" type="button" data-trip-member-edit="' + esc(m.id) + '" title="改名">✎</button>' +
          '<button class="member-op danger" type="button" data-trip-member-del="' + esc(m.id) + '" title="删除">×</button>') +
        '</span>';
    }).join('');
    return '<div class="trip-members">' + html +
      '<button class="member-add" type="button" data-trip-member-add="1">＋ 添加同行者</button></div>';
  }

  /* 阶段3 B2-1：费用只读清单。只读，不写 DB。 */
  function expenseModeLabel(ex) {
    if (!ex || typeof ex !== 'object') return '费用';
    if (ex.mode === 'personal') return '个人承担';
    if (ex.mode === 'sharedMembers') return '指定人员均摊';
    if (ex.mode === 'actual') return '按人员实际金额';
    if (ex.mode === 'custom') return ex.customType === 'ratio' ? '自定义比例' : '自定义金额';
    return '承担方式无效';
  }

  function expenseShareEntries(t, shares) {
    var out = [], seen = Object.create(null);
    var members = (t && Array.isArray(t.members)) ? t.members : [];
    members.forEach(function (m) {
      if (!m || m.id == null) return;
      var id = String(m.id);
      if (!Object.prototype.hasOwnProperty.call(shares, id)) return;
      out.push({ id: id, name: m.name || '成员', cents: shares[id] });
      seen[id] = 1;
    });
    Object.keys(shares || {}).forEach(function (id) {
      if (seen[id]) return;
      out.push({ id: id, name: '成员不存在', cents: shares[id] });
    });
    return out;
  }

  function expenseShareLine(t, ex, shares) {
    var entries = expenseShareEntries(t, shares);
    if (!entries.length) return '无分摊';
    var allSame = true;
    for (var i = 1; i < entries.length; i++) {
      if (entries[i].cents !== entries[0].cents) { allSame = false; break; }
    }
    if (ex && ex.mode === 'sharedMembers' && allSame) {
      var names = entries.map(function (e) { return esc(e.name); }).join(' / ');
      return names + ' · 各 ' + cash(entries[0].cents / 100);
    }
    return entries.map(function (e) {
      return esc(e.name) + ' ' + cash(e.cents / 100);
    }).join(' · ');
  }

  function expenseIssueText(issues) {
    var labels = {
      bad_expense: '费用记录无效',
      bad_amount: '金额无效',
      amount_overflow: '金额超出可记录范围',
      bad_mode: '承担方式无效',
      no_participant: '未选择参与人',
      unknown_member: '引用了不存在的成员',
      unknown_payer: '付款人不存在',
      actual_sum_mismatch: '实际明细合计与总额不一致',
      custom_amount_mismatch: '自定义金额合计与总额不一致',
      custom_ratio_mismatch: '自定义比例合计不是 100%',
      participant_actual_mismatch: '参与人列表与明细成员不一致',
      participant_custom_mismatch: '参与人列表与分摊明细不一致',
      bad_ratio: '比例无效',
      bad_custom_type: '自定义分摊类型无效'
    };
    var parts = [], seen = Object.create(null);
    (issues || []).forEach(function (it) {
      if (!it || !it.code || seen[it.code]) return;
      seen[it.code] = 1;
      var text = labels[it.code] || it.code;
      if (it.diffCents && it.diffCents !== 0) {
        text += '（' + (it.diffCents < 0 ? '明细少 ' : '明细多 ') +
          cash(Math.abs(it.diffCents) / 100) + '）';
      } else if (it.diffBp && it.diffBp !== 0) {
        text += '（比例' + (it.diffBp < 0 ? '少 ' : '多 ') +
          (Math.abs(it.diffBp) / 100).toFixed(2) + '%）';
      }
      parts.push(text);
    });
    return parts.slice(0, 3).join('；');
  }

  function expenseAmountText(ex) {
    if (!ex || !glIsCents(ex.amountCents)) return '金额异常';
    return cash(ex.amountCents / 100);
  }

  function renderTripExpenseList(t, tc) {
    var expenses = (t && Array.isArray(t.expenses)) ? t.expenses : [];
    var active = expenses.filter(function (ex) { return ex && !ex.deleted; });
    if (!active.length) {
      return '<div class="trip-empty-inline">还没有费用记录。</div>';
    }
    var invalidKeys = Object.create(null);
    (tc && Array.isArray(tc.invalidExpenses) ? tc.invalidExpenses : []).forEach(function (k) {
      if (k != null) invalidKeys[String(k)] = 1;
    });
    var memberIds = (t && Array.isArray(t.members)) ? t.members.map(function (m) {
      return m && m.id != null ? String(m.id) : '';
    }).filter(Boolean) : [];
    return active.map(function (ex) {
      var key = String(ex.id || ex.title || '');
      var invalid = !!invalidKeys[key];
      var issues = glExpenseIssues(ex, memberIds);
      var shares = null;
      if (!invalid) {
        var r = glExpenseShares(ex);
        if (r && r.ok && r.shares) shares = r.shares;
      }
      var reason = invalid ? expenseIssueText(issues) : '';
      if (invalid && !reason) reason = '分摊计算失败或数据异常';
      var warnText = invalid ? '' : expenseIssueText(issues.filter(function (it) {
        return it && it.level === 'warn';
      }));
      var payer = ex.payerId ? (memberNameOf(t, ex.payerId) || '成员不存在') : '未记录';
      var modeText = expenseModeLabel(ex);
      if (ex.mode === 'personal') {
        modeText += ' · ' + (memberNameOf(t, ex.ownerId) || '承担人不存在');
      }
      var shareLine = invalid ? '' : (ex.mode === 'personal' ? '' : (shares ? expenseShareLine(t, ex, shares) : '分摊数据异常'));
      var editable = !invalid && issues.length === 0 && !!ex.id;
      return '<div class="trip-expense-row' + (invalid ? ' invalid' : '') + '">' +
        '<div class="trip-expense-main">' +
          '<div class="trip-expense-title">' +
            '<span class="trip-expense-cat">' + esc(ex.cat || '其他') + '</span>' +
            '<span>' + esc(ex.title || '未命名费用') + '</span>' +
            (ex.estimated ? '<span class="trip-expense-badge">旧数据估算</span>' : '') +
            (invalid ? '<span class="trip-expense-badge invalid">未计入</span>' : '') +
          '</div>' +
          '<div class="trip-expense-meta">' + esc(modeText) +
            ' · 付款人：' + esc(payer) +
            (shareLine ? ' · ' + shareLine : '') +
          '</div>' +
          (invalid ? '<div class="trip-expense-reason">' + reason + '</div>' : '') +
          (!invalid && warnText ? '<div class="trip-expense-reason warn">提示：' + warnText + '</div>' : '') +
        '</div>' +
        '<div class="trip-expense-amount' + (invalid ? ' invalid' : '') + '">' +
          expenseAmountText(ex) +
        '</div>' +
        (issues.length > 0 && ex.id ? '<button class="trip-expense-edit" type="button" data-expense-repair="' +
          esc(ex.id) + '" title="修复">修复</button>' :
          (editable ? '<button class="trip-expense-edit" type="button" data-trip-expense-edit="' +
            esc(ex.id) + '" title="编辑">›</button>' : '')) +
      '</div>';
    }).join('');
  }

  /* 阶段3 B2-2：费用表单、校验与原子保存。 */
  var expenseSaving = false;

  function expenseMemberIds(t) {
    return glV2MemberIds((t && t.members) || []);
  }

  function expenseIdExists(trips, id) {
    var sid = id == null ? '' : String(id);
    if (!sid) return false;
    var list = Array.isArray(trips) ? trips : [];
    for (var i = 0; i < list.length; i++) {
      var exs = (list[i] && Array.isArray(list[i].expenses)) ? list[i].expenses : [];
      for (var j = 0; j < exs.length; j++) {
        if (exs[j] && String(exs[j].id) === sid) return true;
      }
    }
    return false;
  }

  function newExpenseId() {
    var id = uid();
    while (expenseIdExists(DB.trips, id)) id = uid();
    return id;
  }

  function expenseYuan(cents) {
    return glIsCents(cents) ? (cents / 100).toFixed(2) : '';
  }

  function expenseDraftFromExpense(t, ex) {
    var members = (t && Array.isArray(t.members)) ? t.members : [];
    var ids = expenseMemberIds(t);
    var selfId = glV2SelfId(members) || ids[0] || '';
    var draft = {
      id: String(ex.id || newExpenseId()),
      title: ex.title || '',
      cat: EXPENSE_CATS.indexOf(ex.cat) >= 0 ? ex.cat : '其他',
      sub: EXPENSE_SUBS.indexOf(ex.sub) >= 0 ? ex.sub : '其他',
      amountYuan: glIsCents(ex.amountCents) ? expenseYuan(ex.amountCents) : '',
      mode: ['personal', 'sharedMembers', 'actual', 'custom'].indexOf(ex.mode) >= 0 ? ex.mode : 'sharedMembers',
      ownerId: ex.ownerId && ids.indexOf(String(ex.ownerId)) >= 0 ? String(ex.ownerId) : selfId,
      participants: {},
      actual: {},
      customType: ex.customType === 'ratio' ? 'ratio' : 'amount',
      customAmount: {},
      customRatio: {},
      payerId: ex.payerId && ids.indexOf(String(ex.payerId)) >= 0 ? String(ex.payerId) : '',
      notes: ex.notes || '',
      source: ex.source || 'manual',
      estimated: !!ex.estimated,
      estimateNote: ex.estimateNote || '',
      createdAt: Number(ex.createdAt) || Date.now()
    };
    (Array.isArray(ex.participantIds) ? ex.participantIds : []).forEach(function (id) {
      if (id != null && ids.indexOf(String(id)) >= 0) draft.participants[String(id)] = true;
    });
    Object.keys(ex.actualCents || {}).forEach(function (id) {
      if (ids.indexOf(String(id)) >= 0) {
        draft.actual[String(id)] = expenseYuan(ex.actualCents[id]);
        draft.participants[String(id)] = true;
      }
    });
    Object.keys(ex.customCents || {}).forEach(function (id) {
      if (ids.indexOf(String(id)) >= 0) {
        draft.customAmount[String(id)] = expenseYuan(ex.customCents[id]);
        draft.participants[String(id)] = true;
      }
    });
    Object.keys(ex.customRatiosBp || {}).forEach(function (id) {
      if (ids.indexOf(String(id)) >= 0) {
        draft.customRatio[String(id)] = (Number(ex.customRatiosBp[id]) / 100).toFixed(2);
        draft.participants[String(id)] = true;
      }
    });
    if (!Object.keys(draft.participants).length) {
      ids.forEach(function (id) { draft.participants[id] = true; });
    }
    return draft;
  }

  function newExpenseDraft(t) {
    var ids = expenseMemberIds(t);
    var participants = {};
    ids.forEach(function (id) { participants[id] = true; });
    return {
      id: newExpenseId(),
      title: '',
      cat: '其他',
      sub: '其他',
      amountYuan: '',
      mode: 'sharedMembers',
      ownerId: glV2SelfId((t && t.members) || []) || ids[0] || '',
      participants: participants,
      actual: {},
      customType: 'amount',
      customAmount: {},
      customRatio: {},
      payerId: '',
      notes: '',
      source: 'manual',
      estimated: false,
      estimateNote: '',
      createdAt: Date.now()
    };
  }

  function syncExpenseDraftFromForm(mode, customType) {
    var d = state.tripExpenseDraft;
    var f = $('#expense-form');
    if (!d || !f) return d;
    var el = f.elements;
    d.title = el.title ? el.title.value : d.title;
    d.cat = el.cat ? el.cat.value : d.cat;
    d.sub = el.sub ? el.sub.value : d.sub;
    d.amountYuan = el.amount ? el.amount.value : d.amountYuan;
    d.payerId = el.payerId ? el.payerId.value : '';
    d.notes = el.notes ? el.notes.value : '';
    var ownerEl = f.querySelector('[data-exp-owner]');
    if (ownerEl) d.ownerId = ownerEl.value;
    var ct = f.querySelector('input[name="customType"]:checked');
    if (ct) d.customType = ct.value;
    var readType = customType || d.customType;
    if (mode === 'sharedMembers') {
      d.participants = {};
      $$('[data-exp-participant]', f).forEach(function (cb) {
        if (cb.checked) d.participants[cb.getAttribute('data-exp-participant')] = true;
      });
    } else if (mode === 'actual') {
      d.actual = {};
      $$('[data-exp-actual]', f).forEach(function (inp) {
        var id = inp.getAttribute('data-exp-actual');
        if (inp.value !== '') d.actual[id] = inp.value;
      });
    } else if (mode === 'custom') {
      if (readType === 'ratio') {
        d.customRatio = {};
        $$('[data-exp-custom]', f).forEach(function (inp) {
          var id = inp.getAttribute('data-exp-custom');
          if (inp.value !== '') d.customRatio[id] = inp.value;
        });
      } else {
        d.customAmount = {};
        $$('[data-exp-custom]', f).forEach(function (inp) {
          var id = inp.getAttribute('data-exp-custom');
          if (inp.value !== '') d.customAmount[id] = inp.value;
        });
      }
    }
    return d;
  }

  function readTripExpenseForm() {
    var d = state.tripExpenseDraft;
    return d ? syncExpenseDraftFromForm(d.mode) : null;
  }

  function renderExpenseModeBody(t, d) {
    var ids = expenseMemberIds(t);
    if (d.mode === 'personal') {
      return '<div class="form-card"><label class="row"><span>承担人</span><select data-exp-owner>' +
        ids.map(function (id) {
          var name = memberNameOf(t, id) || '成员';
          return '<option value="' + esc(id) + '"' + (d.ownerId === id ? ' selected' : '') + '>' + esc(name) + '</option>';
        }).join('') +
        '</select></label></div>';
    }
    if (d.mode === 'sharedMembers') {
      return '<div class="form-card"><div class="expense-shared-tools">' +
        '<button type="button" class="text-btn" data-exp-selectall="1">全选</button>' +
        '<button type="button" class="text-btn muted" data-exp-clear="1">清空</button>' +
        '</div><div class="expense-member-list">' +
        ids.map(function (id) {
          var name = memberNameOf(t, id) || '成员';
          return '<label class="expense-member-check"><input type="checkbox" data-exp-participant="' +
            esc(id) + '"' + (d.participants[id] ? ' checked' : '') + '> ' + esc(name) + '</label>';
        }).join('') +
        '</div></div>';
    }
    if (d.mode === 'actual') {
      return '<div class="form-card"><div class="expense-member-list">' +
        ids.map(function (id) {
          var name = memberNameOf(t, id) || '成员';
          return '<label class="row"><span>' + esc(name) + '</span>' +
            '<input type="number" min="0" step="0.01" inputmode="decimal" data-exp-actual="' +
            esc(id) + '" value="' + esc(d.actual[id] || '') + '" placeholder="0.00"></label>';
        }).join('') +
        '</div><p class="form-tip">总额按明细自动汇总，不需要再填。</p></div>';
    }
    if (d.mode === 'custom') {
      var ratio = d.customType === 'ratio';
      return '<div class="form-card">' +
        '<div class="expense-custom-type">' +
          '<label><input type="radio" name="customType" value="amount"' + (!ratio ? ' checked' : '') + '> 按金额</label>' +
          '<label><input type="radio" name="customType" value="ratio"' + (ratio ? ' checked' : '') + '> 按比例</label>' +
        '</div><div class="expense-member-list">' +
        ids.map(function (id) {
          var name = memberNameOf(t, id) || '成员';
          var val = ratio ? (d.customRatio[id] || '') : (d.customAmount[id] || '');
          return '<label class="row"><span>' + esc(name) + '</span>' +
            '<input type="number" min="0" step="0.01" inputmode="decimal" data-exp-custom="' +
            esc(id) + '" value="' + esc(val) + '" placeholder="' + (ratio ? '0.00 %' : '0.00') + '"></label>';
        }).join('') +
        '</div><p class="form-tip">' + (ratio ? '比例合计必须为 100%。' : '每人金额合计必须等于实际金额。') + '</p></div>';
    }
    return '';
  }

  function renderTripExpenseEditor() {
    var t = currentV2Trip();
    var d = state.tripExpenseDraft;
    var f = $('#expense-form');
    if (!t || !d || !f) return;
    $('#trip-expense-title').textContent = state.tripExpenseEditingId ? '修改费用' : '记一笔';
    var delRow = $('#expense-delete-row');
    if (delRow) delRow.classList.toggle('hidden', !state.tripExpenseEditingId);
    var el = f.elements;
    el.title.value = d.title || '';
    el.cat.innerHTML = EXPENSE_CATS.map(function (c) {
      return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
    }).join('');
    el.cat.value = EXPENSE_CATS.indexOf(d.cat) >= 0 ? d.cat : '其他';
    el.sub.innerHTML = EXPENSE_SUBS.map(function (s) {
      return '<option value="' + esc(s) + '">' + esc(s) + '</option>';
    }).join('');
    el.sub.value = EXPENSE_SUBS.indexOf(d.sub) >= 0 ? d.sub : '其他';
    var subRow = $('#expense-sub-row');
    if (subRow) subRow.classList.toggle('hidden', d.cat !== '交通');
    el.amount.value = d.amountYuan || '';
    el.amount.readOnly = d.mode === 'actual';
    el.payerId.innerHTML = '<option value="">未记录</option>' + expenseMemberIds(t).map(function (id) {
      return '<option value="' + esc(id) + '">' + esc(memberNameOf(t, id) || '成员') + '</option>';
    }).join('');
    el.payerId.value = d.payerId || '';
    el.notes.value = d.notes || '';
    $$('input[name="mode"]', f).forEach(function (r) {
      r.checked = r.value === d.mode;
    });
    var body = $('#expense-mode-body');
    if (body) body.innerHTML = renderExpenseModeBody(t, d);
    updateExpensePreview();
  }

  function expenseErrorText(err) {
    var code = err && err.code;
    var labels = {
      bad_expense: '费用数据无效',
      bad_amount: '金额必须大于 0 且不超过上限',
      amount_overflow: '金额超出可记录范围',
      bad_mode: '承担方式无效',
      no_participant: '请选择参与人',
      unknown_member: '引用了不存在的成员',
      unknown_payer: '付款人必须是未记录或有效成员',
      actual_sum_mismatch: '实际明细合计必须等于总额',
      custom_amount_mismatch: '自定义金额合计必须等于总额',
      custom_ratio_mismatch: '自定义比例合计必须为 100%',
      participant_actual_mismatch: '参与人列表与明细成员不一致',
      participant_custom_mismatch: '参与人列表与分摊明细不一致',
      bad_ratio: '比例无效',
      bad_custom_type: '自定义分摊类型无效'
    };
    return labels[code] || (err && err.detail) || '费用数据无效';
  }

  function buildExpenseFromDraft(t, d, now) {
    var ids = expenseMemberIds(t);
    var memberSet = Object.create(null);
    ids.forEach(function (id) { memberSet[id] = true; });
    var errors = [];
    function add(msg) {
      if (msg && errors.indexOf(msg) < 0) errors.push(msg);
    }
    var title = String(d.title == null ? '' : d.title).trim();
    if (!title) add('请填写费用名称');
    var cat = EXPENSE_CATS.indexOf(d.cat) >= 0 ? d.cat : '';
    if (!cat) add('请选择费用类别');
    var sub = '';
    if (cat === '交通') {
      sub = EXPENSE_SUBS.indexOf(d.sub) >= 0 ? d.sub : '';
      if (!sub) add('请选择交通子类');
    }
    var mode = ['personal', 'sharedMembers', 'actual', 'custom'].indexOf(d.mode) >= 0 ? d.mode : '';
    if (!mode) add('请选择承担方式');
    var amountCents = null;
    var actualCents = null, customCents = null, customRatiosBp = null;
    var participantIds = [];
    var ownerId = '';
    if (mode === 'actual') {
      actualCents = {};
      var sumA = 0, badA = false;
      ids.forEach(function (id) {
        var raw = d.actual && d.actual[id];
        if (raw === '' || raw == null) return;
        var c = glYuanToCents(raw);
        if (c == null) { badA = true; return; }
        actualCents[id] = c;
        sumA += c;
      });
      if (badA) add('明细金额格式不正确');
      if (!Object.keys(actualCents).length) add('请填写至少一位成员的实际金额');
      amountCents = sumA;
      participantIds = Object.keys(actualCents);
    } else if (mode === 'custom') {
      if (d.customType === 'ratio') {
        customRatiosBp = {};
        var sumBp = 0, badBp = false;
        ids.forEach(function (id) {
          var raw = d.customRatio && d.customRatio[id];
          if (raw === '' || raw == null) return;
          var n = Number(raw);
          if (!isFinite(n)) { badBp = true; return; }
          var bp = Math.round(n * 100);
          if (!glIsBp(bp)) { badBp = true; return; }
          customRatiosBp[id] = bp;
          sumBp += bp;
        });
        if (badBp) add('比例格式不正确');
        if (!Object.keys(customRatiosBp).length) add('请填写至少一位成员的比例');
        if (sumBp !== 10000) add('自定义比例合计必须为 100%');
        participantIds = Object.keys(customRatiosBp);
        amountCents = glYuanToCents(d.amountYuan);
        if (amountCents == null || amountCents <= 0) add('金额必须大于 0 且不超过上限');
      } else {
        customCents = {};
        var sumC = 0, badC = false;
        ids.forEach(function (id) {
          var raw = d.customAmount && d.customAmount[id];
          if (raw === '' || raw == null) return;
          var c = glYuanToCents(raw);
          if (c == null) { badC = true; return; }
          customCents[id] = c;
          sumC += c;
        });
        if (badC) add('明细金额格式不正确');
        if (!Object.keys(customCents).length) add('请填写至少一位成员的金额');
        amountCents = glYuanToCents(d.amountYuan);
        if (amountCents == null || amountCents <= 0) add('金额必须大于 0 且不超过上限');
        else if (sumC !== amountCents) add('自定义金额合计必须等于总额');
        participantIds = Object.keys(customCents);
      }
    } else {
      amountCents = glYuanToCents(d.amountYuan);
      if (amountCents == null || amountCents <= 0) add('金额必须大于 0 且不超过上限');
    }
    if (mode === 'personal') {
      ownerId = d.ownerId == null ? '' : String(d.ownerId);
      if (!ownerId || !memberSet[ownerId]) add('请选择有效的承担人');
    } else if (mode === 'sharedMembers') {
      participantIds = Object.keys(d.participants || {}).filter(function (id) {
        return !!d.participants[id];
      });
      if (!participantIds.length) add('请选择参与人');
    }
    var seen = Object.create(null);
    participantIds.forEach(function (id) {
      if (!id || !memberSet[id]) add('参与人不存在');
      else if (seen[id]) add('参与人重复');
      else seen[id] = 1;
    });
    var payerId = d.payerId == null ? '' : String(d.payerId);
    if (payerId && (payerId === 'shared' || !memberSet[payerId])) {
      add('付款人必须是未记录或有效成员');
    }
    var expense = {
      id: d.id || newExpenseId(),
      title: title,
      cat: cat || '其他',
      amountCents: amountCents,
      payerId: payerId,
      mode: mode || 'sharedMembers',
      notes: String(d.notes == null ? '' : d.notes).trim(),
      source: d.source || 'manual',
      estimated: !!d.estimated,
      createdAt: Number(d.createdAt) || now,
      updatedAt: now,
      deleted: false
    };
    if (cat === '交通') expense.sub = sub;
    if (d.estimateNote) expense.estimateNote = d.estimateNote;
    if (mode === 'personal') expense.ownerId = ownerId;
    if (mode === 'sharedMembers') expense.participantIds = participantIds;
    if (mode === 'actual') {
      expense.participantIds = participantIds;
      expense.actualCents = actualCents;
    }
    if (mode === 'custom') {
      expense.participantIds = participantIds;
      expense.customType = d.customType === 'ratio' ? 'ratio' : 'amount';
      if (expense.customType === 'ratio') expense.customRatiosBp = customRatiosBp;
      else expense.customCents = customCents;
    }
    var core = glValidateExpense(expense, ids);
    if (!core.ok) {
      core.errors.forEach(function (err) { add(expenseErrorText(err)); });
    }
    return { expense: expense, errors: errors };
  }

  function updateExpensePreview() {
    var t = currentV2Trip();
    var d = state.tripExpenseDraft;
    var f = $('#expense-form');
    var box = $('#expense-preview');
    if (!t || !d || !f || !box) return;
    var built = buildExpenseFromDraft(t, d, Date.now());
    var ex = built.expense;
    if (d.mode === 'actual') {
      var sum = 0;
      Object.keys(ex.actualCents || {}).forEach(function (id) { sum += ex.actualCents[id]; });
      f.elements.amount.value = sum > 0 ? expenseYuan(sum) : '';
      d.amountYuan = f.elements.amount.value;
    }
    var shares = null;
    if (ex.amountCents != null && ex.amountCents > 0) {
      var r = glExpenseShares(ex);
      if (r && r.ok && r.shares) shares = r.shares;
    }
    var totalText = ex.amountCents != null && ex.amountCents > 0 ? cash(ex.amountCents / 100) : '—';
    var listHtml = '';
    if (shares) {
      listHtml = expenseShareEntries(t, shares).map(function (e) {
        return esc(e.name) + ' ' + cash(e.cents / 100);
      }).join(' · ');
    }
    var diffHtml = '';
    if (d.mode === 'actual') {
      var sumA = 0;
      Object.keys(ex.actualCents || {}).forEach(function (id) { sumA += ex.actualCents[id]; });
      diffHtml = '明细合计 ' + cash(sumA / 100);
    } else if (d.mode === 'custom') {
      if (d.customType === 'ratio') {
        var sumBp = 0;
        Object.keys(ex.customRatiosBp || {}).forEach(function (id) { sumBp += ex.customRatiosBp[id]; });
        diffHtml = '比例合计 ' + (sumBp / 100).toFixed(2) + '%';
        if (sumBp !== 10000) {
          diffHtml += ' · 比例' + (sumBp < 10000 ? '少 ' : '多 ') +
            (Math.abs(sumBp - 10000) / 100).toFixed(2) + '%';
        }
      } else {
        var sumC = 0;
        Object.keys(ex.customCents || {}).forEach(function (id) { sumC += ex.customCents[id]; });
        diffHtml = '明细合计 ' + cash(sumC / 100);
        if (ex.amountCents != null && sumC !== ex.amountCents) {
          diffHtml += ' · 明细' + (sumC < ex.amountCents ? '少 ' : '多 ') +
            cash(Math.abs(sumC - ex.amountCents) / 100);
        }
      }
    }
    var errHtml = built.errors.length
      ? '<div class="expense-preview-errors">' + built.errors.slice(0, 5).map(function (x) {
        return esc(x);
      }).join('<br>') + '</div>'
      : '';
    box.innerHTML =
      '<div class="expense-preview-head"><span>分摊预览</span><b>' + totalText + '</b></div>' +
      '<div class="expense-preview-list">' + (listHtml || '填写完整后显示每人金额') + '</div>' +
      (diffHtml ? '<div class="expense-preview-diff">' + diffHtml + '</div>' : '') +
      errHtml;
    var btn = $('#expense-save');
    if (btn) btn.disabled = built.errors.length > 0;
  }

  function openTripExpenseEditor(expenseId) {
    var t = currentV2Trip();
    if (!t) { toast('当前行程不是 v2 行程'); return; }
    var ex = null;
    if (expenseId) {
      ex = (t.expenses || []).find(function (x) {
        return x && !x.deleted && String(x.id) === String(expenseId);
      }) || null;
      if (!ex) { toast('费用不存在'); return; }
      if (EXPENSE_CATS.indexOf(ex.cat) < 0 ||
          (ex.cat === '交通' && EXPENSE_SUBS.indexOf(ex.sub) < 0)) {
        toast('这笔费用类别异常，修复入口将在 B4 开放');
        return;
      }
      var issues = glExpenseIssues(ex, expenseMemberIds(t));
      if (issues.length) {
        toast('这笔费用有异常，修复入口将在 B4 开放');
        return;
      }
    }
    state.tripExpenseEditingId = ex ? ex.id : null;
    state.tripExpenseDraft = ex ? expenseDraftFromExpense(t, ex) : newExpenseDraft(t);
    renderTripExpenseEditor();
    openSheet('#trip-expense-sheet');
    setTimeout(function () {
      var f = $('#expense-form');
      if (f && f.elements.title) {
        try { f.elements.title.focus(); } catch (e) {}
      }
    }, 80);
  }

  function saveTripExpense(e) {
    if (e && e.preventDefault) e.preventDefault();
    var t = currentV2Trip();
    if (!t) return;
    var d = readTripExpenseForm();
    if (!d) return;
    var now = Date.now();
    var built = buildExpenseFromDraft(t, d, now);
    if (built.errors.length) {
      updateExpensePreview();
      toast(built.errors[0]);
      return;
    }
    if (expenseSaving) return;
    expenseSaving = true;
    var editingId = state.tripExpenseEditingId;
    var ok = v2CommitChange(function (next) {
      var trip = null;
      for (var i = 0; i < (next.trips || []).length; i++) {
        if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
      }
      if (!trip) throw new Error('行程不存在');
      if (!Array.isArray(trip.expenses)) trip.expenses = [];
      var exp = built.expense;
      if (editingId) {
        var idx = -1;
        for (var j = 0; j < trip.expenses.length; j++) {
          if (trip.expenses[j] && String(trip.expenses[j].id) === String(editingId)) {
            idx = j; break;
          }
        }
        if (idx < 0) throw new Error('费用不存在');
        var old = trip.expenses[idx];
        exp.id = old.id;
        exp.createdAt = Number(old.createdAt) || exp.createdAt;
        if (old.source === 'legacy' || old.estimated) {
          exp.source = 'legacy';
          exp.estimated = true;
          if (old.estimateNote) exp.estimateNote = old.estimateNote;
        }
        trip.expenses[idx] = exp;
      } else {
        var id = exp.id || uid();
        while (expenseIdExists(next.trips, id)) id = uid();
        exp.id = id;
        trip.expenses.unshift(exp);
      }
      trip.updatedAt = now;
      trip.costUpdatedAt = now;
      trip.companions = Array.isArray(trip.members) ? trip.members.length : 1;
    });
    expenseSaving = false;
    if (!ok) return;
    state.tripExpenseEditingId = null;
    state.tripExpenseDraft = null;
    closeSheet('#trip-expense-sheet');
    renderTripDetail();
    renderTrips();
    renderStats();
    toast('费用已保存');
  }

  function deleteTripExpense(expenseId) {
    var t = currentV2Trip();
    if (!t) return;
    var id = expenseId == null ? '' : String(expenseId);
    if (!id) return;
    var ex = (t.expenses || []).find(function (x) {
      return x && !x.deleted && String(x.id) === id;
    }) || null;
    if (!ex) { toast('费用不存在'); return; }
    if (expenseSaving) return;
    expenseSaving = true;
    var now = Date.now();
    var ok = v2CommitChange(function (next) {
      var trip = null;
      for (var i = 0; i < (next.trips || []).length; i++) {
        if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
      }
      if (!trip) throw new Error('行程不存在');
      var target = null;
      for (var j = 0; j < (trip.expenses || []).length; j++) {
        if (trip.expenses[j] && String(trip.expenses[j].id) === id) {
          target = trip.expenses[j];
          break;
        }
      }
      if (!target) throw new Error('费用不存在');
      target.deleted = true;
      target.updatedAt = now;
      trip.updatedAt = now;
      trip.costUpdatedAt = now;
    });
    expenseSaving = false;
    if (!ok) return;
    state.tripExpenseEditingId = null;
    state.tripExpenseDraft = null;
    closeSheet('#trip-expense-sheet');
    renderTripDetail();
    renderTrips();
    renderStats();
    toast('费用已删除', {
      action: '撤销',
      onAction: function () { restoreTripExpense(t.id, id); }
    });
  }

  function restoreTripExpense(tripId, expenseId) {
    var id = expenseId == null ? '' : String(expenseId);
    var tid = tripId == null ? '' : String(tripId);
    if (!id || !tid) return;
    var t = tripById(tid);
    if (!t) { toast('行程不存在，无法恢复费用'); return; }
    var now = Date.now();
    var ok = v2CommitChange(function (next) {
      var trip = null;
      for (var i = 0; i < (next.trips || []).length; i++) {
        if (next.trips[i] && next.trips[i].id === tid) { trip = next.trips[i]; break; }
      }
      if (!trip) throw new Error('行程不存在');
      var target = null;
      for (var j = 0; j < (trip.expenses || []).length; j++) {
        if (trip.expenses[j] && String(trip.expenses[j].id) === id) {
          target = trip.expenses[j];
          break;
        }
      }
      if (!target) throw new Error('费用不存在');
      target.deleted = false;
      target.updatedAt = now;
      trip.updatedAt = now;
      trip.costUpdatedAt = now;
    });
    if (!ok) return;
    renderTrips();
    renderStats();
    if (state.tripId === tid && $('#trip-sheet') && $('#trip-sheet').classList.contains('open')) {
      renderTripDetail();
    }
    toast('费用已恢复');
  }

  /* 阶段3 B4：异常费用修复 */
  var expenseRepairDraft = null;
  var expenseRepairSaving = false;

  function expenseRepairUnknownIds(t, ex) {
    var ids = expenseMemberIds(t);
    var valid = Object.create(null);
    ids.forEach(function (id) { valid[id] = true; });
    var out = [];
    function add(id) {
      var sid = id == null ? '' : String(id);
      if (sid && !valid[sid] && out.indexOf(sid) < 0) out.push(sid);
    }
    if (ex.mode === 'personal') add(ex.ownerId);
    (Array.isArray(ex.participantIds) ? ex.participantIds : []).forEach(add);
    Object.keys(ex.actualCents || {}).forEach(add);
    Object.keys(ex.customCents || {}).forEach(add);
    Object.keys(ex.customRatiosBp || {}).forEach(add);
    add(ex.payerId);
    return out;
  }

  function expenseRepairDraftFromExpense(t, ex) {
    var d = {
      id: String(ex.id || ''),
      mode: ex.mode,
      amountCents: glIsCents(ex.amountCents) ? ex.amountCents : null,
      ownerId: ex.ownerId == null ? '' : String(ex.ownerId),
      participants: {},
      actualCents: {},
      customType: ex.customType === 'ratio' ? 'ratio' : 'amount',
      customCents: {},
      customRatiosBp: {},
      payerId: ex.payerId == null ? '' : String(ex.payerId),
      unknownIds: [],
      reassign: {}
    };
    (Array.isArray(ex.participantIds) ? ex.participantIds : []).forEach(function (id) {
      if (id != null) d.participants[String(id)] = true;
    });
    Object.keys(ex.actualCents || {}).forEach(function (k) { d.actualCents[k] = ex.actualCents[k]; });
    Object.keys(ex.customCents || {}).forEach(function (k) { d.customCents[k] = ex.customCents[k]; });
    Object.keys(ex.customRatiosBp || {}).forEach(function (k) { d.customRatiosBp[k] = ex.customRatiosBp[k]; });
    d.unknownIds = expenseRepairUnknownIds(t, ex);
    d.unknownIds.forEach(function (id) { d.reassign[id] = ''; });
    return d;
  }

  function expenseRepairMemberOptions(t, selected) {
    var out = '<option value="">请选择有效成员</option>';
    expenseMemberIds(t).forEach(function (id) {
      out += '<option value="' + esc(id) + '"' +
        (String(selected == null ? '' : selected) === String(id) ? ' selected' : '') + '>' +
        esc(memberNameOf(t, id) || '成员') + '</option>';
    });
    return out;
  }

  function renderExpenseRepairEditor() {
    var t = currentV2Trip();
    var d = expenseRepairDraft;
    var f = $('#expense-repair-form');
    if (!t || !d || !f) return;
    var ex = (t.expenses || []).find(function (x) {
      return x && !x.deleted && String(x.id) === String(d.id);
    }) || null;
    if (!ex) return;
    var ids = expenseMemberIds(t);
    var issues = glExpenseIssues(ex, ids);
    $('#expense-repair-title').textContent = '修复异常费用 · ' + (ex.title || '未命名');
    $('#expense-repair-summary').innerHTML =
      '<div class="form-card"><div class="form-section">异常原因</div>' +
        '<p class="form-tip">' + esc(expenseIssueText(issues) || '数据异常') + '</p>' +
        '<p class="form-tip">原金额：' + expenseAmountText(ex) + '</p></div>';

    var body = '';
    body += '<div class="form-section">修复金额</div>' +
      '<div class="form-card"><label class="row"><span>总额（元）</span>' +
      '<input id="expense-repair-amount" type="number" min="0" step="0.01" inputmode="decimal" value="' +
      esc(d.amountCents == null ? '' : expenseYuan(d.amountCents)) + '"></label></div>';

    if (d.mode === 'personal') {
      body += '<div class="form-section">承担人</div><div class="form-card">' +
        '<label class="row"><span>承担人</span><select data-repair-owner>' +
        expenseRepairMemberOptions(t, d.ownerId) + '</select></label></div>';
    } else if (d.mode === 'sharedMembers') {
      body += '<div class="form-section">参与人</div><div class="form-card expense-member-list">' +
        ids.map(function (id) {
          return '<label class="expense-member-check"><input type="checkbox" data-repair-participant="' +
            esc(id) + '"' + (d.participants[id] ? ' checked' : '') + '> ' +
            esc(memberNameOf(t, id) || '成员') + '</label>';
        }).join('') + '</div>';
    } else if (d.mode === 'actual') {
      body += '<div class="form-section">按人员实际金额</div><div class="form-card">' +
        ids.map(function (id) {
          return '<label class="row"><span>' + esc(memberNameOf(t, id) || '成员') + '</span>' +
            '<input type="number" min="0" step="0.01" inputmode="decimal" data-repair-detail="' +
            esc(id) + '" value="' + esc(d.actualCents[id] == null ? '' : expenseYuan(d.actualCents[id])) + '"></label>';
        }).join('') + '</div>';
    } else if (d.mode === 'custom') {
      body += '<div class="form-section">自定义分摊</div><div class="form-card expense-mode-card">' +
        '<label class="expense-mode-opt"><input type="radio" name="repairCustomType" value="amount"' +
          (d.customType !== 'ratio' ? ' checked' : '') + '> 按金额</label>' +
        '<label class="expense-mode-opt"><input type="radio" name="repairCustomType" value="ratio"' +
          (d.customType === 'ratio' ? ' checked' : '') + '> 按比例</label></div>';
      body += '<div class="form-card">' + ids.map(function (id) {
        var ratio = d.customType === 'ratio';
        var val = ratio ? (d.customRatiosBp[id] == null ? '' : (d.customRatiosBp[id] / 100).toFixed(2))
          : (d.customCents[id] == null ? '' : expenseYuan(d.customCents[id]));
        return '<label class="row"><span>' + esc(memberNameOf(t, id) || '成员') + '</span>' +
          (ratio
            ? '<input type="number" min="0" step="0.01" inputmode="decimal" data-repair-ratio="' + esc(id) + '" value="' + esc(val) + '">'
            : '<input type="number" min="0" step="0.01" inputmode="decimal" data-repair-detail="' + esc(id) + '" value="' + esc(val) + '">') +
          '</label>';
      }).join('') + '</div>';
    }

    body += '<div class="form-card"><div class="expense-shared-tools">' +
      '<button type="button" class="text-btn" data-repair-basis="detail">以明细为准</button>' +
      '<button type="button" class="text-btn" data-repair-basis="total">以总额为准</button>' +
      '</div><p class="form-tip">以总额为准时，请自行填写明细；合计必须等于总额，系统不自动均分。</p></div>';

    if (d.unknownIds.length) {
      body += '<div class="form-section">未知成员改派</div><div class="form-card">' +
        d.unknownIds.map(function (id) {
          var opts = expenseRepairMemberOptions(t, d.reassign[id]);
          if (String(id) === String(ex.payerId)) {
            opts += '<option value="__clear__"' + (d.reassign[id] === '__clear__' ? ' selected' : '') +
              '>清空付款人</option>';
          }
          return '<label class="row"><span>未知成员 ' + esc(id) + '</span>' +
            '<select data-repair-unknown="' + esc(id) + '">' + opts + '</select></label>';
        }).join('') + '</div>';
    }

    body += '<div class="form-section">付款人</div><div class="form-card">' +
      '<label class="row"><span>付款人</span><select data-repair-payer>' +
      '<option value="">未记录</option>' +
      expenseMemberIds(t).map(function (id) {
        return '<option value="' + esc(id) + '"' +
          (String(d.payerId) === String(id) ? ' selected' : '') + '>' +
          esc(memberNameOf(t, id) || '成员') + '</option>';
      }).join('') + '</select></label></div>';

    $('#expense-repair-body').innerHTML = body;
    updateExpenseRepairPreview();
  }

  function syncExpenseRepairDraftFromForm() {
    var d = expenseRepairDraft;
    var f = $('#expense-repair-form');
    if (!d || !f) return d;
    var amount = $('#expense-repair-amount', f);
    if (amount) d.amountCents = glYuanToCents(amount.value);
    var owner = $('[data-repair-owner]', f);
    if (owner) {
      var ov = owner.value;
      if (ov || !d.ownerId || d.unknownIds.indexOf(String(d.ownerId)) < 0) d.ownerId = ov;
    }
    var payer = $('[data-repair-payer]', f);
    if (payer) {
      var pv = payer.value;
      if (pv || !d.payerId || d.unknownIds.indexOf(String(d.payerId)) < 0) d.payerId = pv;
    }
    var ct = f.querySelector('input[name="repairCustomType"]:checked');
    if (ct) d.customType = ct.value;
    var keptParticipants = {};
    d.unknownIds.forEach(function (id) { if (d.participants[id]) keptParticipants[id] = true; });
    d.participants = keptParticipants;
    $$('[data-repair-participant]', f).forEach(function (cb) {
      if (cb.checked) d.participants[cb.getAttribute('data-repair-participant')] = true;
    });
    if (d.mode === 'actual') {
      var keptActual = {};
      d.unknownIds.forEach(function (id) { if (d.actualCents[id] != null) keptActual[id] = d.actualCents[id]; });
      d.actualCents = keptActual;
      $$('[data-repair-detail]', f).forEach(function (inp) {
        var id = inp.getAttribute('data-repair-detail');
        var v = glYuanToCents(inp.value);
        if (inp.value !== '' && v != null) d.actualCents[id] = v;
      });
    } else if (d.mode === 'custom') {
      if (d.customType === 'ratio') {
        var keptRatios = {};
        d.unknownIds.forEach(function (id) { if (d.customRatiosBp[id] != null) keptRatios[id] = d.customRatiosBp[id]; });
        d.customRatiosBp = keptRatios;
        $$('[data-repair-ratio]', f).forEach(function (inp) {
          var id = inp.getAttribute('data-repair-ratio');
          var n = Number(inp.value);
          if (inp.value !== '' && isFinite(n) && n >= 0) {
            var bp = Math.round(n * 100);
            if (glIsBp(bp)) d.customRatiosBp[id] = bp;
          }
        });
      } else {
        var keptCustom = {};
        d.unknownIds.forEach(function (id) { if (d.customCents[id] != null) keptCustom[id] = d.customCents[id]; });
        d.customCents = keptCustom;
        $$('[data-repair-detail]', f).forEach(function (inp) {
          var id = inp.getAttribute('data-repair-detail');
          var v = glYuanToCents(inp.value);
          if (inp.value !== '' && v != null) d.customCents[id] = v;
        });
      }
    }
    d.unknownIds.forEach(function (id) {
      var sel = f.querySelector('[data-repair-unknown="' + id + '"]');
      if (sel) d.reassign[id] = sel.value;
    });
    return d;
  }

  function buildRepairedExpense(t, d, now) {
    var errors = [];
    function fail(msg) { if (msg && errors.indexOf(msg) < 0) errors.push(msg); }
    var ex = (t.expenses || []).find(function (x) {
      return x && !x.deleted && String(x.id) === String(d.id);
    }) || null;
    if (!ex) return { ok: false, errors: ['费用不存在'], expense: null };
    var ids = expenseMemberIds(t);
    var valid = Object.create(null);
    ids.forEach(function (id) { valid[id] = true; });
    var map = Object.create(null);
    d.unknownIds.forEach(function (id) {
      var to = d.reassign[id];
      if (to && to !== '__clear__') map[id] = to;
    });
    function mapped(id) {
      var sid = id == null ? '' : String(id);
      return map[sid] || sid;
    }
    var mode = d.mode;
    var amount = d.amountCents;
    var owner = '';
    var participants = [];
    var actual = null;
    var customCents = null;
    var customRatios = null;
    var seen = Object.create(null);
    function addParticipant(id, label) {
      var sid = id == null ? '' : String(id);
      if (!sid) { fail((label || '参与人') + '存在空 id'); return; }
      if (!valid[sid]) { fail((label || '参与人') + '不存在：' + sid); return; }
      if (seen[sid]) { fail((label || '参与人') + '重复：' + sid); return; }
      seen[sid] = true;
      participants.push(sid);
    }

    if (mode === 'personal') {
      owner = mapped(d.ownerId);
      if (!owner) fail('请选择有效的承担人');
      else if (!valid[owner]) fail('承担人不存在：' + owner);
    } else if (mode === 'sharedMembers') {
      Object.keys(d.participants).forEach(function (id) { addParticipant(mapped(id)); });
    } else if (mode === 'actual') {
      actual = {};
      Object.keys(d.actualCents).forEach(function (id) {
        var mk = mapped(id);
        if (Object.prototype.hasOwnProperty.call(actual, mk)) fail('成员改派后出现重复键：' + mk);
        else actual[mk] = d.actualCents[id];
      });
      Object.keys(actual).forEach(function (id) { addParticipant(id); });
    } else if (mode === 'custom') {
      if (d.customType === 'ratio') {
        customRatios = {};
        Object.keys(d.customRatiosBp).forEach(function (id) {
          var mk = mapped(id);
          if (Object.prototype.hasOwnProperty.call(customRatios, mk)) fail('成员改派后出现重复键：' + mk);
          else customRatios[mk] = d.customRatiosBp[id];
        });
        Object.keys(customRatios).forEach(function (id) { addParticipant(id); });
      } else {
        customCents = {};
        Object.keys(d.customCents).forEach(function (id) {
          var mk = mapped(id);
          if (Object.prototype.hasOwnProperty.call(customCents, mk)) fail('成员改派后出现重复键：' + mk);
          else customCents[mk] = d.customCents[id];
        });
        Object.keys(customCents).forEach(function (id) { addParticipant(id); });
      }
    } else {
      fail('承担方式无效');
    }

    d.unknownIds.forEach(function (id) {
      if (!d.reassign[id]) fail('请处理未知成员：' + id);
    });

    var payer = d.payerId == null ? '' : String(d.payerId);
    if (payer && !valid[payer]) {
      var choice = d.reassign[payer];
      if (choice === '__clear__') payer = '';
      else if (choice) payer = choice;
      else fail('请处理未知付款人：' + payer);
    }

    var out = glV2Clone(ex);
    out.mode = mode;
    out.amountCents = amount;
    out.ownerId = owner;
    out.participantIds = participants;
    out.payerId = payer;
    out.updatedAt = now;
    if (mode === 'actual') {
      out.actualCents = actual;
      out.customCents = null;
      out.customRatiosBp = null;
    } else if (mode === 'custom') {
      out.customType = d.customType;
      out.actualCents = null;
      out.customCents = customCents;
      out.customRatiosBp = customRatios;
    } else {
      out.actualCents = null;
      out.customCents = null;
      out.customRatiosBp = null;
    }

    var v = glValidateExpense(out, ids);
    if (!v.ok) v.errors.forEach(function (e) { fail(e.detail || e.code); });
    glExpenseIssues(out, ids).forEach(function (it) {
      if (it && it.level === 'block') fail(it.detail || it.code);
    });
    return { ok: errors.length === 0, errors: errors, expense: out };
  }

  function updateExpenseRepairPreview() {
    var t = currentV2Trip();
    var d = expenseRepairDraft;
    var box = $('#expense-repair-preview');
    if (!t || !d || !box) return;
    var built = buildRepairedExpense(t, d, Date.now());
    var html = '<div class="expense-preview-head"><span>修复预览</span><b>' +
      (built.ok ? '可保存' : '待修复') + '</b></div>';
    if (built.ok && built.expense) {
      html += '<div class="expense-preview-list">修复后总额 ' +
        cash((Number(built.expense.amountCents) || 0) / 100) + '</div>';
    } else {
      html += '<div class="expense-preview-errors">' +
        built.errors.slice(0, 5).map(function (x) { return esc(x); }).join('<br>') + '</div>';
    }
    box.innerHTML = html;
  }

  function openExpenseRepairEditor(exId) {
    var t = currentV2Trip();
    if (!t) { toast('当前行程不是 v2 行程'); return; }
    var ex = (t.expenses || []).find(function (x) {
      return x && !x.deleted && String(x.id) === String(exId);
    }) || null;
    if (!ex) { toast('费用不存在'); return; }
    var issues = glExpenseIssues(ex, expenseMemberIds(t));
    if (!issues.length) { toast('这笔费用没有需要修复的异常'); return; }
    expenseRepairDraft = expenseRepairDraftFromExpense(t, ex);
    renderExpenseRepairEditor();
    openSheet('#expense-repair-sheet');
  }

  function applyExpenseRepairBasis(basis) {
    var t = currentV2Trip();
    var d = expenseRepairDraft;
    if (!t || !d) return;
    syncExpenseRepairDraftFromForm();
    if (basis === 'detail') {
      var sum = null;
      if (d.mode === 'actual') {
        sum = 0;
        Object.keys(d.actualCents).forEach(function (id) { sum += Number(d.actualCents[id]) || 0; });
      } else if (d.mode === 'custom' && d.customType !== 'ratio') {
        sum = 0;
        Object.keys(d.customCents).forEach(function (id) { sum += Number(d.customCents[id]) || 0; });
      } else if (d.mode === 'custom' && d.customType === 'ratio') {
        toast('比例模式请直接编辑比例，合计必须为 100%');
        return;
      } else {
        toast('当前承担方式不支持以明细为准');
        return;
      }
      if (!(sum > 0)) { toast('明细金额必须大于 0'); return; }
      d.amountCents = sum;
    }
    renderExpenseRepairEditor();
  }

  function onExpenseRepairFormInput(ev) {
    syncExpenseRepairDraftFromForm();
    if (ev && ev.target && ev.target.name === 'repairCustomType') {
      renderExpenseRepairEditor();
      return;
    }
    updateExpenseRepairPreview();
  }

  function saveExpenseRepair(e) {
    if (e && e.preventDefault) e.preventDefault();
    var t = currentV2Trip();
    var d = expenseRepairDraft;
    if (!t || !d) return;
    syncExpenseRepairDraftFromForm();
    var now = Date.now();
    var built = buildRepairedExpense(t, d, now);
    if (!built.ok) {
      updateExpenseRepairPreview();
      toast(built.errors[0] || '费用数据仍未修复');
      return;
    }
    if (expenseRepairSaving) return;
    expenseRepairSaving = true;
    var ok = false;
    try {
      ok = v2CommitChange(function (next) {
        var trip = null;
        for (var i = 0; i < (next.trips || []).length; i++) {
          if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
        }
        if (!trip) throw new Error('行程不存在');
        var idx = -1;
        for (var j = 0; j < (trip.expenses || []).length; j++) {
          if (trip.expenses[j] && String(trip.expenses[j].id) === String(d.id)) { idx = j; break; }
        }
        if (idx < 0) throw new Error('费用不存在');
        var target = trip.expenses[idx];
        Object.keys(built.expense).forEach(function (k) {
          if (k !== 'id' && k !== 'createdAt') target[k] = built.expense[k];
        });
        target.updatedAt = now;
        trip.updatedAt = now;
        trip.costUpdatedAt = now;
      });
    } finally {
      expenseRepairSaving = false;
    }
    if (!ok) return;
    expenseRepairDraft = null;
    closeSheet('#expense-repair-sheet');
    renderTripDetail();
    renderTrips();
    renderStats();
    toast('费用已修复');
  }

  function onExpenseFormInput() {
    var d = state.tripExpenseDraft;
    if (!d) return;
    syncExpenseDraftFromForm(d.mode);
    updateExpensePreview();
  }

  function onExpenseFormChange(ev) {
    var d = state.tripExpenseDraft;
    if (!d) return;
    var name = ev.target && ev.target.name;
    if (name === 'mode') {
      syncExpenseDraftFromForm(d.mode);
      d.mode = ev.target.value;
      renderTripExpenseEditor();
      return;
    }
    if (name === 'cat') {
      syncExpenseDraftFromForm(d.mode);
      d.cat = ev.target.value;
      if (d.cat !== '交通') d.sub = '其他';
      renderTripExpenseEditor();
      return;
    }
    if (name === 'customType') {
      var oldType = d.customType;
      syncExpenseDraftFromForm(d.mode, oldType);
      d.customType = ev.target.value;
      renderTripExpenseEditor();
      return;
    }
    syncExpenseDraftFromForm(d.mode);
    updateExpensePreview();
  }

  function setExpenseParticipants(checked) {
    var f = $('#expense-form');
    if (!f) return;
    $$('[data-exp-participant]', f).forEach(function (cb) { cb.checked = checked; });
    syncExpenseDraftFromForm('sharedMembers');
    updateExpensePreview();
  }

  /* 阶段3 B3-1：装备承担方式展示/编辑（非重算）。 */
  var gearCostSaving = false;

  function gearCostAttemptedMissing(g) {
    return !!(g && g.costSnapshotCents == null &&
      (g.costSnapshotAt != null || g.costSnapshotSource != null ||
        g.costSnapshotUnitCents != null || g.costSnapshotUseCount != null));
  }

  function gearCostModeLabel(mode) {
    if (mode === 'shared') return '共同承担';
    if (mode === 'none') return '不计成本';
    return '个人承担';
  }

  function gearCostHasUnknownMember(t, g) {
    if (!g) return false;
    var ids = expenseMemberIds(t);
    var set = Object.create(null);
    ids.forEach(function (id) { set[id] = true; });
    var mode = g.costMode || 'personal';
    if (mode === 'personal') {
      var owner = g.ownerId == null ? '' : String(g.ownerId);
      return !!owner && !set[owner];
    }
    if (mode === 'shared') {
      var shares = Array.isArray(g.shareIds) ? g.shareIds : [];
      for (var i = 0; i < shares.length; i++) {
        if (!set[String(shares[i])]) return true;
      }
    }
    return false;
  }

  function gearSharesValidMembers(t, shares) {
    var ids = expenseMemberIds(t);
    var set = Object.create(null);
    ids.forEach(function (id) { set[id] = true; });
    var keys = Object.keys(shares || {});
    for (var i = 0; i < keys.length; i++) {
      if (!set[keys[i]]) return false;
    }
    return true;
  }

  function gearShareText(t, g, shares) {
    var entries = expenseShareEntries(t, shares);
    if (!entries.length) return '';
    var mode = (g && g.costMode) || 'personal';
    if (mode === 'personal') return '承担 · ' + esc(entries[0].name);
    var allSame = true;
    for (var i = 1; i < entries.length; i++) {
      if (entries[i].cents !== entries[0].cents) { allSame = false; break; }
    }
    if (allSame) {
      return entries.map(function (e) { return esc(e.name); }).join(' / ') +
        ' · 各 ' + cash(entries[0].cents / 100);
    }
    return entries.map(function (e) {
      return esc(e.name) + ' ' + cash(e.cents / 100);
    }).join(' · ');
  }

  function gearCostDisplay(t, g) {
    var mode = (g && g.costMode) || 'personal';
    if (gearCostAttemptedMissing(g)) {
      return { html: '快照异常，待专项处理', warn: true };
    }
    var snap = g && g.costSnapshotCents;
    var asset = assetById(g.assetId);
    var useMode = asset ? useModeOf(asset) : 'trip';
    if (mode === 'none') {
      var keep = (snap != null && glIsCents(snap))
        ? ' · 快照保留 ' + cash(snap / 100) : '';
      return { html: '不计成本' + keep, warn: false };
    }
    if (t.status === '已完成' && g.actualUse !== true) {
      return {
        html: '未使用' + (snap != null && glIsCents(snap)
          ? ' · 快照保留 ' + cash(snap / 100) : ''),
        warn: false
      };
    }
    if (useMode === 'daily' || useMode === 'none') {
      return { html: useMode === 'daily' ? '按天折算' : '不统计', warn: false };
    }
    if (snap != null && glIsCents(snap)) {
      var shares = glGearShares(g, snap);
      var line = shares ? gearShareText(t, g, shares) : '';
      var validMembers = shares ? gearSharesValidMembers(t, shares) : false;
      return {
        html: '本次成本 ' + cash(snap / 100) +
          (g.costSnapshotEstimated ? '（估算快照）' : '（快照）') +
          (line ? ' · ' + line : ' · 成员信息不完整'),
        warn: !shares || !validMembers
      };
    }
    if (snap != null) return { html: '数据不完整（快照异常）', warn: true };
    if (t.status === '已完成') return { html: '数据不完整（缺快照）', warn: true };
    return { html: '待完成', warn: false };
  }

  function gearCostDraftFromGear(t, g) {
    var mode = g.costMode || 'personal';
    var d = { id: g.id, mode: mode, ownerId: '', participants: {} };
    if (mode === 'personal') d.ownerId = g.ownerId || '';
    if (mode === 'shared') {
      (g.shareIds || []).forEach(function (id) {
        if (id != null) d.participants[String(id)] = true;
      });
    }
    return d;
  }

  function syncGearCostDraftFromForm(mode) {
    var d = state.tripGearCostDraft;
    var f = $('#gear-cost-form');
    if (!d || !f) return d;
    var selected = f.querySelector('input[name="costMode"]:checked');
    if (selected) d.mode = selected.value;
    var owner = f.querySelector('[data-gear-owner]');
    if (owner) d.ownerId = owner.value;
    if (mode === 'shared') {
      d.participants = {};
      $$('[data-gear-share]', f).forEach(function (cb) {
        if (cb.checked) d.participants[cb.getAttribute('data-gear-share')] = true;
      });
    }
    if (mode === 'none') {
      d.ownerId = '';
      d.participants = {};
    }
    return d;
  }

  function readGearCostForm() {
    var d = state.tripGearCostDraft;
    return d ? syncGearCostDraftFromForm(d.mode) : null;
  }

  function renderGearCostModeBody(t, d) {
    var ids = expenseMemberIds(t);
    if (d.mode === 'personal') {
      return '<div class="form-card"><label class="row"><span>承担人</span>' +
        '<select data-gear-owner><option value="">请选择</option>' +
        ids.map(function (id) {
          return '<option value="' + esc(id) + '"' +
            (d.ownerId === id ? ' selected' : '') + '>' +
            esc(memberNameOf(t, id) || '成员') + '</option>';
        }).join('') +
        '</select></label></div>';
    }
    if (d.mode === 'shared') {
      return '<div class="form-card"><div class="expense-shared-tools">' +
        '<button type="button" class="text-btn" data-gear-selectall="1">全选</button>' +
        '<button type="button" class="text-btn muted" data-gear-clear="1">清空</button>' +
        '</div><div class="expense-member-list">' +
        ids.map(function (id) {
          return '<label class="expense-member-check"><input type="checkbox" data-gear-share="' +
            esc(id) + '"' + (d.participants[id] ? ' checked' : '') + '> ' +
            esc(memberNameOf(t, id) || '成员') + '</label>';
        }).join('') +
        '</div></div>';
    }
    return '<div class="form-card"><p class="form-tip">不计入行程成本；原有成本快照保留，不重算。</p></div>';
  }

  function renderTripGearCostEditor() {
    var t = currentV2Trip();
    var d = state.tripGearCostDraft;
    var f = $('#gear-cost-form');
    if (!t || !d || !f) return;
    var g = (tripGearOf(t.id) || []).find(function (x) {
      return x && String(x.id) === String(d.id);
    }) || null;
    if (!g) return;
    var title = $('#gear-cost-title');
    if (title) title.textContent = (g.assetName || '装备') + ' · 承担方式';
    $$('input[name="costMode"]', f).forEach(function (r) {
      r.checked = r.value === d.mode;
    });
    var body = $('#gear-cost-mode-body');
    if (body) body.innerHTML = renderGearCostModeBody(t, d);
    updateGearCostPreview();
  }

  function buildGearCostChange(t, d) {
    var ids = expenseMemberIds(t);
    var memberSet = Object.create(null);
    ids.forEach(function (id) { memberSet[id] = true; });
    var errors = [];
    function add(msg) { if (msg && errors.indexOf(msg) < 0) errors.push(msg); }
    var mode = d.mode;
    if (mode !== 'personal' && mode !== 'shared' && mode !== 'none') {
      add('请选择承担方式');
      mode = 'personal';
    }
    var ownerId = '';
    var shareIds = [];
    if (mode === 'personal') {
      ownerId = d.ownerId == null ? '' : String(d.ownerId);
      if (!ownerId || !memberSet[ownerId]) add('请选择有效的承担人');
    } else if (mode === 'shared') {
      shareIds = Object.keys(d.participants || {}).filter(function (id) {
        return !!d.participants[id];
      });
      if (!shareIds.length) add('请选择至少一位共同承担成员');
      var seen = Object.create(null);
      shareIds.forEach(function (id) {
        if (!memberSet[id]) add('共同承担成员不存在');
        else if (seen[id]) add('共同承担成员重复');
        else seen[id] = 1;
      });
    }
    return {
      ok: !errors.length,
      errors: errors,
      fields: { mode: mode, ownerId: ownerId, shareIds: shareIds }
    };
  }

  function updateGearCostPreview() {
    var t = currentV2Trip();
    var d = state.tripGearCostDraft;
    var f = $('#gear-cost-form');
    var box = $('#gear-cost-preview');
    if (!t || !d || !f || !box) return;
    var g = (tripGearOf(t.id) || []).find(function (x) {
      return x && String(x.id) === String(d.id);
    }) || null;
    if (!g) return;
    var built = buildGearCostChange(t, d);
    var snap = g.costSnapshotCents;
    var asset = assetById(g.assetId);
    var useMode = asset ? useModeOf(asset) : 'trip';
    var inactive = t.status === '已完成' &&
      (g.actualUse !== true || useMode === 'daily' || useMode === 'none');
    var text = '';
    if (gearCostAttemptedMissing(g)) {
      text = '快照异常，待专项处理；B3-1 禁止保存';
      built.errors = built.errors.concat(['该装备存在待专项处理的快照异常']);
    } else if (built.fields.mode === 'none') {
      text = '不计成本' + (snap != null && glIsCents(snap)
        ? ' · 快照保留 ' + cash(snap / 100) : '');
    } else if (inactive) {
      text = '未实际使用/不统计；只保存承担方式，不生成快照';
    } else if (snap != null && glIsCents(snap)) {
      var temp = {
        costMode: built.fields.mode,
        ownerId: built.fields.ownerId,
        shareIds: built.fields.shareIds
      };
      var shares = glGearShares(temp, snap);
      text = '本次成本 ' + cash(snap / 100) + '（快照）' +
        (shares ? ' · ' + gearShareText(t, temp, shares) : '');
      if (!shares) built.errors = built.errors.concat(['成员信息不完整']);
    } else if (snap != null) {
      text = '快照异常；B3-1 不修改快照';
    } else if (t.status === '已完成') {
      text = '缺少快照；B3-1 不生成，重算留 B3-2';
    } else {
      text = '待完成；B3-1 不生成快照';
    }
    var errHtml = built.errors.length
      ? '<div class="expense-preview-errors">' + built.errors.slice(0, 5).map(function (x) {
        return esc(x);
      }).join('<br>') + '</div>'
      : '';
    box.innerHTML =
      '<div class="expense-preview-head"><span>承担预览</span><b>' +
        esc(gearCostModeLabel(built.fields.mode)) + '</b></div>' +
      '<div class="expense-preview-list">' + text + '</div>' +
      errHtml;
    var btn = $('#gear-cost-save');
    if (btn) btn.disabled = !built.ok;
  }

  function openTripGearCostEditor(gearId) {
    var t = currentV2Trip();
    if (!t) { toast('当前行程不是 v2 行程'); return; }
    var g = (tripGearOf(t.id) || []).find(function (x) {
      return x && String(x.id) === String(gearId);
    }) || null;
    if (!g) { toast('装备不存在'); return; }
    if (gearCostAttemptedMissing(g)) {
      toast('该装备存在待专项处理的快照异常，B3-1 暂不能修改承担方式');
      return;
    }
    if (gearCostHasUnknownMember(t, g)) {
      toast('该装备引用了不存在的成员，修复入口将在 B4 开放');
      return;
    }
    state.tripGearCostEditingId = g.id;
    state.tripGearCostDraft = gearCostDraftFromGear(t, g);
    renderTripGearCostEditor();
    openSheet('#trip-gear-cost-sheet');
  }

  function b3TargetUsageCheck(usage, tripId, assetId, inc) {
    var active = (usage || []).filter(function (u) {
      return u && !u.deleted && u.tripId === tripId && u.assetId === assetId;
    });
    if (active.length !== 1) {
      return {
        ok: false,
        reason: active.length
          ? '目标装备存在多条有效使用记录，暂不能重算'
          : '目标装备缺少有效使用记录，暂不能重算'
      };
    }
    if (Number(active[0].count) !== inc) {
      return { ok: false, reason: '目标装备使用次数与计次不一致，暂不能重算' };
    }
    return { ok: true, rec: active[0] };
  }

  function b3NonTargetDuplicateUsage(usage, tripId, targetAssetId) {
    var seen = Object.create(null);
    for (var i = 0; i < (usage || []).length; i++) {
      var u = usage[i];
      if (!u || u.deleted || u.tripId !== tripId || !u.assetId) continue;
      if (u.assetId === targetAssetId) continue;
      if (seen[u.assetId]) return true;
      seen[u.assetId] = 1;
    }
    return false;
  }

  function applyGearCostFields(target, fields, now) {
    target.costMode = fields.mode;
    if (fields.mode === 'personal') {
      target.ownerId = fields.ownerId;
      target.shareIds = [];
    } else if (fields.mode === 'shared') {
      target.ownerId = '';
      target.shareIds = fields.shareIds.slice();
    } else {
      target.ownerId = '';
      target.shareIds = [];
    }
    target.updatedAt = now;
  }

  function applyTargetSnapshot(target, unitCents, snapshotCents, inc, now) {
    target.costSnapshotCents = snapshotCents;
    target.costSnapshotUnitCents = unitCents;
    target.costSnapshotUseCount = inc;
    target.costSnapshotAt = now;
    target.costSnapshotSource = 'recalc';
    target.costSnapshotEstimated = false;
  }

  function saveTripGearCost(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (gearCostSaving) return;
    gearCostSaving = true;
    try {
      saveTripGearCostInner();
    } finally {
      gearCostSaving = false;
    }
  }

  function saveTripGearCostInner() {
    var t = currentV2Trip();
    if (!t) return;
    var d = readGearCostForm();
    if (!d) return;
    var g = (tripGearOf(t.id) || []).find(function (x) {
      return x && String(x.id) === String(d.id);
    }) || null;
    if (!g) { toast('装备不存在'); return; }
    if (gearCostAttemptedMissing(g)) {
      toast('该装备存在待专项处理的快照异常，B3-1 禁止保存');
      return;
    }
    if (gearCostHasUnknownMember(t, g)) {
      toast('该装备引用了不存在的成员，B3-1 禁止保存');
      return;
    }
    var built = buildGearCostChange(t, d);
    if (!built.ok) {
      updateGearCostPreview();
      toast(built.errors[0]);
      return;
    }
    if (g.costSnapshotCents != null && !glIsCents(g.costSnapshotCents)) {
      toast('目标装备快照异常，暂不能重算');
      return;
    }
    var asset = assetById(g.assetId);
    var useMode = asset ? useModeOf(asset) : 'trip';
    var inc = Math.max(1, Math.floor(Number(g.useIncrement) || 1));
    var recalcTarget = g.costMode === 'none' &&
      built.fields.mode === 'personal' &&
      t.status === '已完成' &&
      g.actualUse === true &&
      useMode === 'trip' &&
      g.costSnapshotCents == null &&
      !gearCostAttemptedMissing(g);
    if (recalcTarget) {
      var targetUsage = b3TargetUsageCheck(DB.usage, t.id, g.assetId, inc);
      if (!targetUsage.ok) { toast(targetUsage.reason); return; }
      if (b3NonTargetDuplicateUsage(DB.usage, t.id, g.assetId)) {
        toast('其他装备存在重复有效使用记录，请先由 B4 处理');
        return;
      }
      var unit0 = v2ResolveUnitCents(g.assetId, DB.usage);
      if (unit0 == null) {
        toast('目标装备单次成本缺失，暂不能重算');
        return;
      }
      var snap0 = glV2SnapshotFromUnit(unit0, inc);
      if (snap0 == null) {
        toast('目标装备快照金额超出可记录范围');
        return;
      }
      if (!window.confirm('将按当前单次成本为目标装备生成快照（¥' +
          (snap0 / 100).toFixed(2) + '）。继续吗？')) return;
    }
    var now = Date.now();
    var ok = v2CommitChange(function (next) {
      var trip = null;
      for (var i = 0; i < (next.trips || []).length; i++) {
        if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
      }
      if (!trip) throw new Error('行程不存在');
      var target = null;
      for (var j = 0; j < (next.tripGear || []).length; j++) {
        if (next.tripGear[j] && String(next.tripGear[j].id) === String(d.id)) {
          target = next.tripGear[j];
          break;
        }
      }
      if (!target) throw new Error('装备不存在');
      if (gearCostAttemptedMissing(target)) {
        throw new Error('装备存在待专项处理的快照异常');
      }
      if (recalcTarget && target.costSnapshotCents != null) {
        throw new Error('目标装备快照已变化，请重新打开后再试');
      }
      if (recalcTarget) {
        var tu = b3TargetUsageCheck(next.usage, t.id, target.assetId, inc);
        if (!tu.ok) throw new Error(tu.reason);
        if (b3NonTargetDuplicateUsage(next.usage, t.id, target.assetId)) {
          throw new Error('其他装备存在重复有效使用记录');
        }
        var unit = v2ResolveUnitCents(target.assetId, next.usage);
        if (unit == null) throw new Error('目标装备单次成本缺失');
        var snap = glV2SnapshotFromUnit(unit, inc);
        if (snap == null) throw new Error('目标装备快照金额超出可记录范围');
        applyGearCostFields(target, built.fields, now);
        applyTargetSnapshot(target, unit, snap, inc, now);
      } else {
        applyGearCostFields(target, built.fields, now);
      }
      trip.updatedAt = now;
    });
    if (!ok) return;
    state.tripGearCostEditingId = null;
    state.tripGearCostDraft = null;
    closeSheet('#trip-gear-cost-sheet');
    renderTripDetail();
    renderTrips();
    renderStats();
    toast(recalcTarget ? '装备快照已重算' : '承担方式已保存');
  }

  function onGearCostFormChange(ev) {
    var d = state.tripGearCostDraft;
    if (!d) return;
    var name = ev.target && ev.target.name;
    if (name === 'costMode') {
      var oldMode = d.mode;
      syncGearCostDraftFromForm(oldMode);
      d.mode = ev.target.value;
      if (d.mode === 'none') {
        d.ownerId = '';
        d.participants = {};
      }
      renderTripGearCostEditor();
      return;
    }
    syncGearCostDraftFromForm(d.mode);
    updateGearCostPreview();
  }

  function setGearCostParticipants(checked) {
    var f = $('#gear-cost-form');
    if (!f) return;
    $$('[data-gear-share]', f).forEach(function (cb) { cb.checked = checked; });
    syncGearCostDraftFromForm('shared');
    updateGearCostPreview();
  }

  function renderTripDetailV2(t) {
    var gears = tripGearOf(t.id);
    var plannedGears = gears.filter(function (g) { return g.planned; });
    var weight = tripWeight(t.id, true);
    var missingWeight = plannedGears.filter(function (g) {
      return !assetWeightOf(assetById(g.assetId));
    }).length;
    var tc = tripCost(t);
    var statusCls = TRIP_STATUS_CLASS[t.status] || 'plan';
    var members = Array.isArray(t.members) ? t.members : [];

    var gearHtml = gears.map(function (g) {
      var it = assetById(g.assetId);
      var name = it ? it.name : (g.assetName || '已删除的资产');
      var w = assetWeightOf(it);
      var mode = g.costMode || 'personal';
      var who = '个人承担';
      if (mode === 'shared') {
        var names = (g.shareIds || []).map(function (id) {
          return memberNameOf(t, id) || '成员不存在';
        });
        who = names.length ? names.join(' / ') + ' 分摊' : '分摊成员缺失';
      } else if (mode === 'none') {
        who = '不计成本';
      } else {
        var owner = memberNameOf(t, g.ownerId);
        who = '承担 · ' + (owner || '成员不存在');
      }
      var flags = '';
      if (t.status === '已完成') {
        flags = '<div class="trip-flags">' +
          '<span class="trip-flag ' + (g.actualCarry ? 'on' : '') + '">' +
            (g.actualCarry ? '已携带' : (g.actualCarry === false ? '未携带' : '携带未确认')) + '</span>' +
          '<span class="trip-flag use ' + (g.actualUse ? 'on' : '') + '">' +
            (g.actualUse ? '已使用 ×' + (g.useIncrement || 1) : '未使用') + '</span>' +
        '</div>';
      }
      var cost = gearCostDisplay(t, g);
      return '<div class="trip-gear-row">' +
        '<span class="trip-gear-ico" style="background:' + iconBg(it ? it.cat : '') + '">' +
          iconMarkup(it ? (it.iconImg || it.icon) : '📦') + '</span>' +
        '<div class="trip-gear-main">' +
          '<b>' + esc(name) + '</b>' +
          '<small>' + esc(g.source) + ' · ' + (g.planned ? '计划携带' : '未计划') +
            (w ? ' · ' + fmtWeight(w) : '') + ' · ' + esc(who) + '</small>' +
          flags +
          '<small class="trip-gear-cost' + (cost.warn ? ' warn' : '') + '">' + cost.html + '</small>' +
        '</div>' +
        '<div class="trip-gear-side"><b>' + (unitCostOf(it) == null ? '数据不足' : cash(unitCostOf(it))) + '</b><small>单次成本</small></div>' +
        '<button class="trip-gear-edit" type="button" data-trip-gear-cost="' + esc(g.id) + '" title="修改承担方式">改</button>' +
        '<button class="trip-gear-x" data-trip-gear-del="' + g.id + '" title="移除">×</button>' +
      '</div>';
    }).join('');

    var tripUsage = usageForTrip(t.id);
    var usageHtml = tripUsage.map(function (u) {
      var it = assetById(u.assetId);
      var hist = it && it.deleted ? ' · 资产已删除' : (!it && u.assetId ? ' · 资产不存在' : '');
      return '<div class="usage-mini">' +
        '<div class="usage-mini-main"><b>' + esc(it ? it.name : (u.assetName || '已删除的资产')) + '</b>' +
          '<small>' + fmtDate(u.date) + ' · ×' + (u.count || 1) + (u.notes ? ' · ' + esc(u.notes) : '') +
            hist + '</small></div>' +
        '<button class="text-btn danger" data-usage-del="' + u.id + '">撤销</button>' +
      '</div>';
    }).join('');

    var meta = [];
    if (t.location) meta.push('📍 ' + esc(t.location));
    if (t.weather) meta.push('🌤 ' + esc(t.weather));
    meta.push('👥 ' + members.length + ' 人');
    meta.push('🗓 ' + tripDayCount(t) + ' 天');

    var expenseCount = Number(tc.expenseCount) || 0;
    var invalidCount = Array.isArray(tc.invalidExpenses) ? tc.invalidExpenses.length : 0;
    var invalidCents = Number(tc.invalidExpenseCents) || 0;
    var expenseHead = '共 ' + (expenseCount + invalidCount) + ' 笔' +
      (invalidCount ? ' · 未计入 ' + invalidCount + ' 笔' +
        (invalidCents ? ' / ' + cash(invalidCents / 100) : '') : '');
    var catLabels = [['gear', '装备'], ['transport', '交通'], ['lodging', '住宿'], ['food', '餐饮'], ['other', '其他']];
    var catRows = catLabels.map(function (row) {
      var cents = Number(tc.byCategory && tc.byCategory[row[0]]) || 0;
      if (!cents) return '';
      return '<div class="trip-cost-row trip-cat-row"><span>' + row[1] + '</span><b>' + cash(cents / 100) + '</b></div>';
    }).join('');
    var avgText = tc.allAverageCents == null ? '数据不足' : cash(tc.allAverageCents / 100);
    var personRows = (members || []).map(function (m) {
      var p = tc.byPerson && tc.byPerson[m.id];
      if (!p) return '';
      return '<div class="trip-person-row"><div class="trip-person-main"><b>' + esc(m.name || '成员') + '</b>' +
        '<small>个人 ' + cash((p.individual || 0) / 100) + ' · 多人 ' + cash((p.multiBearer || 0) / 100) + '</small></div>' +
        '<b class="trip-person-total">' + cash((p.total || 0) / 100) + '</b></div>';
    }).join('');
    var costHtml =
      '<div class="trip-cost-row total"><span>总成本</span><b>' +
        costText(tc.total, tc.pending) + '</b></div>' +
      '<div class="trip-cost-row"><span>装备成本</span><b>' +
        costText(tc.gear, tc.pending) + '</b></div>' +
      '<div class="trip-cost-row"><span>有效费用</span><b>' + expenseCount + ' 笔</b></div>' +
      (catRows ? '<div class="trip-cat-list">' + catRows + '</div>' : '') +
      '<div class="trip-cost-row"><span>全行程平均（仅参考）</span><b>' + avgText + '</b></div>' +
      (!tc.complete ? '<p class="trip-cost-note warn">数据不完整' +
        (tc.missingGearCount ? '：' + tc.missingGearCount + ' 件装备缺快照' : '') +
        (invalidCount ? '；未计入费用 ' + invalidCount + ' 笔' +
          (invalidCents ? ' / ' + cash(invalidCents / 100) : '') : '') +
        '</p>' : '') +
      (personRows ? '<div class="form-section">每人承担</div><div class="form-card trip-person-list">' + personRows + '</div>' : '');

    $('#trip-detail-body').innerHTML =
      '<div class="trip-hero">' +
        '<div class="trip-hero-top">' +
          '<span class="trip-hero-ico">' + (TRIP_TYPE_ICON[t.type] || '🥾') + '</span>' +
          '<div class="trip-hero-main"><h2>' + esc(t.name) + '</h2>' +
            '<p>' + tripDatesText(t) + ' · ' + esc(t.type) + '</p></div>' +
          '<span class="trip-status ' + statusCls + '">' + esc(t.status) + '</span>' +
        '</div>' +
        '<div class="trip-hero-meta">' + meta.map(function (m) { return '<span>' + m + '</span>'; }).join('') + '</div>' +
      '</div>' +
      '<div class="trip-actions">' +
        '<button class="trip-act" data-trip-edit="' + t.id + '">✏️ 编辑行程</button>' +
        ((t.status === '计划中' || t.status === '进行中')
          ? '<button class="trip-act" data-trip-cancel="' + t.id + '">🚫 取消行程</button>' : '') +
        '<button class="trip-act danger" data-trip-delete="' + t.id + '">🗑️ 删除行程</button>' +
      '</div>' +
      '<div class="trip-section">' +
        '<div class="trip-section-head"><div><h3>成员</h3><p>共 ' + members.length + ' 人</p></div></div>' +
        renderTripMembersV2(t) +
      '</div>' +
      '<div class="trip-section">' +
        '<div class="trip-section-head"><div><h3>装备清单</h3><p>共 ' + gears.length + ' 件 · 计划携带 ' +
          plannedGears.length + ' 件' + (weight ? ' · 计划总重 ' + fmtWeight(weight) : '') + '</p></div>' +
          '<button class="trip-add-btn" data-trip-add-gear="1">＋ 添加装备</button></div>' +
        (gearHtml || '<div class="trip-empty-inline">还没有装备。可以套用模板，或从资产里添加。</div>') +
        (missingWeight ? '<div class="trip-miss">有 ' + missingWeight +
          ' 件装备还没填重量，计划总重未计入。</div>' : '') +
      '</div>' +
      '<div class="trip-section">' +
        '<div class="trip-section-head"><div><h3>费用</h3><p>' + expenseHead + '</p></div>' +
          '<button class="trip-add-btn" type="button" data-trip-expense-add="1">＋ 记一笔</button></div>' +
        costHtml +
        '<div class="trip-expense-list">' + renderTripExpenseList(t, tc) + '</div>' +
      '</div>' +
      (usageHtml ? '<div class="trip-section"><div class="trip-section-head"><div><h3>已生成使用记录</h3>' +
        '<p>撤销后，资产累计次数会同步回滚</p></div></div>' + usageHtml + '</div>' : '') +
      ((t.route || t.notes) ? '<div class="trip-section"><div class="trip-section-head"><div><h3>路线与备注</h3></div></div>' +
        (t.route ? '<p class="trip-text">' + esc(t.route) + '</p>' : '') +
        (t.notes ? '<p class="trip-text">' + esc(t.notes) + '</p>' : '') + '</div>' : '') +
      '<div style="height:8px"></div>';

    var main = $('#trip-detail-main');
    if (main) {
      main.className = 'btn-main';
      main.disabled = false;
      main.removeAttribute('data-trip-start');
      main.removeAttribute('data-trip-confirm');
      main.removeAttribute('data-trip-reopen');
      if (t.status === '计划中') {
        main.textContent = '开始行程';
        main.setAttribute('data-trip-start', t.id);
      } else if (t.status === '进行中') {
        main.textContent = '完成行程';
        main.setAttribute('data-trip-confirm', t.id);
      } else if (t.status === '已完成') {
        main.textContent = '调整实际使用';
        main.setAttribute('data-trip-confirm', t.id);
      } else {
        main.textContent = '恢复为计划中';
        main.setAttribute('data-trip-reopen', t.id);
      }
    }
  }

  function renderTripDetailUnknown(t) {
    $('#trip-detail-body').innerHTML =
      '<div class="trip-hero">' +
        '<div class="trip-hero-top">' +
          '<span class="trip-hero-ico">' + (TRIP_TYPE_ICON[t.type] || '🥾') + '</span>' +
          '<div class="trip-hero-main"><h2>' + esc(t.name || '未命名行程') + '</h2>' +
            '<p>' + tripDatesText(t) + '</p></div>' +
        '</div>' +
      '</div>' +
      '<div class="trip-readonly"><b>只读保护</b><br>此行程来自更新版本，当前客户端不认识这个数据模型。' +
        '请升级客户端后再编辑；不要用旧版本覆盖保存。</div>';
    var main = $('#trip-detail-main');
    if (main) {
      main.className = 'btn-main ghost';
      main.textContent = '只读';
      main.disabled = true;
      main.removeAttribute('data-trip-start');
      main.removeAttribute('data-trip-confirm');
      main.removeAttribute('data-trip-reopen');
    }
    var edit = $('#trip-detail-edit');
    if (edit) edit.disabled = true;
  }

  function renderTripDetail() {
    var t = tripById(state.tripId);
    if (!t) { closeSheet('#trip-sheet'); return; }
    var editBtn = $('#trip-detail-edit');
    if (editBtn) editBtn.disabled = false;
    var mainBtn = $('#trip-detail-main');
    if (mainBtn) mainBtn.disabled = false;
    var stage3Model = glStage3TripModel(t.costModel);
    if (stage3Model === 2) { renderTripDetailV2(t); return; }
    if (stage3Model === 99) { renderTripDetailUnknown(t); return; }
    var gears = tripGearOf(t.id);
    var plannedGears = gears.filter(function (g) { return g.planned; });
    var plannedCount = plannedGears.length;
    var missingWeight = plannedGears.filter(function (g) { return !assetWeightOf(assetById(g.assetId)); }).length;
    var weight = tripWeight(t.id, true);
    var tc = tripCost(t);
    var statusCls = TRIP_STATUS_CLASS[t.status] || 'plan';
    var gearHtml = gears.map(function (g) {
      var it = assetById(g.assetId);
      var name = it ? it.name : (g.assetName || '已删除的资产');
      var w = assetWeightOf(it);
      var uc = unitCostOf(it);
      var flags = '';
      if (t.status === '已完成') {
        flags = '<div class="trip-flags">' +
          '<span class="trip-flag ' + (g.actualCarry ? 'on' : '') + '">' +
            (g.actualCarry ? '已携带' : (g.actualCarry === false ? '未携带' : '携带未确认')) + '</span>' +
          '<span class="trip-flag use ' + (g.actualUse ? 'on' : '') + '">' +
            (g.actualUse ? '已使用 ×' + (g.useIncrement || 1) : '未使用') + '</span>' +
        '</div>';
      }
      return '<div class="trip-gear-row">' +
        '<span class="trip-gear-ico" style="background:' + iconBg(it ? it.cat : '') + '">' +
          iconMarkup(it ? (it.iconImg || it.icon) : '📦') + '</span>' +
        '<div class="trip-gear-main">' +
          '<b>' + esc(name) + '</b>' +
          '<small>' + esc(g.source) + ' · ' + (g.planned ? '计划携带' : '未计划') +
            (w ? ' · ' + fmtWeight(w) : '') + '</small>' +
          flags +
        '</div>' +
        '<div class="trip-gear-side"><b>' + (uc == null ? '数据不足' : cash(uc)) + '</b><small>单次成本</small></div>' +
        '<button class="trip-gear-x" data-trip-gear-del="' + g.id + '" title="移除">×</button>' +
      '</div>';
    }).join('');

    var missHtml = (t.templateMisses && t.templateMisses.length)
      ? '<div class="trip-miss">模板里有 ' + t.templateMisses.length + ' 项没匹配到资产：' +
        esc(t.templateMisses.join('、')) + '<br><span>先到「资产」里补上这些物品，再回来添加。</span></div>'
      : '';

    var tripUsage = usageForTrip(t.id);
    var usageHtml = tripUsage.map(function (u) {
      var it = assetById(u.assetId);
      var hist = it && it.deleted ? ' · 资产已删除' : (!it && u.assetId ? ' · 资产不存在' : '');
      return '<div class="usage-mini">' +
        '<div class="usage-mini-main"><b>' + esc(it ? it.name : (u.assetName || '已删除的资产')) + '</b>' +
          '<small>' + fmtDate(u.date) + ' · ×' + (u.count || 1) + (u.notes ? ' · ' + esc(u.notes) : '') +
            hist + '</small></div>' +
        '<button class="text-btn danger" data-usage-del="' + u.id + '">撤销</button>' +
      '</div>';
    }).join('');

    var meta = [];
    if (t.location) meta.push('📍 ' + esc(t.location));
    if (t.weather) meta.push('🌤 ' + esc(t.weather));
    if (t.companions) meta.push('👥 ' + t.companions + ' 人');
    meta.push('🗓 ' + tripDayCount(t) + ' 天');

    var extras = [];
    if (t.transport || t.transportCost) extras.push('交通：' + (t.transport ? esc(t.transport) + ' · ' : '') + cash(t.transportCost));
    if (t.lodging || t.lodgingCost) extras.push('住宿：' + (t.lodging ? esc(t.lodging) + ' · ' : '') + cash(t.lodgingCost));
    if (t.otherCost) extras.push('其他：' + cash(t.otherCost));

    var costHtml =
      '<div class="trip-cost-row"><span>装备成本' + (tc.used ? ' · ' + tc.used + ' 件实际使用' : '') + '</span><b>' +
        costText(tc.gear, tc.pending) + '</b></div>' +
      '<div class="trip-cost-row"><span>交通</span><b>' + cash(t.transportCost) + '</b></div>' +
      '<div class="trip-cost-row"><span>住宿</span><b>' + cash(t.lodgingCost) + '</b></div>' +
      '<div class="trip-cost-row"><span>其他</span><b>' + cash(t.otherCost) + '</b></div>' +
      '<div class="trip-cost-row total"><span>总成本</span><b>' + costText(tc.total, tc.pending) + '</b></div>' +
      '<div class="trip-cost-row"><span>人均' + (t.companions ? ' · ' + t.companions + ' 人' : '') + '</span><b>' +
        (tc.pending ? '待完成' : (tc.per == null ? '数据不足' : cash(tc.per))) + '</b></div>' +
      (extras.length ? '<p class="trip-cost-note">' + extras.join('<br>') + '</p>' : '');

    $('#trip-detail-body').innerHTML =
      '<div class="trip-hero">' +
        '<div class="trip-hero-top">' +
          '<span class="trip-hero-ico">' + (TRIP_TYPE_ICON[t.type] || '🥾') + '</span>' +
          '<div class="trip-hero-main"><h2>' + esc(t.name) + '</h2>' +
            '<p>' + tripDatesText(t) + ' · ' + esc(t.type) + '</p></div>' +
          '<span class="trip-status ' + statusCls + '">' + esc(t.status) + '</span>' +
        '</div>' +
        '<div class="trip-hero-meta">' + meta.map(function (m) { return '<span>' + m + '</span>'; }).join('') + '</div>' +
      '</div>' +
      '<div class="trip-actions">' +
        '<button class="trip-act" data-trip-edit="' + t.id + '">✏️ 编辑行程</button>' +
        ((t.status === '计划中' || t.status === '进行中')
          ? '<button class="trip-act" data-trip-cancel="' + t.id + '">🚫 取消行程</button>' : '') +
        '<button class="trip-act danger" data-trip-delete="' + t.id + '">🗑️ 删除行程</button>' +
      '</div>' +
      '<div class="trip-section">' +
        '<div class="trip-section-head"><div><h3>装备清单</h3><p>共 ' + gears.length + ' 件 · 计划携带 ' +
          plannedCount + ' 件' + (weight ? ' · 计划总重 ' + fmtWeight(weight) : '') + '</p></div>' +
          '<button class="trip-add-btn" data-trip-add-gear="1">＋ 添加装备</button></div>' +
        (gearHtml || '<div class="trip-empty-inline">还没有装备。可以套用模板，或从资产里添加。</div>') +
        missHtml +
        (missingWeight ? '<div class="trip-miss">有 ' + missingWeight +
          ' 件装备还没填重量，计划总重未计入。<br><span>到资产详情里补上重量即可，不影响保存。</span></div>' : '') +
      '</div>' +
      '<div class="trip-section">' +
        '<div class="trip-section-head"><div><h3>费用</h3><p>装备按实际使用摊到这一次</p></div></div>' +
        costHtml +
      '</div>' +
      (usageHtml ? '<div class="trip-section"><div class="trip-section-head"><div><h3>已生成使用记录</h3>' +
        '<p>撤销后，资产累计次数会同步回滚</p></div></div>' + usageHtml + '</div>' : '') +
      ((t.route || t.notes) ? '<div class="trip-section"><div class="trip-section-head"><div><h3>路线与备注</h3></div></div>' +
        (t.route ? '<p class="trip-text">' + esc(t.route) + '</p>' : '') +
        (t.notes ? '<p class="trip-text">' + esc(t.notes) + '</p>' : '') + '</div>' : '') +
      '<div style="height:8px"></div>';

    var main = $('#trip-detail-main');
    if (main) {
      main.className = 'btn-main';
      main.removeAttribute('data-trip-start');
      main.removeAttribute('data-trip-confirm');
      main.removeAttribute('data-trip-reopen');
      if (t.status === '计划中') {
        main.textContent = '开始行程';
        main.setAttribute('data-trip-start', t.id);
      } else if (t.status === '进行中') {
        main.textContent = '完成行程';
        main.setAttribute('data-trip-confirm', t.id);
      } else if (t.status === '已完成') {
        main.textContent = '调整实际使用';
        main.setAttribute('data-trip-confirm', t.id);
      } else {
        main.textContent = '恢复为计划中';
        main.setAttribute('data-trip-reopen', t.id);
      }
    }
  }

  function startTrip(id) {
    if (v2MigrationBlockBusinessWrite()) return;
    var t = tripById(id);
    if (!t || glStage3TripModel(t.costModel) === 99) return;
    if (v2MigrationBlockLegacy(t)) return;
    var now = Date.now();
    if (glStage3TripModel(t.costModel) === 2) {
      var ok = v2CommitChange(function (next) {
        var trip = null;
        for (var i = 0; i < (next.trips || []).length; i++) {
          if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
        }
        if (!trip) throw new Error('行程不存在');
        trip.status = '进行中';
        trip.updatedAt = now;
      });
      if (!ok) return;
    } else {
      t.status = '进行中';
      t.updatedAt = now;
      saveAll();
    }
    renderTrips();
    renderStats();
    closeSheet('#trip-sheet');
    toastIfSaved('行程已开始');
  }

  function reopenTrip(id) {
    if (v2MigrationBlockBusinessWrite()) return;
    var t = tripById(id);
    if (!t || glStage3TripModel(t.costModel) === 99) return;
    if (v2MigrationBlockLegacy(t)) return;
    var now = Date.now();
    if (glStage3TripModel(t.costModel) === 2) {
      var ok = v2CommitChange(function (next) {
        var trip = null;
        for (var i = 0; i < (next.trips || []).length; i++) {
          if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
        }
        if (!trip) throw new Error('行程不存在');
        trip.status = '计划中';
        trip.updatedAt = now;
      });
      if (!ok) return;
    } else {
      t.status = '计划中';
      t.updatedAt = now;
      saveAll();
    }
    renderTrips();
    renderStats();
    closeSheet('#trip-sheet');
    toastIfSaved('已恢复为计划中');
  }

  function rollbackTripUsage(tripId) {
    if (v2MigrationBlockBusinessWrite()) return;
    var now = Date.now();
    (DB.usage || []).forEach(function (u) {
      if (u && !u.deleted && u.tripId === tripId) {
        u.deleted = true;
        u.updatedAt = now;
      }
    });
    tripGearOf(tripId).forEach(function (g) {
      g.actualUse = false;
      g.updatedAt = now;
    });
    saveAll();
  }

  /* 阶段2：v2 取消。回滚可选；快照一律保留；单次保存失败整体恢复 */
  function cancelTripV2(t) {
    var rollback = false;
    if (usageForTrip(t.id).length) {
      if (window.confirm('这个行程已经生成过使用记录，要一起回滚吗？')) rollback = true;
    }
    var now = Date.now();
    var ok = v2CommitChange(function (next) {
      var trip = null;
      for (var i = 0; i < (next.trips || []).length; i++) {
        if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
      }
      if (!trip) throw new Error('行程不存在');
      trip.status = '已取消';
      trip.updatedAt = now;
      if (rollback) {
        (next.usage || []).forEach(function (u) {
          if (u && !u.deleted && u.tripId === t.id) {
            u.deleted = true;
            u.updatedAt = now;
          }
        });
        (next.tripGear || []).forEach(function (g) {
          if (g && !g.deleted && g.tripId === t.id) {
            g.actualUse = false;
            g.updatedAt = now;
          }
        });
      }
    });
    if (!ok) return;
    renderTrips();
    renderStats();
    openTrip(t.id);
    toastIfSaved('行程已取消');
  }

  function cancelTrip(id) {
    if (v2MigrationBlockBusinessWrite()) return;
    var t = tripById(id);
    if (!t || glStage3TripModel(t.costModel) === 99) return;
    if (v2MigrationBlockLegacy(t)) return;
    if (t.costModel === 2) { cancelTripV2(t); return; }
    if (usageForTrip(id).length) {
      if (window.confirm('这个行程已经生成过使用记录，要一起回滚吗？')) rollbackTripUsage(id);
    }
    t.status = '已取消';
    t.updatedAt = Date.now();
    saveAll();
    renderTrips();
    renderStats();
    openTrip(id);
    toastIfSaved('行程已取消');
  }

  /* 阶段2：v2 移除装备。只软删除并撤 usage；快照保留，撤销可恢复 */
  function removeTripGearV2(g) {
    var rec = null;
    (DB.usage || []).forEach(function (u) {
      if (!rec && u && !u.deleted && u.tripId === g.tripId && u.assetId === g.assetId) rec = u;
    });
    var recId = rec ? rec.id : '';
    var prevUse = !!g.actualUse;
    var now = Date.now();
    var ok = v2CommitChange(function (next) {
      var ng = null;
      for (var i = 0; i < (next.tripGear || []).length; i++) {
        if (next.tripGear[i] && next.tripGear[i].id === g.id) { ng = next.tripGear[i]; break; }
      }
      if (!ng) throw new Error('装备不存在');
      (next.usage || []).forEach(function (u) {
        if (u && !u.deleted && u.tripId === g.tripId && u.assetId === g.assetId) {
          u.deleted = true;
          u.updatedAt = now;
        }
      });
      var parentTrip = null;
      for (var t = 0; t < (next.trips || []).length; t++) {
        if (next.trips[t] && next.trips[t].id === g.tripId) { parentTrip = next.trips[t]; break; }
      }
      if (!parentTrip) throw new Error('行程不存在');
      parentTrip.updatedAt = now;
      ng.deleted = true;
      ng.actualUse = false;
      ng.updatedAt = now;
    });
    if (!ok) return;
    renderTripDetail();
    renderTrips();
    renderStats();
    toastIfSaved('已从清单移除', {
      action: '撤销',
      onAction: function () {
        var ts = Date.now();
        var ok2 = v2CommitChange(function (next) {
          var ng = null;
          for (var i = 0; i < (next.tripGear || []).length; i++) {
            if (next.tripGear[i] && next.tripGear[i].id === g.id) { ng = next.tripGear[i]; break; }
          }
          if (!ng) throw new Error('装备不存在');
          var parentTrip = null;
          for (var t = 0; t < (next.trips || []).length; t++) {
            if (next.trips[t] && next.trips[t].id === ng.tripId) { parentTrip = next.trips[t]; break; }
          }
          if (!parentTrip) throw new Error('行程不存在');
          parentTrip.updatedAt = ts;
          ng.deleted = false;
          ng.actualUse = prevUse;
          ng.updatedAt = ts;
          if (recId) {
            (next.usage || []).forEach(function (u) {
              if (u && u.id === recId) {
                u.deleted = false;
                u.updatedAt = ts;
              }
            });
          }
        });
        if (!ok2) return;
        renderTripDetail();
        renderTrips();
        renderStats();
        toastIfSaved('已恢复这件装备');
      }
    });
  }

  function removeTripGear(id) {
    if (v2MigrationBlockBusinessWrite()) return;
    var g = (DB.tripGear || []).find(function (x) { return x.id === id && !x.deleted; });
    if (!g) return;
    var trip = tripById(g.tripId);
    if (v2MigrationBlockLegacy(trip)) return;
    if (trip && trip.costModel === 2) { removeTripGearV2(g); return; }
    var rec = (DB.usage || []).find(function (u) {
      return !u.deleted && u.tripId === g.tripId && u.assetId === g.assetId;
    });
    var prevUse = !!g.actualUse;
    var now = Date.now();
    if (rec) { rec.deleted = true; rec.updatedAt = now; }
    g.deleted = true;
    g.actualUse = false;
    g.updatedAt = now;
    saveAll();
    renderTripDetail();
    renderTrips();
    renderStats();
    toastIfSaved('已从清单移除', {
      action: '撤销',
      onAction: function () {
        if (v2MigrationBlockBusinessWrite()) return;
        g.deleted = false;
        g.actualUse = prevUse;
        g.updatedAt = Date.now();
        if (rec) { rec.deleted = false; rec.updatedAt = Date.now(); }
        saveAll();
        renderTripDetail();
        renderTrips();
        renderStats();
        toastIfSaved('已恢复这件装备');
      }
    });
  }

  function openTripConfirm(id) {
    var t = tripById(id);
    if (!t || glStage3TripModel(t.costModel) === 99) return;
    state.confirmTripId = id;
    renderTripConfirm();
    openSheet('#trip-confirm-sheet');
  }

  function renderTripConfirm() {
    var t = tripById(state.confirmTripId);
    if (!t) { closeSheet('#trip-confirm-sheet'); return; }
    var gears = tripGearOf(t.id);
    $('#trip-confirm-sub').textContent = t.name + ' · 勾选实际携带和实际使用的装备';
    $('#trip-confirm-list').innerHTML = gears.length ? gears.map(function (g) {
      var it = assetById(g.assetId);
      var name = it ? it.name : (g.assetName || '已删除的资产');
      var carry = g.actualCarry == null ? !!g.planned : !!g.actualCarry;
      var use = !!g.actualUse;
      var mode = it ? useModeOf(it) : 'manual';
      var incHtml = mode === 'daily'
        ? '<span class="confirm-note">按天折算</span>'
        : (mode === 'none'
          ? '<span class="confirm-note">不统计</span>'
          : '<label class="confirm-inc">次数 <input type="number" min="1" step="1" inputmode="numeric" data-confirm-inc="' +
            g.id + '" value="' + (g.useIncrement || 1) + '"></label>');
      return '<div class="confirm-row">' +
        '<div class="confirm-main"><b>' + esc(name) + '</b><small>' + esc(g.source) +
          (g.planned ? ' · 计划携带' : ' · 未计划') + '</small></div>' +
        '<div class="confirm-checks">' +
          '<label class="confirm-check"><input type="checkbox" data-confirm-carry="' + g.id + '"' +
            (carry ? ' checked' : '') + '> 携带</label>' +
          '<label class="confirm-check"><input type="checkbox" data-confirm-use="' + g.id + '"' +
            (use ? ' checked' : '') + '> 使用</label>' +
          incHtml +
        '</div>' +
      '</div>';
    }).join('') : '<div class="trip-empty-inline">这个行程还没有装备，直接确认也可以完成。</div>';
  }

  /* 阶段2：v2 完成/调整实际使用。快照按 F2 顺序生成；重算必须确认；取消即中止整次保存 */
  function confirmTripV2(t) {
    var currentGears = tripGearOf(t.id);
    var formGears = currentGears.map(function (g) {
      var carryEl = $('[data-confirm-carry="' + g.id + '"]');
      var useEl = $('[data-confirm-use="' + g.id + '"]');
      var incEl = $('[data-confirm-inc="' + g.id + '"]');
      var carry = carryEl ? carryEl.checked : !!g.actualCarry;
      var use = useEl ? useEl.checked : !!g.actualUse;
      if (use) carry = true;
      var inc = Math.max(1, Math.floor(Number(incEl ? incEl.value : g.useIncrement) || 1));
      var asset = assetById(g.assetId);
      var x = glV2Clone(g);
      x.actualCarry = carry;
      x.actualUse = use;
      x.useIncrement = inc;
      x.assetName = asset ? asset.name : (g.assetName || '');
      return x;
    });

    var recalcIds = {}, needsConfirm = false;
    formGears.forEach(function (g) {
      if (!g.actualUse) return;
      var asset = assetById(g.assetId);
      var useMode = asset ? useModeOf(asset) : 'trip';
      var d = glV2SnapshotDecision(g, t.status, useMode);
      if (d.recalc) recalcIds[g.id] = true;
      if (d.confirm) needsConfirm = true;
    });

    if (needsConfirm) {
      if (!window.confirm('这次修改会按当前单次成本和计次重新计算装备成本快照。继续吗？')) return;
    }

    var now = Date.now();
    var source = needsConfirm ? 'recalc' : 'complete';
    var ok = v2CommitChange(function (next) {
      var trip = null;
      for (var i = 0; i < (next.trips || []).length; i++) {
        if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
      }
      if (!trip) throw new Error('行程不存在');
      var plan = glV2PlanCompletion({
        trip: trip,
        gears: formGears,
        usage: next.usage,
        now: now,
        today: trip.endDate || todayStr(),
        uid: uid,
        recalcIds: recalcIds,
        source: source,
        getUseMode: function (assetId) {
          var asset = assetById(assetId);
          return asset ? useModeOf(asset) : 'trip';
        },
        getDemo: function (assetId) {
          var asset = assetById(assetId);
          return !!(asset && asset.demo);
        },
        resolveUnitCents: v2ResolveUnitCents
      });
      if (!plan.ok) throw plan.error || new Error('快照计算失败');
      v2ApplyTripPlan(next, t.id, plan);
    });
    if (!ok) return;
    closeSheet('#trip-confirm-sheet');
    renderTrips();
    renderStats();
    openTrip(t.id);
    toastIfSaved('行程已完成，使用记录已生成');
  }

  /* 阶段2：显式重算入口（阶段4 UI 接入；调用前由 UI 负责确认） */
  function recalcTripSnapshots(tripId) {
    var t = tripById(tripId);
    if (!t || t.costModel !== 2 || t.status !== '已完成') return false;
    var now = Date.now();
    var recalcIds = {};
    tripGearOf(tripId).forEach(function (g) { recalcIds[g.id] = true; });
    var ok = v2CommitChange(function (next) {
      var trip = null;
      for (var i = 0; i < (next.trips || []).length; i++) {
        if (next.trips[i] && next.trips[i].id === tripId) { trip = next.trips[i]; break; }
      }
      if (!trip) throw new Error('行程不存在');
      var gears = (next.tripGear || []).filter(function (g) {
        return g && g.tripId === tripId && !g.deleted;
      });
      var plan = glV2PlanCompletion({
        trip: trip,
        gears: gears,
        usage: next.usage,
        now: now,
        today: trip.endDate || todayStr(),
        uid: uid,
        recalcIds: recalcIds,
        source: 'recalc',
        getUseMode: function (assetId) {
          var asset = assetById(assetId);
          return asset ? useModeOf(asset) : 'trip';
        },
        getDemo: function (assetId) {
          var asset = assetById(assetId);
          return !!(asset && asset.demo);
        },
        resolveUnitCents: v2ResolveUnitCents
      });
      if (!plan.ok) throw plan.error || new Error('快照重算失败');
      v2ApplyTripPlan(next, tripId, plan);
    });
    if (ok) {
      renderTripDetail();
      renderTrips();
      renderStats();
    }
    return ok;
  }

  function confirmTrip() {
    if (v2MigrationBlockBusinessWrite()) return;
    var t = tripById(state.confirmTripId);
    if (!t) return;
    if (v2MigrationBlockLegacy(t)) return;
    if (t.costModel === 2) { confirmTripV2(t); return; }
    var gears = tripGearOf(t.id);
    var now = Date.now();
    gears.forEach(function (g) {
      var carryEl = $('[data-confirm-carry="' + g.id + '"]');
      var useEl = $('[data-confirm-use="' + g.id + '"]');
      var incEl = $('[data-confirm-inc="' + g.id + '"]');
      var carry = carryEl ? carryEl.checked : !!g.actualCarry;
      var use = useEl ? useEl.checked : !!g.actualUse;
      if (use) carry = true;
      var inc = Math.max(1, Math.floor(Number(incEl ? incEl.value : g.useIncrement) || 1));
      g.actualCarry = carry;
      g.actualUse = use;
      g.useIncrement = inc;
      g.updatedAt = now;

      var matches = (DB.usage || []).filter(function (u) {
        return u && u.tripId === t.id && u.assetId === g.assetId;
      });
      var rec = matches.find(function (u) { return !u.deleted; }) || matches[0] || null;
      if (!use) {
        matches.forEach(function (u) {
          if (!u.deleted) { u.deleted = true; u.updatedAt = now; }
        });
        return;
      }
      var asset = assetById(g.assetId);
      var mode = asset ? useModeOf(asset) : 'manual';
      /* 常用按天折算、不统计的资产不在行程里计次 */
      if (mode === 'daily' || mode === 'none') return;
      if (!rec) {
        rec = {
          id: uid(), assetId: g.assetId, assetName: asset ? asset.name : (g.assetName || ''),
          tripId: t.id, date: t.endDate || todayStr(), count: inc,
          source: '行程生成', notes: '', updatedAt: now, deleted: false,
          demo: !!(asset && asset.demo)
        };
        DB.usage.push(rec);
      } else {
        rec.deleted = false;
        rec.assetName = asset ? asset.name : (g.assetName || rec.assetName || '');
        rec.date = t.endDate || rec.date || todayStr();
        rec.count = inc;
        rec.source = '行程生成';
        rec.notes = '';
        rec.updatedAt = now;
      }
      matches.forEach(function (u) {
        if (u !== rec && !u.deleted) { u.deleted = true; u.updatedAt = now; }
      });
    });
    t.status = '已完成';
    t.updatedAt = now;
    saveAll();
    closeSheet('#trip-confirm-sheet');
    renderTrips();
    renderStats();
    openTrip(t.id);
    toastIfSaved('行程已完成，使用记录已生成');
  }

  /* ---------- 手动补录 / 使用记录 ---------- */
  function openManualUsage(assetId) {
    var it = assetById(assetId);
    if (!it) return;
    var mode = useModeOf(it);
    if (mode !== 'trip' && mode !== 'manual') { toast('这件物品不按次统计'); return; }
    state.usageAssetId = assetId;
    var f = $('#usage-form');
    if (!f) return;
    $('#usage-title').textContent = '补录使用 · ' + it.name;
    f.elements.date.value = todayStr();
    f.elements.count.value = 1;
    f.elements.notes.value = '';
    openSheet('#usage-sheet');
  }

  function saveManualUsage(e) {
    e.preventDefault();
    if (v2MigrationBlockBusinessWrite()) return;
    var it = assetById(state.usageAssetId);
    if (!it) return;
    var mode = useModeOf(it);
    if (mode !== 'trip' && mode !== 'manual') { toast('这件物品不按次统计'); return; }
    var f = $('#usage-form');
    var d = f.elements.date.value;
    var count = Math.max(1, Math.floor(num(f.elements.count.value)));
    if (!d) { toast('请选择使用日期'); return; }
    DB.usage.push({
      id: uid(), assetId: it.id, assetName: it.name, tripId: null,
      date: d, count: count, source: '手动补录',
      notes: String(f.elements.notes.value || '').trim(),
      updatedAt: Date.now(), deleted: false, demo: !!it.demo
    });
    saveAll();
    closeSheet('#usage-sheet');
    if ($('#detail-sheet').classList.contains('open')) openDetail(it.id);
    renderTrips();
    renderStats();
    toastIfSaved('已补录使用记录');
  }

  function quickUse(assetId) {
    if (v2MigrationBlockBusinessWrite()) return;
    var it = assetById(assetId);
    if (!it) return;
    if (useModeOf(it) !== 'manual') { toast('这件物品不使用手动计数'); return; }
    var rec = {
      id: uid(), assetId: it.id, assetName: it.name, tripId: null,
      date: todayStr(), count: 1, source: '手动补录', notes: '',
      updatedAt: Date.now(), deleted: false, demo: !!it.demo
    };
    DB.usage.push(rec);
    saveAll();
    renderAssets();
    renderStats();
    if ($('#detail-sheet').classList.contains('open')) openDetail(it.id);
    toastIfSaved('已记 1 次使用 · ' + it.name, {
      action: '撤销',
      onAction: function () {
        if (v2MigrationBlockBusinessWrite()) return;
        rec.deleted = true;
        rec.updatedAt = Date.now();
        saveAll();
        renderAssets();
        renderStats();
        if ($('#detail-sheet').classList.contains('open')) openDetail(it.id);
        toastIfSaved('已撤销这次使用');
      }
    });
  }

  /* 阶段2：v2 撤销 usage。确认后把该装备排除出本次行程；快照保留；撤销可恢复 */
  function deleteUsageRecordV2(u, trip) {
    if (!window.confirm('撤销后，这件装备本次成本会从行程统计中排除（快照保留）。确认撤销？')) return;
    var now = Date.now();
    var gearPrev = [];
    tripGearOf(trip.id).forEach(function (g) {
      if (g.assetId === u.assetId) gearPrev.push({ id: g.id, actualUse: !!g.actualUse });
    });
    var ok = v2CommitChange(function (next) {
      var nu = null;
      for (var i = 0; i < (next.usage || []).length; i++) {
        if (next.usage[i] && next.usage[i].id === u.id) { nu = next.usage[i]; break; }
      }
      if (!nu) throw new Error('使用记录不存在');
      var parentTrip = null;
      for (var t = 0; t < (next.trips || []).length; t++) {
        if (next.trips[t] && next.trips[t].id === trip.id) { parentTrip = next.trips[t]; break; }
      }
      if (!parentTrip) throw new Error('行程不存在');
      parentTrip.updatedAt = now;
      nu.deleted = true;
      nu.updatedAt = now;
      (next.tripGear || []).forEach(function (g) {
        if (g && !g.deleted && g.tripId === trip.id && g.assetId === u.assetId) {
          g.actualUse = false;
          g.updatedAt = now;
        }
      });
    });
    if (!ok) return;
    refreshUsageViews(u.assetId);
    toastIfSaved('已撤销这条使用记录', {
      action: '恢复',
      onAction: function () {
        var ts = Date.now();
        var ok2 = v2CommitChange(function (next) {
          var nu = null;
          for (var i = 0; i < (next.usage || []).length; i++) {
            if (next.usage[i] && next.usage[i].id === u.id) { nu = next.usage[i]; break; }
          }
          if (!nu) throw new Error('使用记录不存在');
          var parentTrip = null;
          for (var t = 0; t < (next.trips || []).length; t++) {
            if (next.trips[t] && next.trips[t].id === trip.id) { parentTrip = next.trips[t]; break; }
          }
          if (!parentTrip) throw new Error('行程不存在');
          parentTrip.updatedAt = ts;
          nu.deleted = false;
          nu.updatedAt = ts;
          gearPrev.forEach(function (s) {
            (next.tripGear || []).forEach(function (g) {
              if (g && g.id === s.id) {
                g.actualUse = s.actualUse;
                g.updatedAt = ts;
              }
            });
          });
        });
        if (!ok2) return;
        refreshUsageViews(u.assetId);
        toastIfSaved('已恢复这条记录');
      }
    });
  }

  function deleteUsageRecord(id) {
    if (v2MigrationBlockBusinessWrite()) return;
    var u = (DB.usage || []).find(function (x) { return x.id === id && !x.deleted; });
    if (!u) return;
    if (u.tripId && v2MigrationBlockLegacy(tripById(u.tripId))) return;
    if (u.tripId) {
      var usageTrip = tripById(u.tripId);
      if (usageTrip && usageTrip.costModel === 2) { deleteUsageRecordV2(u, usageTrip); return; }
    }
    var now = Date.now();
    var gearSnaps = [];
    if (u.tripId) {
      tripGearOf(u.tripId).forEach(function (g) {
        if (g.assetId !== u.assetId) return;
        gearSnaps.push({ g: g, actualUse: !!g.actualUse });
        g.actualUse = false;
        g.updatedAt = now;
      });
    }
    u.deleted = true;
    u.updatedAt = now;
    saveAll();
    refreshUsageViews(u.assetId);
    toastIfSaved('已撤销这条使用记录', {
      action: '恢复',
      onAction: function () {
        if (v2MigrationBlockBusinessWrite()) return;
        var ts = Date.now();
        u.deleted = false;
        u.updatedAt = ts;
        gearSnaps.forEach(function (s) {
          s.g.actualUse = s.actualUse;
          s.g.updatedAt = ts;
        });
        saveAll();
        refreshUsageViews(u.assetId);
        toastIfSaved('已恢复这条记录');
      }
    });
  }

  /* 撤销/恢复使用记录后，把所有可能显示它的地方刷新一遍 */
  function refreshUsageViews(assetId) {
    if ($('#detail-sheet').classList.contains('open')) openDetail(assetId);
    if ($('#trip-sheet').classList.contains('open')) renderTripDetail();
    if ($('#trip-confirm-sheet').classList.contains('open')) renderTripConfirm();
    renderUsage();
    renderTrips();
    renderStats();
    renderAssets();
  }

  /* 台账里已经有你自己的真实记录了吗？有的话示例数据就该退场 */
  function hasRealData() {
    return (DB.items || []).some(function (x) { return x && !x.demo && !x.deleted; });
  }

  /* 使用记录的基础集合：排除删除、示例、owner 不存在的记录；
     owner 已软删除的历史 usage 保留，供记录中心展示“资产已删除”。 */
  function usageBaseList() {
    var realMode = hasRealData();
    return (DB.usage || []).filter(function (u) {
      if (!u || u.deleted) return false;
      var owner = u.assetId ? assetById(u.assetId) : null;
      if (realMode && (u.demo || (owner && owner.demo))) return false;
      if (u.assetId && !owner) return false;
      return true;
    });
  }

  function renderUsage() {
    var chips = [
      { k: 'all', t: '全部' }, { k: '30', t: '近 30 天' }, { k: 'year', t: '今年' }
    ].map(function (x) {
      return '<button class="chip ' + (state.usageRange === x.k ? 'on' : '') +
        '" data-usage-range="' + x.k + '">' + x.t + '</button>';
    }).join('');
    var chipsBox = $('#usage-chips');
    if (chipsBox) chipsBox.innerHTML = chips;

    var scope = state.usageScope === 'all' ? 'all' : 'outdoor';
    var base = usageBaseList();
    var outN = base.filter(function (u) {
      var owner = u.assetId ? assetById(u.assetId) : null;
      return owner && isOutdoorItemIncludingDeleted(owner);
    }).length;
    var scopeBox = $('#usage-scope');
    if (scopeBox) {
      scopeBox.innerHTML =
        '<button class="usage-scope-btn' + (scope === 'outdoor' ? ' on' : '') +
          '" data-usage-scope="outdoor">户外装备 <b>' + outN + '</b> 条</button>' +
        '<button class="usage-scope-btn' + (scope === 'all' ? ' on' : '') +
          '" data-usage-scope="all">全部记录 <b>' + base.length + '</b> 条</button>';
    }

    var q = state.usageQ.trim().toLowerCase();
    var now = new Date();
    var year = now.getFullYear();
    var list = base.filter(function (u) {
      var owner = u.assetId ? assetById(u.assetId) : null;
      if (scope === 'outdoor' && (!owner || !isOutdoorItemIncludingDeleted(owner))) return false;
      if (state.usageRange === '30' && diffDays(u.date) > 30) return false;
      if (state.usageRange === 'year' && parseDate(u.date) && parseDate(u.date).getFullYear() !== year) return false;
      if (!q) return true;
      var trip = u.tripId ? (DB.trips || []).find(function (t) { return t.id === u.tripId; }) : null;
      var hay = [u.assetName, u.notes, trip ? trip.name : ''].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    }).sort(function (a, b) {
      return String(b.date || '').localeCompare(String(a.date || '')) ||
        (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    var totalCount = list.reduce(function (s, u) { return s + (Number(u.count) || 1); }, 0);
    var box = $('#usage-list');
    if (box) {
      box.innerHTML = list.map(function (u) {
        var it = assetById(u.assetId);
        var ownerDeleted = !!(it && it.deleted);
        var name = it ? it.name : (u.assetName || '已删除的资产');
        var trip = u.tripId ? (DB.trips || []).find(function (t) { return t.id === u.tripId; }) : null;
        var source = u.source || '手动补录';
        var nonOutdoor = scope === 'all' && !(it && isOutdoorItemIncludingDeleted(it));
        return '<div class="usage-row">' +
          '<div class="usage-date"><b>' + (u.date ? u.date.slice(5) : '—') + '</b><small>' +
            (u.date ? u.date.slice(0, 4) : '') + '</small></div>' +
          '<div class="usage-main"><b>' + esc(name) + '</b>' +
            '<small>' + esc(source) + (trip ? ' · ' + esc(trip.name) : '') +
            (u.notes ? ' · ' + esc(u.notes) : '') +
            (ownerDeleted ? ' · 资产已删除' : '') +
            (nonOutdoor ? ' · 非户外' : '') + '</small></div>' +
          '<div class="usage-count">×' + (u.count || 1) + '</div>' +
          '<button class="usage-del" type="button" data-usage-del="' + u.id + '">撤销</button>' +
          (trip ? '<button class="usage-jump" data-usage-jump="' + trip.id + '" title="查看行程">›</button>' : '') +
        '</div>';
      }).join('');
    }
    var empty = $('#usage-empty');
    if (empty) {
      var filtered = q || state.usageRange !== 'all';
      var title = filtered ? '没有匹配的使用记录'
        : (scope === 'outdoor' ? '还没有户外使用记录' : '还没有使用记录');
      var hint = filtered ? '换个关键词或时间范围'
        : (scope === 'outdoor'
          ? '完成一次行程，或在户外装备详情里补录；也可以切到「全部记录」'
          : '完成一次行程，或在资产详情里补录');
      empty.classList.toggle('hidden', list.length > 0);
      empty.innerHTML = '<div class="empty-ico">🧾</div><p>' + title + '</p><span>' + hint + '</span>';
    }
    var sum = $('#usage-summary');
    if (sum) {
      var historyCount = list.filter(function (u) {
        var it = assetById(u.assetId);
        return !!(it && it.deleted);
      }).length;
      sum.textContent = (scope === 'all' ? '全部记录' : '户外装备') + '：' + list.length +
        ' 条 · 共 ' + totalCount + ' 次使用' +
        (historyCount ? ' · 含历史 ' + historyCount + ' 条（不计入资产分析）' : '');
    }
    var dailyCount = (DB.items || []).filter(function (x) {
      return x && !x.deleted && useModeOf(x) === 'daily';
    }).length;
    var foot = $('#usage-foot');
    if (foot) {
      foot.classList.toggle('hidden', !dailyCount);
      foot.textContent = dailyCount ? '另有 ' + dailyCount + ' 件常用设备按天折算，折算天数不在这里显示。' : '';
    }
  }

  /* ---------- 打包模板 ---------- */
  function renderTemplates() {
    var box = $('#tpl-list');
    if (!box) return;
    var list = (DB.templates || []).filter(function (t) { return t && !t.deleted; })
      .sort(function (a, b) {
        if (!!b.system !== !!a.system) return b.system ? 1 : -1;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
    box.innerHTML = list.map(function (t) {
      return '<article class="tpl-card" data-tpl="' + t.id + '">' +
        '<div class="tpl-card-top"><span class="tpl-ico">' + (TRIP_TYPE_ICON[t.tripType] || '📋') + '</span>' +
          '<div class="tpl-main"><h3>' + esc(t.name) + '</h3>' +
            '<p>' + esc(t.tripType) + ' · ' + esc(t.season) + ' · ' + (t.items || []).length + ' 项</p></div>' +
          (t.system ? '<span class="tpl-badge">系统预置</span>' : '<span class="mine-chev">›</span>') +
        '</div>' +
        (t.notes ? '<p class="tpl-note">' + esc(t.notes) + '</p>' : '') +
      '</article>';
    }).join('');
    var empty = $('#tpl-empty');
    if (empty) {
      empty.classList.toggle('hidden', list.length > 0);
      empty.innerHTML = '<div class="empty-ico">📋</div><p>还没有打包模板</p>' +
        '<span>点下面的「新建模板」，把常带的东西存成一套</span>';
    }
  }

  function openTemplateView(id) {
    var t = (DB.templates || []).find(function (x) { return x.id === id && !x.deleted; });
    if (!t) return;
    if (!t.system) { openTemplateEditor(t); return; }
    state.tplViewId = id;
    $('#tpl-view-title').textContent = t.name;
    $('#tpl-view-body').innerHTML =
      '<div class="tpl-view-head"><span class="tpl-ico">' + (TRIP_TYPE_ICON[t.tripType] || '📋') + '</span>' +
        '<div><b>' + esc(t.name) + '</b><p>' + esc(t.tripType) + ' · ' + esc(t.season) + ' · 系统预置</p></div></div>' +
      (t.notes ? '<p class="trip-text">' + esc(t.notes) + '</p>' : '') +
      '<div class="tpl-items-view">' + (t.items || []).map(function (item) {
        return '<div class="tpl-item-view"><span>' + esc(item.name) + '</span>' +
          (item.required ? '<em>必选</em>' : '<small>选带</small>') + '</div>';
      }).join('') + '</div>' +
      '<p class="form-tip">系统模板不能直接改。复制一份，就能按自己的装备调整。</p>';
    openSheet('#tpl-view-sheet');
  }

  function openTemplateEditor(t) {
    if (t && t.system) { openTemplateView(t.id); return; }
    state.tplEditingId = t ? t.id : null;
    state.tplItems = t ? (t.items || []).map(function (x) {
      return {
        id: x.id || uid(), assetId: x.assetId || '', gearId: x.gearId || '',
        name: x.name || '', required: !!x.required, notes: x.notes || ''
      };
    }) : [];
    var f = $('#tpl-form');
    if (!f) return;
    var el = f.elements;
    el.tripType.innerHTML = TRIP_TYPES.map(function (x) { return '<option>' + x + '</option>'; }).join('');
    el.season.innerHTML = SEASONS.map(function (x) { return '<option>' + x + '</option>'; }).join('');
    $('#tpl-editor-title').textContent = t ? '编辑模板' : '新建模板';
    el.name.value = t ? t.name : '';
    el.tripType.value = t ? t.tripType : TRIP_TYPES[0];
    el.season.value = t ? t.season : '通用';
    el.notes.value = t ? (t.notes || '') : '';
    $('#tpl-danger').classList.toggle('hidden', !t);
    renderTemplateEditorItems();
    openSheet('#tpl-editor-sheet');
  }

  function renderTemplateEditorItems() {
    var box = $('#tpl-items');
    if (!box) return;
    if (!state.tplItems.length) {
      box.innerHTML = '<div class="trip-empty-inline">还没有物品。从资产选择，或直接输入名称添加。</div>';
      return;
    }
    box.innerHTML = state.tplItems.map(function (item) {
      var src = item.assetId ? '资产' : (item.gearId ? '装备库' : '文字');
      return '<div class="tpl-item-row">' +
        '<div class="tpl-item-main"><b>' + esc(item.name || '未命名') + '</b><small>' + src + '</small></div>' +
        '<label class="tpl-req"><input type="checkbox" data-tpl-req="' + item.id + '"' +
          (item.required ? ' checked' : '') + '> 必选</label>' +
        '<button class="trip-gear-x" data-tpl-item-del="' + item.id + '" title="移除">×</button>' +
      '</div>';
    }).join('');
  }

  function addTplTextItem() {
    var input = $('#tpl-item-input');
    var name = String(input.value || '').trim();
    if (!name) { toast('先输入物品名称'); input.focus(); return; }
    state.tplItems.push({
      id: uid(), assetId: '', gearId: '', name: name, required: true, notes: ''
    });
    input.value = '';
    renderTemplateEditorItems();
  }

  function saveTemplateEditor(e) {
    e.preventDefault();
    if (v2MigrationBlockBusinessWrite()) return;
    var f = $('#tpl-form');
    var el = f.elements;
    var name = String(el.name.value || '').trim();
    if (!name) { toast('请填写模板名称'); el.name.focus(); return; }
    if (!state.tplItems.length) { toast('至少添加一件物品'); return; }
    var existing = state.tplEditingId
      ? (DB.templates || []).find(function (x) { return x.id === state.tplEditingId; })
      : null;
    var now = Date.now();
    var tpl = existing || { id: uid(), system: false, deleted: false, createdAt: now };
    tpl.name = name;
    tpl.tripType = el.tripType.value;
    tpl.season = el.season.value;
    tpl.notes = String(el.notes.value || '').trim();
    tpl.items = state.tplItems.map(function (x) {
      return {
        id: x.id || uid(), assetId: x.assetId || '', gearId: x.gearId || '',
        name: x.name || '', required: !!x.required, notes: x.notes || ''
      };
    });
    tpl.updatedAt = now;
    if (!existing) DB.templates.push(tpl);
    saveAll();
    closeSheet('#tpl-editor-sheet');
    renderTemplates();
    renderTrips();
    toastIfSaved(existing ? '模板已更新' : '模板已保存');
  }

  function deleteTemplate(id) {
    if (v2MigrationBlockBusinessWrite()) return;
    var t = (DB.templates || []).find(function (x) { return x.id === id && !x.deleted; });
    if (!t || t.system) return;
    if (!window.confirm('删除模板「' + t.name + '」？')) return;
    t.deleted = true;
    t.updatedAt = Date.now();
    saveAll();
    closeSheet('#tpl-editor-sheet');
    renderTemplates();
    renderTrips();
    toastIfSaved('模板已删除');
  }

  function copySystemTemplate() {
    if (v2MigrationBlockBusinessWrite()) return;
    var t = (DB.templates || []).find(function (x) { return x.id === state.tplViewId && !x.deleted; });
    if (!t) return;
    var now = Date.now();
    var copy = {
      id: uid(), name: t.name + '（副本）', tripType: t.tripType, season: t.season,
      system: false, notes: t.notes || '', createdAt: now, updatedAt: now, deleted: false,
      items: (t.items || []).map(function (x) {
        return {
          id: uid(), assetId: x.assetId || '', gearId: x.gearId || '',
          name: x.name || '', required: !!x.required, notes: x.notes || ''
        };
      })
    };
    DB.templates.push(copy);
    saveAll();
    closeSheet('#tpl-view-sheet');
    renderTemplates();
    openTemplateEditor(copy);
    toastIfSaved('已复制，可以改了');
  }

  /* ---------- 资产选择器 ---------- */
  function openAssetPicker(mode, tripId) {
    state.pickerMode = mode;
    state.pickerTripId = tripId || null;
    state.pickerSelected = {};
    state.pickerQ = '';
    state.pickerScope = 'outdoor';
    $('#picker-title').textContent = mode === 'trip' ? '添加装备' : '选择资产';
    $('#picker-q').value = '';
    renderPicker();
    openSheet('#picker-sheet');
  }

  function renderPicker() {
    var box = $('#picker-list');
    if (!box) return;
    var q = state.pickerQ.trim().toLowerCase();
    var scope = state.pickerScope === 'all' ? 'all' : 'outdoor';
    var exclude = {};
    if (state.pickerMode === 'trip' && state.pickerTripId) {
      tripGearOf(state.pickerTripId).forEach(function (g) { exclude[g.assetId] = true; });
    }
    var active = (DB.items || []).filter(function (it) { return it && !it.deleted; });
    var outN = active.filter(function (it) { return isOutdoorItem(it); }).length;
    var scopeBox = $('#picker-scope');
    if (scopeBox) {
      scopeBox.innerHTML =
        '<button class="chip' + (scope !== 'all' ? ' on' : '') + '" data-picker-scope="outdoor">只看户外 ' + outN + '</button>' +
        '<button class="chip' + (scope === 'all' ? ' on' : '') + '" data-picker-scope="all">全部资产 ' + active.length + '</button>';
    }
    var list = active.filter(function (it) {
      if (exclude[it.id]) return false;
      if (scope !== 'all' && !isOutdoorItem(it)) return false;
      if (!q) return true;
      return (it.name + ' ' + (it.cat || '') + ' ' + (it.gearCat || '')).toLowerCase().indexOf(q) >= 0;
    }).sort(assetBaseCmp); /* 跟资产列表一样按购买时间倒序，新买的在前 */
    box.innerHTML = list.length ? list.map(function (it) {
      var on = !!state.pickerSelected[it.id];
      var outdoor = isOutdoorItem(it);
      return '<button class="picker-row ' + (on ? 'on' : '') + '" data-picker-pick="' + it.id + '">' +
        '<span class="picker-ico" style="background:' + iconBg(it.cat) + '">' +
          iconMarkup(it.iconImg || it.icon) + '</span>' +
        '<span class="picker-main"><b>' + esc(it.name) + '</b><small>' + esc(it.cat || '') +
          (outdoor ? '' : ' · 非户外') +
          (assetWeightOf(it) ? ' · ' + fmtWeight(assetWeightOf(it)) : '') + '</small></span>' +
        '<span class="picker-check">' + (on ? '✓' : '') + '</span>' +
      '</button>';
    }).join('') : '<div class="trip-empty-inline">' +
      (scope === 'outdoor' ? '没有匹配的户外装备，试试「全部资产」' : '没有可添加的资产') + '</div>';
    var n = Object.keys(state.pickerSelected).length;
    var btn = $('#picker-add');
    if (btn) btn.textContent = (state.pickerMode === 'trip' ? '加入清单' : '加入模板') + (n ? '（' + n + '）' : '');
  }

  function togglePicker(id) {
    if (state.pickerSelected[id]) delete state.pickerSelected[id];
    else state.pickerSelected[id] = true;
    renderPicker();
  }

  function addPicked() {
    if (v2MigrationBlockBusinessWrite()) return;
    var ids = Object.keys(state.pickerSelected);
    if (!ids.length) { toast('先选几件装备'); return; }
    var now = Date.now();
    if (state.pickerMode === 'trip') {
      var t = tripById(state.pickerTripId);
      if (!t) return;
      if (v2MigrationBlockLegacy(t)) return;
      if (glStage3TripModel(t.costModel) === 2 && !STAGE3_V2_CREATE) {
        toast('真实环境阶段3禁止写入 v2 数据；请在隔离测试环境操作');
        return;
      }
      var pendingIds = ids.filter(function (id) {
        return !!assetById(id) && !tripGearFor(t.id, id);
      });
      if (!pendingIds.length) { toast('这些装备已经在清单里'); return; }
      var added = 0, extra = 0;
      if (glStage3TripModel(t.costModel) === 2) {
        var ok = v2CommitChange(function (next) {
          var trip = null;
          for (var i = 0; i < (next.trips || []).length; i++) {
            if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
          }
          if (!trip) throw new Error('行程不存在');
          var existing = Object.create(null);
          (next.tripGear || []).forEach(function (x) {
            if (x && x.tripId === trip.id && !x.deleted) existing[x.assetId] = true;
          });
          pendingIds.forEach(function (id) {
            var it = assetById(id);
            if (!it || existing[id]) return;
            added++;
            if (!isOutdoorItem(it)) extra++;
            var gear = {
              id: uid(), tripId: trip.id, assetId: it.id, assetName: it.name,
              source: '手动添加', planned: true, actualCarry: null, actualUse: null,
              useIncrement: 1, notes: '', updatedAt: now, deleted: false
            };
            glV2NormalizeGear(gear, trip.members, { uid: uid, now: now });
            next.tripGear.push(gear);
            existing[id] = true;
          });
          trip.updatedAt = now;
        });
        if (!ok) return;
      } else {
        pendingIds.forEach(function (id) {
          var it = assetById(id);
          if (!it || tripGearFor(t.id, id)) return;
          added++;
          if (!isOutdoorItem(it)) extra++;
          DB.tripGear.push({
            id: uid(), tripId: t.id, assetId: it.id, assetName: it.name,
            source: '手动添加', planned: true, actualCarry: null, actualUse: null,
            useIncrement: 1, notes: '', updatedAt: now, deleted: false
          });
        });
        t.updatedAt = now;
        saveAll();
      }
      closeSheet('#picker-sheet');
      renderTripDetail();
      renderTrips();
      toastIfSaved('已加入 ' + added + ' 件装备' + (extra ? '，' + extra + ' 件不计入户外分析' : ''));
      return;
    }
    ids.forEach(function (id) {
      var it = assetById(id);
      if (!it) return;
      if (state.tplItems.some(function (x) { return x.assetId === id; })) return;
      state.tplItems.push({
        id: uid(), assetId: it.id, gearId: it.catalogId || '', name: it.name,
        required: true, notes: ''
      });
    });
    closeSheet('#picker-sheet');
    renderTemplateEditorItems();
    toast('已加入模板');
  }

  /* ---------- 删除行程 ---------- */
  var deleteTripV2Busy = false;

  function deleteTripFlowV2(t, mode) {
    if (!t || glStage3TripModel(t.costModel) !== 2 || t.deleted) return;
    if (deleteTripV2Busy) return;
    mode = mode === 'rollback' ? 'rollback' : 'keep';
    var tripSnap = { id: t.id, deleted: !!t.deleted, updatedAt: Number(t.updatedAt) || 0 };
    var gearSnaps = (DB.tripGear || []).filter(function (g) {
      return g && g.tripId === t.id;
    }).map(function (g) {
      return { id: g.id, deleted: !!g.deleted, actualUse: g.actualUse, updatedAt: Number(g.updatedAt) || 0 };
    });
    var usageSnaps = (DB.usage || []).filter(function (u) {
      return u && u.tripId === t.id;
    }).map(function (u) {
      return { id: u.id, tripId: u.tripId, source: u.source, notes: u.notes,
        deleted: !!u.deleted, updatedAt: Number(u.updatedAt) || 0 };
    });
    var now = Date.now();
    deleteTripV2Busy = true;
    var ok = false;
    try {
      ok = v2CommitChange(function (next) {
        var trip = null;
        for (var i = 0; i < (next.trips || []).length; i++) {
          if (next.trips[i] && next.trips[i].id === t.id) { trip = next.trips[i]; break; }
        }
        if (!trip) throw new Error('行程不存在');
        if (trip.deleted) throw new Error('行程已删除');
        trip.deleted = true;
        trip.updatedAt = now;
        (next.tripGear || []).forEach(function (g) {
          if (g && g.tripId === trip.id) {
            g.deleted = true;
            g.actualUse = false;
            g.updatedAt = now;
          }
        });
        (next.usage || []).forEach(function (u) {
          if (!u || u.tripId !== trip.id || u.deleted) return;
          if (mode === 'keep') {
            var oldNotes = u.notes || '';
            u.tripId = null;
            u.source = '手动补录';
            u.notes = '原行程：' + trip.name +
              (oldNotes && oldNotes.indexOf('原行程：' + trip.name) !== 0 ? ' · ' + oldNotes : '');
          } else {
            u.deleted = true;
          }
          u.updatedAt = now;
        });
      });
    } finally {
      deleteTripV2Busy = false;
    }
    if (!ok) return;
    closeSheet('#trip-delete-sheet');
    closeSheet('#trip-sheet');
    closeSheet('#trip-confirm-sheet');
    renderTrips();
    renderStats();
    toastIfSaved(mode === 'keep' ? '行程已删除，使用记录已保留' : '行程已删除，使用记录已回滚', {
      action: '撤销',
      onAction: function () {
        if (deleteTripV2Busy) return;
        var ts = Date.now();
        deleteTripV2Busy = true;
        var ok2 = false;
        try {
          ok2 = v2CommitChange(function (next) {
            var trip = null;
            for (var i = 0; i < (next.trips || []).length; i++) {
              if (next.trips[i] && next.trips[i].id === tripSnap.id) { trip = next.trips[i]; break; }
            }
            if (!trip) throw new Error('行程不存在');
            if (!trip.deleted) throw new Error('行程未删除');
            trip.deleted = tripSnap.deleted;
            trip.updatedAt = ts;
            gearSnaps.forEach(function (s) {
              var g = null;
              for (var j = 0; j < (next.tripGear || []).length; j++) {
                if (next.tripGear[j] && next.tripGear[j].id === s.id) { g = next.tripGear[j]; break; }
              }
              if (!g) throw new Error('装备不存在');
              g.deleted = s.deleted;
              g.actualUse = s.actualUse;
              g.updatedAt = ts;
            });
            usageSnaps.forEach(function (s) {
              var u = null;
              for (var j = 0; j < (next.usage || []).length; j++) {
                if (next.usage[j] && next.usage[j].id === s.id) { u = next.usage[j]; break; }
              }
              if (!u) throw new Error('使用记录不存在');
              u.tripId = s.tripId;
              u.source = s.source;
              u.notes = s.notes;
              u.deleted = s.deleted;
              u.updatedAt = ts;
            });
          });
        } finally {
          deleteTripV2Busy = false;
        }
        if (!ok2) return;
        renderTrips();
        renderStats();
        if (state.tripId === tripSnap.id && $('#trip-sheet') && $('#trip-sheet').classList.contains('open')) {
          renderTripDetail();
        }
        toastIfSaved('已恢复行程');
      }
    });
  }

  function deleteTripFlow(id) {
    var t = tripById(id);
    if (!t || glStage3TripModel(t.costModel) === 99) return;
    if (v2MigrationBlockLegacy(t)) return;
    state.tripDeleteId = id;
    if (glStage3TripModel(t.costModel) === 2) {
      var v2n = usageForTrip(id).length;
      if (!v2n) {
        deleteTripFlowV2(t, 'keep');
        return;
      }
      $('#trip-delete-name').textContent = '「' + t.name + '」已生成 ' + v2n + ' 条使用记录，删除时怎么处理？';
      openSheet('#trip-delete-sheet');
      return;
    }
    var n = usageForTrip(id).length;
    if (!n) {
      softDeleteTrip(id);
      return;
    }
    $('#trip-delete-name').textContent = '「' + t.name + '」已生成 ' + n + ' 条使用记录，删除时怎么处理？';
    openSheet('#trip-delete-sheet');
  }

  function softDeleteTrip(id, opts) {
    if (v2MigrationBlockBusinessWrite()) return;
    opts = opts || {};
    var t = tripById(id);
    if (!t) return;
    if (glStage3TripModel(t.costModel) === 2) return; /* v2 must use deleteTripFlowV2 */
    var now = Date.now();
    var gearSnap = tripGearOf(id).map(function (g) {
      return { g: g, wasDeleted: !!g.deleted, actualUse: !!g.actualUse };
    });
    t.deleted = true;
    t.updatedAt = now;
    gearSnap.forEach(function (x) { x.g.deleted = true; x.g.updatedAt = now; });
    saveAll();
    closeSheet('#trip-delete-sheet');
    closeSheet('#trip-sheet');
    closeSheet('#trip-confirm-sheet');
    renderTrips();
    renderStats();
    toastIfSaved(opts.msg || '行程已删除', {
      action: '撤销',
      onAction: function () {
        if (v2MigrationBlockBusinessWrite()) return;
        var ts = Date.now();
        t.deleted = false;
        t.updatedAt = ts;
        gearSnap.forEach(function (x) {
          x.g.deleted = x.wasDeleted;
          x.g.actualUse = x.actualUse;
          x.g.updatedAt = ts;
        });
        if (opts.undo) opts.undo(ts);
        saveAll();
        renderTrips();
        renderStats();
        toastIfSaved('已恢复行程');
      }
    });
  }

  function keepUsageAndDeleteTrip(id) {
    var t = tripById(id);
    if (!t) return;
    if (glStage3TripModel(t.costModel) === 2) { deleteTripFlowV2(t, 'keep'); return; }
    var now = Date.now();
    var snaps = [];
    (DB.usage || []).forEach(function (u) {
      if (!u || u.deleted || u.tripId !== id) return;
      snaps.push({ u: u, tripId: u.tripId, source: u.source, notes: u.notes });
      u.tripId = null;
      u.source = '手动补录';
      var extra = (u.notes && u.notes !== ('行程：' + t.name)) ? ' · ' + u.notes : '';
      u.notes = '原行程：' + t.name + extra;
      u.updatedAt = now;
    });
    softDeleteTrip(id, {
      msg: '行程已删除，使用记录已保留',
      undo: function (ts) {
        snaps.forEach(function (s) {
          s.u.tripId = s.tripId;
          s.u.source = s.source;
          s.u.notes = s.notes;
          s.u.updatedAt = ts;
        });
      }
    });
  }

  function rollbackAndDeleteTrip(id) {
    if (v2MigrationBlockBusinessWrite()) return;
    var t = tripById(id);
    if (!t) return;
    if (glStage3TripModel(t.costModel) === 2) { deleteTripFlowV2(t, 'rollback'); return; }
    var recs = (DB.usage || []).filter(function (u) {
      return u && !u.deleted && u.tripId === id;
    });
    var snaps = recs.map(function (u) { return { u: u, deleted: !!u.deleted }; });
    var gearSnaps = tripGearOf(id).map(function (g) {
      return { g: g, actualUse: !!g.actualUse };
    });
    rollbackTripUsage(id);
    softDeleteTrip(id, {
      msg: '行程已删除，使用记录已回滚',
      undo: function (ts) {
        snaps.forEach(function (s) { s.u.deleted = s.deleted; s.u.updatedAt = ts; });
        gearSnaps.forEach(function (s) { s.g.actualUse = s.actualUse; s.g.updatedAt = ts; });
      }
    });
  }

  /* =========================================================
     事件绑定
     ========================================================= */
  document.addEventListener('click', function (ev) {
    var el = ev.target;

    // 排序模式：拖拽手柄和条目本身都不触发点击，避免误开详情
    if (el.closest) {
      if (el.closest('[data-drag-handle]')) return;
      if ((state.assetSorting && el.closest('#asset-list')) ||
          (state.gearSorting && el.closest('#gear-grid'))) return;
    }

    // 关闭弹层（长表单先检查有没有未保存的改动）
    if (el.closest('[data-close]')) {
      var sheet = el.closest('.sheet');
      if (sheet) requestCloseSheet(sheet);
      return;
    }
    if (el.closest('[data-menu-close]')) {
      var m = $('#menu-sheet'); if (m) m.remove();
      return;
    }
    if (el.closest('#demo-tip-close')) {
      try { localStorage.setItem(DEMO_TIP_KEY, '1'); } catch (e) {}
      $('#demo-tip').classList.add('hidden');
      return;
    }
    if (el.closest('#firstrun-close')) {
      try { localStorage.setItem(FIRST_RUN_KEY, '1'); } catch (e) {}
      $('#firstrun').classList.add('hidden');
      return;
    }
    if (el.closest('#firstrun-add')) { openEditor(null, null); return; }
    if (el.closest('#firstrun-trips')) { switchTab('trips'); return; }

    // 底部导航
    var tab = el.closest('[data-tab]');
    if (tab) { switchTab(tab.getAttribute('data-tab')); return; }

    // 筛选弹层：使用状态 / 分类
    var afst = el.closest('[data-afstatus]');
    if (afst) {
      state.status = afst.getAttribute('data-afstatus');
      renderAssetFilter();
      renderAssets();
      return;
    }
    var afcat = el.closest('[data-afcat2]');
    if (afcat) {
      state.cat = afcat.getAttribute('data-afcat2');
      renderAssetFilter();
      renderAssets();
      return;
    }
    var afsort = el.closest('[data-afsort]');
    if (afsort) {
      setAssetSort(afsort.getAttribute('data-afsort'));
      if (state.sort !== 'manual' && state.assetSorting) state.assetSorting = false;
      renderAssetFilter();
      renderAssets();
      return;
    }

    // 空状态：一键回到全部
    if (el.closest('#asset-empty-reset')) {
      state.cat = '全部分类';
      state.status = '全部';
      state.q = '';
      var resetQ = $('#q');
      if (resetQ) resetQ.value = '';
      syncQClear();
      renderAssets();
      return;
    }

    // 分析页范围：户外 / 全部
    var sscope = el.closest('[data-stats-scope]');
    if (sscope) {
      state.statsScope = sscope.getAttribute('data-stats-scope') === 'all' ? 'all' : 'outdoor';
      try { localStorage.setItem(LS_STATS_SCOPE, state.statsScope); } catch (e) {}
      renderStats();
      return;
    }

    // 分析页时间范围
    var srange = el.closest('[data-stats-range]');
    if (srange) {
      state.statsRange = srange.getAttribute('data-stats-range');
      renderStats();
      return;
    }

    // 分类 chip
    var chip = el.closest('[data-cat]');
    if (chip) { state.cat = chip.getAttribute('data-cat'); renderAssets(); return; }

    // 装备库分类
    var gchip = el.closest('[data-gcat]');
    if (gchip) { state.gearCat = gchip.getAttribute('data-gcat'); renderGear(); return; }

    // 装备库视图切换：文字 / 宫格 / 列表
    var gview = el.closest('[data-gview]');
    if (gview) {
      state.gearView = gview.getAttribute('data-gview');
      try { localStorage.setItem('gear-ledger-view', state.gearView); } catch (e) {}
      renderGear();
      return;
    }

    // 分组折叠
    var gcol = el.closest('[data-gcol]');
    if (gcol) {
      var ck = gcol.getAttribute('data-gcol');
      state.gearCollapsed[ck] = !state.gearCollapsed[ck];
      renderGear();
      return;
    }

    // 装备筛选
    if (el.closest('#btn-gfilter')) { openGearFilter(); return; }
    if (el.closest('#btn-gfilter-reset')) {
      resetGearFilters();
      renderGearFilter();
      renderGear();
      return;
    }
    if (el.closest('#btn-gfilter-apply')) {
      closeSheet('#gfilter-sheet');
      return;
    }
    var gfb = el.closest('[data-gfbrand]');
    if (gfb) { state.gearBrand = gfb.getAttribute('data-gfbrand'); renderGearFilter(); renderGear(); return; }
    var gft = el.closest('[data-gftype]');
    if (gft) { state.gearType = gft.getAttribute('data-gftype'); renderGearFilter(); renderGear(); return; }
    var gfp = el.closest('[data-gfprice]');
    if (gfp) { state.gearPrice = gfp.getAttribute('data-gfprice'); renderGearFilter(); renderGear(); return; }
    if (el.closest('[data-gffav]')) {
      state.gearFav = !state.gearFav;
      renderGearFilter();
      renderGear();
      return;
    }

    // 资产视图切换：文字 / 宫格 / 列表
    var aview = el.closest('[data-aview]');
    if (aview) {
      state.assetView = aview.getAttribute('data-aview');
      try { localStorage.setItem('gear-ledger-asset-view', state.assetView); } catch (e) {}
      renderAssets();
      return;
    }

    // 列表里快捷记一次使用（要先于卡片打开判断）
    var quick = el.closest('[data-quick-use]');
    if (quick) {
      quickUse(quick.getAttribute('data-quick-use'));
      return;
    }

    // 资产卡片
    var asset = el.closest('.asset, .acard, .aitem');
    if (asset) { openDetail(asset.getAttribute('data-id')); return; }

    // 详情页：展开 / 收起全部明细
    var dtog = el.closest('#detail-toggle');
    if (dtog) {
      var dmore = $('#detail-more');
      if (dmore) {
        var showMore = dmore.classList.contains('hidden');
        dmore.classList.toggle('hidden', !showMore);
        dtog.setAttribute('aria-expanded', showMore ? 'true' : 'false');
      }
      return;
    }

    // 收藏（必须先于卡片打开判断）
    var fav = el.closest('[data-fav]');
    if (fav) {
      ev.stopPropagation();
      var g = DB.gear.find(function (x) { return x.id === fav.getAttribute('data-fav'); });
      if (g) {
        if (v2MigrationBlockBusinessWrite()) return;
        g.fav = !g.fav;
        g.updatedAt = Date.now();
        saveAll();
        renderGear();
      }
      return;
    }

    // 加入资产（必须先于卡片打开判断）
    var gadd = el.closest('[data-gadd]');
    if (gadd) {
      ev.stopPropagation();
      var gear = DB.gear.find(function (x) { return x.id === gadd.getAttribute('data-gadd'); });
      if (gear) {
        if (ownedItem(gear.id)) { toast('这件装备已在你的资产里'); return; }
        closeSheet('#gsheet');
        openEditor(null, {
          name: gear.name,
          cat: mapGearCat(gear) === '数码' ? '数码' : '户外',
          gearCat: mapGearCat(gear),
          weight: Number(gear.weight) || gearWeight(gear),
          officialPrice: Number(gear.refPrice) || 0,
          price: '',
          icon: gear.icon,
          iconImg: gear.iconImg || null,
          photo: gear.photo || null,
          tags: (gear.tags || []).slice(),
          catalogId: gear.id
        });
      }
      return;
    }

    // 移出资产：只解除关联，装备库资料卡保留
    var unlink = el.closest('[data-unlink]');
    if (unlink) {
      ev.stopPropagation();
      removeFromAssets(unlink.getAttribute('data-unlink'));
      return;
    }

    // 从装备库跳回资产详情
    var goto = el.closest('[data-goto]');
    if (goto) {
      ev.stopPropagation();
      closeSheet('#gsheet');
      switchTab('assets');
      openDetail(goto.getAttribute('data-goto'));
      return;
    }

    // 编辑装备
    var gedit = el.closest('[data-gedit]');
    if (gedit) {
      ev.stopPropagation();
      var eg = DB.gear.find(function (x) { return x.id === gedit.getAttribute('data-gedit'); });
      if (eg) { closeSheet('#gsheet'); openGearEditor(eg); }
      return;
    }

    var open = el.closest('[data-open]');
    if (open) { openGear(open.getAttribute('data-open')); return; }

    // 使用记录：补录 / 撤销 / 跳转行程 / 时间筛选
    var usageAdd = el.closest('[data-usage-add]');
    if (usageAdd) {
      ev.stopPropagation();
      openManualUsage(usageAdd.getAttribute('data-usage-add'));
      return;
    }
    var usageDel = el.closest('[data-usage-del]');
    if (usageDel) {
      ev.stopPropagation();
      deleteUsageRecord(usageDel.getAttribute('data-usage-del'));
      return;
    }
    var usageJump = el.closest('[data-usage-jump]');
    if (usageJump) {
      ev.stopPropagation();
      openTrip(usageJump.getAttribute('data-usage-jump'));
      return;
    }
    var usageScope = el.closest('[data-usage-scope]');
    if (usageScope) {
      state.usageScope = usageScope.getAttribute('data-usage-scope') === 'all' ? 'all' : 'outdoor';
      try { localStorage.setItem(LS_USAGE_SCOPE, state.usageScope); } catch (e) {}
      renderUsage();
      return;
    }
    var usageRange = el.closest('[data-usage-range]');
    if (usageRange) {
      state.usageRange = usageRange.getAttribute('data-usage-range');
      renderUsage();
      return;
    }

    // 行程子页签
    var tripsub = el.closest('[data-tripsub]');
    if (tripsub) {
      state.tripSub = tripsub.getAttribute('data-tripsub');
      renderTrips();
      return;
    }
    var tripStatus = el.closest('[data-tripstatus]');
    if (tripStatus) {
      state.tripStatus = tripStatus.getAttribute('data-tripstatus');
      renderTripList();
      return;
    }
    if (el.closest('#btn-trip-new')) { openTripEditor(null); return; }
    if (el.closest('#btn-trip-new-top')) { openTripEditor(null); return; }
    if (el.closest('#btn-tpl-new')) { openTemplateEditor(null); return; }
    var tripEdit = el.closest('[data-trip-edit]');
    if (tripEdit) {
      openTripEditor(tripById(tripEdit.getAttribute('data-trip-edit')));
      return;
    }
    if (el.closest('#trip-detail-edit')) {
      openTripEditor(tripById(state.tripId));
      return;
    }
    if (el.closest('[data-trip-add-gear]')) {
      openAssetPicker('trip', state.tripId);
      return;
    }
    if (el.closest('[data-trip-expense-add]')) {
      openTripExpenseEditor(null);
      return;
    }
    var expenseEdit = el.closest('[data-trip-expense-edit]');
    if (expenseEdit) {
      openTripExpenseEditor(expenseEdit.getAttribute('data-trip-expense-edit'));
      return;
    }
    if (el.closest('#expense-delete')) {
      deleteTripExpense(state.tripExpenseEditingId);
      return;
    }
    var expenseRepairBtn = el.closest('[data-expense-repair]');
    if (expenseRepairBtn) {
      openExpenseRepairEditor(expenseRepairBtn.getAttribute('data-expense-repair'));
      return;
    }
    var repairBasisBtn = el.closest('[data-repair-basis]');
    if (repairBasisBtn) {
      applyExpenseRepairBasis(repairBasisBtn.getAttribute('data-repair-basis'));
      return;
    }
    var gearCostEdit = el.closest('[data-trip-gear-cost]');
    if (gearCostEdit) {
      openTripGearCostEditor(gearCostEdit.getAttribute('data-trip-gear-cost'));
      return;
    }
    if (el.closest('[data-gear-selectall]')) {
      setGearCostParticipants(true);
      return;
    }
    if (el.closest('[data-gear-clear]')) {
      setGearCostParticipants(false);
      return;
    }
    if (el.closest('[data-exp-selectall]')) {
      setExpenseParticipants(true);
      return;
    }
    if (el.closest('[data-exp-clear]')) {
      setExpenseParticipants(false);
      return;
    }
    if (el.closest('[data-trip-member-add]')) {
      openTripMemberEditor(null);
      return;
    }
    var memberEdit = el.closest('[data-trip-member-edit]');
    if (memberEdit) {
      openTripMemberEditor(memberEdit.getAttribute('data-trip-member-edit'));
      return;
    }
    var memberDel = el.closest('[data-trip-member-del]');
    if (memberDel) {
      deleteTripMember(memberDel.getAttribute('data-trip-member-del'));
      return;
    }
    var tripGearDel = el.closest('[data-trip-gear-del]');
    if (tripGearDel) {
      removeTripGear(tripGearDel.getAttribute('data-trip-gear-del'));
      return;
    }
    var tripStart = el.closest('[data-trip-start]');
    if (tripStart) { startTrip(tripStart.getAttribute('data-trip-start')); return; }
    var tripConfirm = el.closest('[data-trip-confirm]');
    if (tripConfirm) { openTripConfirm(tripConfirm.getAttribute('data-trip-confirm')); return; }
    var tripReopen = el.closest('[data-trip-reopen]');
    if (tripReopen) { reopenTrip(tripReopen.getAttribute('data-trip-reopen')); return; }
    var tripCancel = el.closest('[data-trip-cancel]');
    if (tripCancel) { cancelTrip(tripCancel.getAttribute('data-trip-cancel')); return; }
    var tripDelete = el.closest('[data-trip-delete]');
    if (tripDelete) { deleteTripFlow(tripDelete.getAttribute('data-trip-delete')); return; }
    if (el.closest('[data-trip-del-rollback]')) {
      rollbackAndDeleteTrip(state.tripDeleteId);
      return;
    }
    if (el.closest('[data-trip-del-keep]')) {
      keepUsageAndDeleteTrip(state.tripDeleteId);
      return;
    }
    var tripCard = el.closest('[data-trip]');
    if (tripCard) {
      var tid = tripCard.getAttribute('data-trip');
      if (tripById(tid)) openTrip(tid);
      return;
    }
    /* 分析二级页：行程行直接打开行程；面板空白进入完整排行 */
    var sdTrip = el.closest('[data-sd-trip]');
    if (sdTrip) {
      closeSheet('#stats-detail-sheet');
      openTrip(sdTrip.getAttribute('data-sd-trip'));
      return;
    }
    if (el.closest('#sd-peruse-toggle')) {
      state.statsDetailPeruseDesc = !state.statsDetailPeruseDesc;
      renderStatsDetail();
      return;
    }
    var sdPanel = el.closest('[data-stats-detail]');
    if (sdPanel) { openStatsDetail(sdPanel.getAttribute('data-stats-detail')); return; }
    if (el.closest('#btn-trip-confirm')) { confirmTrip(); return; }
    var cbatch = el.closest('[data-confirm-batch]');
    if (cbatch) {
      var bmode = cbatch.getAttribute('data-confirm-batch');
      $$('#trip-confirm-list [data-confirm-carry]').forEach(function (cb) {
        if (bmode === 'carry' || bmode === 'all') cb.checked = true;
        if (bmode === 'clear') cb.checked = false;
      });
      $$('#trip-confirm-list [data-confirm-use]').forEach(function (cb) {
        if (bmode === 'use' || bmode === 'all') cb.checked = true;
        if (bmode === 'clear') cb.checked = false;
      });
      return;
    }

    // 打包模板
    var tplCard = el.closest('[data-tpl]');
    if (tplCard) { openTemplateView(tplCard.getAttribute('data-tpl')); return; }
    if (el.closest('#tpl-copy')) { copySystemTemplate(); return; }
    if (el.closest('#tpl-add-asset')) { openAssetPicker('template'); return; }
    if (el.closest('#tpl-item-add')) { addTplTextItem(); return; }
    var tplItemDel = el.closest('[data-tpl-item-del]');
    if (tplItemDel) {
      var tiid = tplItemDel.getAttribute('data-tpl-item-del');
      state.tplItems = state.tplItems.filter(function (x) { return x.id !== tiid; });
      renderTemplateEditorItems();
      return;
    }
    if (el.closest('#tpl-del')) { deleteTemplate(state.tplEditingId); return; }

    // 资产选择器
    var pscope = el.closest('[data-picker-scope]');
    if (pscope) {
      state.pickerScope = pscope.getAttribute('data-picker-scope') === 'all' ? 'all' : 'outdoor';
      renderPicker();
      return;
    }
    var pick = el.closest('[data-picker-pick]');
    if (pick) { togglePicker(pick.getAttribute('data-picker-pick')); return; }
    if (el.closest('#picker-add')) { addPicked(); return; }

    // 我的：分类管理
    if (el.closest('#mine-cats')) { openCats(); return; }
    if (el.closest('#cat-add')) { addCat(); return; }
    var catOut = el.closest('[data-cat-outdoor]');
    if (catOut) {
      if (v2MigrationBlockBusinessWrite()) return;
      var ocName = catOut.getAttribute('data-cat-outdoor');
      if (!OUTDOOR_CATS) OUTDOOR_CATS = {};
      OUTDOOR_CATS[ocName] = !isOutdoorCat(ocName);
      saveOutdoorCats();
      renderCatsList();
      renderStats();
      renderAssets();
      toast(OUTDOOR_CATS[ocName] ? '「' + ocName + '」已计入户外' : '「' + ocName + '」不再计入户外');
      return;
    }
    var catRen = el.closest('[data-cat-rename]');
    if (catRen) { renameCat(catRen.getAttribute('data-cat-rename')); return; }
    var catDel = el.closest('[data-cat-del]');
    if (catDel) { deleteCat(catDel.getAttribute('data-cat-del')); return; }

    // 我的：数据与分享
    // OPT-05：清理确认弹层
    if (el.closest('#btn-clean-run')) { confirmCleanSheet(); return; }

    if (el.closest('#v2-migration-backup-btn')) { v2MigrationSaveBackup(function () { renderV2MigrationSheet(); }); return; }
    if (el.closest('#v2-migration-restore-btn')) { v2MigrationRestoreBackup(); return; }
    if (el.closest('#v2-migration-enable')) { v2MigrationEnable(); return; }
    if (el.closest('#v2-migration-batch-btn')) { v2MigrationBatchRun(); return; }
    var freezeAct = el.closest('[data-migration-freeze]');
    if (freezeAct) {
      var freezeMode = freezeAct.getAttribute('data-migration-freeze');
      if (freezeMode === 'continue') openV2MigrationSheet();
      else if (freezeMode === 'restore') v2MigrationRestoreBackup();
      return;
    }
    var v2PreviewBtn = el.closest('[data-v2-preview]');
    if (v2PreviewBtn) {
      var pvTrip = tripById(v2PreviewBtn.getAttribute('data-v2-preview'));
      var pvBasis = state.v2MigrationBasis[pvTrip && pvTrip.id] || '';
      if (!pvTrip) { toast('行程不存在'); return; }
      if (!pvBasis) { toast('请先选择人数口径'); return; }
      var pvPlan = v2MigrationBuildPlan(pvTrip, pvBasis, Date.now());
      state.v2MigrationPreview = pvPlan;
      renderV2MigrationSheet();
      return;
    }
    var v2RunBtn = el.closest('[data-v2-run]');
    if (v2RunBtn) {
      var runTrip = tripById(v2RunBtn.getAttribute('data-v2-run'));
      if (!runTrip) { toast('行程不存在'); return; }
      var runBasis = state.v2MigrationBasis[runTrip.id] || '';
      if (!runBasis) { toast('请先选择人数口径'); return; }
      if (!state.v2MigrationPreview || state.v2MigrationPreview.tripId !== runTrip.id ||
          state.v2MigrationPreview.basis !== runBasis) {
        state.v2MigrationPreview = v2MigrationBuildPlan(runTrip, runBasis, Date.now());
      }
      v2MigrationApply(runTrip.id, runBasis);
      return;
    }

    var mineAct = el.closest('[data-mine]');
    if (mineAct) {
      var mact = mineAct.getAttribute('data-mine');
      if (mact === 'csv') exportCSV();
      if (mact === 'backup') exportBackup();
      if (mact === 'restore') pickFile('.json,application/json', importBackup);
      if (mact === 'importCsv') pickFile('.csv,text/csv', importCSV);
      if (mact === 'dedupe') openCleanSheet();
      if (mact === 'poster') openPoster();
      if (mact === 'v2migrate') openV2MigrationSheet();
      return;
    }

    // 生成装备图片
    var planBtn = el.closest('[data-plan]');
    if (planBtn) {
      poster.plan = planBtn.getAttribute('data-plan');
      renderPosterPlans(posterData());
      return;
    }
    var pstyleBtn = el.closest('[data-pstyle]');
    if (pstyleBtn) {
      poster.style = pstyleBtn.getAttribute('data-pstyle');
      renderPosterStyles();
      return;
    }
    var pcontentBtn = el.closest('[data-pcontent]');
    if (pcontentBtn) {
      poster.content = pcontentBtn.getAttribute('data-pcontent');
      renderPosterContent();
      return;
    }
    if (el.closest('#poster-bg-pick')) {
      var bgFile = $('#poster-bg-file');
      if (bgFile) bgFile.click();
      return;
    }
    if (el.closest('#poster-bg-reset')) {
      poster.bgImage = null;
      poster.bgCustom = false;
      renderPosterBg();
      return;
    }
    if (el.closest('#poster-gen')) { generatePoster(); return; }
    if (el.closest('#poster-cancel')) { closeSheet('#poster-sheet'); return; }
    if (el.closest('#poster-save')) { savePoster(); return; }
    if (el.closest('#poster-result-img')) { zoomPoster(); return; }

    // 菜单
    var mi = el.closest('[data-menu]');
    if (mi) {
      var act = mi.getAttribute('data-menu');
      var ms = $('#menu-sheet');
      if (ms) ms.remove();
      if (act === 'export') exportCSV();
      if (act === 'import') {
        var fi = document.createElement('input');
        fi.type = 'file'; fi.accept = '.csv,text/csv';
        fi.onchange = function () { if (fi.files[0]) importCSV(fi.files[0]); };
        fi.click();
      }
      if (act === 'backup') exportBackup();
      if (act === 'restore') {
        var fb = document.createElement('input');
        fb.type = 'file'; fb.accept = '.json,application/json';
        fb.onchange = function () { if (fb.files[0]) importBackup(fb.files[0]); };
        fb.click();
      }
      if (act === 'connect') { openSheet('#login-sheet'); }
      if (act === 'sync') { doSync(true); }
      if (act === 'logout') {
        cloudConnected = false;
        clearConflictItems();
        refreshMineFoot();
        Cloud.logout().then(function () {
          openSheet('#login-sheet');
          $('#login-err').textContent = '';
        });
      }
      return;
    }

    // 图标选择
    if (el.closest('#icon-preview')) {
      var iconBox = $('#icon-picker');
      if (!iconBox.getAttribute('data-built')) {
        buildIconPicker(iconBox, 'icon');
        iconBox.setAttribute('data-built', '1');
      }
      iconBox.classList.toggle('hidden');
      markIconPicker('asset');
      return;
    }
    var ip = el.closest('[data-icon]');
    if (ip) {
      state.formIcon = ip.getAttribute('data-icon');
      state.formIconImg = null;
      applyIconCategory(ip.getAttribute('data-icon-group'), state.formIcon);
      renderFormIcon('asset');
      $('#icon-picker').classList.add('hidden');
      return;
    }

    // 图标来源：相册 / 拍照 / 清除图片
    var isrc = el.closest('[data-icon-src]');
    if (isrc) {
      var iconKind = isrc.getAttribute('data-icon-for') === 'gicon' ? 'gear' : 'asset';
      var iconAct = isrc.getAttribute('data-icon-src');
      if (iconAct === 'clear') { setFormIconImg(iconKind, null); return; }
      pickFile('image/*', function (file) {
        readImageFile(file, 200, 0.82, function (url) {
          setFormIconImg(iconKind, url);
          if (iconKind === 'asset') applyIconCategory('', '');
          $(iconKind === 'gear' ? '#gicon-picker' : '#icon-picker').classList.add('hidden');
        });
      }, iconAct === 'camera' ? 'environment' : null);
      return;
    }

    // 装备图标选择
    if (el.closest('#gicon-preview')) {
      var gIconBox = $('#gicon-picker');
      if (!gIconBox.getAttribute('data-built')) {
        buildIconPicker(gIconBox, 'gicon');
        gIconBox.setAttribute('data-built', '1');
      }
      gIconBox.classList.toggle('hidden');
      markIconPicker('gear');
      return;
    }
    var gip = el.closest('[data-gicon]');
    if (gip) {
      state.gearFormIcon = gip.getAttribute('data-gicon');
      state.gearFormIconImg = null;
      renderFormIcon('gear');
      $('#gicon-picker').classList.add('hidden');
      return;
    }

    // 照片：相册 / 拍照 / 删除
    if (el.closest('#photo-album')) { pickPhoto('asset', false); return; }
    if (el.closest('#photo-camera')) { pickPhoto('asset', true); return; }
    if (el.closest('#photo-remove')) { state.formPhoto = null; renderFormPhoto('asset'); return; }
    if (el.closest('#gphoto-album')) { pickPhoto('gear', false); return; }
    if (el.closest('#gphoto-camera')) { pickPhoto('gear', true); return; }
    if (el.closest('#gphoto-remove')) { state.gearFormPhoto = null; renderFormPhoto('gear'); return; }

    // 搜索：手机上点 🔍 才展开搜索条，再点收起并清空；平板/电脑保持常驻，🔍 只聚焦
    if (el.closest('#btn-search')) {
      if (window.matchMedia('(max-width:699px)').matches) {
        var bar = $('#asset-search');
        var opening = bar.classList.contains('hidden');
        bar.classList.toggle('hidden', !opening);
        if (opening) {
          $('#q').focus();
        } else if ((state.q || '').trim()) {
          $('#q').value = '';
          state.q = '';
          syncQClear();
          renderAssets();
        }
      } else {
        $('#q').focus();
      }
      return;
    }
    if (el.closest('#btn-q-clear')) {
      $('#q').value = '';
      state.q = '';
      syncQClear();
      renderAssets();
      $('#q').focus();
      return;
    }
  });

  // 顶部同步：点开看状态和失败原因，再决定要不要重试
  var btnSync = $('#btn-sync');
  if (btnSync) btnSync.addEventListener('click', function () {
    renderSyncSheet();
    openSheet('#sync-sheet');
  });
  var syncRetry = $('#sync-retry');
  if (syncRetry) syncRetry.addEventListener('click', function () {
    doSync(true);
    renderSyncSheet();
  });
  $('#btn-more').addEventListener('click', openMenu);

  // 资产筛选
  $('#btn-afilter').addEventListener('click', openAssetFilter);
  $('#btn-afilter-apply').addEventListener('click', function () {
    closeSheet('#afilter-sheet');
    renderAssets();
  });
  $('#btn-afilter-reset').addEventListener('click', function () {
    state.status = '全部';
    state.cat = '全部分类';
    renderAssetFilter();
    renderAssets();
  });

  // 新增
  $('#btn-new').addEventListener('click', function () { openEditor(null, null); });
  $('#btn-new-top').addEventListener('click', function () { openEditor(null, null); });
  $('#btn-new-fab').addEventListener('click', function () { openEditor(null, null); });
  $('#btn-g-new').addEventListener('click', function () { openGearEditor(null); });
  $('#btn-g-new-top').addEventListener('click', function () { openGearEditor(null); });
  var asortInit = $('#btn-asort');
  if (asortInit) asortInit.addEventListener('click', toggleAssetSort);
  var gsortInit = $('#btn-gsort');
  if (gsortInit) gsortInit.addEventListener('click', toggleGearSort);

  // 装备编辑表单
  $('#geditor-form').addEventListener('submit', saveGearEditor);
  $('#btn-gdel').addEventListener('click', deleteGear);
  $('#gdelete-unlink').addEventListener('click', function () {
    var g = DB.gear.find(function (x) { return x.id === state.editingGearId; });
    if (g) removeGear(g.id);
  });

  // 编辑 / 删除
  $('#btn-edit').addEventListener('click', function () {
    var it = DB.items.find(function (x) { return x.id === state.detailId; });
    if (it) { closeSheet('#detail-sheet'); openEditor(it, null); }
  });

  $('#btn-to-gear').addEventListener('click', function () {
    var it = DB.items.find(function (x) { return x.id === state.detailId; });
    if (!it) return;
    var linked = it.catalogId
      ? DB.gear.find(function (g) { return g.id === it.catalogId && !g.deleted; })
      : null;
    if (linked) {
      closeSheet('#detail-sheet');
      switchTab('gear');
      openGear(linked.id);
    } else {
      addItemToGear(it);
    }
  });

  $('#btn-del').addEventListener('click', function () {
    var it = DB.items.find(function (x) { return x.id === state.detailId; });
    if (!it) return;
    if (v2MigrationBlockBusinessWrite()) return;
    var prevGearId = it.catalogId || null;
    var linkedGear = prevGearId
      ? DB.gear.find(function (g) { return g.id === prevGearId && !g.deleted; })
      : null;
    it.deleted = true;
    it.catalogId = null;
    it.updatedAt = Date.now();
    saveAll(); closeSheet('#detail-sheet'); renderAssets(); renderGear(); renderStats(); renderUsage(); renderTrips();
    if ($('#trip-sheet').classList.contains('open')) renderTripDetail();
    toastIfSaved(linkedGear ? '已删除并解绑，装备库资料卡保留' : '已删除', {
      action: '撤销',
      onAction: function () {
        if (v2MigrationBlockBusinessWrite()) return;
        it.deleted = false;
        it.catalogId = prevGearId;
        it.updatedAt = Date.now();
        saveAll();
        renderAssets(); renderGear(); renderStats(); renderUsage(); renderTrips();
        if ($('#trip-sheet').classList.contains('open')) renderTripDetail();
        toastIfSaved('已恢复');
      }
    });
  });

  // 表单
  $('#editor-form').addEventListener('submit', saveEditor);
  $('#trip-form').addEventListener('submit', saveTripEditor);
  $('#member-form').addEventListener('submit', saveTripMember);
  $('#expense-form').addEventListener('submit', saveTripExpense);
  $('#expense-form').addEventListener('input', onExpenseFormInput);
  $('#expense-form').addEventListener('change', onExpenseFormChange);
  $('#expense-repair-form').addEventListener('submit', saveExpenseRepair);
  $('#expense-repair-form').addEventListener('input', onExpenseRepairFormInput);
  $('#expense-repair-form').addEventListener('change', onExpenseRepairFormInput);
  $('#gear-cost-form').addEventListener('submit', saveTripGearCost);
  $('#gear-cost-form').addEventListener('change', onGearCostFormChange);
  $('#usage-form').addEventListener('submit', saveManualUsage);
  $('#tpl-form').addEventListener('submit', saveTemplateEditor);

  // 长表单：有改动时，关闭前先确认
  Object.keys(GUARDED_SHEETS).forEach(function (sid) {
    var gf = $(GUARDED_SHEETS[sid]);
    if (!gf) return;
    gf.addEventListener('input', function () { gf.dataset.dirty = '1'; });
    gf.addEventListener('change', function () { gf.dataset.dirty = '1'; });
  });
  $('#editor-form').addEventListener('input', scheduleDraftSave);
  $('#editor-form').addEventListener('change', scheduleDraftSave);
  $('#editor-form').addEventListener('input', updateCostPreview);
  $('#editor-form').addEventListener('change', updateCostPreview);
  $('#editor-more-toggle').addEventListener('click', function () {
    var box = $('#editor-more');
    if (!box) return;
    var willOpen = box.classList.contains('hidden');
    box.classList.toggle('hidden', !willOpen);
    this.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  });
  $('#editor-useMode').addEventListener('change', function () {
    state.useModeTouched = true;
    if (this.value === 'daily') {
      var fromEl = $('#editor-dailyFrom');
      if (fromEl && !fromEl.value) fromEl.value = $('#editor-form').elements.purchaseDate.value || todayStr();
    }
    syncDailyRows();
  });
  $('#editor-form').elements.purchaseDate.addEventListener('change', function () {
    var fromEl = $('#editor-dailyFrom');
    var modeEl = $('#editor-useMode');
    if (fromEl && modeEl && modeEl.value === 'daily' && !fromEl.value) fromEl.value = this.value;
  });
  $('#draft-restore').addEventListener('click', function () { restoreDraft(readDraft()); });
  $('#draft-ignore').addEventListener('click', function () {
    clearDraft();
    toast('已忽略上次草稿');
  });
  $('#discard-close').addEventListener('click', function () {
    closeSheet('#discard-sheet');
    pendingCloseSheet = null;
  });
  $('#discard-lose').addEventListener('click', function () {
    var sheet = pendingCloseSheet;
    closeSheet('#discard-sheet');
    pendingCloseSheet = null;
    if (!sheet) return;
    if (sheet.id === 'editor-sheet' && !state.editingId) clearDraft();
    var f = guardFormOf(sheet);
    if (f) f.dataset.dirty = '';
    sheet.classList.remove('open');
  });
  $('#discard-save').addEventListener('click', function () {
    var sheet = pendingCloseSheet;
    var form = guardFormOf(sheet);
    closeSheet('#discard-sheet');
    pendingCloseSheet = null;
    if (!form) {
      if (sheet) sheet.classList.remove('open');
      return;
    }
    if (form.reportValidity && !form.reportValidity()) {
      toast('请先补全必填项');
      return;
    }
    if (form.requestSubmit) form.requestSubmit();
    else form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  });
  $('#toast').addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('.toast-act')) runToastAction();
  });
  $('#trip-type').addEventListener('change', function () {
    renderTripTemplateHint(!state.tripEditingId);
  });
  $('#usage-q').addEventListener('input', function (e) {
    state.usageQ = e.target.value;
    renderUsage();
  });
  $('#picker-q').addEventListener('input', function (e) {
    state.pickerQ = e.target.value;
    renderPicker();
  });

  // 搜索
  $('#q').addEventListener('input', function (e) {
    state.q = e.target.value;
    syncQClear();
    renderAssets();
  });
  $('#gq').addEventListener('input', function (e) {
    state.gearQ = e.target.value;
    renderGear();
  });

  // 点遮罩关闭（登录框除外，必须登录；长表单有改动时先确认）
  $$('.sheet').forEach(function (s) {
    s.addEventListener('click', function (e) {
      if (s.id === 'login-sheet' || s.id === 'discard-sheet') return;
      if (e.target === s) requestCloseSheet(s);
    });
  });

  /* 我的：下拉与输入 */
  document.addEventListener('change', function (ev) {
    var el = ev.target;
    if (el.hasAttribute && el.hasAttribute('data-confirm-use')) {
      if (el.checked) {
        var useId = el.getAttribute('data-confirm-use');
        var carryBox = document.querySelector('[data-confirm-carry="' + useId + '"]');
        if (carryBox) carryBox.checked = true;
      }
      return;
    }
    if (el.hasAttribute && el.hasAttribute('data-confirm-carry') && !el.checked) {
      var carryId = el.getAttribute('data-confirm-carry');
      var useBox = document.querySelector('[data-confirm-use="' + carryId + '"]');
      if (useBox) useBox.checked = false;
      return;
    }
    if (el.hasAttribute && el.hasAttribute('data-tpl-req')) {
      var rid = el.getAttribute('data-tpl-req');
      var item = state.tplItems.find(function (x) { return x.id === rid; });
      if (item) item.required = !!el.checked;
      return;
    }
    if (el.hasAttribute && el.hasAttribute('data-v2-backup-ack')) {
      if (!v2MigrationSetBackupAck(el.checked)) toast('备份确认写入失败，请重试');
      renderV2MigrationSheet();
      return;
    }
    if (el.hasAttribute && el.hasAttribute('data-v2-basis')) {
      var vbTrip = el.getAttribute('data-v2-basis');
      state.v2MigrationBasis[vbTrip] = el.value;
      state.v2MigrationPreview = null;
      renderV2MigrationSheet();
      return;
    }
    if (el.id === 'mine-cur') { setCur(el.value); return; }
    if (el.id === 'mine-theme') { setTheme(el.value); return; }
    if (el.id === 'poster-bg-file') {
      var file = el.files && el.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var img = new Image();
        img.onload = function () {
          poster.bgImage = img;
          poster.bgCustom = true;
          renderPosterBg();
          toast('背景已更换');
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
      return;
    }
  });

  document.addEventListener('input', function (ev) {
    var el = ev.target;
    if (el.id === 'poster-title') {
      poster.title = el.value.trim() || '个人装备清单';
      try { localStorage.setItem('gearLedger.posterTitle', poster.title); } catch (e) {}
    }
  });

  /* =========================================================
     初始化
     ========================================================= */
  $('#editor-cat').innerHTML = '<option value="">未分类</option>' + allCats().map(function (c) {
    return '<option>' + esc(c) + '</option>';
  }).join('');
  $('#editor-cat').addEventListener('change', function () {
    syncGearCatRow(this.value, true);
    autoFillGearCat();
    /* 新增物品时切换分类，使用计数默认值跟着分类走；手动选过就不动 */
    if (!state.editingId && !state.useModeTouched) {
      var catForm = $('#editor-form');
      var mode = defaultUseMode({ cat: this.value });
      catForm.elements.useMode.value = mode;
      if (mode === 'daily') {
        var fromEl = $('#editor-dailyFrom');
        if (fromEl && !fromEl.value) fromEl.value = catForm.elements.purchaseDate.value || todayStr();
      }
      syncDailyRows();
    }
  });

  $('#geditor-cat').innerHTML = GEAR_CATS.map(function (c) {
    return '<option>' + c + '</option>';
  }).join('');

  /* 外观与货币 */
  applyTheme();
  applyCur();
  renderMine();
  v2MigrationUpdateFreezeBanner();

  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onScheme = function () { if (getTheme() === 'auto') applyTheme(); };
    if (mq.addEventListener) mq.addEventListener('change', onScheme);
    else if (mq.addListener) mq.addListener(onScheme);
  }

  $('#cat-new').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); addCat(); }
  });

  if ($('#btn-import-run')) $('#btn-import-run').addEventListener('click', function () { confirmImportPlan(); });
  if ($('#btn-import-cancel')) $('#btn-import-cancel').addEventListener('click', function () { cancelImportPlan(); });

  // 登录
  if ($('#login-btn')) {
    $('#login-btn').addEventListener('click', function () {
      var first = $('#login-email').value.trim();
      var pwd = $('#login-pwd').value;
      var err = $('#login-err');
      var tokenMode = Cloud.isTokenMode();

      if (tokenMode) {
        if (!first) { err.textContent = '请粘贴 GitHub Token'; return; }
        err.textContent = '连接中…';
        Cloud.login(first).then(function () {
          err.textContent = '';
          $('#login-email').value = '';
          cloudConnected = true;
          refreshMineFoot();
          closeSheet('#login-sheet');
          toast('已连接，开始同步');
          doSync(false);
        }).catch(function (e) {
          err.textContent = (e && e.message) ? e.message : '连接失败';
        });
        return;
      }

      if (!first || !pwd) { err.textContent = '请填写邮箱和密码'; return; }
      err.textContent = '登录中…';
      Cloud.login(first, pwd).then(function () {
        err.textContent = '';
        $('#login-pwd').value = '';
        cloudConnected = true;
        refreshMineFoot();
        closeSheet('#login-sheet');
        toast('已登录');
        doSync(false);
      }).catch(function (e) {
        err.textContent = (e && e.message) ? e.message : '登录失败，请检查邮箱和密码';
      });
    });

    $('#login-pwd').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('#login-btn').click();
    });
    $('#login-email').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && Cloud.isTokenMode()) $('#login-btn').click();
    });
    $('#login-skip').addEventListener('click', function () {
      closeSheet('#login-sheet');
      toast('离线模式：先存本机，连接后会自动合并');
    });
  }

  /* 横滑筛选条：滚到头时取消右缘渐隐 */
  ['#cat-chips', '#gear-chips', '#trip-chips', '#usage-chips'].forEach(function (sel) {
    var box = $(sel);
    if (!box) return;
    box.addEventListener('scroll', function () { updateChipsEdge(box); });
    bindChipsDrag(box);
  });
  /* 分享弹层里的横排选项：鼠标也能拖动/滚轮横滑 */
  ['#poster-styles', '#poster-plans'].forEach(function (sel) {
    bindChipsDrag($(sel));
  });
  window.addEventListener('resize', function () {
    updateChipsEdge($('#cat-chips'));
    updateChipsEdge($('#gear-chips'));
    updateChipsEdge($('#trip-chips'));
    updateChipsEdge($('#usage-chips'));
  });

  /* 排序拖拽：容器是固定的，绑定一次即可 */
  bindSortDrag($('#asset-list'), 'asset');
  bindSortDrag($('#gear-grid'), 'gear');

  renderAssets();
  syncQClear();
  // 手机上搜索条默认收起，点顶部 🔍 再展开；平板/电脑保持常驻
  var assetSearchBar = $('#asset-search');
  if (assetSearchBar) {
    assetSearchBar.classList.toggle('hidden', window.matchMedia('(max-width:699px)').matches);
  }
  renderGear();
  renderTrips();
  renderStats();
  setupCloud();
  if (importRecoveryMode) {
    applyImportSyncHold();
    showImportRecoveryBanner('恢复模式：只读', '上次导入未完成，同步已暂停。请先导出备份，再重新导入完整备份。');
  }

  /* OPT-06B：刷新前保存失败过，提示一次；页面数据已回到上次持久化版本。 */
  if (pendingSaveNotice) {
    try { sessionStorage.removeItem(LS_SAVE_PENDING); } catch (e) {}
    setTimeout(function () {
      toast('上次修改未保存，已恢复上次保存的数据');
    }, 120);
  }

  // 深链接：?tab=gear / ?detail=s1 / ?gear=g1 / ?edit=1
  try {
    var qs = new URLSearchParams(location.search);
    var t = qs.get('tab');
    if (t === 'gear' || t === 'stats' || t === 'assets' || t === 'trips') switchTab(t);
    if (qs.get('detail')) { switchTab('assets'); openDetail(qs.get('detail')); }
    if (qs.get('gear')) { switchTab('gear'); openGear(qs.get('gear')); }
    if (qs.get('trip')) { switchTab('trips'); openTrip(qs.get('trip')); }
    if (qs.get('edit')) { switchTab('assets'); openEditor(null, null); }
    if (qs.get('connect')) { openSheet('#login-sheet'); }
  } catch (err) { /* 忽略 */ }
})();
