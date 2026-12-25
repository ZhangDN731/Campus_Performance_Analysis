/* ============================================================
   student-registry.js — 学生主档、10 位考号、异动历史
   · 运行时主档：assets/config/student-master.json
   · 人类可读快照：data/students/学生主档.xlsx
   · 考号规则：27 + 校区2位 + 大类2位 + 班序2位 + 学生序号2位
   ============================================================ */
(function (global) {
  'use strict';

  var MASTER_PATH = 'assets/config/student-master.json';
  var XLSX_PATH = 'data/students/学生主档.xlsx';
  var CACHE_KEY = 'ss.studentMaster.cache.v1';
  var ACTIVE_STATUS = { '在读': 1, '休学': 1 };
  var SCHEMA_VERSION = 2;

  var CFG = {
    owner: 'zhangdn731',
    repo: 'Campus_Performance_Analysis',
    branch: 'main',
    token: '',
    apiBase: 'https://api.github.com',
    proxyBase: 'http://127.0.0.1:8767/gh?u='
  };
  var STATE = {
    data: null,
    sha: '',
    baseSha: '',
    baseAt: 0,
    baseText: '',
    loading: null,
    loadedFrom: ''
  };

  function trim(v) { return String(v == null ? '' : v).trim(); }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function scriptBase() {
    try {
      var s = document.currentScript;
      if (s && s.src) return new URL('../../', s.src).href;
    } catch (e) {}
    return '../';
  }
  var BASE = scriptBase();

  function configure(opts) {
    opts = opts || {};
    Object.keys(opts).forEach(function (k) { if (opts[k] != null) CFG[k] = opts[k]; });
    if (!CFG.token && typeof global.__GH_TOKEN__ === 'string') CFG.token = global.__GH_TOKEN__;
    return CFG;
  }

  function campusNames() {
    if (STATE.data && STATE.data.campuses) return Object.keys(STATE.data.campuses);
    return ['龙泉校区', '星耀校区', '睿智校区', '廊坊校区'];
  }
  function campusCode(campus) {
    var m = STATE.data && STATE.data.campuses ? STATE.data.campuses : null;
    if (m && m[campus]) return m[campus];
    var fallback = { '龙泉校区': '01', '星耀校区': '02', '睿智校区': '03', '廊坊校区': '04' };
    return fallback[campus] || '';
  }
  function classParts(cls) {
    var m = trim(cls).match(/^(\d{1,2})类(?:(\d{1,2}))?$/);
    if (!m) throw new Error('无法解析班级“' + cls + '”，请使用“1类”“2类1”这样的标准名称');
    return { major: Number(m[1]), classNo: Number(m[2] || 1) };
  }
  function classCode(cls) {
    var p = classParts(cls);
    return pad2(p.major) + pad2(p.classNo);
  }
  function stageCode() {
    var g = STATE.data && STATE.data.generation ? String(STATE.data.generation).replace(/[^0-9]/g, '') : '27';
    return g.slice(-2).padStart(2, '0');
  }
  function prefix(campus, cls) {
    var cc = campusCode(campus);
    if (!cc) throw new Error('未知校区：' + campus);
    return stageCode() + cc + classCode(cls);
  }
  function makeNo(campus, cls, serial) {
    var n = Number(serial);
    if (!Number.isInteger(n) || n < 1 || n > 99) throw new Error('学生序号必须是 01—99，当前：' + serial);
    return prefix(campus, cls) + pad2(n);
  }
  function parseNo(no) {
    var s = trim(no);
    if (!/^\d{10}$/.test(s)) return null;
    return { stage: s.slice(0, 2), campus: s.slice(2, 4), major: s.slice(4, 6), cls: s.slice(6, 8), serial: Number(s.slice(8, 10)) };
  }
  function statusActive(st) { return !st || ACTIVE_STATUS[st] === 1; }

  function ensureDataShape(d) {
    d = d || {};
    d.version = SCHEMA_VERSION;
    d.generation = d.generation || '27届';
    d.campuses = d.campuses || { '龙泉校区': '01', '星耀校区': '02', '睿智校区': '03', '廊坊校区': '04' };
    d.students = Array.isArray(d.students) ? d.students : [];
    d.history = Array.isArray(d.history) ? d.history : [];
    d.changes = Array.isArray(d.changes) ? d.changes : [];
    return d;
  }

  /* 先用上次读到的本机缓存立即可视，网络数据随后在后台刷新 */
  function hydrateFromCache() {
    try {
      var text = global.localStorage && localStorage.getItem(CACHE_KEY);
      if (!text) return;
      STATE.data = ensureDataShape(JSON.parse(text));
      STATE.baseText = text;
      STATE.loadedFrom = 'cache';
    } catch (e) { /* 缓存损坏时忽略 */ }
  }
  function saveCache(text) {
    try { if (global.localStorage) localStorage.setItem(CACHE_KEY, text); } catch (e) {}
  }
  hydrateFromCache();

  function b64ToUtf8(b64) {
    var bin = atob(String(b64 || '').replace(/\s+/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }
  function utf8ToB64(text) {
    var bytes = new TextEncoder().encode(text);
    var bin = '';
    for (var i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return btoa(bin);
  }
  function apiHeaders(extra) {
    var h = { 'Accept': 'application/vnd.github+json' };
    if (CFG.token) h.Authorization = 'Bearer ' + CFG.token;
    return Object.assign(h, extra || {});
  }
  function contentsUrl() {
    return CFG.apiBase + '/repos/' + CFG.owner + '/' + CFG.repo + '/contents/' + MASTER_PATH + '?ref=' + CFG.branch;
  }
  function timeoutSignal(ms) {
    try { return AbortSignal.timeout(ms); } catch (e) { return undefined; }
  }
  function apiFetchOnce(url, opts, ms) {
    return fetch(url, Object.assign({}, opts, { cache: 'no-store', signal: timeoutSignal(ms) }));
  }
  async function apiFetch(path, opts) {
    opts = opts || {};
    var req = { method: opts.method || 'GET', headers: apiHeaders(opts.headers) };
    if (opts.body) req.body = opts.body;
    var directError = '';
    try {
      var direct = await apiFetchOnce(CFG.apiBase + path, req, 30000);
      if (direct.status < 500) return direct;
      directError = '直连 HTTP ' + direct.status;
    } catch (e) {
      directError = '直连失败（' + (e && e.name === 'TimeoutError' ? '超时' : '网络受限') + '）';
    }
    // 直连被本机代理/hosts 拦截时，走本机 127.0.0.1:8767 转发器；转发器最终仍请求 GitHub API
    try {
      return await apiFetchOnce(CFG.proxyBase + encodeURIComponent(CFG.apiBase + path), req, 120000);
    } catch (e2) {
      throw new Error('无法连接 GitHub API（' + directError + '，本地转发器也不可用），请确认 tools/github_api_proxy.py 已启动');
    }
  }
  /* 读取仓库里的学生主档（含 sha）。
     注意：GitHub Contents API 对超过 1MB 的文件（encoding 为 none）不再返回 content，
     必须再以 Accept: application/vnd.github.raw 取原始内容，否则会读到空文本——
     那会导致 load 回退到静态文件、save 时误判「主档刚被其他人更新」而永远保存失败。 */
  async function apiGetMaster() {
    if (!CFG.token) throw new Error('未配置 GitHub Token');
    var apiPath = '/repos/' + CFG.owner + '/' + CFG.repo + '/contents/' + MASTER_PATH;
    var res = await apiFetch(apiPath + '?ref=' + CFG.branch + '&t=' + Date.now());
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('读取学生主档失败：HTTP ' + res.status);
    var j = await res.json();
    var sha = j.sha || '';
    var text = j.content && j.encoding !== 'none' ? b64ToUtf8(j.content) : '';
    if (!text) {
      /* 大文件：同一个 contents 接口带 raw Accept 直接返回原始字节 */
      var raw = await apiFetch(apiPath + '?ref=' + CFG.branch + '&t=' + Date.now(), {
        headers: { 'Accept': 'application/vnd.github.raw' }
      });
      if (!raw.ok) throw new Error('读取学生主档失败：HTTP ' + raw.status);
      text = await raw.text();
      if (!text && j.download_url) {
        var r2 = await fetch(j.download_url + '?t=' + Date.now(), { cache: 'no-store' });
        if (r2.ok) text = await r2.text();
      }
    }
    return { sha: sha, text: text };
  }

  function load(opts) {
    opts = opts || {};
    if (STATE.data && !opts.fresh) return Promise.resolve(STATE.data);
    if (STATE.loading && !opts.fresh) return STATE.loading;
    STATE.loading = (async function () {
      var text = '';
      var from = '';
      if (opts.api === true && CFG.token) {
        try {
          var remote = await apiGetMaster();
          if (remote && remote.text) { text = remote.text; STATE.sha = remote.sha; STATE.baseSha = remote.sha; STATE.baseAt = Date.now(); from = 'api'; }
        } catch (e) { /* 回退静态文件 */ }
      }
      if (!text) {
        var url = BASE + MASTER_PATH + '?t=' + Date.now();
        var res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error('学生主档不存在或无法读取：HTTP ' + res.status);
        text = await res.text();
        from = 'static';
      }
      text = text.replace(/\r\n?/g, '\n');
      if (from !== 'api') { STATE.baseSha = ''; STATE.baseAt = 0; }   /* 静态文件可能落后于仓库，不能当作同版本 */
      STATE.data = ensureDataShape(JSON.parse(text));
      STATE.baseText = text;
      STATE.loadedFrom = from;
      saveCache(text);
      return STATE.data;
    })();
    return STATE.loading.finally(function () { STATE.loading = null; });
  }

  async function save(opts) {
    opts = opts || {};
    if (!STATE.data) throw new Error('学生主档尚未加载');
    if (!CFG.token) throw new Error('未配置 GitHub Token，无法保存学生主档');
    /* 刚用 api 方式读过（120 秒内）的版本可以直接作为基准提交，
       省掉一次 1.25MB 的重复下载——这是「新增学生慢」的主要耗时之一。 */
    var recent = !!(STATE.baseSha && STATE.baseAt && (Date.now() - STATE.baseAt) < 120000 && STATE.loadedFrom === 'api');
    var remote;
    if (opts.skipCheck && recent) {
      remote = { sha: STATE.baseSha, text: '' };
    } else {
      remote = await apiGetMaster();
    }
    /* 冲突判定：优先比对文件 sha（同一版本直接放行，不受换行/格式差异影响）；
       没有 sha 时才退回到文本比对。只有「远程确实变了」才提示刷新，避免永远误报。 */
    var remoteText = remote ? String(remote.text || '').replace(/\r\n?/g, '\n') : '';
    var sameSha = !!(remote && STATE.baseSha && remote.sha && STATE.baseSha === remote.sha);
    var changed = !!(remote && remoteText && STATE.baseText && remoteText !== STATE.baseText);
    if (changed && !sameSha && !opts.force) {
      throw new Error('学生主档刚被其他人更新，请刷新页面后重试，避免考号重复');
    }
    STATE.data.updatedAt = today();
    var serialized = JSON.stringify(STATE.data, null, 2);
    var body = {
      message: opts.message || ('更新学生主档 ' + STATE.data.updatedAt),
      content: utf8ToB64(serialized),
      branch: CFG.branch
    };
    if (remote && remote.sha) body.sha = remote.sha;
    var res;
    try {
      res = await apiFetch('/repos/' + CFG.owner + '/' + CFG.repo + '/contents/' + MASTER_PATH, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
    } catch (e) {
      throw new Error(e.message || '无法连接 GitHub API（超时或网络受限），请检查代理后重试');
    }
    if (!res.ok) {
      var err = '';
      try { err = (await res.json()).message || ''; } catch (e) {}
      if (res.status === 409 || res.status === 422) {
        throw new Error('学生主档刚被其他人更新，请刷新页面后重试，避免考号重复');
      }
      throw new Error('保存学生主档失败：HTTP ' + res.status + (err ? ' ' + err : ''));
    }
    var out = await res.json();
    STATE.sha = out.content && out.content.sha ? out.content.sha : '';
    STATE.baseSha = STATE.sha;
    STATE.baseAt = Date.now();
    STATE.baseText = serialized;
    STATE.loadedFrom = 'api';
    saveCache(serialized);
    /* 大文件保存后响应里可能不带 content.sha，回读一次确保下次保存用的是最新版本 */
    if (!STATE.baseSha) {
      try {
        var fresh = await apiGetMaster();
        if (fresh && fresh.sha) { STATE.sha = fresh.sha; STATE.baseSha = fresh.sha; STATE.baseAt = Date.now(); }
      } catch (e) { /* 下次 save 会以远程 sha 为准 */ }
    }
    return out;
  }

  function allStudents(campus) {
    var list = (STATE.data && STATE.data.students) || [];
    return campus ? list.filter(function (s) { return s.campus === campus; }) : list.slice();
  }
  function studentsOf(campus, cls, includeInactive) {
    return allStudents(campus).filter(function (s) {
      return trim(s.cls) === trim(cls) && (includeInactive || statusActive(s.status));
    });
  }
  function findByAnyNo(key) {
    var k = trim(key);
    var list = (STATE.data && STATE.data.students) || [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (trim(s.no) === k || trim(s.id) === k) return s;
      var h = (STATE.data.history || []).filter(function (x) { return x.id === s.id && trim(x.no) === k; });
      if (h.length) return s;
    }
    return null;
  }
  function findByNo(campus, cls, no) {
    var s = findByAnyNo(no);
    if (!s) return null;
    if (campus && s.campus !== campus) return null;
    if (cls && trim(s.cls) !== trim(cls)) return null;
    return s;
  }
  /* 跨校区历史：返回该档案当前考号 + 全部旧考号（用于从原校区成绩表回查） */
  function historyNos(idOrNo) {
    var s = findByAnyNo(idOrNo);
    if (!s) return [];
    var out = [trim(s.no), trim(s.id)];
    (STATE.data.history || []).forEach(function (h) {
      if (h.id === s.id && trim(h.no)) out.push(trim(h.no));
    });
    (STATE.data.changes || []).forEach(function (c) {
      if (c.id !== s.id) return;
      if (trim(c.oldNo)) out.push(trim(c.oldNo));
      if (trim(c.newNo)) out.push(trim(c.newNo));
    });
    return out.filter(function (v, i, a) { return v && a.indexOf(v) === i; });
  }
  function nameOf(idOrNo) {
    var s = findByAnyNo(idOrNo);
    return s ? s.name : '';
  }
  function recordOf(idOrNo) {
    return findByAnyNo(idOrNo);
  }
  function hasCampus(campus) {
    return allStudents(campus).some(function (s) { return statusActive(s.status); });
  }
  function hasClass(campus, cls) {
    return studentsOf(campus, cls).length > 0;
  }
  function maxSerial(campus, cls) {
    var ids = prefix(campus, cls);
    var list = (STATE.data && STATE.data.students) || [];
    var max = 0;
    list.forEach(function (s) {
      if (s.campus !== campus || trim(s.cls) !== trim(cls)) return;
      [s.no].concat((STATE.data.history || []).filter(function (h) { return h.id === s.id; }).map(function (h) { return h.no; }))
        .forEach(function (no) {
          var n = trim(no);
          if (n.indexOf(ids) === 0) {
            var x = Number(n.slice(ids.length));
            if (Number.isInteger(x) && x > max) max = x;
          }
        });
    });
    return max;
  }
  function nextSerial(campus, cls, reserved) {
    var max = maxSerial(campus, cls);
    (reserved || []).forEach(function (n) { if (Number(n) > max) max = Number(n); });
    var n = max + 1;
    if (n > 99) throw new Error(trim(cls) + ' 已超过 99 人，10 位考号无法继续发号，请先拆班或申请 11 位方案');
    return n;
  }

  function addStudent(campus, cls, name, opts) {
    opts = opts || {};
    name = trim(name);
    if (!name) throw new Error('学生姓名不能为空');
    var dup = studentsOf(campus, cls).filter(function (s) { return trim(s.name) === name; });
    if (dup.length) throw new Error('本班已有同名在读学生“' + name + '”，请补充区分信息后再新增');
    var serial = nextSerial(campus, cls, opts.reserved);
    var no = makeNo(campus, cls, serial);
    var s = {
      id: no, no: no, name: name, campus: campus, cls: trim(cls), status: '在读',
      enrollDate: opts.enrollDate || today(), lastChange: today(), remark: opts.remark || ''
    };
    STATE.data.students.push(s);
    STATE.data.changes.push({
      id: no, date: today(), type: '新增', oldCampus: campus, oldCls: trim(cls),
      newCampus: campus, newCls: trim(cls), oldNo: '', newNo: no,
      applicant: opts.applicant || '学生管理', approver: opts.approver || '',
      reason: opts.reason || '新增学生并自动赋号', related: opts.related || ''
    });
    return s;
  }

  /* 批量新增：逐条赋号，最后统一保存一次（一次网络往返即可写入上百名学生） */
  function addMany(list, opts) {
    opts = opts || {};
    var added = [], failed = [];
    (list || []).forEach(function (x, i) {
      try {
        var s = addStudent(x.campus, x.cls, x.name, {
          applicant: opts.applicant || '',
          approver: opts.approver || '',
          reason: opts.reason || '批量新增并自动赋号',
          remark: x.remark || opts.remark || ''
        });
        added.push(s);
      } catch (e) {
        failed.push({ line: x.line || (i + 1), name: x.name, cls: x.cls, campus: x.campus, reason: e.message });
      }
    });
    return { added: added, failed: failed };
  }

  /* 解析粘贴的学生名单：
     · 一行一个姓名
     · 从 Excel 复制「班级  姓名」（制表符分隔）或「班级,姓名」
     · 也支持「睿智校区  3类1  姓名」三段式
     · 兼容带序号 / 考号列：取最后的姓名 */
  function parseBulk(text, opts) {
    opts = opts || {};
    var campDefault = trim(opts.campus), clsDefault = trim(opts.cls);
    var items = [], bad = [];
    String(text || '').split(/\r?\n/).forEach(function (raw, i) {
      var line = trim(raw);
      if (!line) return;
      var fields = line.split(/[\t,，;；、|]+|\s{2,}/).map(trim).filter(function (x) { return x !== ''; });
      if (!fields.length) return;
      /* 表头行整行跳过，避免把「序号 姓名」当成学生 */
      if (fields.every(function (f) { return /^(序号|编号|排号|考号|学号|学生考号|姓名|学生姓名|名字|班级|校区)$/.test(f); })) return;
      var campus = campDefault, cls = clsDefault;
      if (fields.length >= 2 && /校区$/.test(fields[0])) {
        campus = fields[0]; fields = fields.slice(1);
        if (fields.length >= 2 && /^\d{1,2}类(\d{1,2})?$/.test(fields[0])) { cls = fields[0]; fields = fields.slice(1); }
      } else if (fields.length >= 2 && /^\d{1,2}类(\d{1,2})?$/.test(fields[0])) {
        cls = fields[0]; fields = fields.slice(1);
      }
      /* 取第一个「像中文姓名」的字段，自动跳过序号 / 考号 / 其他列 */
      var name = '';
      for (var k = 0; k < fields.length; k++) {
        if (/^[\u4e00-\u9fa5·]{2,15}$/.test(fields[k])) { name = fields[k]; break; }
      }
      if (!name) name = fields[0];
      if (!name) { bad.push({ line: i + 1, reason: '没有识别到姓名' }); return; }
      if (/^(姓名|学生姓名|名字)$/.test(name)) return;   /* 表头行 */
      if (!campus || !cls) { bad.push({ line: i + 1, name: name, reason: '缺少校区或班级' }); return; }
      try { classParts(cls); } catch (e) { bad.push({ line: i + 1, name: name, reason: e.message }); return; }
      items.push({ line: i + 1, campus: campus, cls: cls, name: name });
    });
    return { items: items, bad: bad };
  }

  function transferStudent(idOrNo, newCampus, newCls, opts) {    opts = opts || {};
    var s = findByAnyNo(idOrNo);
    if (!s) throw new Error('找不到学生：' + idOrNo);
    if (!statusActive(s.status)) throw new Error('该生当前状态为“' + s.status + '”，不能转班');
    var oldNo = trim(s.no), oldCampus = s.campus, oldCls = s.cls;
    var serial = nextSerial(newCampus, newCls);
    var newNo = makeNo(newCampus, newCls, serial);
    STATE.data.history.push({
      id: s.id, no: oldNo, campus: oldCampus, cls: oldCls,
      from: s.lastChange || '', to: today(), type: '转班/转校区'
    });
    s.no = newNo;
    s.campus = newCampus;
    s.cls = trim(newCls);
    s.lastChange = today();
    STATE.data.changes.push({
      id: s.id, date: today(), type: oldCampus === newCampus ? '转班' : '转校区',
      oldCampus: oldCampus, oldCls: oldCls, newCampus: newCampus, newCls: trim(newCls),
      oldNo: oldNo, newNo: newNo,
      applicant: opts.applicant || '', approver: opts.approver || '',
      reason: opts.reason || '', related: opts.related || ''
    });
    return s;
  }

  function setStatus(idOrNo, status, opts) {
    opts = opts || {};
    var allowed = { '在读': 1, '休学': 1, '转出': 1, '毕业': 1, '作废': 1 };
    if (!allowed[status]) throw new Error('不支持的状态：' + status);
    var s = findByAnyNo(idOrNo);
    if (!s) throw new Error('找不到学生：' + idOrNo);
    var old = s.status || '在读';
    s.status = status;
    s.lastChange = today();
    STATE.data.changes.push({
      id: s.id, date: today(), type: '状态变更',
      oldCampus: s.campus, oldCls: s.cls, newCampus: s.campus, newCls: s.cls,
      oldNo: s.no, newNo: s.no,
      applicant: opts.applicant || '', approver: opts.approver || '',
      reason: (old + '→' + status) + (opts.reason ? '；' + opts.reason : ''), related: ''
    });
    return s;
  }

  function normalizeNames(list) {
    var seen = {};
    (list || []).forEach(function (x) {
      var n = trim(x);
      if (!n) return;
      seen[n] = (seen[n] || 0) + 1;
    });
    return seen;
  }

  function detectLayout(rows) {
    var nameCol = -1, noCol = -1;
    for (var r = 0; r < Math.min(3, rows.length); r++) {
      var row = rows[r] || [];
      for (var c = 0; c < row.length; c++) {
        var h = trim(row[c]).replace(/\s+/g, '');
        if (nameCol < 0 && (h === '姓名' || h === '学生姓名')) nameCol = c;
        if (noCol < 0 && (h === '考号' || h === '学号' || h === '学生考号')) noCol = c;
      }
    }
    if (nameCol < 0) nameCol = noCol >= 0 ? Math.min(noCol + 1, 1) : 0;
    return { nameCol: nameCol, noCol: noCol };
  }

  function usedColumns(rows) {
    var max = 0;
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r] || [];
      for (var c = row.length - 1; c >= 0; c--) {
        if (trim(row[c]) !== '') { if (c + 1 > max) max = c + 1; break; }
      }
    }
    return max;
  }

  function shiftRange(range, at) {
    var r = XLSX.utils.decode_range(range);
    if (r.s.c >= at) r.s.c += 1;
    if (r.e.c >= at) r.e.c += 1;
    return XLSX.utils.encode_range(r);
  }

  function normalizeSheet(wb, sheetName, campus, opts) {
    var ws = wb.Sheets[sheetName];
    var rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, blankrows: true });
    var layout = detectLayout(rows);
    var used = usedColumns(rows);
    if (!used) throw new Error(sheetName + '：没有识别到有效内容');
    var names = [], headerRow = -1;
    for (var r = 0; r < Math.min(3, rows.length); r++) {
      var rr = rows[r] || [];
      if (trim(rr[layout.nameCol]) === '姓名' || trim(rr[layout.nameCol]) === '学生姓名') headerRow = r;
    }
    if (headerRow < 0) headerRow = 1;
    for (var ri = headerRow + 1; ri < rows.length; ri++) {
      var nm = trim((rows[ri] || [])[layout.nameCol]);
      if (nm) names.push({ row: ri, name: nm });
    }
    if (!names.length) throw new Error(sheetName + '：没有识别到学生姓名');
    var dups = normalizeNames(names.map(function (x) { return x.name; }));
    var dupNames = Object.keys(dups).filter(function (n) { return dups[n] > 1; });
    if (dupNames.length) throw new Error(sheetName + '：同班重名 ' + dupNames.join('、') + '，请补充身份证后四位或学籍号后再上传');

    var master = studentsOf(campus, sheetName, false);
    var byName = {};
    master.forEach(function (s) {
      if (!byName[s.name]) byName[s.name] = [];
      byName[s.name].push(s);
    });
    var assigned = [], existing = [];
    var reserved = [];
    names.forEach(function (x) {
      var found = byName[x.name] && byName[x.name].length === 1 ? byName[x.name][0] : null;
      if (found) {
        existing.push(found);
        if (found.no) reserved.push(String(found.no).slice(-2));
      } else {
        if (!opts.allowNew) throw new Error(sheetName + '：学生“' + x.name + '”不在学生主档，请先在学生管理新增，不能在上传成绩时偷偷发号');
        var s = addStudent(campus, sheetName, x.name, {
          applicant: opts.applicant || '首次上传', approver: opts.approver || '',
          reason: '首次上传自动赋号', related: opts.related || ''
        });
        assigned.push(s);
        reserved.push(String(s.no).slice(-2));
      }
    });

    var insertAt = layout.noCol >= 0 ? layout.noCol : layout.nameCol;
    var aoa = [];
    rows.forEach(function (row) {
      var out = [];
      for (var c = 0; c < used; c++) out.push(row[c] == null ? null : row[c]);
      if (layout.noCol < 0) out.splice(insertAt, 0, null);
      aoa.push(out);
    });
    if (layout.noCol < 0) {
      aoa[headerRow][insertAt] = '考号';
    }
    names.forEach(function (x) {
      var s = byName[x.name] && byName[x.name].length === 1 ? byName[x.name][0] : assigned.find(function (a) { return a.name === x.name; });
      if (!s) throw new Error('赋号失败：' + x.name);
      aoa[x.row][insertAt] = s.no;
    });

    var newWs = XLSX.utils.aoa_to_sheet(aoa);
    if (ws['!cols']) {
      var cols = ws['!cols'].slice();
      if (layout.noCol < 0) cols.splice(insertAt, 0, { wch: 14 });
      newWs['!cols'] = cols;
    }
    if (ws['!merges']) {
      newWs['!merges'] = ws['!merges'].map(function (m) {
        var range = XLSX.utils.encode_range(m);
        return XLSX.utils.decode_range(layout.noCol < 0 ? shiftRange(range, insertAt) : range);
      });
    }
    return { ws: newWs, assigned: assigned, existing: existing, names: names };
  }

  function assignWorkbook(wb, campus, opts) {
    opts = opts || {};
    if (!STATE.data) throw new Error('学生主档尚未加载');
    if (!wb || !wb.SheetNames) throw new Error('成绩工作簿为空');
    var out = { wb: wb, classes: [], assigned: [], existing: [] };
    var names = wb.SheetNames.slice();
    if (opts.onlyClass) {
      var target = names.filter(function (n) { return trim(n) === trim(opts.onlyClass); });
      if (!target.length) throw new Error('上传文件里没有找到本班工作表“' + opts.onlyClass + '”');
      names = target.slice(0, 1);
    }
    names.forEach(function (name) {
      var cls = trim(name);
      if (!cls) return;
      var one = normalizeSheet(wb, name, campus, opts);
      wb.Sheets[name] = one.ws;
      out.classes.push(cls);
      out.assigned = out.assigned.concat(one.assigned);
      out.existing = out.existing.concat(one.existing);
    });
    return out;
  }

  function rosterFor(campus) {
    var classes = [], students = {}, noMap = {}, map = {};
    var list = allStudents(campus).filter(function (s) { return statusActive(s.status); });
    list.forEach(function (s) {
      var cls = trim(s.cls);
      if (!students[cls]) { students[cls] = []; noMap[cls] = {}; classes.push(cls); }
      students[cls].push({ no: s.no, name: s.name });
      noMap[cls][s.no] = s.name;
    });
    return { classes: classes, map: map, students: students, noMap: noMap };
  }

  function classSort(a, b) {
    try { return classCode(a) < classCode(b) ? -1 : 1; } catch (e) { return a.localeCompare(b, 'zh'); }
  }

  function buildRosterBook(campus, cls) {
    var wb = XLSX.utils.book_new();
    var classes = cls ? [trim(cls)] : Object.keys(rosterFor(campus).students).sort(classSort);
    classes.forEach(function (c) {
      var list = studentsOf(campus, c, false);
      var aoa = [['考号', '姓名', '校区', '班级', '在册状态', '最近异动日期']];
      list.forEach(function (s) { aoa.push([s.no, s.name, s.campus, s.cls, s.status || '在读', s.lastChange || '']); });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), c);
    });
    return wb;
  }

  function downloadRoster(campus, cls) {
    if (!STATE.data) throw new Error('学生主档尚未加载');
    var wb = buildRosterBook(campus, cls);
    var short = String(campus || '').replace(/校区$/, '');
    var name = [stageCode() + '届', short, cls || '全部班级', '最新考号名单', today()].join('_') + '.xlsx';
    XLSX.writeFile(wb, name);
    return name;
  }

  function buildMasterBook() {
    var wb = XLSX.utils.book_new();
    var s1 = [['档案号', '当前考号', '姓名', '届别', '校区', '班级', '在册状态', '入学日期', '最近异动日期', '备注']];
    allStudents().forEach(function (s) {
      s1.push([s.id, s.no, s.name, STATE.data.generation, s.campus, s.cls, s.status || '在读', s.enrollDate || '', s.lastChange || '', s.remark || '']);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s1), '学生主档');
    var s2 = [['档案号', '考号', '校区', '班级', '生效日期', '失效日期', '异动类型']];
    (STATE.data.history || []).forEach(function (h) { s2.push([h.id, h.no, h.campus, h.cls, h.from || '', h.to || '', h.type || '']); });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s2), '考号历史');
    var s3 = [['异动编号', '日期', '档案号', '姓名', '类型', '原校区', '原班级', '新校区', '新班级', '原考号', '新考号', '申请人', '审批人', '原因', '关联文件']];
    (STATE.data.changes || []).forEach(function (c, i) {
      var s = findByAnyNo(c.id) || {};
      s3.push(['YD' + String(i + 1).padStart(4, '0'), c.date, c.id, s.name || '', c.type || '', c.oldCampus || '', c.oldCls || '', c.newCampus || '', c.newCls || '', c.oldNo || '', c.newNo || '', c.applicant || '', c.approver || '', c.reason || '', c.related || '']);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s3), '异动记录');
    return wb;
  }

  function downloadMaster() {
    if (!STATE.data) throw new Error('学生主档尚未加载');
    var wb = buildMasterBook();
    var name = '学生主档_' + today() + '.xlsx';
    XLSX.writeFile(wb, name);
    return name;
  }

  function bytesFromWorkbook(wb) {
    return XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  }

  global.StudentRegistry = {
    configure: configure,
    load: load,
    save: save,
    today: today,
    campusNames: campusNames,
    campusCode: campusCode,
    classParts: classParts,
    prefix: prefix,
    makeNo: makeNo,
    parseNo: parseNo,
    nextSerial: nextSerial,
    allStudents: allStudents,
    studentsOf: studentsOf,
    findByAnyNo: findByAnyNo,
    historyNos: historyNos,
    nameOf: nameOf,
    recordOf: recordOf,
    findByNo: findByNo,
    hasCampus: hasCampus,
    hasClass: hasClass,
    addStudent: addStudent,
    addMany: addMany,
    parseBulk: parseBulk,
    transferStudent: transferStudent,
    setStatus: setStatus,
    assignWorkbook: assignWorkbook,
    rosterFor: rosterFor,
    downloadRoster: downloadRoster,
    downloadMaster: downloadMaster,
    buildMasterBook: buildMasterBook,
    bytesFromWorkbook: bytesFromWorkbook,
    masterPath: MASTER_PATH,
    xlsxPath: XLSX_PATH,
    getData: function () { return STATE.data; },
    getState: function () { return { sha: STATE.sha, loadedFrom: STATE.loadedFrom }; }
  };
})(window);
