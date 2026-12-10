/* =========================================================
   云同步层
   ---------------------------------------------------------
   两种后端，由 config.js 的 syncProvider 决定：
     'gist'      → GitHub Gist（免费、单人用、国内快）
     'cloudbase' → 腾讯云开发（多人、需账号体系）
     ''          → 纯本地
   ========================================================= */
(function () {
  'use strict';

  var cfg = window.APP_CONFIG || {};
  var PROVIDER = String(cfg.syncProvider || (cfg.cloudbaseEnv ? 'cloudbase' : '')).trim();
  var FILE_NAME = cfg.gistFile || 'gear-ledger.json';
  var TOKEN_KEY = 'gear.sync.token';

  var status = 'off';          // off | idle | syncing | ok | error
  var statusCb = null;
  var lastError = '';
  var lastErrorCode = '';
  var timer = null;
  var syncing = false;
  var pending = false;
  var localBlocked = false;
  /* OPT-07：导入事务/恢复的独立同步硬闸，不复用 localBlocked。 */
  var importSyncBlocked = false;
  var pendingTimer = null;
  var pendingSeq = 0;

  /* OPT-02：本地冲突基线（只存本机，不进入六类同步数据） */
  var BASE_KEY = 'gear.sync.base';
  var BASE_STATE_KEY = 'gear.sync.baseState'; // 提交事务标记：dirty / 已提交
  var BASE_INVALID_KEY = 'gear.sync.baseInvalid'; // 基线失效标记：存在即拒绝旧基线
  var BASE_GEN_KEY = 'gear.sync.baseGen';       // generation 高水位，只增不减
  var PENDING_KEY = 'gear.sync.pendingBase';    // 待收敛比较基线
  var RECOVERY_KEY = 'gear.sync.recovery';      // 两阶段恢复标记
  var BASE_VERSION = 1;        // 基线结构版本
  var BASE_EPOCH = 1;          // 数据迁移 epoch；迁移改变数据时使旧基线失效
  var HASH_VERSION = 'v1';     // 冲突哈希版本前缀
  var BASE_COLLECTIONS = ['items', 'gear', 'trips', 'tripGear', 'usage', 'templates'];
  var lastSyncInfo = null;
  var lastBaselineReason = '';
  var syncRequestCb = null;
  var baselineInvalidCb = null;
  var baselineGeneration = 0;
  var baselineWriteUnsafe = false;
  var baselineDirtyAt = 0;

  function setStatus(s, err) {
    status = s;
    if (err) {
      lastError = String((err && err.message) || err);
      lastErrorCode = (err && err.code) ? String(err.code) : '';
    } else {
      lastError = '';
      lastErrorCode = '';
    }
    if (statusCb) { try { statusCb(status, lastError); } catch (e) {} }
  }

  function onStatus(cb) { statusCb = cb; if (cb) cb(status, lastError); }

  /* ---------- 合并（两种后端共用） ---------- */
  // 示例数据不参与同步，避免污染真实账目
  function real(list) {
    return (list || []).filter(function (x) { return x && !x.demo; });
  }

  /* 使用记录：记录自身或所属资产任一 demo 都排除（Q-34） */
  function realUsage(list, assets) {
    var demoAssets = {};
    (assets || []).forEach(function (a) {
      if (a && a.id && a.demo) demoAssets[a.id] = true;
    });
    return (list || []).filter(function (u) {
      return u && !u.demo && !demoAssets[u.assetId];
    });
  }

  /* ---------- OPT-02：确定性哈希 ---------- */
  /* 64 位 FNV-1a，按 UTF-16 code unit 计算；同步、确定性、非密码学。
     canonicalRecord 会做键排序，并跳过 updatedAt。 */
  function hashHex4(n) {
    var s = (n & 0xffff).toString(16);
    while (s.length < 4) s = '0' + s;
    return s;
  }

  function fnv1a64(str) {
    var h0 = 0x2325, h1 = 0x8422, h2 = 0x9ce4, h3 = 0xcbf2;
    for (var i = 0; i < str.length; i++) {
      h0 ^= str.charCodeAt(i) & 0xffff;
      var t0 = h0 * 0x01b3;
      var t1 = h1 * 0x01b3 + (t0 >>> 16);
      var t2 = h2 * 0x01b3 + h0 * 0x0100 + (t1 >>> 16);
      var t3 = h3 * 0x01b3 + h1 * 0x0100 + (t2 >>> 16);
      h0 = t0 & 0xffff; h1 = t1 & 0xffff; h2 = t2 & 0xffff; h3 = t3 & 0xffff;
    }
    return hashHex4(h3) + hashHex4(h2) + hashHex4(h1) + hashHex4(h0);
  }

  function canonicalRecord(v) {
    if (v === null) return 'null';
    var t = typeof v;
    if (t === 'number') return isFinite(v) ? String(v) : 'null';
    if (t === 'boolean') return v ? 'true' : 'false';
    if (t === 'string') return JSON.stringify(v);
    if (t === 'undefined' || t === 'function' || t === 'symbol') return 'null';
    if (Object.prototype.toString.call(v) === '[object Array]') {
      var parts = [];
      for (var i = 0; i < v.length; i++) parts.push(canonicalRecord(v[i]));
      return '[' + parts.join(',') + ']';
    }
    var keys = [];
    for (var k in v) {
      if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
      if (k === 'updatedAt') continue;
      if (v[k] === undefined) continue;
      keys.push(k);
    }
    keys.sort();
    var out = [];
    for (var j = 0; j < keys.length; j++) {
      out.push(JSON.stringify(keys[j]) + ':' + canonicalRecord(v[keys[j]]));
    }
    return '{' + out.join(',') + '}';
  }

  function hashRecord(rec) {
    return HASH_VERSION + ':' + fnv1a64(canonicalRecord(rec));
  }

  /* ---------- OPT-02：本地同步基线（v1.6） ---------- */
  var MARKER_VERSION = 2;
  var SNAPSHOT_HASH_VERSION = 's1';
  var HASH_RE = /^v1:[0-9a-f]{16}$/;
  var SNAP_HASH_RE = /^s1:[0-9a-f]{16}$/;
  var ACTIONS = {
    'recover-pending': true, 'recover-reset': true, 'reset-valid': true,
    'discard-invalid-pending': true, 'discard-invalid-pending-preserve-normal': true,
    'discard-unfinished': true, 'discard-stale-pending': true, 'reset-broken': true,
    'target-change': true, 'pending-mismatch': true, 'normal-mismatch': true,
    'quarantine-normal': true, 'discard-damaged': true, 'migration-reset': true,
    'invalidate-all': true
  };
  var ACTION_KEYS = {
    'recover-pending': { clear: ['baseInvalid', 'dirty', 'normal'], retain: ['pending'] },
    'recover-reset': { clear: ['baseInvalid', 'dirty', 'normal', 'pending'], retain: [] },
    'reset-valid': { clear: ['normal'], retain: ['pending', 'dirty', 'baseInvalid'] },
    'discard-invalid-pending': { clear: ['baseInvalid', 'dirty', 'normal', 'pending'], retain: [] },
    'discard-invalid-pending-preserve-normal': { clear: ['pending'], retain: ['normal', 'dirty', 'baseInvalid'] },
    'discard-unfinished': { clear: ['baseInvalid', 'dirty', 'normal', 'pending'], retain: [] },
    'discard-stale-pending': { clear: ['pending'], retain: ['normal', 'dirty', 'baseInvalid'] },
    'reset-broken': { clear: ['baseInvalid', 'dirty', 'normal', 'pending'], retain: [] },
    'target-change': { clear: ['normal', 'pending', 'dirty', 'baseInvalid'], retain: [] },
    'pending-mismatch': { clear: ['pending'], retain: ['normal', 'dirty', 'baseInvalid'] },
    'normal-mismatch': { clear: ['normal'], retain: ['pending', 'dirty', 'baseInvalid'] },
    'quarantine-normal': { clear: ['normal'], retain: ['pending', 'dirty', 'baseInvalid'] },
    'discard-damaged': { clear: ['baseInvalid', 'dirty', 'normal', 'pending'], retain: [] },
    'migration-reset': { clear: ['normal'], retain: ['pending', 'dirty', 'baseInvalid'] },
    'invalidate-all': { clear: ['baseInvalid', 'dirty', 'normal', 'pending'], retain: [] }
  };
  var RESUMABLE = {
    'recover-pending': true, 'recover-reset': true, 'target-change': true,
    'pending-mismatch': true, 'normal-mismatch': true, 'discard-stale-pending': true,
    'quarantine-normal': true
  };
  var RESOLVABLE = {
    'target-change': true, 'pending-mismatch': true, 'normal-mismatch': true,
    'recover-pending': true, 'recover-reset': true, 'discard-stale-pending': true
  };
  var KEY_LABELS = {
    normal: BASE_KEY, pending: PENDING_KEY, dirty: BASE_STATE_KEY,
    baseInvalid: BASE_INVALID_KEY
  };
  var KEY_REASON = {
    normal: 'normal_source_missing', pending: 'target_source_missing',
    dirty: 'target_source_missing', baseInvalid: 'target_source_missing'
  };
  var MARKER_MAX_LENGTH = 900000;
  var targetProof = null;
  var tabEntropy = null;
  var commitSeq = 0;
  var lastInspect = null;

  function readStorageRaw(key) {
    try { return { ok: true, raw: localStorage.getItem(key) }; }
    catch (e) { return { ok: false, raw: null }; }
  }

  function parseStorageObject(key) {
    var r = readStorageRaw(key);
    if (!r.ok) return { status: 'error', reason: 'storage_error' };
    if (r.raw == null || r.raw === '') return { status: 'missing' };
    try {
      var o = JSON.parse(r.raw);
      if (!o || typeof o !== 'object' || Object.prototype.toString.call(o) === '[object Array]') {
        return { status: 'invalid', reason: 'parse', raw: r.raw };
      }
      return { status: 'valid', obj: o, raw: r.raw };
    } catch (e) { return { status: 'invalid', reason: 'parse', raw: r.raw }; }
  }

  function clearPendingBase() {
    if (!removeKeyVerified(PENDING_KEY)) return false;
    return !rawExists(PENDING_KEY);
  }

  function randomHex(words) {
    try {
      if (window.crypto && window.crypto.getRandomValues) {
        var a = new Uint32Array(words);
        window.crypto.getRandomValues(a);
        var out = '';
        for (var i = 0; i < a.length; i++) {
          var h = (a[i] >>> 0).toString(16);
          while (h.length < 8) h = '0' + h;
          out += h;
        }
        return out;
      }
    } catch (e) {}
    return null;
  }

  function newCommitId(existingIds) {
    if (!tabEntropy) tabEntropy = randomHex(4);
    if (!tabEntropy) { lastBaselineReason = 'commit_id_entropy_unavailable'; return null; }
    for (var attempt = 0; attempt < 3; attempt++) {
      var nonce = randomHex(2);
      if (!nonce) { lastBaselineReason = 'commit_id_entropy_unavailable'; return null; }
      commitSeq++;
      var id = 'c_' + Date.now().toString(36) + '_' + commitSeq.toString(36) + '_' + tabEntropy + '_' + nonce;
      var hit = false;
      (existingIds || []).forEach(function (x) { if (x && String(x) === id) hit = true; });
      if (!hit) return id;
    }
    lastBaselineReason = 'commit_id_collision';
    return null;
  }

  function existingCommitIds() {
    var out = [];
    var keys = [BASE_KEY, PENDING_KEY, BASE_STATE_KEY];
    for (var i = 0; i < keys.length; i++) {
      var id = readKeyIdentity(keys[i]);
      if (id.status === 'error') return { ok: false, list: [] };
      if (id.commitId) out.push(id.commitId);
    }
    return { ok: true, list: out };
  }

  function rawIdentity(raw) {
    return { raw: raw, rawLength: raw == null ? 0 : raw.length,
      fingerprint: raw == null ? '' : HASH_VERSION + ':' + fnv1a64(raw) };
  }

  function readKeyIdentity(key) {
    var r = readStorageRaw(key);
    if (!r.ok) return { status: 'error' };
    if (r.raw == null) return { status: 'ok', exists: false, raw: null, rawLength: 0, fingerprint: '' };
    var out = { status: 'ok', exists: true };
    out.raw = r.raw; out.rawLength = r.raw.length;
    out.fingerprint = HASH_VERSION + ':' + fnv1a64(r.raw);
    try {
      var o = JSON.parse(r.raw);
      if (o && typeof o === 'object') {
        if (typeof o.gistId === 'string') out.gistId = o.gistId;
        if (o.gen != null && isFinite(Number(o.gen))) out.gen = Number(o.gen);
        if (typeof o.commitId === 'string') out.commitId = o.commitId;
        if (typeof o.snapshotHash === 'string') out.snapshotHash = o.snapshotHash;
        if (o.at != null && isFinite(Number(o.at))) out.at = Number(o.at);
        if (o.bad === true) out.bad = true;
      }
    } catch (e) {}
    return out;
  }

  function identityMatch(cur, actual) {
    if (!cur || !actual || !actual.exists) return false;
    if (cur.raw !== actual.raw) return false;
    if (Number(cur.rawLength) !== Number(actual.rawLength)) return false;
    if (cur.fingerprint !== actual.fingerprint) return false;
    if (cur.gistId && cur.gistId !== actual.gistId) return false;
    if (cur.gen != null && Number(cur.gen) !== Number(actual.gen)) return false;
    if (cur.commitId && cur.commitId !== actual.commitId) return false;
    if (cur.snapshotHash && cur.snapshotHash !== actual.snapshotHash) return false;
    return true;
  }

  function canonicalSnapshot(snapshot) {    var parts = [
      'v=' + snapshot.v, 'epoch=' + snapshot.epoch, 'provider=' + snapshot.provider,
      'gistId=' + JSON.stringify(String(snapshot.gistId)), 'commitId=' + JSON.stringify(String(snapshot.commitId || ''))
    ];
    for (var c = 0; c < BASE_COLLECTIONS.length; c++) {
      var name = BASE_COLLECTIONS[c];
      var map = snapshot.map && snapshot.map[name] ? snapshot.map[name] : {};
      var ids = Object.keys(map).sort();
      var pairs = [];
      for (var i = 0; i < ids.length; i++) {
        pairs.push(JSON.stringify(ids[i]) + ':' + JSON.stringify(map[ids[i]]));
      }
      parts.push(name + '={' + pairs.join(',') + '}');
    }
    return parts.join('|');
  }

  function computeSnapshotHash(snapshot) {
    if (!snapshot || !snapshot.map) return '';
    return SNAPSHOT_HASH_VERSION + ':' + fnv1a64(canonicalSnapshot(snapshot));
  }

  function isValidSnapshotShape(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.map || !snapshot.gistId) return false;
    if (snapshot.v !== BASE_VERSION || snapshot.epoch !== BASE_EPOCH || snapshot.provider !== 'gist') return false;
    if (typeof snapshot.gistId !== 'string' || !snapshot.gistId) return false;
    if (typeof snapshot.commitId !== 'string' || !snapshot.commitId) return false;
    for (var c = 0; c < BASE_COLLECTIONS.length; c++) {
      var cm = snapshot.map[BASE_COLLECTIONS[c]];
      if (!cm || typeof cm !== 'object' || Object.prototype.toString.call(cm) === '[object Array]') return false;
      for (var id in cm) {
        if (!Object.prototype.hasOwnProperty.call(cm, id)) continue;
        if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype') return false;
        if (typeof cm[id] !== 'string' || !HASH_RE.test(cm[id])) return false;
      }
    }
    if (!SNAP_HASH_RE.test(String(snapshot.snapshotHash || ''))) return false;
    return true;
  }

  function classifyNormal(gistId, skipGistCheck) {
    var r = readStorageRaw(BASE_KEY);
    if (!r.ok) return { status: 'read_error', reason: 'storage_error' };
    if (r.raw == null || r.raw === '') return { status: 'missing' };
    var out = { status: 'invalid', raw: r.raw };
    out.rawLength = r.raw.length; out.fingerprint = HASH_VERSION + ':' + fnv1a64(r.raw);
    var o;
    try { o = JSON.parse(r.raw); } catch (e) { out.reason = 'parse'; return out; }
    if (!o || typeof o !== 'object' || Object.prototype.toString.call(o) === '[object Array]') {
      out.reason = 'invalid'; return out;
    }
    if (o.v !== BASE_VERSION) { out.reason = 'version_mismatch'; return out; }
    if (o.epoch !== BASE_EPOCH) { out.reason = 'epoch_mismatch'; return out; }
    if (o.provider !== 'gist') { out.reason = 'provider_mismatch'; return out; }
    if (typeof o.gistId !== 'string' || !o.gistId) { out.reason = 'gist_missing'; return out; }
    out.gistId = o.gistId;
    if (o.gen != null) {
      if (!(isFinite(Number(o.gen)) && Number(o.gen) > 0)) { out.reason = 'gen_invalid'; return out; }
      out.gen = Number(o.gen); out.hasGen = true;
    } else { out.gen = 0; out.hasGen = false; }
    if (typeof o.commitId === 'string' && o.commitId) out.commitId = o.commitId;
    if (typeof o.snapshotHash === 'string' && o.snapshotHash) out.snapshotHash = o.snapshotHash;
    if (!o.map || typeof o.map !== 'object' || Object.prototype.toString.call(o.map) === '[object Array]') {
      out.reason = 'fields_missing'; return out;
    }
    for (var c = 0; c < BASE_COLLECTIONS.length; c++) {
      var cm = o.map[BASE_COLLECTIONS[c]];
      if (!cm || typeof cm !== 'object' || Object.prototype.toString.call(cm) === '[object Array]') {
        out.reason = 'snapshot_incomplete'; return out;
      }
      for (var id in cm) {
        if (!Object.prototype.hasOwnProperty.call(cm, id)) continue;
        if (typeof cm[id] !== 'string' || !HASH_RE.test(cm[id])) { out.reason = 'snapshot_incomplete'; return out; }
      }
    }
    if (!skipGistCheck && gistId && o.gistId !== gistId) {
      out.status = 'other_gist'; out.obj = o; return out;
    }
    out.status = 'valid'; out.obj = o; return out;
  }

  function classifyPending() {
    var r = readStorageRaw(PENDING_KEY);
    if (!r.ok) return { status: 'read_error', reason: 'storage_error' };
    if (r.raw == null || r.raw === '') return { status: 'missing' };
    var out = { status: 'invalid', raw: r.raw };
    out.rawLength = r.raw.length; out.fingerprint = HASH_VERSION + ':' + fnv1a64(r.raw);
    var o;
    try { o = JSON.parse(r.raw); } catch (e) { out.reason = 'parse'; return out; }
    if (!o || typeof o !== 'object' || Object.prototype.toString.call(o) === '[object Array]') {
      out.reason = 'invalid'; return out;
    }
    if (o.v !== BASE_VERSION) { out.reason = 'version_mismatch'; return out; }
    if (o.epoch !== BASE_EPOCH) { out.reason = 'epoch_mismatch'; return out; }
    if (o.provider !== 'gist') { out.reason = 'provider_mismatch'; return out; }
    if (typeof o.gistId !== 'string' || !o.gistId) { out.reason = 'gist_missing'; return out; }
    out.gistId = o.gistId;
    if (!(isFinite(Number(o.gen)) && Number(o.gen) > 0)) { out.reason = 'gen_invalid'; return out; }
    out.gen = Number(o.gen); out.hasGen = true;
    if (typeof o.commitId === 'string' && o.commitId) out.commitId = o.commitId;
    if (typeof o.snapshotHash === 'string' && o.snapshotHash) out.snapshotHash = o.snapshotHash;
    if (o.at != null) out.at = Number(o.at);
    out.atValid = isFinite(Number(o.at)) && Number(o.at) > 0;
    if (!o.map || typeof o.map !== 'object' || Object.prototype.toString.call(o.map) === '[object Array]') {
      out.reason = 'snapshot_incomplete'; return out;
    }
    for (var c = 0; c < BASE_COLLECTIONS.length; c++) {
      var cm = o.map[BASE_COLLECTIONS[c]];
      if (!cm || typeof cm !== 'object' || Object.prototype.toString.call(cm) === '[object Array]') {
        out.reason = 'snapshot_incomplete'; return out;
      }
      for (var id in cm) {
        if (!Object.prototype.hasOwnProperty.call(cm, id)) continue;
        if (typeof cm[id] !== 'string' || !HASH_RE.test(cm[id])) { out.reason = 'snapshot_incomplete'; return out; }
      }
    }
    out.status = 'valid'; out.obj = o; return out;
  }

  function readDirtyState() {
    var r = readStorageRaw(BASE_STATE_KEY);
    if (!r.ok) return { status: 'error', reason: 'storage_error' };
    if (r.raw == null || r.raw === '') return { status: 'absent' };
    var o;
    try { o = JSON.parse(r.raw); } catch (e) { return { status: 'invalid', reason: 'parse', raw: r.raw }; }
    if (!o || typeof o !== 'object' || o.dirty !== true || !isFinite(Number(o.at))) {
      return { status: 'invalid', reason: 'state_invalid', raw: r.raw };
    }
    return { status: 'present', raw: r.raw, rawLength: r.raw.length,
      fingerprint: HASH_VERSION + ':' + fnv1a64(r.raw),
      at: Number(o.at), bad: o.bad === true,
      commitId: typeof o.commitId === 'string' ? o.commitId : '',
      snapshotHash: typeof o.snapshotHash === 'string' ? o.snapshotHash : '' };
  }

  function readInvalidMarkerState() {
    var r = readStorageRaw(BASE_INVALID_KEY);
    if (!r.ok) return { status: 'error', reason: 'storage_error' };
    if (r.raw == null || r.raw === '') return { status: 'absent' };
    var o;
    try { o = JSON.parse(r.raw); } catch (e) { return { status: 'invalid', raw: r.raw }; }
    return { status: 'present', raw: r.raw, obj: o, reason: o && o.reason ? String(o.reason) : '',
      at: o && isFinite(Number(o.at)) ? Number(o.at) : null };
  }

  function readRecoveryMarker() {
    var r = readStorageRaw(RECOVERY_KEY);
    if (!r.ok) return { status: 'invalid', reason: 'storage_error' };
    if (r.raw == null || r.raw === '') return { status: 'none' };
    var o;
    try { o = JSON.parse(r.raw); } catch (e) { return { status: 'invalid', reason: 'parse', raw: r.raw }; }
    if (!o || typeof o !== 'object' || !o.action || !o.targetGistId) {
      return { status: 'legacy', raw: r.raw, obj: o };
    }
    if (o.v !== MARKER_VERSION) return { status: 'legacy', raw: r.raw, obj: o };
    if (!ACTIONS[o.action] || typeof o.targetGistId !== 'string' || !o.targetGistId ||
        typeof o.sourceGistId !== 'string' || typeof o.sourcePendingGistId !== 'string' ||
        !isFinite(Number(o.startedAt))) {
      return { status: 'invalid', raw: r.raw, obj: o };
    }
    var keys = ['normal', 'pending', 'dirty', 'baseInvalid'];
    for (var i = 0; i < keys.length; i++) {
      var k = o[keys[i]];
      if (!k || typeof k !== 'object') return { status: 'legacy', raw: r.raw, obj: o };
      if (['absent', 'present', 'clearing', 'cleared'].indexOf(k.state) < 0) {
        return { status: 'invalid', raw: r.raw, obj: o };
      }
      if ((k.state === 'present' || k.state === 'clearing') && typeof k.raw !== 'string') {
        return { status: 'invalid', raw: r.raw, obj: o };
      }
    }
    return { status: 'valid', raw: r.raw, obj: o };
  }

  function readBaseGen() {
    var p = parseStorageObject(BASE_GEN_KEY);
    if (p.status === 'missing') return { status: 'ok', gen: 0 };
    if (p.status !== 'valid') return { status: 'error', reason: p.reason || 'basegen_invalid' };
    var n = Number(p.obj.gen);
    if (!isFinite(n) || n < 0) return { status: 'error', reason: 'basegen_invalid' };
    return { status: 'ok', gen: n };
  }

  function writeBaseGen(gen) {
    var json = JSON.stringify({ v: 1, gen: gen });
    try {
      localStorage.setItem(BASE_GEN_KEY, json);
      return localStorage.getItem(BASE_GEN_KEY) === json;
    } catch (e) { return false; }
  }

  function currentTargetGist() {
    var t = trustedTargetId();
    if (t) return t;
    try { return gist && gist.cachedId ? String(gist.cachedId() || '') : ''; } catch (e) { return ''; }
  }

  function inspectBaseline(currentGist) {
    var target = String(currentGist || currentTargetGist() || '');
    var out = { mode: 'blocked', reason: '', currentGist: target,
      normal: null, pending: null, dirty: null, baseInvalid: null, recovery: null,
      base: null, needsAction: '', allowPatch: false, allowFirstSync: false };
    var rec = readRecoveryMarker();
    out.recovery = rec;
    if (rec.status !== 'none') {
      out.reason = rec.status === 'legacy' ? 'recovery_legacy' : (rec.status === 'invalid' ? 'recovery_invalid' : 'recovery_marker');
      return out;
    }
    var inv = readInvalidMarkerState();
    out.baseInvalid = inv;
    if (inv.status === 'error') { out.reason = 'storage_error'; return out; }
    if (inv.status === 'present' || inv.status === 'invalid') { out.reason = 'invalid_marker'; return out; }
    var dirty = readDirtyState();
    out.dirty = dirty;
    if (dirty.status === 'error') { out.reason = 'storage_error'; return out; }
    if (dirty.status === 'invalid') { out.reason = 'state_invalid'; return out; }
    if (dirty.status === 'present') { out.reason = dirty.bad ? 'state_invalid' : 'dirty'; return out; }

    var n = classifyNormal(target, true);
    var p = classifyPending();
    out.normal = n; out.pending = p;
    if (n.status === 'read_error' || p.status === 'read_error') { out.reason = 'storage_error'; return out; }
    if (!target) { out.reason = 'target_unknown'; return out; }

    if (n.status === 'missing' && p.status === 'missing') {
      out.mode = 'none'; out.reason = 'missing'; out.allowPatch = true; out.allowFirstSync = true; return out;
    }
    if (n.status === 'valid' && p.status === 'valid') {
      var nMatch = n.gistId === target;
      var pMatch = p.gistId === target;
      if (!nMatch && !pMatch) { out.reason = 'target_source_changed'; out.needsAction = 'target-change'; return out; }
      if (nMatch && !pMatch) { out.reason = 'pending_gist_mismatch'; out.needsAction = 'pending-mismatch'; return out; }
      if (!nMatch && pMatch) { out.reason = 'normal_gist_mismatch'; out.needsAction = 'normal-mismatch'; return out; }
      if (n.gen > p.gen) { out.mode = 'normal'; out.base = n.obj; out.allowPatch = true; return out; }
      if (p.gen > n.gen) { out.mode = 'pending'; out.base = p.obj; out.allowPatch = true; return out; }
      out.reason = 'gen_conflict'; return out;
    }
    if (n.status === 'valid' || n.status === 'legacy') {
      if (n.gistId !== target) { out.reason = 'normal_gist_mismatch'; out.needsAction = 'target-change'; return out; }
      out.mode = 'normal'; out.base = n.obj; out.allowPatch = true; return out;
    }
    if (p.status === 'valid') {
      if (p.gistId !== target) { out.reason = 'pending_gist_mismatch'; out.needsAction = 'target-change'; return out; }
      out.mode = 'pending'; out.base = p.obj; out.allowPatch = true; return out;
    }
    if (n.status === 'other_gist') { out.reason = 'normal_gist_mismatch'; out.needsAction = 'target-change'; return out; }
    if (p.status === 'invalid') { out.reason = 'pending_invalid'; return out; }
    if (n.status === 'invalid') {
      out.reason = p.status === 'valid' ? 'normal_invalid_pending_valid' : 'invalid_baseline';
      return out;
    }
    out.reason = 'missing'; out.allowPatch = true; out.allowFirstSync = true; return out;
  }

  function readBaseline() {
    var target = currentTargetGist();
    var ins = inspectBaseline(target);
    lastInspect = ins;
    lastBaselineReason = ins.reason || '';
    return ins.base;
  }

  function hasProtection(ins) {
    var d = ins && ins.dirty, inv = ins && ins.baseInvalid;
    return (d && (d.status === 'present' || d.status === 'invalid')) ||
      (inv && (inv.status === 'present' || inv.status === 'invalid'));
  }

  /* B4：先按“来源”处理 normal/pending 与当前目标不一致；
     有 dirty/baseInvalid 时不自动清双键，交给 resolveTargetChange。 */
  function handleGistSources(ins, target) {
    if (!ins || ins.mode !== 'blocked') return { ok: true };
    var n = ins.normal, p = ins.pending;
    var protect = hasProtection(ins);
    var nValid = n && (n.status === 'valid' || n.status === 'legacy');
    var pValid = p && p.status === 'valid';
    var nCur = nValid && n.gistId === target;
    var pCur = pValid && p.gistId === target;
    var nOther = nValid && n.gistId && n.gistId !== target;
    var pOther = pValid && p.gistId && p.gistId !== target;
    var r;

    if (nCur && pOther) {
      r = runRecovery('pending-mismatch', { target: target });
      return { ok: r.ok, reason: r.reason || 'pending_mismatch_failed' };
    }
    if (pCur && nOther && !protect) {
      r = runRecovery('normal-mismatch', { target: target });
      return { ok: r.ok, reason: r.reason || 'normal_mismatch_failed' };
    }
    if (!protect && !nValid && !pValid) return { ok: true }; // 由 inspect 继续给首次同步/阻断
    if (!protect && (nOther || pOther) && !nCur && !pCur) {
      r = runRecovery('target-change', { target: target });
      return { ok: r.ok, reason: r.reason || 'target_change_failed' };
    }
    return { ok: false, reason: ins.reason || 'source_unresolved' };
  }

  function baselineUnsafeReason(r) {
    return r === 'unsafe' || r === 'state_unavailable' ||
      r === 'state_invalid' || r === 'state_write_failed' ||
      r === 'invalidated' || r === 'invalid_marker' ||
      r === 'invalidation_incomplete' || r === 'marker_write_failed' ||
      r === 'recovery_marker' || r === 'recovery_invalid' || r === 'recovery_legacy' ||
      r === 'gen_conflict' || r === 'pending_invalid' || r === 'storage_error' ||
      r === 'normal_invalid_pending_valid' || r === 'invalid_baseline';
  }

  function clearBaselineState() {
    return removeKeyVerified(BASE_STATE_KEY);
  }

  function removeKeyVerified(key) {
    try {
      localStorage.removeItem(key);
      return localStorage.getItem(key) == null;
    } catch (e) { return false; }
  }

  function rawExists(key) {
    var r = readStorageRaw(key);
    if (!r.ok) return true; // 读取异常按“仍存在/停止”处理
    return r.raw != null;
  }

  function writeInvalidMarker(reason) {
    var json = JSON.stringify({ v: 1, at: Date.now(), reason: reason || '' });
    try {
      localStorage.setItem(BASE_INVALID_KEY, json);
      return localStorage.getItem(BASE_INVALID_KEY) === json;
    } catch (e) { return false; }
  }

  function clearBaseline(reason) {
    lastBaselineReason = 'invalidated';
    baselineGeneration++;
    var markerOk = writeInvalidMarker(reason);
    if (!markerOk) { lastBaselineReason = 'marker_write_failed'; return false; }
    var baseGone = removeKeyVerified(BASE_KEY);
    if (!baseGone) { lastBaselineReason = 'invalidation_incomplete'; return false; }
    var stateGone = removeKeyVerified(BASE_STATE_KEY);
    var pendingGone = removeKeyVerified(PENDING_KEY);
    var markerGone = (stateGone && pendingGone) ? removeKeyVerified(BASE_INVALID_KEY) : false;
    lastBaselineReason = (stateGone && pendingGone && markerGone) ? (reason || '') : 'invalidation_incomplete';
    return stateGone && pendingGone && markerGone;
  }

  function beginBaselineCommit(commitId, snapshotHash) {
    var at = Date.now();
    baselineDirtyAt = at;
    var json = JSON.stringify({ dirty: true, at: at, commitId: commitId, snapshotHash: snapshotHash });
    try {
      localStorage.setItem(BASE_STATE_KEY, json);
      var raw = localStorage.getItem(BASE_STATE_KEY);
      if (raw !== json) { lastBaselineReason = 'state_write_failed'; return false; }
      return true;
    } catch (e) { lastBaselineReason = 'state_write_failed'; return false; }
  }

  function readAllProtectionIdentities() {
    var keys = ['normal', 'pending', 'dirty', 'baseInvalid'];
    var out = {};
    for (var i = 0; i < keys.length; i++) {
      var id = readKeyIdentity(KEY_LABELS[keys[i]]);
      if (id.status === 'error') return { ok: false, reason: 'storage_error' };
      out[keys[i]] = id;
    }
    return { ok: true, keys: out };
  }

  function markerKeyState(a) {
    if (!a || !a.exists) {
      return { state: 'absent', gistId: '', gen: null, commitId: '', snapshotHash: '',
        raw: '', rawLength: 0, fingerprint: '' };
    }
    return { state: 'present', gistId: a.gistId || '', gen: a.gen != null ? a.gen : null,
      commitId: a.commitId || '', snapshotHash: a.snapshotHash || '',
      raw: a.raw, rawLength: a.rawLength, fingerprint: a.fingerprint };
  }

  function markerWrite(m) {
    m.v = MARKER_VERSION; m.epoch = BASE_EPOCH; m.updatedAt = Date.now();
    var json;
    try { json = JSON.stringify(m); } catch (e) { return { ok: false, reason: 'marker_write_failed' }; }
    if (json.length > MARKER_MAX_LENGTH) return { ok: false, reason: 'marker_too_large' };
    try { localStorage.setItem(RECOVERY_KEY, json); }
    catch (e) { return { ok: false, reason: 'marker_write_failed' }; }
    if (localStorage.getItem(RECOVERY_KEY) !== json) return { ok: false, reason: 'marker_readback_failed' };
    return { ok: true };
  }

  function markerNew(action, actual, target, opts) {
    var keys = actual && actual.keys ? actual.keys : actual;
    if (!keys) return { ok: false, reason: 'storage_error' };
    var m = {
      v: MARKER_VERSION, epoch: BASE_EPOCH, provider: 'gist', action: action,
      startedAt: Date.now(), updatedAt: Date.now(),
      sourceGistId: keys.normal && keys.normal.exists ? String(keys.normal.gistId || '') : '',
      sourcePendingGistId: keys.pending && keys.pending.exists ? String(keys.pending.gistId || '') : '',
      targetGistId: String(target || ''),
      normal: markerKeyState(keys.normal), pending: markerKeyState(keys.pending),
      dirty: markerKeyState(keys.dirty), baseInvalid: markerKeyState(keys.baseInvalid)
    };
    if (!m.targetGistId) return { ok: false, reason: 'target_unknown' };
    var w = markerWrite(m);
    if (!w.ok) return w;
    return { ok: true, marker: m };
  }

  function markerAdvance(m, key, state) {
    if (!m[key]) return false;
    m[key].state = state;
    var w = markerWrite(m);
    if (!w.ok) return false;
    var cur = readRecoveryMarker();
    if (cur.status !== 'valid' || !cur.obj[key] || cur.obj[key].state !== state) return false;
    var old = m[key], now = cur.obj[key];
    if (old.raw !== now.raw || old.commitId !== now.commitId || old.snapshotHash !== now.snapshotHash) return false;
    return true;
  }

  function clearKeyWithMarker(m, key) {
    if (!confirmTarget(m.targetGistId)) return { ok: false, reason: 'target_unconfirmed' };
    var cur = m[key];
    var a1 = readKeyIdentity(KEY_LABELS[key]);
    if (a1.status === 'error') return { ok: false, reason: 'storage_error' };
    if (cur.state === 'absent') {
      if (a1.exists) return { ok: false, reason: 'new_protection_data' };
      return { ok: true };
    }
    if (cur.state === 'cleared') {
      if (a1.exists) return { ok: false, reason: 'new_protection_data' };
      return { ok: true };
    }
    if (cur.state === 'present') {
      if (!a1.exists) return { ok: false, reason: 'source_missing' };
      if (!identityMatch(cur, a1)) return { ok: false, reason: 'source_changed' };
      if (!markerAdvance(m, key, 'clearing')) return { ok: false, reason: 'marker_advance_failed' };
      var a2 = readKeyIdentity(KEY_LABELS[key]);
      if (a2.status === 'error') return { ok: false, reason: 'storage_error' };
      if (!a2.exists) {
        if (!markerAdvance(m, key, 'cleared')) return { ok: false, reason: 'marker_advance_failed' };
        return { ok: true };
      }
      if (!identityMatch(cur, a2)) return { ok: false, reason: 'source_changed' };
      if (!removeKeyVerified(KEY_LABELS[key])) return { ok: false, reason: 'remove_failed' };
      if (rawExists(KEY_LABELS[key])) return { ok: false, reason: 'remove_failed' };
      if (!markerAdvance(m, key, 'cleared')) return { ok: false, reason: 'marker_advance_failed' };
      return { ok: true };
    }
    if (cur.state === 'clearing') {
      if (a1.exists) {
        if (!identityMatch(cur, a1)) return { ok: false, reason: 'source_changed' };
        var b2 = readKeyIdentity(KEY_LABELS[key]);
        if (b2.status === 'error') return { ok: false, reason: 'storage_error' };
        if (!b2.exists) {
          if (!markerAdvance(m, key, 'cleared')) return { ok: false, reason: 'marker_advance_failed' };
          return { ok: true };
        }
        if (!identityMatch(cur, b2)) return { ok: false, reason: 'source_changed' };
        if (!removeKeyVerified(KEY_LABELS[key])) return { ok: false, reason: 'remove_failed' };
        if (rawExists(KEY_LABELS[key])) return { ok: false, reason: 'remove_failed' };
      }
      if (!markerAdvance(m, key, 'cleared')) return { ok: false, reason: 'marker_advance_failed' };
      return { ok: true };
    }
    return { ok: false, reason: 'marker_invalid' };
  }

  function markerFinalCheck(m, target) {
    if (!confirmTarget(target)) return { ok: false, reason: 'target_unconfirmed' };
    if (String(m.targetGistId) !== String(target)) return { ok: false, reason: 'target_changed' };
    var spec = ACTION_KEYS[m.action];
    if (!spec) return { ok: false, reason: 'action_conflict' };
    for (var i = 0; i < spec.clear.length; i++) {
      var a = readKeyIdentity(KEY_LABELS[spec.clear[i]]);
      if (a.status === 'error') return { ok: false, reason: 'storage_error' };
      if (a.exists) return { ok: false, reason: KEY_REASON[spec.clear[i]] || 'target_source_missing' };
    }
    for (var j = 0; j < spec.retain.length; j++) {
      var key = spec.retain[j];
      var b = readKeyIdentity(KEY_LABELS[key]);
      if (b.status === 'error') return { ok: false, reason: 'storage_error' };
      var cur = m[key];
      if (cur.state === 'absent') {
        if (b.exists) return { ok: false, reason: 'protection_source_changed' };
      } else {
        if (!b.exists) return { ok: false, reason: 'protection_source_missing' };
        if (!identityMatch(cur, b)) return { ok: false, reason: 'protection_source_changed' };
      }
    }
    return { ok: true };
  }

  function runRecovery(action, opts) {
    opts = opts || {};
    var target = String(opts.target || currentTargetGist() || '');
    if (!target) return { ok: false, reason: 'target_unknown' };
    if (!confirmTarget(target)) return { ok: false, reason: 'target_unconfirmed' };
    var m = opts.marker;
    if (!m) {
      var cur = readRecoveryMarker();
      if (cur.status === 'valid') {
        if (cur.obj.action !== action) return { ok: false, reason: 'action_conflict' };
        m = cur.obj;
      } else if (cur.status === 'none') {
        var actual = readAllProtectionIdentities();
        if (!actual.ok) return { ok: false, reason: actual.reason || 'storage_error' };
        var created = markerNew(action, actual, target);
        if (!created.ok) return { ok: false, reason: created.reason || 'marker_write_failed' };
        m = created.marker;
      } else {
        return { ok: false, reason: cur.status === 'legacy' ? 'recovery_legacy' : 'recovery_invalid' };
      }
    }
    var spec = ACTION_KEYS[action];
    if (!spec) return { ok: false, reason: 'action_conflict' };
    if (String(m.targetGistId) !== target) return { ok: false, reason: 'target_changed' };
    for (var i = 0; i < spec.clear.length; i++) {
      if (!confirmTarget(target)) return { ok: false, reason: 'target_unconfirmed' };
      var r = clearKeyWithMarker(m, spec.clear[i]);
      if (!r.ok) return r;
    }
    var fin = markerFinalCheck(m, target);
    if (!fin.ok) return fin;
    if (!confirmTarget(target)) return { ok: false, reason: 'target_unconfirmed' };
    if (!removeKeyVerified(RECOVERY_KEY)) return { ok: false, reason: 'marker_clear_failed' };
    lastBaselineReason = '';
    return { ok: true };
  }

  function isInvalidSafe(n, p, target) {
    if (!n || n.status !== 'invalid') return false;
    if (n.reason !== 'fields_missing' && n.reason !== 'snapshot_incomplete') return false;
    if (n.gistId !== target || !(n.gen > 0) || !p || !(p.gen > n.gen)) return false;
    return true;
  }

  function validateRecoveryProtection(p, d, inv, target) {
    var dirtyPresent = d && (d.status === 'present' || d.status === 'invalid');
    var invPresent = inv && (inv.status === 'present' || inv.status === 'invalid');
    if (invPresent && !dirtyPresent) return 'base_invalid_without_dirty';
    if (!dirtyPresent && !invPresent) return '';
    if (!p.atValid) return 'pending_time_unknown';
    if (d.status === 'present') {
      if (d.bad) return 'dirty_bad';
      if (!d.commitId || !p.commitId || d.commitId !== p.commitId) return 'commit_id_missing';
      if (!d.snapshotHash || !p.snapshotHash || d.snapshotHash !== p.snapshotHash) return 'snapshot_identity_missing';
      if (d.at > p.at) return 'dirty_newer_than_pending';
    }
    if (invPresent) {
      if (inv.at == null || inv.at > p.at) return 'base_invalid_newer';
      if (inv.reason !== 'invalidation_incomplete' && inv.reason !== 'marker_write_failed') {
        return 'base_invalid_reason_unknown';
      }
    }
    return '';
  }

  function recoverBaseline(confirm) {
    if (confirm !== 'backup-exported') return false;
    var m = readRecoveryMarker();
    if (m.status === 'legacy') { lastBaselineReason = 'recovery_legacy'; return false; }
    if (m.status === 'invalid') { lastBaselineReason = 'recovery_invalid'; return false; }
    if (m.status === 'valid') {
      if (!RESUMABLE[m.obj.action]) { lastBaselineReason = 'action_not_resumable'; return false; }
      var rr = runRecovery(m.obj.action, { resume: true, target: currentTargetGist() });
      lastBaselineReason = rr.ok ? '' : rr.reason;
      return !!rr.ok;
    }
    var target = trustedTargetId();
    if (!target) { lastBaselineReason = 'target_unknown'; return false; }
    var n = classifyNormal(target, true), p = classifyPending();
    var d = readDirtyState(), inv = readInvalidMarkerState();
    if (n.status === 'read_error' || p.status === 'read_error' ||
        d.status === 'error' || inv.status === 'error') { lastBaselineReason = 'storage_error'; return false; }
    if (p.status === 'missing') {
      if (d.status === 'present' || d.status === 'invalid') { lastBaselineReason = 'pending_missing_dirty'; return false; }
      if (inv.status === 'present' || inv.status === 'invalid') {
        lastBaselineReason = 'base_invalid_without_dirty'; return false;
      }
      if (n.status === 'invalid') { lastBaselineReason = n.reason || 'normal_invalid'; return false; }
      if (n.status === 'valid' || n.status === 'legacy') { lastBaselineReason = 'normal_requires_discard'; return false; }
      lastBaselineReason = 'no_baseline'; return true;
    }
    if (p.status !== 'valid') { lastBaselineReason = p.reason || 'pending_invalid'; return false; }
    if (p.gistId !== target) { lastBaselineReason = 'pending_gist_mismatch'; return false; }
    if (n.status === 'valid' || n.status === 'legacy') {
      if (n.gistId && n.gistId !== target) { lastBaselineReason = 'normal_gist_mismatch'; return false; }
      if (n.gen > p.gen) {
        var rs = runRecovery('discard-stale-pending', { target: target });
        lastBaselineReason = rs.ok ? '' : rs.reason; return !!rs.ok;
      }
      if (n.gen === p.gen) { lastBaselineReason = 'gen_conflict'; return false; }
    } else if (n.status !== 'missing' && !isInvalidSafe(n, p, target)) {
      lastBaselineReason = n.reason || 'normal_unverified'; return false;
    }
    var bad = validateRecoveryProtection(p, d, inv, target);
    if (bad) { lastBaselineReason = bad; return false; }
    var r = runRecovery('recover-pending', { target: target });
    lastBaselineReason = r.ok ? '' : r.reason;
    return !!r.ok;
  }

  function invalidateBaseline(reason) {
    /* 迁移改变了业务数据，旧基线必须真正清除；
       不能只返回成功而不删除，否则后续同步会继续使用旧基线。
       存在未完成恢复/未收敛 dirty 时停止，避免破坏同步现场。 */
    if (reason === 'migration') {
      var rec = readRecoveryMarker();
      if (rec.status !== 'none') { lastBaselineReason = 'recovery_' + rec.status; return false; }
      var dirty = readDirtyState();
      if (dirty.status === 'present' || dirty.status === 'invalid') {
        lastBaselineReason = 'dirty';
        return false;
      }
      return clearBaseline(reason);
    }
    var m = readRecoveryMarker();
    if (m.status === 'none') {
      var actual = readAllProtectionIdentities();
      if (!actual.ok) { lastBaselineReason = actual.reason || 'storage_error'; return false; }
      var any = false;
      ['normal', 'pending', 'dirty', 'baseInvalid'].forEach(function (k) {
        if (actual.keys[k] && actual.keys[k].exists) any = true;
      });
      if (!any) { lastBaselineReason = reason || ''; return true; }
    }
    var target = trustedTargetId();
    if (!target) { lastBaselineReason = 'target_unknown'; return false; }
    var r = runRecovery('invalidate-all', { target: target });
    if (!r.ok && (r.reason === 'marker_write_failed' || r.reason === 'marker_readback_failed' ||
        r.reason === 'marker_too_large')) {
      /* marker 无法持久化时，至少把 dirty 标成 bad；不删除任何保护键。 */
      var cur = readDirtyState();
      var bad = { dirty: true, at: Date.now(), bad: true };
      if (cur.status === 'present') {
        if (cur.commitId) bad.commitId = cur.commitId;
        if (cur.snapshotHash) bad.snapshotHash = cur.snapshotHash;
      }
      try { localStorage.setItem(BASE_STATE_KEY, JSON.stringify(bad)); } catch (e) {}
    }
    if (r.ok) baselineGeneration++;
    lastBaselineReason = r.ok ? (reason || '') : r.reason;
    return !!r.ok;
  }

  function resetValidBaseline(confirm, opts) {
    if (confirm !== 'backup-exported-and-reset-valid-baseline') { lastBaselineReason = 'confirm_invalid'; return false; }
    if (!opts || opts.backupAcknowledged !== true) { lastBaselineReason = 'backup_not_acknowledged'; return false; }
    var target = trustedTargetId();
    if (!target) { lastBaselineReason = 'target_unknown'; return false; }
    if (!confirmTarget(target)) { lastBaselineReason = 'target_unconfirmed'; return false; }
    var m = readRecoveryMarker();
    if (m.status !== 'none') { lastBaselineReason = m.status === 'valid' ? 'action_conflict' : 'recovery_invalid'; return false; }
    var n = classifyNormal(target, true), p = classifyPending();
    var d = readDirtyState(), inv = readInvalidMarkerState();
    if (n.status !== 'valid' && n.status !== 'legacy') { lastBaselineReason = 'normal_invalid'; return false; }
    if (n.gistId !== target) { lastBaselineReason = 'normal_gist_mismatch'; return false; }
    if (p.status !== 'missing') { lastBaselineReason = 'pending_present'; return false; }
    if (d.status !== 'absent') { lastBaselineReason = d.status === 'error' ? 'storage_error' : 'dirty'; return false; }
    if (inv.status !== 'absent') { lastBaselineReason = inv.status === 'error' ? 'storage_error' : 'invalid_marker'; return false; }
    var _r = runRecovery('reset-valid', { target: target }); lastBaselineReason = _r.ok ? '' : _r.reason; return !!_r.ok;
  }

  function discardInvalidPendingPreserveNormal(confirm) {
    if (confirm !== 'backup-exported-and-remove-invalid-pending') { lastBaselineReason = 'confirm_invalid'; return false; }
    var target = trustedTargetId();
    if (!target) { lastBaselineReason = 'target_unknown'; return false; }
    var m = readRecoveryMarker();
    if (m.status !== 'none') { lastBaselineReason = m.status === 'valid' ? 'action_conflict' : 'recovery_invalid'; return false; }
    var n = classifyNormal(target, true), p = classifyPending();
    if (n.status !== 'valid' && n.status !== 'legacy') { lastBaselineReason = 'normal_invalid'; return false; }
    if (n.gistId !== target) { lastBaselineReason = 'normal_gist_mismatch'; return false; }
    if (p.status === 'valid' || p.status === 'missing') { lastBaselineReason = 'pending_not_invalid'; return false; }
    if (p.status === 'read_error') { lastBaselineReason = 'storage_error'; return false; }
    if (!p.gistId) { lastBaselineReason = 'pending_source_unknown'; return false; }
    if (p.gistId !== target) { lastBaselineReason = 'pending_gist_mismatch'; return false; }
    var _r = runRecovery('discard-invalid-pending-preserve-normal', { target: target }); lastBaselineReason = _r.ok ? '' : _r.reason; return !!_r.ok;
  }

  function discardInvalidPendingBase(confirm, opts) {
    if (confirm !== 'backup-exported-and-accept-lost-baseline') { lastBaselineReason = 'confirm_invalid'; return false; }
    var target = trustedTargetId();
    if (!target) { lastBaselineReason = 'target_unknown'; return false; }
    if (!confirmTarget(target)) { lastBaselineReason = 'target_unconfirmed'; return false; }
    var m = readRecoveryMarker();
    if (m.status === 'legacy' || m.status === 'invalid') {
      if (!opts || opts.backupAcknowledged !== true) { lastBaselineReason = 'backup_not_acknowledged'; return false; }
      var actual = readAllProtectionIdentities();
      if (!actual.ok) { lastBaselineReason = actual.reason || 'storage_error'; return false; }
      var created = markerNew('discard-damaged', actual, target);
      if (!created.ok) { lastBaselineReason = created.reason || 'damaged_marker_rebuild_failed'; return false; }
      var _r = runRecovery('discard-damaged', { target: target, marker: created.marker }); lastBaselineReason = _r.ok ? '' : _r.reason; return !!_r.ok;
    }
    if (m.status === 'valid') {
      if (m.obj.action !== 'discard-invalid-pending' && m.obj.action !== 'discard-damaged') {
        lastBaselineReason = 'action_conflict'; return false;
      }
      var _r = runRecovery(m.obj.action, { target: target, marker: m.obj }); lastBaselineReason = _r.ok ? '' : _r.reason; return !!_r.ok;
    }
    var n = classifyNormal(target, true), p = classifyPending();
    var d = readDirtyState(), inv = readInvalidMarkerState();
    if (n.status === 'read_error' || p.status === 'read_error' || d.status === 'error' || inv.status === 'error') {
      lastBaselineReason = 'storage_error'; return false;
    }
    if ((n.status === 'valid' || n.status === 'legacy') && n.gistId !== target) {
      lastBaselineReason = 'normal_gist_mismatch'; return false;
    }
    if (p.status === 'valid' && p.gistId !== target) { lastBaselineReason = 'pending_gist_mismatch'; return false; }
    if (p.status === 'invalid') {
      if (!p.gistId) { lastBaselineReason = 'pending_source_unknown'; return false; }
      if (p.gistId !== target) { lastBaselineReason = 'pending_gist_mismatch'; return false; }
    }
    if ((n.status === 'valid' || n.status === 'legacy') && p.status === 'invalid') {
      lastBaselineReason = 'normal_valid_preserve_required'; return false;
    }
    if (n.status === 'invalid') { lastBaselineReason = 'normal_invalid_requires_reset'; return false; }
    var genConflict = ((n.status === 'valid' || n.status === 'legacy') && p.status === 'valid' &&
      p.gistId === target && n.gistId === target && (n.gen || 0) === (p.gen || 0));
    if (!(p.status === 'invalid' || genConflict)) { lastBaselineReason = 'pending_invalid_required'; return false; }
    if (!opts || opts.backupAcknowledged !== true) { lastBaselineReason = 'backup_not_acknowledged'; return false; }
    var _r = runRecovery('discard-invalid-pending', { target: target }); lastBaselineReason = _r.ok ? '' : _r.reason; return !!_r.ok;
  }

  function discardUnfinishedSync(confirm, opts) {
    if (confirm !== 'backup-exported-and-abandon-unfinished-sync') { lastBaselineReason = 'confirm_invalid'; return false; }
    if (!opts || opts.backupAcknowledged !== true) { lastBaselineReason = 'backup_not_acknowledged'; return false; }
    var target = trustedTargetId();
    if (!target) { lastBaselineReason = 'target_unknown'; return false; }
    var m = readRecoveryMarker();
    if (m.status === 'legacy' || m.status === 'invalid') { lastBaselineReason = m.status === 'legacy' ? 'recovery_legacy' : 'recovery_invalid'; return false; }
    if (m.status === 'valid') {
      if (m.obj.action === 'discard-unfinished') {
        var _r = runRecovery('discard-unfinished', { target: target, marker: m.obj });
        lastBaselineReason = _r.ok ? '' : _r.reason; return !!_r.ok;
      }
      if (m.obj.action !== 'recover-pending' && m.obj.action !== 'recover-reset') { lastBaselineReason = 'action_conflict'; return false; }
      var _r2 = runRecovery('discard-unfinished', { target: target });
      lastBaselineReason = _r2.ok ? '' : _r2.reason; return !!_r2.ok;
    }
    var d = readDirtyState(), p = classifyPending(), high = readBaseGen();
    if (d.status === 'error' || p.status === 'read_error' || high.status !== 'ok') { lastBaselineReason = 'storage_error'; return false; }
    if (d.status !== 'present' && d.status !== 'invalid') { lastBaselineReason = 'dirty_required'; return false; }
    var stale = p.status === 'valid' && p.gistId === target && p.gen < high.gen;
    if (!(p.status === 'missing' || p.status === 'invalid' || stale)) {
      lastBaselineReason = p.status === 'valid' ? 'pending_recoverable' : 'pending_not_stale'; return false;
    }
    var _r = runRecovery('discard-unfinished', { target: target }); lastBaselineReason = _r.ok ? '' : _r.reason; return !!_r.ok;
  }

  function resetBrokenBaseline(confirm) {
    if (confirm !== 'backup-exported-and-reset-broken-baseline') { lastBaselineReason = 'confirm_invalid'; return false; }
    var target = trustedTargetId();
    if (!target) { lastBaselineReason = 'target_unknown'; return false; }
    var m = readRecoveryMarker();
    if (m.status === 'valid' && m.obj.action !== 'reset-broken') { lastBaselineReason = 'action_conflict'; return false; }
    if (m.status === 'legacy' || m.status === 'invalid') { lastBaselineReason = 'recovery_invalid'; return false; }
    var n = classifyNormal(target, true), p = classifyPending();
    if (n.status !== 'invalid' || n.status === 'read_error') { lastBaselineReason = 'normal_invalid'; return false; }
    if (n.gistId && n.gistId !== target) { lastBaselineReason = 'normal_gist_mismatch'; return false; }
    if (p.status === 'valid' && p.gistId !== target) { lastBaselineReason = 'pending_gist_mismatch'; return false; }
    var _r = runRecovery('reset-broken', { target: target }); lastBaselineReason = _r.ok ? '' : _r.reason; return !!_r.ok;
  }

  function resolveTargetChange(confirm) {
    if (confirm !== 'backup-exported-and-accept-target-change') { lastBaselineReason = 'confirm_invalid'; return false; }
    var target = trustedTargetId();
    if (!target) { lastBaselineReason = 'target_unknown'; return false; }
    var m = readRecoveryMarker();
    if (m.status === 'legacy' || m.status === 'invalid') { lastBaselineReason = 'recovery_invalid'; return false; }
    var actual = readAllProtectionIdentities();
    if (!actual.ok) { lastBaselineReason = actual.reason || 'storage_error'; return false; }
    if (m.status === 'valid') {
      if (!RESOLVABLE[m.obj.action]) { lastBaselineReason = 'action_conflict'; return false; }
      if (String(m.obj.targetGistId) !== target) {
        m.obj.targetGistId = target;
        var w = markerWrite(m.obj);
        if (!w.ok) { lastBaselineReason = w.reason || 'target_changed'; return false; }
      }
      var _r = runRecovery('target-change', { target: target, marker: m.obj }); lastBaselineReason = _r.ok ? '' : _r.reason; return !!_r.ok;
    }
    var created = markerNew('target-change', actual, target);
    if (!created.ok) { lastBaselineReason = created.reason || 'marker_write_failed'; return false; }
    var _r = runRecovery('target-change', { target: target, marker: created.marker }); lastBaselineReason = _r.ok ? '' : _r.reason; return !!_r.ok;
  }

  function writeNormalVerified(expected, gen, allowQuarantine) {
    var json = JSON.stringify(expected);
    var threw = false;
    try { localStorage.setItem(BASE_KEY, json); } catch (e) { threw = true; }
    var raw = readStorageRaw(BASE_KEY);
    if (!raw.ok) return { code: 'NORMAL_UNSAFE', reason: 'storage_error' };
    if (raw.raw == null) return { code: 'NORMAL_ABSENT', reason: threw ? 'write_failed' : 'absent' };
    var parsed;
    try { parsed = JSON.parse(raw.raw); } catch (e) { parsed = null; }
    if (parsed && canonicalSnapshot(parsed) === canonicalSnapshot(expected)) return { code: 'NORMAL_OK' };
    if (parsed && isFinite(Number(parsed.gen)) && Number(parsed.gen) < gen &&
        parsed.gistId === expected.gistId) return { code: 'NORMAL_ABSENT', reason: 'old_lower_gen' };
    if (!allowQuarantine) return { code: 'NORMAL_UNSAFE', reason: 'normal_unverified' };
    var actual = readAllProtectionIdentities();
    if (!actual.ok) return { code: 'NORMAL_UNSAFE', reason: actual.reason || 'storage_error' };
    var created = markerNew('quarantine-normal', actual, expected.gistId);
    if (!created.ok) return { code: 'NORMAL_UNSAFE', reason: created.reason || 'quarantine_failed' };
    var q = runRecovery('quarantine-normal', { target: expected.gistId, marker: created.marker });
    if (!q.ok) return { code: 'NORMAL_UNSAFE', reason: q.reason || 'quarantine_failed' };
    if (rawExists(BASE_KEY)) return { code: 'NORMAL_UNSAFE', reason: 'quarantine_failed' };
    return { code: 'NORMAL_ABSENT', reason: 'quarantined' };
  }

  function writePendingBase(snapshot, gen, commitId, snapshotHash) {
    var old = readStorageRaw(PENDING_KEY);
    if (!old.ok) return { code: 'PENDING_UNSAFE', reason: 'storage_error' };
    var oldRaw = old.raw;
    var obj = { v: BASE_VERSION, epoch: BASE_EPOCH, provider: 'gist', gistId: snapshot.gistId,
      gen: gen, at: Date.now(), commitId: commitId, snapshotHash: snapshotHash, map: snapshot.map };
    var writtenRaw;
    try { writtenRaw = JSON.stringify(obj); } catch (e) { return { code: 'PENDING_UNSAFE', reason: 'pending_unverified' }; }
    var threw = false;
    try { localStorage.setItem(PENDING_KEY, writtenRaw); } catch (e) { threw = true; }
    var cur = readStorageRaw(PENDING_KEY);
    if (!cur.ok) return { code: 'PENDING_UNSAFE', reason: 'storage_error' };
    var currentRaw = cur.raw;
    if (currentRaw === writtenRaw) return { code: 'PENDING_OK' };
    if (currentRaw == null) {
      if (oldRaw != null) return { code: 'PENDING_UNSAFE', reason: 'pending_old_value_missing' };
      return { code: 'PENDING_FAILED', reason: threw ? 'write_failed' : 'absent' };
    }
    if (oldRaw != null && currentRaw === oldRaw) return { code: 'PENDING_FAILED', reason: 'write_failed' };
    if (currentRaw !== writtenRaw) return { code: 'PENDING_UNSAFE', reason: 'pending_unverified' };
    return { code: 'PENDING_FAILED', reason: 'write_failed' };
  }

  function commitBaseline(snapshot, token, opts) {
    if (PROVIDER !== 'gist' || !lastSyncInfo || !lastSyncInfo.gistId) return false;
    opts = opts || {};
    if (opts.requireToken && !token) { lastBaselineReason = 'token_required'; lastSyncInfo.committed = false; return false; }
    if (token && !isBaselineTokenCurrent(token)) { lastBaselineReason = 'target_changed'; lastSyncInfo.committed = false; return false; }
    var rec = readRecoveryMarker();
    if (rec.status !== 'none') { lastBaselineReason = rec.status === 'legacy' ? 'recovery_legacy' : 'recovery_invalid'; lastSyncInfo.committed = false; return false; }
    var inv = readInvalidMarkerState();
    if (inv.status !== 'absent') { lastBaselineReason = 'invalid_marker'; lastSyncInfo.committed = false; return false; }
    if (!isValidSnapshotShape(snapshot)) { lastBaselineReason = 'snapshot_invalid'; lastSyncInfo.committed = false; return false; }
    if (String(snapshot.gistId) !== String(lastSyncInfo.gistId)) { lastBaselineReason = 'target_changed'; lastSyncInfo.committed = false; return false; }
    if (!confirmTarget(snapshot.gistId)) { lastBaselineReason = 'target_unconfirmed'; lastSyncInfo.committed = false; return false; }
    if (opts.commitId == null || String(opts.commitId) !== String(snapshot.commitId) ||
        opts.snapshotHash == null || String(opts.snapshotHash) !== String(snapshot.snapshotHash) ||
        computeSnapshotHash(snapshot) !== snapshot.snapshotHash) {
      lastBaselineReason = 'snapshot_identity_mismatch'; lastSyncInfo.committed = false; return false;
    }
    var state = readDirtyState();
    if (state.status !== 'present' || state.bad ||
        state.commitId !== opts.commitId || state.snapshotHash !== opts.snapshotHash) {
      lastBaselineReason = state.status === 'error' ? 'storage_error' : 'commit_identity_mismatch';
      lastSyncInfo.committed = false; return false;
    }
    var high = readBaseGen();
    if (high.status !== 'ok') { lastBaselineReason = high.reason || 'basegen_invalid'; lastSyncInfo.committed = false; return false; }
    var ns = classifyNormal(snapshot.gistId, true), ps = classifyPending();
    if (ns.status === 'read_error' || ps.status === 'read_error') { lastBaselineReason = 'storage_error'; lastSyncInfo.committed = false; return false; }
    if (ps.status === 'invalid') { lastBaselineReason = 'pending_invalid'; lastSyncInfo.committed = false; return false; }
    if (ns.status === 'invalid' && ps.status !== 'valid') { lastBaselineReason = 'normal_invalid'; lastSyncInfo.committed = false; return false; }
    var maxGen = high.gen;
    if (ns.status === 'valid' || ns.status === 'legacy') maxGen = Math.max(maxGen, ns.gen || 0);
    if (ps.status === 'valid') maxGen = Math.max(maxGen, ps.gen || 0);
    var gen;
    if (opts.gen != null) {
      gen = Number(opts.gen);
      if (!isFinite(gen) || gen <= 0 || gen !== high.gen || gen < maxGen) {
        lastBaselineReason = 'gen_stale'; lastSyncInfo.committed = false; return false;
      }
      if (ns.status === 'valid' && ns.gen === gen &&
          (ns.commitId !== opts.commitId || ns.snapshotHash !== opts.snapshotHash)) {
        lastBaselineReason = 'commit_identity_mismatch'; lastSyncInfo.committed = false; return false;
      }
      if (ps.status === 'valid' && ps.gen === gen &&
          (ps.commitId !== opts.commitId || ps.snapshotHash !== opts.snapshotHash)) {
        lastBaselineReason = 'commit_identity_mismatch'; lastSyncInfo.committed = false; return false;
      }
    } else {
      gen = maxGen + 1;
      if (!writeBaseGen(gen)) { lastBaselineReason = 'basegen_write_failed'; lastSyncInfo.committed = false; return false; }
      var back = readBaseGen();
      if (back.status !== 'ok' || back.gen !== gen) { lastBaselineReason = 'basegen_readback_failed'; lastSyncInfo.committed = false; return false; }
    }
    var committedAt = Date.now();
    if (baselineDirtyAt && committedAt <= baselineDirtyAt) committedAt = baselineDirtyAt + 1;
    var normalObj = { v: BASE_VERSION, epoch: BASE_EPOCH, provider: 'gist', gistId: snapshot.gistId,
      gen: gen, commitId: opts.commitId, snapshotHash: opts.snapshotHash,
      map: snapshot.map, committedAt: committedAt };
    var normal = writeNormalVerified(normalObj, gen, !!opts.allowPending);
    if (normal.code === 'NORMAL_OK') {
      var pNow = classifyPending();
      if (pNow.status === 'valid' && pNow.gistId === snapshot.gistId && pNow.gen < gen) {
        if (!clearPendingBase()) { lastBaselineReason = 'pending_cleanup_failed'; lastSyncInfo.committed = false; return false; }
      } else if (pNow.status === 'valid' && pNow.gen === gen && opts.gen != null &&
                 pNow.commitId === opts.commitId && pNow.snapshotHash === opts.snapshotHash) {
        if (!clearPendingBase()) { lastBaselineReason = 'pending_cleanup_failed'; lastSyncInfo.committed = false; return false; }
      } else if (pNow.status === 'valid') {
        lastBaselineReason = 'pending_not_stale'; lastSyncInfo.committed = false; return false;
      }
      var cleared = clearBaselineState();
      baselineDirtyAt = 0;
      lastSyncInfo.committed = cleared;
      if (!cleared) lastBaselineReason = 'dirty_clear_failed';
      return cleared;
    }
    if (normal.code === 'NORMAL_ABSENT' && opts.allowPending) {
      var pend = writePendingBase(snapshot, gen, opts.commitId, opts.snapshotHash);
      lastSyncInfo.committed = false;
      lastBaselineReason = pend.code === 'PENDING_OK' ? 'pending_fallback' : (pend.reason || 'pending_write_failed');
      return false;
    }
    lastBaselineReason = normal.reason || 'normal_unverified';
    lastSyncInfo.committed = false;
    return false;
  }

  function baselineToken() {
    return {
      provider: PROVIDER,
      gistId: lastSyncInfo && lastSyncInfo.gistId ? String(lastSyncInfo.gistId) : '',
      cachedId: gist.cachedId ? gist.cachedId() : '',
      generation: baselineGeneration
    };
  }

  function isBaselineTokenCurrent(token) {
    if (!token || typeof token !== 'object') return false;
    var currentGist = lastSyncInfo && lastSyncInfo.gistId ? String(lastSyncInfo.gistId) : '';
    var currentCached = gist.cachedId ? gist.cachedId() : '';
    return token.provider === PROVIDER &&
      String(token.gistId || '') === currentGist &&
      String(token.cachedId || '') === currentCached &&
      Number(token.generation) === baselineGeneration;
  }

  function setTargetProof(id, via) {
    targetProof = id ? { id: String(id), at: Date.now(), via: via || 'sync' } : null;
  }
  function clearTargetProof() { targetProof = null; }
  function trustedTargetId() {
    if (!targetProof) return '';
    var cached = '';
    try { cached = gist.cachedId ? String(gist.cachedId() || '') : ''; } catch (e) { cached = ''; }
    if (!cached || cached !== targetProof.id) return '';
    return targetProof.id;
  }
  function confirmTarget(expected) {
    return !!expected && trustedTargetId() === String(expected);
  }
  async function verifyRecoveryTarget() {
    var cached = '';
    try { cached = gist.cachedId ? String(gist.cachedId() || '') : ''; } catch (e) { cached = ''; }
    if (!cached || !gist.token()) { clearTargetProof(); return false; }
    var got = await gist.verifyTarget(cached);
    if (!got.ok) { clearTargetProof(); return false; }
    setTargetProof(cached, 'verify');
    return true;
  }

  function buildBaselineMap(DB, info) {
    var map = {};
    BASE_COLLECTIONS.forEach(function (collection) {
      var list = collection === 'usage' ? realUsage(DB.usage, DB.items) : real(DB[collection]);
      map[collection] = {};
      (list || []).forEach(function (rec) {
        if (!rec || !rec.id) return;
        var key = collection + ':' + rec.id;
        if (info.conflictKeys[key] && info.baseMap && info.baseMap[collection] && info.baseMap[collection][rec.id]) {
          map[collection][rec.id] = info.baseMap[collection][rec.id];
        } else { map[collection][rec.id] = hashRecord(rec); }
      });
    });
    return map;
  }

  function buildBaselineSnapshotFromWrite(write, info, opts) {
    if (!write || !info || !info.gistId) return null;
    var commitId = opts && opts.commitId != null ? String(opts.commitId) : String(info.commitId || '');
    if (!commitId) return null;
    var map = {};
    for (var c = 0; c < BASE_COLLECTIONS.length; c++) {
      var collection = BASE_COLLECTIONS[c];
      var list = write[collection] || [];
      map[collection] = {};
      for (var i = 0; i < list.length; i++) {
        var rec = list[i];
        if (!rec || !rec.id) continue;
        var key = collection + ':' + rec.id;
        if (info.conflictKeys[key]) {
          var old = info.baseMap && info.baseMap[collection] ? info.baseMap[collection][rec.id] : null;
          if (typeof old !== 'string' || !HASH_RE.test(old)) return null;
          map[collection][rec.id] = old;
        } else { map[collection][rec.id] = hashRecord(rec); }
      }
    }
    var snap = { v: BASE_VERSION, epoch: BASE_EPOCH, provider: 'gist',
      gistId: String(info.gistId), commitId: commitId, map: map };
    snap.snapshotHash = computeSnapshotHash(snap);
    return snap;
  }

  function migrateBaseline() {
    var m = readRecoveryMarker();
    if (m.status !== 'none') return { ok: true, action: 'keep', reason: 'recovery_marker' };
    var inv = readInvalidMarkerState();
    if (inv.status !== 'absent') return { ok: true, action: 'keep', reason: 'invalid_marker' };
    var d = readDirtyState();
    if (d.status !== 'absent') return { ok: true, action: 'keep', reason: 'dirty' };
    var n = classifyNormal(currentTargetGist(), true), p = classifyPending();
    if (n.status === 'read_error' || p.status === 'read_error') return { ok: true, action: 'keep', reason: 'storage_error' };
    return { ok: true, action: 'keep', reason: 'retained' };
  }

  function recordNameFor(collection, rec) {
    if (!rec) return '';
    if (collection === 'tripGear' || collection === 'usage') {
      return String(rec.assetName || rec.name || rec.id || '');
    }
    return String(rec.name || rec.id || '');
  }

  function isV2TripRecord(t) {
    return !!(t && typeof t === 'object' && t.costModel === 2);
  }

  function isV2TripGearRecord(g) {
    return !!(g && typeof g === 'object' && (
      g.costMode != null || g.costSnapshotCents != null || g.costSnapshotUnitCents != null ||
      g.costSnapshotUseCount != null || g.costSnapshotSource != null || Array.isArray(g.shareIds)
    ));
  }

  function mergeCollectionWithBase(collection, localList, remoteList, baseMap, info) {
    var lmap = {}, rmap = {}, order = [];
    (localList || []).forEach(function (d) {
      if (d && d.id) { lmap[d.id] = d; order.push(d.id); }
    });
    (remoteList || []).forEach(function (r) {
      if (r && r.id) {
        rmap[r.id] = r;
        if (!lmap[r.id]) order.push(r.id);
      }
    });

    var merged = [], write = [];
    order.forEach(function (id) {
      var l = lmap[id], r = rmap[id];
      if (!l) { merged.push(r); write.push(r); return; }
      if (!r) { merged.push(l); write.push(l); return; }

      /* M2 兼容保护：旧客户端可能把 V2 记录当作 V1 覆盖。
         只要一侧是 V2、另一侧不是，保留 V2 并写回远端，避免 members/expenses/快照被旧结构冲掉。 */
      if (collection === 'trips' && isV2TripRecord(l) !== isV2TripRecord(r)) {
        var preferred = isV2TripRecord(l) ? l : r;
        merged.push(preferred); write.push(preferred); return;
      }
      if (collection === 'tripGear' && isV2TripGearRecord(l) !== isV2TripGearRecord(r)) {
        var preferredGear = isV2TripGearRecord(l) ? l : r;
        merged.push(preferredGear); write.push(preferredGear); return;
      }

      var lh = hashRecord(l);
      var rh = hashRecord(r);
      if (lh === rh) { merged.push(l); write.push(l); return; }

      var bh = baseMap ? baseMap[id] : null;
      if (!bh) {
        var win = (r.updatedAt || 0) > (l.updatedAt || 0) ? r : l;
        merged.push(win); write.push(win);
        return;
      }

      var localChanged = lh !== bh;
      var remoteChanged = rh !== bh;
      if (localChanged && remoteChanged) {
        merged.push(l);
        write.push(r);
        info.conflictKeys[collection + ':' + id] = true;
        info.conflicts.push({
          c: collection,
          id: id,
          name: recordNameFor(collection, l) || recordNameFor(collection, r)
        });
        return;
      }
      if (remoteChanged) { merged.push(r); write.push(r); return; }
      if (localChanged) { merged.push(l); write.push(l); return; }
      merged.push(l); write.push(l);
    });
    return { merged: merged, write: write };
  }

  function mergeWithConflicts(DB, remote, baseMap, info) {
    var merged = {}, write = {};
    BASE_COLLECTIONS.forEach(function (collection) {
      var localList = collection === 'usage'
        ? realUsage(DB.usage, DB.items)
        : real(DB[collection]);
      var remoteList = collection === 'usage'
        ? realUsage(remote.usage, remote.items)
        : real(remote[collection]);
      var one = mergeCollectionWithBase(
        collection, localList, remoteList,
        baseMap ? baseMap[collection] : null, info
      );
      merged[collection] = one.merged;
      write[collection] = one.write;
    });
    return { merged: merged, write: write };
  }

  function merge(localList, remoteList, collection) {
    var map = {};
    (localList || []).forEach(function (d) { if (d && d.id) map[d.id] = d; });
    (remoteList || []).forEach(function (r) {
      if (!r || !r.id) return;
      var l = map[r.id];
      if (!l) { map[r.id] = r; return; }
      /* CloudBase 与 Gist 使用同一 V2 优先规则，防止旧结构覆盖。 */
      if (collection === 'trips' && isV2TripRecord(l) !== isV2TripRecord(r)) {
        map[r.id] = isV2TripRecord(l) ? l : r;
        return;
      }
      if (collection === 'tripGear' && isV2TripGearRecord(l) !== isV2TripGearRecord(r)) {
        map[r.id] = isV2TripGearRecord(l) ? l : r;
        return;
      }
      if ((r.updatedAt || 0) > (l.updatedAt || 0)) map[r.id] = r;
    });
    var out = [];
    for (var k in map) if (Object.prototype.hasOwnProperty.call(map, k)) out.push(map[k]);
    return out;
  }

  /* ---------- 远端数据有效性（OPT-01） ---------- */
  /* 无法确认远端有效时一律中止：不补数组、不补字段、不写回。 */
  var DATA_KEYS = ['items', 'gear', 'trips', 'tripGear', 'usage', 'templates'];
  var DATA_LABELS = {
    items: '资产', gear: '装备', trips: '行程',
    tripGear: '行程装备', usage: '使用记录', templates: '模板'
  };
  /* 记录级核心字段：缺一个就无法确认记录是当前结构，写回中止。
     其余字段（如 templateAdded、notes、tags、specs、perf、demo、deleted 等）
     属于可选/派生字段，缺失不影响合并与写回，也不会被自动补上。 */
  var CORE_FIELDS = {
    items: ['id', 'name', 'updatedAt'],
    gear: ['id', 'name', 'updatedAt'],
    trips: ['id', 'name', 'startDate', 'endDate', 'updatedAt'],
    tripGear: ['id', 'tripId', 'assetId', 'updatedAt'],
    usage: ['id', 'assetId', 'date', 'count', 'updatedAt'],
    templates: ['id', 'name', 'items', 'updatedAt']
  };
  var FIELD_LABELS = {
    id: '编号', name: '名称', updatedAt: '更新时间',
    startDate: '开始日期', endDate: '结束日期',
    tripId: '所属行程', assetId: '所属资产',
    date: '日期', count: '次数', items: '装备项'
  };

  function syncError(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  function invalidRemote(code, reason) {
    return { ok: false, code: code, reason: reason };
  }

  function validateRecords(key, list) {
    var label = DATA_LABELS[key];
    var core = CORE_FIELDS[key];
    for (var i = 0; i < list.length; i++) {
      var rec = list[i];
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
        return invalidRemote('bad_record',
          '远端' + label + '里有记录不是有效对象，已停止同步，远端未改动');
      }
      if (rec.demo) continue;   // 示例记录不参与同步，不做结构判定
      var missing = [];
      for (var j = 0; j < core.length; j++) {
        var f = core[j];
        if (!Object.prototype.hasOwnProperty.call(rec, f) || rec[f] === null || rec[f] === '') {
          missing.push(FIELD_LABELS[f] || f);
        }
      }
      if (missing.length) {
        return invalidRemote('missing_record_fields',
          '远端' + label + '里有记录缺少' + missing.join('、') +
          '，可能是旧版本或文件损坏，已停止同步，远端未改动');
      }
    }
    return null;
  }

  function validateRemote(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return invalidRemote('not_object', '远端数据不是有效对象，已停止同步，远端未改动');
    }

    if (Object.prototype.hasOwnProperty.call(obj, 'version')) {
      var v = obj.version;
      if (v !== 3) {
        if (v === 1 || v === 2) {
          return invalidRemote('old_version',
            '远端数据是旧版本（第 ' + v + ' 版），迁移规则还没确认，已停止同步，远端未改动');
        }
        if (typeof v === 'number' && v > 3) {
          return invalidRemote('future_version',
            '远端数据版本（第 ' + v + ' 版）比当前程序新，已停止同步，远端未改动');
        }
        return invalidRemote('unknown_version',
          '远端数据版本无法识别，已停止同步，远端未改动');
      }
    }

    var missing = [], badType = [];
    DATA_KEYS.forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(obj, k)) missing.push(DATA_LABELS[k]);
      else if (!Array.isArray(obj[k])) badType.push(DATA_LABELS[k]);
    });
    if (missing.length) {
      return invalidRemote('missing_arrays',
        '远端数据缺少整类数据（' + missing.join('、') + '），可能是旧版本或文件损坏，已停止同步，远端未改动');
    }
    if (badType.length) {
      return invalidRemote('bad_array_type',
        '远端数据的' + badType.join('、') + '不是列表，已停止同步，远端未改动');
    }

    for (var i = 0; i < DATA_KEYS.length; i++) {
      var badRecord = validateRecords(DATA_KEYS[i], obj[DATA_KEYS[i]]);
      if (badRecord) return badRecord;
    }

    /* 保留 version 与未知顶层字段，写回时不无故丢失。
       六类数组和 savedAt 由同步流程自己管理，不放进 meta。 */
    var meta = Object.create(null);
    for (var k in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
      if (k === 'savedAt' || DATA_KEYS.indexOf(k) >= 0) continue;
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      meta[k] = obj[k];
    }

    return {
      ok: true,
      data: {
        items: obj.items, gear: obj.gear, trips: obj.trips,
        tripGear: obj.tripGear, usage: obj.usage, templates: obj.templates
      },
      meta: meta
    };
  }

  /* =========================================================
     后端一：GitHub Gist
     ========================================================= */
  var gist = {
    api: 'https://api.github.com',

    headers: function (token) {
      return {
        'Authorization': 'Bearer ' + token,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json'
      };
    },

    token: function () {
      try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
    },

    setToken: function (t) {
      var old = gist.token();
      try {
        if (t) localStorage.setItem(TOKEN_KEY, t);
        else localStorage.removeItem(TOKEN_KEY);
      } catch (e) {}
      if (String(t || '') !== String(old || '')) clearTargetProof();
    },

    /* Q-37：缓存 Gist id 的读写集中在三处 helper，便于 404 重查时清理。
       targetProof 只认可本轮 GET 复核过的身份；缓存一变化立即失效。 */
    cachedId: function () {
      try { return localStorage.getItem('gear.sync.gistId') || ''; } catch (e) { return ''; }
    },

    setCachedId: function (id) {
      var old = gist.cachedId();
      try { localStorage.setItem('gear.sync.gistId', id); } catch (e) {}
      if (String(id || '') !== String(old || '')) clearTargetProof();
    },

    clearCachedId: function () {
      var old = gist.cachedId();
      try { localStorage.removeItem('gear.sync.gistId'); } catch (e) {}
      if (old) clearTargetProof();
    },

    call: async function (path, opts) {
      var token = gist.token();
      if (!token) throw syncError('no_token', '未连接 GitHub');
      var o = Object.assign({ headers: gist.headers(token) }, opts || {});
      var timer = null;
      if (typeof AbortController !== 'undefined') {
        var ctrl = new AbortController();
        o.signal = ctrl.signal;
        timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 20000);
      }
      var res;
      try {
        res = await fetch(gist.api + path, o);
      } catch (e) {
        if (e && e.name === 'AbortError') {
          throw syncError('timeout', '连接 GitHub 超时，已停止同步，本地和远端都没动');
        }
        throw syncError('network', '网络错误，连不上 GitHub，已停止同步，本地和远端都没动');
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (res.status === 401) throw syncError('http_401', 'Token 无效或已过期，已停止同步');
      if (res.status === 403) throw syncError('http_403', 'Token 权限不足，需要 gist 权限，已停止同步');
      if (res.status === 404) {
        throw syncError('http_404', '远端 Gist 不存在（404），已停止同步');
      }
      if (!res.ok) {
        var msg = '';
        try { msg = (await res.json()).message || ''; } catch (e) {}
        throw syncError(res.status >= 500 ? 'http_5xx' : 'http_error',
          'GitHub 返回 ' + res.status + (msg ? '：' + msg : '') + '，已停止同步');
      }
      try {
        return await res.json();
      } catch (e) {
        throw syncError('bad_response', 'GitHub 返回内容无法解析，已停止同步');
      }
    },

    /* GitHub 的 Gist 列表是分页的：每页最多 100 个，默认按更新时间倒序。
       只查第一页时，账号里超过 100 个 Gist 就可能漏掉已有文件，然后新建一个空 Gist，
       另一台设备同步后就看不到原来的台账。这里逐页查找，找到即停。 */
    findExisting: async function () {
      var PER_PAGE = 100;
      var MAX_PAGES = 10;       // 最多查 1000 个，避免异常情况下无限翻页
      var found = '';
      var matches = [];

      for (var page = 1; page <= MAX_PAGES; page++) {
        var listUrl = '/gists?per_page=' + PER_PAGE + (page > 1 ? '&page=' + page : '');
        var list = await gist.call(listUrl);
        if (!list || !list.length) break;                 // 空页：没有更多了
        for (var i = 0; i < list.length; i++) {
          var g = list[i];
          if (g && g.files && g.files[FILE_NAME]) matches.push(g.id);
        }
        if (matches.length) { found = matches[0]; break; } // 找到即停
        if (list.length < PER_PAGE) break;                // 不满一页：最后一页
      }

      // 只识别、不清理：多个同名 Gist 时用最先找到的那个，不删除其他
      if (matches.length > 1) {
        try {
          console.warn('[同步] 发现 ' + matches.length + ' 个包含 ' + FILE_NAME +
            ' 的 Gist，本次使用 ' + found + '，不会自动删除其他');
        } catch (e) {}
      }
      return found;
    },

    /* 只 GET Gist 资源并校验 id；不创建、不 PATCH、不改缓存。 */
    verifyTarget: async function (id) {
      id = String(id || '');
      if (!id) return { ok: false, code: 'target_unknown' };
      var data;
      try {
        data = await gist.call('/gists/' + id);
      } catch (e) {
        return { ok: false, code: (e && e.code) || 'read_failed' };
      }
      if (!data || String(data.id || '') !== id) {
        return { ok: false, code: 'target_id_mismatch' };
      }
      return { ok: true, id: id };
    },

    createOnce: async function () {
      var created = await gist.call('/gists', {
        method: 'POST',
        body: JSON.stringify({
          description: '装备台账数据（勿删除）',
          public: false,
          files: (function () {
            var f = {}; f[FILE_NAME] = { content: '{"items":[],"gear":[],"trips":[],"tripGear":[],"usage":[],"templates":[]}' }; return f;
          })()
        })
      });
      var id = created && created.id ? String(created.id) : '';
      if (!id) throw syncError('gist_create_failed', '新建 Gist 没有返回有效 ID，已停止同步');
      return id;
    },

    /* 成功条件见方案 §4.5.1：
       - 缓存：GET 200 且 id 一致；
       - 缓存 404：只重查一次，找到则 GET 复核，无同名则创建一次 + 响应/GET 复核；
       - 无缓存：查找；无同名才创建一次 + 响应/GET 复核。
       返回 {id, created}；失败抛错，不建立 proof。 */
    ensureGist: async function () {
      var cached = gist.cachedId();
      if (cached) {
        var v = await gist.verifyTarget(cached);
        if (v.ok) return { id: cached, created: false };
        if (v.code !== 'http_404') {
          clearTargetProof();
          throw syncError('target_unknown', '无法确认当前 Gist，已停止同步，本地和远端都没动');
        }
        gist.clearCachedId();
        clearTargetProof();
        var found = await gist.findExisting();   // 只重查一次
        if (found) {
          var fv = await gist.verifyTarget(found);
          if (!fv.ok) {
            clearTargetProof();
            throw syncError('target_unknown', '重新找到的 Gist 无法复核，已停止同步');
          }
          gist.setCachedId(found);
          return { id: found, created: false };
        }
        var newId = await gist.createOnce();
        var nv = await gist.verifyTarget(newId);
        if (!nv.ok || String(nv.id) !== String(newId)) {
          clearTargetProof();
          throw syncError('target_unknown', '新建 Gist 后无法复核，已停止同步');
        }
        gist.setCachedId(newId);
        return { id: newId, created: true };
      }

      var existing = await gist.findExisting();
      if (existing) {
        var ev = await gist.verifyTarget(existing);
        if (!ev.ok) {
          clearTargetProof();
          throw syncError('target_unknown', '找到的 Gist 无法复核，已停止同步');
        }
        gist.setCachedId(existing);
        return { id: existing, created: false };
      }
      var createdId = await gist.createOnce();
      var cv = await gist.verifyTarget(createdId);
      if (!cv.ok || String(cv.id) !== String(createdId)) {
        clearTargetProof();
        throw syncError('target_unknown', '新建 Gist 后无法复核，已停止同步');
      }
      gist.setCachedId(createdId);
      return { id: createdId, created: true };
    },

    read: async function (id) {
      var data;
      try {
        data = await gist.call('/gists/' + id);
      } catch (e) {
        return invalidRemote((e && e.code) || 'read_failed',
          (e && e.message) || '读取远端失败，已停止同步');
      }

      var file = data && data.files && data.files[FILE_NAME];
      if (!file) {
        return invalidRemote('file_missing',
          '远端 Gist 里找不到数据文件，已停止同步，远端未改动');
      }

      var raw = file.content;
      if (file.truncated) {
        if (!file.raw_url) {
          return invalidRemote('raw_fetch_failed',
            '远端数据太大，但没有可读取的完整内容地址，已停止同步，远端未改动');
        }
        var r;
        try {
          r = await fetch(file.raw_url, { headers: gist.headers(gist.token()) });
        } catch (e) {
          return invalidRemote('raw_fetch_failed',
            '远端数据太大，读取完整内容失败，已停止同步，远端未改动');
        }
        if (!r || !r.ok) {
          return invalidRemote('raw_fetch_failed',
            '远端数据太大，读取完整内容失败，已停止同步，远端未改动');
        }
        try {
          raw = await r.text();
        } catch (e) {
          return invalidRemote('raw_fetch_failed',
            '远端数据太大，读取完整内容失败，已停止同步，远端未改动');
        }
      }

      if (typeof raw !== 'string' || !raw.trim()) {
        return invalidRemote('empty_file',
          '远端数据文件是空的，已停止同步，远端未改动');
      }

      var obj;
      try {
        obj = JSON.parse(raw);
      } catch (e) {
        return invalidRemote('invalid_json',
          '远端数据无法解析（不是合法 JSON），已停止同步，远端未改动');
      }

      return validateRemote(obj);
    },

    write: async function (id, data, meta) {
      var payload = Object.create(null);
      if (meta) {
        for (var k in meta) {
          if (!Object.prototype.hasOwnProperty.call(meta, k)) continue;
          payload[k] = meta[k];
        }
      }
      payload.items = data.items;
      payload.gear = data.gear;
      payload.trips = data.trips;
      payload.tripGear = data.tripGear;
      payload.usage = data.usage;
      payload.templates = data.templates;
      payload.savedAt = Date.now();
      var files = {};
      files[FILE_NAME] = { content: JSON.stringify(payload) };
      await gist.call('/gists/' + id, {
        method: 'PATCH',
        body: JSON.stringify({ files: files })
      });
    },

    boot: function () {
      return {
        enabled: true,
        loggedIn: !!gist.token(),
        tokenMode: true
      };
    },

    login: async function (token) {
      token = String(token || '').trim();
      if (!token) throw new Error('请填写 Token');
      gist.setToken(token);
      try {
        // 用 /gists 验证：正好能验证 gist 权限是否具备
        await gist.call('/gists?per_page=1');
      } catch (e) {
        gist.setToken('');
        throw new Error('Token 无效，或者没有 gist 权限');
      }
      await gist.ensureGist();
      setStatus('idle');
      return true;
    },

    logout: function () {
      /* 只清 token/cache/proof；normal/pending/dirty/baseInvalid/marker 原样保留。
         仅在可信 proof + 无保护键 + normal 当前且 pending 明确 stale 时清 pending。 */
      var target = trustedTargetId();
      if (target && confirmTarget(target)) {
        var m = readRecoveryMarker(), d = readDirtyState(), inv = readInvalidMarkerState();
        var n = classifyNormal(target, true), p = classifyPending();
        if (m.status === 'none' && d.status === 'absent' && inv.status === 'absent' &&
            (n.status === 'valid' || n.status === 'legacy') && n.gistId === target &&
            p.status === 'valid' && p.gistId === target && (n.gen || 0) > (p.gen || 0)) {
          runRecovery('discard-stale-pending', { target: target });
        }
      }
      gist.setToken('');
      gist.clearCachedId();
      clearTargetProof();
      setStatus('idle');
    },

    sync: async function (DB, managed) {
      var ensured = await gist.ensureGist();
      var id = String(ensured.id);
      setTargetProof(id, 'sync');
      var got = await gist.read(id);
      if (!got.ok) {
        throw syncError(got.code || 'remote_invalid',
          got.reason || '远端数据无法确认，已停止同步，远端未改动');
      }

      var remote = got.data;
      var inspected = inspectBaseline(id);
      if (!confirmTarget(id)) {
        throw syncError('baseline_unsafe', 'target_unconfirmed');
      }
      if (inspected.mode === 'blocked' && !inspected.needsAction) {
        throw syncError('baseline_unsafe', inspected.reason || 'baseline_unsafe');
      }
      var src = handleGistSources(inspected, id);
      if (!src.ok) {
        throw syncError('baseline_unsafe', src.reason || 'source_unresolved');
      }
      inspected = inspectBaseline(id);
      if (!inspected.allowPatch || !confirmTarget(id)) {
        throw syncError('baseline_unsafe', inspected.reason || 'target_unconfirmed');
      }
      var base = inspected.base;
      var info = {
        conflicts: [],
        conflictKeys: {},
        baselineUsed: !!base,
        baselineInvalidReason: lastBaselineReason || '',
        gistId: id,
        baseMap: base ? base.map : null,
        commitId: '',
        snapshotHash: '',
        committed: false
      };
      var result = mergeWithConflicts(DB, remote, base ? base.map : null, info);
      /* E-02-44：基线快照必须在 adopt/migrate 之前，由本轮实际 PATCH payload 生成。
         冲突记录保留旧 base 哈希；缺旧哈希直接失败，禁止 PATCH。 */
      var ids = existingCommitIds();
      if (!ids.ok) {
        throw syncError('storage_error', '无法读取同步保护标记，已停止同步，远端未改动');
      }
      var commitId = newCommitId(ids.list);
      if (!commitId) {
        throw syncError(lastBaselineReason || 'commit_id_entropy_unavailable',
          '无法生成本轮提交身份，已停止同步，远端未改动');
      }
      var snapshot = buildBaselineSnapshotFromWrite(result.write, info, { commitId: commitId });
      if (!snapshot || !snapshot.commitId || !SNAP_HASH_RE.test(snapshot.snapshotHash || '')) {
        throw syncError('baseline_snapshot_invalid',
          '冲突基线快照不完整，已停止同步，远端未改动');
      }
      info.commitId = commitId;
      info.snapshotHash = snapshot.snapshotHash;
      info.baselineSnapshot = snapshot;
      /* 本地保存失败期间不做任何远端写入；PATCH 前最后一次检查。
         检查与 write 调用之间没有 await，单线程下不会被本地失败插入。 */
      if (localBlocked) {
        throw syncError('local_save_blocked', '本地保存失败，同步已暂停');
      }
      /* 只要远端可能写入，PATCH 前必须建立 dirty 事务（含首次同步）。
         刷新后只有 commitId/snapshotHash 能证明同一轮。 */
      if (!beginBaselineCommit(commitId, snapshot.snapshotHash)) {
        throw syncError('baseline_state_unavailable',
          '无法写入同步保护标记，已停止同步，远端未改动');
      }
      await gist.write(id, result.write, got.meta);
      lastSyncInfo = info;
      return result.merged;
    }
  };

  /* =========================================================
     后端二：腾讯云开发
     ========================================================= */
  var ENV = String(cfg.cloudbaseEnv || '').trim();
  var SDK_URL = cfg.sdkUrl || 'https://static.cloudbase.net/cloudbase-js-sdk/3.11.0/cloudbase.full.js';
  /* CloudBase 需要在控制台建好这些集合；缺集合时下面会跳过该集合，不影响 items/gear */
  var COLLECTIONS = ['items', 'gear', 'trips', 'tripGear', 'usage', 'templates'];
  var app = null, auth = null, db = null, ready = false;

  function loadSDK() {
    return new Promise(function (resolve, reject) {
      if (window.cloudbase) return resolve();
      var s = document.createElement('script');
      s.src = SDK_URL;
      s.async = true;
      s.onload = function () { window.cloudbase ? resolve() : reject(new Error('SDK 加载异常')); };
      s.onerror = function () { reject(new Error('SDK 加载失败，检查网络')); };
      document.head.appendChild(s);
    });
  }

  var cloudbase = {
    clean: function (doc) {
      var out = {};
      for (var k in doc) {
        if (!Object.prototype.hasOwnProperty.call(doc, k)) continue;
        if (k === '_id' || k === '_openid') continue;
        out[k] = doc[k];
      }
      return out;
    },

    fetchAll: async function (name) {
      var out = [], page = 0, size = 100;
      for (;;) {
        var res = await db.collection(name).skip(page * size).limit(size).get();
        var list = (res && res.data) || [];
        out = out.concat(list);
        if (list.length < size) break;
        page++;
        if (page > 60) break;
      }
      return out;
    },

    pushAll: async function (name, merged, remote) {
      var remoteById = {};
      remote.forEach(function (r) { remoteById[r.id] = r; });
      for (var i = 0; i < merged.length; i++) {
        var local = merged[i];
        if (!local || !local.id) continue;
        var payload = cloudbase.clean(local);
        var r = remoteById[local.id];
        var forceV2 = (name === 'trips' && isV2TripRecord(local) && !isV2TripRecord(r)) ||
          (name === 'tripGear' && isV2TripGearRecord(local) && !isV2TripGearRecord(r));
        if (!r) {
          await db.collection(name).add(payload);
        } else if (forceV2 || (local.updatedAt || 0) > (r.updatedAt || 0)) {
          await db.collection(name).doc(r._id).update(payload);
        }
      }
    },

    boot: async function () {
      if (!ENV) return { enabled: false, loggedIn: false };
      try {
        await loadSDK();
        app = window.cloudbase.init({ env: ENV, persistence: 'local' });
        auth = app.auth({ persistence: 'local' });
        db = app.database();
        ready = true;
        var st = await auth.getLoginState();
        return { enabled: true, loggedIn: !!st, tokenMode: false };
      } catch (e) {
        ready = false;
        setStatus('error', e);
        return { enabled: true, loggedIn: false, tokenMode: false, error: e };
      }
    },

    login: async function (email, password) {
      if (!auth) throw new Error('尚未初始化');
      await auth.signInWithEmailAndPassword(email, password);
      setStatus('idle');
      return true;
    },

    logout: async function () {
      if (!auth) return;
      try { await auth.signOut(); } catch (e) {}
      setStatus('idle');
    },

    sync: async function (DB) {
      if (!ready) return null;
      var st = await auth.getLoginState();
      if (!st) return null;

      var remote = {};
      for (var i = 0; i < COLLECTIONS.length; i++) {
        try {
          remote[COLLECTIONS[i]] = await cloudbase.fetchAll(COLLECTIONS[i]);
        } catch (e) {
          remote[COLLECTIONS[i]] = [];
        }
      }
      var merged = {
        items: merge(real(DB.items), real((remote.items || []).map(cloudbase.clean)), 'items'),
        gear: merge(real(DB.gear), real((remote.gear || []).map(cloudbase.clean)), 'gear'),
        trips: merge(real(DB.trips), real((remote.trips || []).map(cloudbase.clean)), 'trips'),
        tripGear: merge(real(DB.tripGear), real((remote.tripGear || []).map(cloudbase.clean)), 'tripGear'),
        usage: merge(realUsage(DB.usage, DB.items), realUsage((remote.usage || []).map(cloudbase.clean), (remote.items || []).map(cloudbase.clean)), 'usage'),
        templates: merge(real(DB.templates), real((remote.templates || []).map(cloudbase.clean)), 'templates')
      };
      for (var j = 0; j < COLLECTIONS.length; j++) {
        try {
          await cloudbase.pushAll(COLLECTIONS[j], merged[COLLECTIONS[j]], remote[COLLECTIONS[j]] || []);
        } catch (e) {}
      }
      return merged;
    },

    user: async function () {
      if (!auth) return null;
      try { return await auth.getLoginState(); } catch (e) { return null; }
    }
  };

  /* =========================================================
     对外统一接口
     ========================================================= */
  var impl = PROVIDER === 'gist' ? gist : (PROVIDER === 'cloudbase' ? cloudbase : null);

  /* 后端是否真的可用：CloudBase 只填了 provider 不算，还必须配好 env。
     否则界面会显示一个永远连不上的入口（登录会报“尚未初始化”）。 */
  function backendReady() {
    if (!impl) return false;
    if (PROVIDER === 'cloudbase' && !ENV) return false;
    return true;
  }

  async function syncInternal(DB, managed) {
    if (importSyncBlocked) return null;
    if (localBlocked) { setStatus('blocked', '本地保存失败，同步已暂停'); return null; }
    if (!impl) return null;
    if (PROVIDER === 'gist' && !gist.token()) { setStatus('idle'); return null; }
    if (syncing) { pending = true; return null; }
    cancelPendingTimer();
    lastSyncInfo = null;
    syncing = true;
    setStatus('syncing');
    try {
      var merged = await impl.sync(DB, managed);
      /* 云端成功不能证明本地保存成功；飞行中本地失败时保持 blocked。 */
      if (localBlocked) setStatus('blocked', '本地保存失败，同步已暂停');
      else setStatus('ok');
      return merged;
    } catch (e) {
      if (localBlocked) setStatus('blocked', '本地保存失败，同步已暂停');
      else setStatus('error', e);
      return null;
    } finally {
      syncing = false;
      // 同步期间又有改动：交给 app 层完整处理（adopt/conflict/baseline），
      // 不在 cloud.js 里裸调用没有结果消费者的 sync(DB)。
      if (pending) {
        pending = false;
        var seq = ++pendingSeq;
        pendingTimer = setTimeout(function () {
          if (seq !== pendingSeq) return;
          pendingTimer = null;
          requestSync();
        }, 0);
      }
    }
  }

  function sync(DB) { return syncInternal(DB, false); }
  function syncManaged(DB) { return syncInternal(DB, true); }

  function setLocalSaveBlocked(blocked) {
    localBlocked = !!blocked;
    if (localBlocked) {
      setStatus('blocked', '本地保存失败，同步已暂停');
    } else if (status === 'blocked') {
      setStatus('idle');
    }
  }

  function isLocalSaveBlocked() { return localBlocked; }

  function cancelPendingTimer() {
    pendingSeq++;
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
  }

  function cancelScheduledSync() {
    if (timer) { clearTimeout(timer); timer = null; }
    cancelPendingTimer();
  }

  function setImportSyncBlocked(blocked) {
    importSyncBlocked = !!blocked;
    if (importSyncBlocked) {
      cancelScheduledSync();
      pending = false;
    }
  }

  function isImportSyncBlocked() { return importSyncBlocked; }

  function requestSync() {
    if (importSyncBlocked) return;
    if (localBlocked) { setStatus('blocked', '本地保存失败，同步已暂停'); return; }
    if (syncing) { pending = true; return; }
    if (syncRequestCb) {
      try { syncRequestCb(); } catch (e) {}
    }
  }

  function scheduleSync(DB, delay) {
    if (importSyncBlocked) return;
    if (localBlocked) { setStatus('blocked', '本地保存失败，同步已暂停'); return; }
    if (!impl) return;
    if (PROVIDER === 'gist' && !gist.token()) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () { timer = null; requestSync(); }, delay == null ? 2500 : delay);
  }

  function onSyncRequest(cb) { syncRequestCb = cb; }
  function onBaselineInvalidated(cb) { baselineInvalidCb = cb; }

  function pendingBaseInfo() {
    var p = classifyPending();
    if (p.status === 'valid') {
      return { status: 'valid', gen: Number(p.obj.gen) || 0, gistId: p.obj.gistId || '',
        commitId: p.commitId || '', snapshotHash: p.snapshotHash || '', at: p.at || 0 };
    }
    return { status: p.status, reason: p.reason || '', gistId: p.gistId || '' };
  }

  function recoveryInfo() {
    var r = readRecoveryMarker();
    if (r.status === 'valid') {
      return {
        status: 'valid',
        action: r.obj.action,
        sourceGistId: r.obj.sourceGistId || '',
        sourcePendingGistId: r.obj.sourcePendingGistId || '',
        targetGistId: r.obj.targetGistId || '',
        startedAt: r.obj.startedAt || 0,
        resumable: !!RESUMABLE[r.obj.action]
      };
    }
    return { status: r.status, reason: r.reason || '' };
  }

  function baselineInfo() {
    var target = currentTargetGist();
    var ins = inspectBaseline(target);
    var rawNormal = target ? classifyNormal(target, true) : { status: 'missing' };
    var b = (rawNormal.status === 'valid' || rawNormal.status === 'legacy') ? rawNormal.obj : null;
    if (!b) {
      var rawPending = classifyPending();
      if (rawPending.status === 'valid') b = rawPending.obj;
    }
    var count = 0;
    if (b && b.map) {
      BASE_COLLECTIONS.forEach(function (c) {
        count += Object.keys(b.map[c] || {}).length;
      });
    }
    return {
      exists: !!b,
      gistId: b ? b.gistId : '',
      epoch: b ? b.epoch : 0,
      count: count,
      mode: ins.mode || '',
      reason: ins.reason || '',
      needsAction: ins.needsAction || '',
      allowPatch: !!ins.allowPatch,
      invalidReason: lastBaselineReason,
      unsafe: ins.mode === 'blocked' || baselineUnsafeReason(lastBaselineReason)
    };
  }

  window.Cloud = {
    provider: function () { return PROVIDER; },
    enabled: function () { return backendReady(); },
    isReady: function () { return backendReady(); },
    isTokenMode: function () { return PROVIDER === 'gist'; },

    boot: async function () {
      /* provider 切到非 gist：没有合法 gist 目标，不能建立 targetProof；
         保留四键，切回 gist 时由 target-change/mismatch 处理。 */
      if (!backendReady()) return { enabled: false, loggedIn: false };
      if (PROVIDER === 'cloudbase') {
        var r = await cloudbase.boot();
        setStatus('idle');
        return r;
      }
      return gist.boot();
    },

    login: function (a, b) {
      return PROVIDER === 'gist' ? gist.login(a) : cloudbase.login(a, b);
    },

    logout: function () { return impl.logout(); },
    user: function () { return impl.user ? impl.user() : null; },
    sync: sync,
    syncManaged: syncManaged,
    scheduleSync: scheduleSync,
    onStatus: onStatus,
    onSyncRequest: onSyncRequest,
    onBaselineInvalidated: onBaselineInvalidated,
    setLocalSaveBlocked: setLocalSaveBlocked,
    isLocalSaveBlocked: isLocalSaveBlocked,
    setImportSyncBlocked: setImportSyncBlocked,
    isImportSyncBlocked: isImportSyncBlocked,
    cancelScheduledSync: cancelScheduledSync,
    onPendingSync: onSyncRequest,
    status: function () { return status; },
    lastError: function () { return lastError; },
    lastErrorCode: function () { return lastErrorCode; },
    hashRecord: hashRecord,
    buildBaselineSnapshot: buildBaselineSnapshotFromWrite,
    commitBaseline: commitBaseline,
    invalidateBaseline: invalidateBaseline,
    recoverBaseline: recoverBaseline,
    pendingBaseInfo: pendingBaseInfo,
    recoveryInfo: recoveryInfo,
    discardUnfinishedSync: discardUnfinishedSync,
    resolveTargetChange: resolveTargetChange,
    resetValidBaseline: resetValidBaseline,
    discardInvalidPendingBase: discardInvalidPendingBase,
    discardInvalidPendingPreserveNormal: discardInvalidPendingPreserveNormal,
    resetBrokenBaseline: resetBrokenBaseline,
    inspectBaseline: inspectBaseline,
    runRecovery: runRecovery,
    verifyRecoveryTarget: verifyRecoveryTarget,
    setTargetProof: setTargetProof,
    clearTargetProof: clearTargetProof,
    trustedTargetId: trustedTargetId,
    confirmTarget: confirmTarget,
    newCommitId: newCommitId,
    computeSnapshotHash: computeSnapshotHash,
    canonicalSnapshot: canonicalSnapshot,
    existingCommitIds: existingCommitIds,
    classifyNormal: classifyNormal,
    classifyPending: classifyPending,
    readDirtyState: readDirtyState,
    baselineInfo: baselineInfo,
    baselineToken: baselineToken,
    isBaselineTokenCurrent: isBaselineTokenCurrent,
    baselineKey: function () { return BASE_KEY; },
    baselineStateKey: function () { return BASE_STATE_KEY; },
    baselineInvalidKey: function () { return BASE_INVALID_KEY; },
    lastSyncInfo: function () { return lastSyncInfo; },
    env: function () { return PROVIDER === 'cloudbase' ? ENV : 'gist'; }
  };
})();
