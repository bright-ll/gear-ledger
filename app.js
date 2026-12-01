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
  var LS_TPL_SEED = 'gearLedger.tplSeeded';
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
    if (baselineOk && !preserve) {
      try { if (window.Cloud && Cloud.setLocalSaveBlocked) Cloud.setLocalSaveBlocked(false); } catch (x) {}
      if (window.Cloud && Cloud.enabled() && Cloud.isReady()) {
        Cloud.scheduleSync(DB);
      }
    }
    try { storageAfterSave(); } catch (e) {}
    return { localOk: true, syncOk: baselineOk };
  }

  function saveAll() {
    if (importRecoveryMode || importRecoveryUnsafe || importSyncHeld) return false;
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
    var byId = {};
    db.usage = (db.usage || []).map(function (u) {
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
    });

    // 约束兜底：同一行程同一资产只保留一条；同一资产同一行程只保留一条使用记录
    var tgSeen = {};
    (db.tripGear || []).forEach(function (g) {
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
    if (isImportSyncHeld()) {
      if (manual) toast('导入事务/恢复中，同步已暂停');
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
    if (states.db === 'new') {
      try {
        var raw = localStorage.getItem(LS);
        var obj = raw == null ? null : JSON.parse(raw);
        if (obj && Array.isArray(obj.items) && Array.isArray(obj.gear) && Array.isArray(obj.trips) &&
            Array.isArray(obj.tripGear) && Array.isArray(obj.usage) && Array.isArray(obj.templates)) {
          DB = obj;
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
  function exportBackup() {
    var data = {
      app: 'gear-ledger',
      version: 3,
      exportedAt: new Date().toISOString(),
      items: DB.items,
      gear: DB.gear,
      trips: DB.trips,
      tripGear: DB.tripGear,
      usage: DB.usage,
      templates: DB.templates
    };
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '装备台账_备份_' + todayStr() + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    toast('已导出备份');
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
      return { gear: null, extra: 0, total: null, per: null, missing: true, used: 0, pending: false };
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
      pending: t.status !== '已完成'
    };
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

  function openTripEditor(t) {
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

  function saveTripEditor(e) {
    e.preventDefault();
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

  function renderTripDetail() {
    var t = tripById(state.tripId);
    if (!t) { closeSheet('#trip-sheet'); return; }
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
    var t = tripById(id);
    if (!t) return;
    t.status = '进行中';
    t.updatedAt = Date.now();
    saveAll();
    renderTrips();
    renderStats();
    closeSheet('#trip-sheet');
    toastIfSaved('行程已开始');
  }

  function reopenTrip(id) {
    var t = tripById(id);
    if (!t) return;
    t.status = '计划中';
    t.updatedAt = Date.now();
    saveAll();
    renderTrips();
    renderStats();
    closeSheet('#trip-sheet');
    toastIfSaved('已恢复为计划中');
  }

  function rollbackTripUsage(tripId) {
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

  function cancelTrip(id) {
    var t = tripById(id);
    if (!t) return;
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

  function removeTripGear(id) {
    var g = (DB.tripGear || []).find(function (x) { return x.id === id && !x.deleted; });
    if (!g) return;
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

  function confirmTrip() {
    var t = tripById(state.confirmTripId);
    if (!t) return;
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

  function deleteUsageRecord(id) {
    var u = (DB.usage || []).find(function (x) { return x.id === id && !x.deleted; });
    if (!u) return;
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
    var ids = Object.keys(state.pickerSelected);
    if (!ids.length) { toast('先选几件装备'); return; }
    var now = Date.now();
    if (state.pickerMode === 'trip') {
      var t = tripById(state.pickerTripId);
      if (!t) return;
      var added = 0, extra = 0;
      ids.forEach(function (id) {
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
  function deleteTripFlow(id) {
    var t = tripById(id);
    if (!t) return;
    state.tripDeleteId = id;
    var n = usageForTrip(id).length;
    if (!n) {
      softDeleteTrip(id);
      return;
    }
    $('#trip-delete-name').textContent = '「' + t.name + '」已生成 ' + n + ' 条使用记录，删除时怎么处理？';
    openSheet('#trip-delete-sheet');
  }

  function softDeleteTrip(id, opts) {
    opts = opts || {};
    var t = tripById(id);
    if (!t) return;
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
      if (g) { g.fav = !g.fav; g.updatedAt = Date.now(); saveAll(); renderGear(); }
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

    var mineAct = el.closest('[data-mine]');
    if (mineAct) {
      var mact = mineAct.getAttribute('data-mine');
      if (mact === 'csv') exportCSV();
      if (mact === 'backup') exportBackup();
      if (mact === 'restore') pickFile('.json,application/json', importBackup);
      if (mact === 'importCsv') pickFile('.csv,text/csv', importCSV);
      if (mact === 'dedupe') openCleanSheet();
      if (mact === 'poster') openPoster();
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
