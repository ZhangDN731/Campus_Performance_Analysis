/* ==========================================================================
 * 平行世界 · 龙泉校区 —— 登录 / 注册 / 审核 / 后台模块
 * · 未登录时页面与原版龙泉校区完全一致（无 F8、无班级锁定）
 * · 审核员 admin / admin：可审核注册申请、管理教师账号、给教师设置默认班级
 * · 教师账号：姓名全拼，默认密码 123456；用默认密码登录会提示改密
 * · 登录后只显示：达标率 / 四线达标率 / 全班成绩 / 学习目标 / 单科分析报告
 * ========================================================================== */
(function () {
  'use strict';

  /* 账号 / 审核 / 默认班级统一存进一个数据库对象，只占一个 localStorage 键 */
  const LS_DB = 'pw_lq_db_v2';
  const LS_DB_OLD = 'pw_lq_accounts_v1';   /* v1 旧键，读取时自动迁移并删除 */
  const LS_SESSION = 'pw_lq_session_v1';    /* 管理台会话：仅上传页 iframe 内嵌管理台使用 */
  const LS_CAMPUS_SESSION = 'pw_lq_campus_session_v1'; /* 校区分析页登录会话（教师等），与上传页管理员互不串号 */
  const DB_VERSION = 3;

  /* 姓名 → 拼音（预置教师，注册时可自动生成账号） */
  const PY = {
    '周景辉': 'zhoujinghui', '颜立营': 'yanliying', '吴恩乐': 'wuenle',
    '陈莹哲': 'chenyingzhe', '杜翠花': 'ducuihua', '张迪楠': 'zhangdinan',
    '王玄烨': 'wangxuanye', '杜得京': 'dudejing', '徐静娜': 'xujingna',
    '尹雅蕾': 'yinyalei', '贾晓迈': 'jiaxiaomai', '王敏婕': 'wangminjie',
    '李欣茹': 'lixinru', '张洁': 'zhangjie', '杜佳雯': 'dujiawen',
    '赵晓亚': 'zhaoxiaoya', '丁然': 'dingran',
    '周红': 'zhouhong', '曹广汉': 'caoguanghan'
  };

  /* 预置教师（科目名与成绩表一致：信息技术） */
  /* 赵晓亚（语文）、丁然（数学）为学科组长，可在个人 / 组长身份间切换 */
  const LEADERS = ['赵晓亚', '丁然'];
  const SEED = [
    { name: '周景辉', subject: '物理' }, { name: '颜立营', subject: '历史' },
    { name: '吴恩乐', subject: '政治' }, { name: '陈莹哲', subject: '英语' },
    { name: '杜翠花', subject: '信息技术' }, { name: '张迪楠', subject: '信息技术' },
    { name: '王玄烨', subject: '数学' }, { name: '杜得京', subject: '数学' },
    { name: '徐静娜', subject: '语文' }, { name: '尹雅蕾', subject: '语文' },
    { name: '贾晓迈', subject: '化学' }, { name: '王敏婕', subject: '地理' },
    { name: '李欣茹', subject: '美术' }, { name: '张洁', subject: '生物' },
    { name: '杜佳雯', subject: '语文' }, { name: '赵晓亚', subject: '语文' },
    { name: '丁然', subject: '数学' }, { name: '周红', subject: '数学' },
    { name: '曹广汉', subject: '物理' }
  ];

  /* 旧数据里写过「计算机」，读入时统一换成「信息技术」 */
  const SUBJECT_ALIAS = { '计算机': '信息技术', '信息技术': '信息技术' };
  const DEFAULT_PWD = '123456';
  const SUBJECTS = ['语文', '数学', '英语', '物理', '化学', '生物', '政治', '历史', '地理', '信息技术', '美术'];

  /* AI（硅基流动）配置：global 为管理员统一配置；teachers 为每位老师的 API 模式 */
  function aiDefaults() {
    const c = (typeof window !== 'undefined' && window.AI_CONFIG) || {};
    return {
      global: {
        baseUrl: c.baseUrl || 'https://api.siliconflow.cn/v1/chat/completions',
        textModel: c.textModel || 'Qwen/Qwen2.5-7B-Instruct',
        visionModel: c.visionModel || 'Qwen/Qwen2.5-VL-72B-Instruct',
        defaultKey: c.defaultKey || ''
      },
      teachers: {}
    };
  }

  /* ---------- 四校区共用一套数据库：账号带校区，班级分组按校区隔离 ---------- */
  const CAMPUSES = ['龙泉校区', '星耀校区', '睿智校区', '廊坊校区'];
  const CAMPUS_CODE = { '龙泉校区': 'lq', '星耀校区': 'xy', '睿智校区': 'rz', '廊坊校区': 'lf' };
  const DEAN_USER = { '龙泉校区': 'longquan', '星耀校区': 'xingyao', '睿智校区': 'ruizhi', '廊坊校区': 'langfang' };
  /* 账号命名规则（2026-11 改）：班主任=校区名+中文班级名（龙泉三类一），任课老师=校区名+姓名（龙泉张迪楠） */
  const CN_DIGIT = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  function cnNum(n) {
    n = parseInt(n, 10);
    if (isNaN(n)) return '';
    if (n < 10) return CN_DIGIT[n];
    if (n === 10) return '十';
    if (n < 20) return '十' + CN_DIGIT[n % 10];
    if (n < 100) {
      const t = Math.floor(n / 10), o = n % 10;
      return CN_DIGIT[t] + '十' + (o ? CN_DIGIT[o] : '');
    }
    return String(n);
  }
  /* "3类1" → "三类一"、"10类" → "十类" */
  function cnClass(cls) {
    return String(cls == null ? '' : cls).replace(/\d+/g, m => cnNum(m));
  }
  function campusShort(campus) {
    return String(campus || '龙泉校区').replace(/校区$/, '');
  }
  function homeroomUser(campus, cls) {
    return campusShort(campus) + cnClass(cls);
  }
  function teacherUser(campus, name) {
    return campusShort(campus) + String(name || '').trim();
  }
  /* 登录输入归一化：去掉空格，便于「龙泉 三类一」这类手输 */
  function normLogin(s) {
    return String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase();
  }
  const CAMPUS = (typeof CAMPUS_CONFIG !== 'undefined' && CAMPUS_CONFIG.name) || '龙泉校区';
  /* 各校区均开放自助注册：老师自行提交申请，状态为「待审核」，管理员在后台通过后才能登录；也可由 admin 直接建号 */
  const SELF_REG = true;

  /* 四类角色：admin 管理员 / dean 教务 / homeroom 班主任 / teacher 任课老师 */
  const ROLE_TEXT = { admin: '管理员', dean: '教务', homeroom: '班主任', teacher: '任课老师' };
  function roleText(u) {
    if (u && u.isLeader) return u.label || '组长';
    return ROLE_TEXT[(u && u.role) || ''] || '账号';
  }

  /* 页签分组：核心分析（含预估学习目标）/ 报表处理组 / 拓展分析 */
  const PAGES_CORE = ['f6', 'f7', 'f5', 'f3a', 'f1a', 'goals'];
  const PAGES_REPORT = ['f8', 'f9', 'f10', 'f11'];
  const PAGES_EXTRA = ['f2a', 'f2b', 'f3b', 'f4a'];
  const PAGES_GUEST = ['f6', 'f7', 'f5', 'f3a', 'f1a'];
  const PAGES_HOMEROOM = PAGES_CORE.concat(PAGES_EXTRA);
  const PAGES_TEACHER = PAGES_CORE.concat(PAGES_REPORT, PAGES_EXTRA);
  const PAGES_BASE = PAGES_GUEST;

  let db = null;
  let view = 'login';
  let msg = null;
  let draft = {};
  let editUser = null;      /* 后台：正在编辑默认班级的账号 */
  let editSubject = null;   /* 后台：当前选中的科目分组（旧版按科目共用，保留兼容） */
  let editTeacher = null;   /* 后台：当前正在分配默认班级的老师账号 */
  let selUsers = new Set(); /* 后台：账号表里勾选待批量删除的账号 */
  let adminTab = 'pending';
  let adminCampus = '全部'; /* 后台：账号表默认看全部校区，可用小胶囊切换 */
  let adminRole = '全部';   /* 后台：账号表按身份筛选（全部/教务/班主任/任课老师） */
  let adminSearch = '';     /* 后台：账号表搜索（姓名 / 账号 / 班级 / 科目） */
  let adminAiSearch = '';   /* 后台：AI 配置页教师搜索 */

  /* ---------------- 基础工具 ---------------- */
  function nowStr() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  /* ---------------- 数据库（单一对象） ----------------
   * pw_lq_db_v2 = { v, updatedAt, users[], subjectClasses{}, logs[] }
   * users: 账号 + 审核状态 + 身份 + 密码状态全在里面
   * subjectClasses: { '语文': ['9类1','10类'], ... } 默认班级按科目分组
   */
  const DEAN_SEED = [
    { u: 'longquan', campus: '龙泉校区' }, { u: 'xingyao', campus: '星耀校区' },
    { u: 'ruizhi', campus: '睿智校区' }, { u: 'langfang', campus: '廊坊校区' }
  ];
  function seedUsers() {
    const users = [{
      u: 'admin', name: '审核员', role: 'admin', subject: '', pwd: 'admin', campus: '全部',
      defaultPwd: false, status: 'active', classes: [], createdAt: '系统内置'
    }];
    DEAN_SEED.forEach(d => {
      users.push({
        u: d.u, name: d.campus.replace('校区', '') + '教务', role: 'dean', subject: '', campus: d.campus, pwd: DEFAULT_PWD,
        defaultPwd: true, status: 'active', classes: [], createdAt: '预置账号', label: d.campus + '教务'
      });
    });
    SEED.forEach(t => {
      users.push({
        u: teacherUser('龙泉校区', t.name), name: t.name, role: 'teacher', subject: t.subject, campus: '龙泉校区',
        pwd: DEFAULT_PWD, defaultPwd: true, status: 'active', classes: [], createdAt: '预置账号', seed: true,
        isLeader: LEADERS.indexOf(t.name) >= 0, mode: 'self'
      });
    });
    return users;
  }
  function emptyCampusMap() {
    const o = {};
    CAMPUSES.forEach(c => { o[c] = { subjectClasses: {} }; });
    return o;
  }
  function emptyDB() {
    return {
      v: DB_VERSION, updatedAt: nowStr(), users: seedUsers(),
      campuses: emptyCampusMap(),
      subjectClasses: {},           /* 兼容旧字段，迁移时并入「龙泉校区」 */
      logs: [],
      ai: aiDefaults()
    };
  }
  function loadDB() {
    /* 1) 新库：只要 localStorage 里是一个合法数据库对象就保留，
       不因 users 暂时为空就整库重写（避免把已存的 AI 配置一并抹掉） */
    try {
      const raw = localStorage.getItem(LS_DB);
      if (raw) {
        const o = JSON.parse(raw);
        if (o && typeof o === 'object') { migrate(o); return o; }
      }
    } catch (e) { console.warn('数据库读取失败', e); }
    /* 2) 旧键自动迁移（只迁一次，迁完删掉旧键） */
    try {
      const raw = localStorage.getItem(LS_DB_OLD);
      if (raw) {
        const o = JSON.parse(raw);
        if (o && Array.isArray(o.users) && o.users.length) {
          const n = {
            v: DB_VERSION, updatedAt: nowStr(), users: o.users,
            campuses: emptyCampusMap(), subjectClasses: o.subjectClasses || {}, logs: []
          };
          migrate(n);
          saveDB(n);
          try { localStorage.removeItem(LS_DB_OLD); } catch (e) {}
          return n;
        }
      }
    } catch (e) { console.warn('旧数据迁移失败', e); }
    /* 3) 首次：写入初始库 */
    const o = emptyDB();
    saveDB(o);
    return o;
  }
  /* 老数据/外部导入的归一化：补版本、补校区、补组长标记、补身份、统一科目名 */
  function migrate(o) {
    o.v = DB_VERSION;

    if (!o.updatedAt) o.updatedAt = nowStr();
    if (!o.campuses) o.campuses = emptyCampusMap();
    CAMPUSES.forEach(c => {
      if (!o.campuses[c]) o.campuses[c] = { subjectClasses: {} };
      if (!o.campuses[c].subjectClasses) o.campuses[c].subjectClasses = {};
    });
    /* 旧版扁平 subjectClasses → 龙泉校区 */
    if (!o.subjectClasses) o.subjectClasses = {};
    const lq = o.campuses['龙泉校区'].subjectClasses;
    Object.keys(o.subjectClasses).forEach(k => {
      if (!lq[k] || !lq[k].length) lq[k] = o.subjectClasses[k];
    });
    delete o.subjectClasses;
    if (!Array.isArray(o.logs)) o.logs = [];
    if (!Array.isArray(o.users)) o.users = [];
    /* 已删除账号名单：防止「推送前先拉取远端」把刚删掉的账号又并回本地 */
    if (!Array.isArray(o.deletedUsers)) o.deletedUsers = [];
    /* 科目名统一（计算机 → 信息技术） */
    CAMPUSES.forEach(c => {
      const map = o.campuses[c].subjectClasses;
      const oldKeys = Object.keys(map).filter(k => !SUBJECTS.includes(k) && mapSubject(k) && mapSubject(k) !== k);
      oldKeys.forEach(k => {
        const nk = mapSubject(k);
        if (!(map[nk] || []).length) map[nk] = map[k];
        delete map[k];
      });
    });
    o.users.forEach(u => {
      u.subject = u.subject ? mapSubject(u.subject) : '';
      if (!u.campus) u.campus = (u.role === 'admin' ? '全部' : '龙泉校区');
      if (!u.status) u.status = 'active';
      if (typeof u.defaultPwd === 'undefined') u.defaultPwd = (u.pwd === DEFAULT_PWD);
      delete u.alias;
      if (u.role === 'admin') return;
      /* 教务：只管校区整体上传，不参与班级/科目分配 */
      if (u.role === 'dean') return;
      /* 班主任：只认一个班（cls），登录后只看本班全部科目 */
      if (u.role === 'homeroom') {
        if (!u.cls) u.cls = (Array.isArray(u.classes) && u.classes[0]) || '';
        u.classes = u.cls ? [u.cls] : (Array.isArray(u.classes) ? u.classes.slice() : []);
        u.label = u.u + '班主任';
        return;
      }
      if (typeof u.isLeader === 'undefined') u.isLeader = LEADERS.indexOf(u.name) >= 0;
      if (!u.mode) u.mode = 'self';
      const cm = o.campuses[u.campus] ? o.campuses[u.campus].subjectClasses : null;
      if (!cm) return;
      const key = mapSubject(u.subject) || '未设科目';
      if (Array.isArray(u.classes) && u.classes.length && !(cm[key] || []).length) {
        cm[key] = u.classes.slice();
      }
    });
    /* 一次性清理旧版“姓名拼音”教师账号：只删除与中文账号同名同校区的纯拼音记录，避免误删手工账号 */
    const legacyPinyin = o.users.filter(x => x.role === 'teacher' && /^[a-z]+$/.test(x.u || '') &&
      o.users.some(y => y.role === 'teacher' && y !== x && y.name === x.name && (y.campus || '龙泉校区') === (x.campus || '龙泉校区') &&
        !/^[a-z]+$/.test(y.u || '')));
    if (legacyPinyin.length) {
      const dead = new Set(legacyPinyin.map(x => x.u));
      o.users = o.users.filter(x => !dead.has(x.u));
      if (!Array.isArray(o.deletedUsers)) o.deletedUsers = [];
      legacyPinyin.forEach(x => { if (o.deletedUsers.indexOf(x.u) < 0) o.deletedUsers.push(x.u); });
      o.__pinyinPurged = true;
    }
    if (!o.ai || typeof o.ai !== 'object') o.ai = aiDefaults();
    if (!o.ai.global) o.ai.global = aiDefaults().global;
    if (!o.ai.teachers || typeof o.ai.teachers !== 'object') o.ai.teachers = {};
    return o;
  }
  function persistDB() {
    db.updatedAt = nowStr();
    /* 删除标记带时间：只有「删除之后又新建」的同名账号才解除标记（单纯本机还留着旧记录不算重建） */
    if (Array.isArray(db.deletedUsers) && db.deletedUsers.length && Array.isArray(db.users)) {
      if (!db.deletedTs || typeof db.deletedTs !== 'object') db.deletedTs = {};
      db.deletedUsers = db.deletedUsers.filter(x => {
        const lu = db.users.find(y => y && y.u === x);
        if (!lu) return true;                                     /* 本机确实没有 → 保留标记 */
        return (lu.ut || 0) > (db.deletedTs[x] || 0);              /* 删除动作之后才建的 → 视为重建，解除标记 */
      });
    }
    try { localStorage.setItem(LS_DB, JSON.stringify(db)); } catch (e) { console.warn('数据库保存失败', e); }
  }
  function saveDB(o) {
    db = o || db;
    persistDB();
    scheduleSync();
  }

  /* ---------------- 仓库共享同步（账号 + AI 配置） ---------------- */
  const SYNC_USER_FIELDS = ['u', 'name', 'role', 'subject', 'campus', 'pwd', 'defaultPwd', 'status', 'classes', 'clsSet', 'isLeader', 'mode', 'createdAt', 'cls', 'label', 'file', 'targetFile', 'approvedAt', 'seed', 'ut'];
  let syncReady = false;        /* 初始拉取完成前不回推，避免启动时把空库推上去 */
  let syncTimer = null;
  let syncFailCount = 0;
  const LS_SYNC_SNAP = LS_DB + '_synced';   /* 上次成功同步时的内容指纹，用于识别「本机改了哪些账号」 */
  const SYNC_PULL_MS = 60000;               /* 每 60 秒自动拉一次线上最新配置（多台电脑免刷新可见） */

  function cleanUser(u) {
    const c = {};
    SYNC_USER_FIELDS.forEach(k => {
      if (k === 'classes') c[k] = Array.isArray(u[k]) ? u[k].slice() : [];
      else if (k in u) c[k] = u[k];
    });
    return c;
  }
  /* 上次成功同步时的内容指纹：用它判断「本机到底改了什么」，不必在每个编辑入口挨个埋点 */
  function userSig(u) { return JSON.stringify(cleanUser(u)); }
  function aiSig() { const a = aiConfig(); return JSON.stringify({ g: a.global, t: a.teachers }); }
  /* 各校区「科目 → 班级」配置的指纹 */
  function campSig() {
    const o = {};
    CAMPUSES.forEach(c => {
      o[c] = JSON.stringify((db.campuses && db.campuses[c] && db.campuses[c].subjectClasses) || {});
    });
    return JSON.stringify(o);
  }
  function campusPayload() {
    const o = {};
    CAMPUSES.forEach(c => {
      o[c] = { subjectClasses: Object.assign({}, (db.campuses && db.campuses[c] && db.campuses[c].subjectClasses) || {}) };
    });
    return o;
  }
  function loadSnap() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_SYNC_SNAP) || 'null');
      if (s && s.users && typeof s.users === 'object') return s;
    } catch (e) {}
    return { users: {}, ai: '', campuses: '' };
  }
  function saveSnap(s) { try { localStorage.setItem(LS_SYNC_SNAP, JSON.stringify(s)); } catch (e) {} }
  function commitSnap() {
    const s = { users: {}, ai: aiSig(), campuses: campSig() };
    (db.users || []).forEach(u => { s.users[u.u] = userSig(u); });
    saveSnap(s);
  }
  /* 推送前：与上次同步的指纹比对，把本机真正改动过的账号 / AI 配置打上时间戳，
     这样多台电脑合并时按「谁改得晚谁生效」，不会再被旧副本整库覆盖 */
  function stampLocalChanges() {
    const snap = loadSnap(), now = Date.now();
    if (!db.ai || typeof db.ai !== 'object') db.ai = aiDefaults();
    if (!Array.isArray(db.deletedUsers)) db.deletedUsers = [];
    if (!db.deletedTs || typeof db.deletedTs !== 'object') db.deletedTs = {};
    const live = {};
    (db.users || []).forEach(u => {
      live[u.u] = true;
      if (snap.users[u.u] === userSig(u)) return;
      u.ut = now;
      snap.users[u.u] = userSig(u);
    });
    /* 上次同步时还在、现在本机已经没有了（删除 / 班主任改班级后改了账号名）→ 记为删除 */
    Object.keys(snap.users).forEach(k => {
      if (live[k]) return;
      delete snap.users[k];
      if (db.deletedUsers.indexOf(k) < 0) db.deletedUsers.push(k);
      db.deletedTs[k] = now;
    });
    db.deletedUsers = db.deletedUsers.slice(-200);
    if (snap.ai !== aiSig()) { db.ai.ut = now; snap.ai = aiSig(); }
    if (snap.campuses !== campSig()) { db.campusesUt = now; snap.campuses = campSig(); }
    saveSnap(snap);
  }
  /* 序列化当前库为远程共享文件内容（不含日志等本机临时数据） */
  function serializeRemote() {
    const a = aiConfig();
    const cfg = (typeof globalThis.AI_CONFIG === 'object' && globalThis.AI_CONFIG) || {};
    const global = Object.assign({}, a.global);
    if (!global.defaultKey) global.defaultKey = cfg.defaultKey || '';
    const teachers = Object.assign({}, a.teachers);
    (db.users || []).forEach(u => {
      if (u.role !== 'teacher') return;
      const t = Object.assign({}, teachers[u.u]);
      if (!t.key) {
        const k = cfg.teachers && (cfg.teachers[u.name] || '');
        if (k) { t.mode = t.mode || 'self'; t.key = k; }
      }
      if (t.key) teachers[u.u] = t;
    });
    /* 账号已删除的教师 API 配置不再写回线上，避免残留孤儿 Key */
    const liveKeys = {};
    (db.users || []).forEach(u => { liveKeys[u.u] = true; });
    Object.keys(teachers).forEach(k => { if (!liveKeys[k]) delete teachers[k]; });
    const dels = db.deletedUsers || [], delTs = db.deletedTs || {};
    return {
      updatedAt: nowStr(),
      /* 本机已删除且删除时间不早于该账号最后修改时间的，不再写回线上 */
      users: (db.users || []).filter(u => !u || !u.u || !(dels.indexOf(u.u) >= 0 && (delTs[u.u] || 0) >= (u.ut || 0))).map(cleanUser),
      deletedUsers: dels.slice(-200),
      deletedTs: Object.assign({}, delTs),
      campuses: campusPayload(),
      campusesUt: Number(db.campusesUt || 0),
      ai: { global: global, teachers: teachers, ut: Number((db.ai && db.ai.ut) || 0) }
    };
  }
  /* 把远程共享数据合并进本地库：同一个账号按时间戳「最新优先」，本地独有账号保留 */
  function mergeRemote(data) {
    if (!data || typeof data !== 'object') return;
    if (!Array.isArray(db.deletedUsers)) db.deletedUsers = [];
    if (!db.deletedTs || typeof db.deletedTs !== 'object') db.deletedTs = {};
    if (data.deletedTs && typeof data.deletedTs === 'object') {
      Object.keys(data.deletedTs).forEach(k => {
        const t = Number(data.deletedTs[k]) || 0;
        if (t > (db.deletedTs[k] || 0)) db.deletedTs[k] = t;
      });
    }
    if (Array.isArray(data.deletedUsers)) {
      data.deletedUsers.forEach(x => {
        const s = String(x || '');
        if (!s) return;
        if (db.deletedUsers.indexOf(s) < 0) db.deletedUsers.push(s);
        if (!db.deletedTs[s]) db.deletedTs[s] = Number((data.deletedTs || {})[s]) || 0;
      });
      db.deletedUsers = db.deletedUsers.slice(-200);
    }
    /* 线上已删除的账号，本机也要跟着消失（删除时间晚于该账号最后修改时间才算数，删除后重建的保留） */
    if (db.deletedUsers.length) {
      const dels = {};
      db.deletedUsers.forEach(x => { dels[x] = true; });
      db.users = (db.users || []).filter(u => {
        if (!u || !u.u || !dels[u.u]) return true;
        const dts = db.deletedTs[u.u] || 0;
        return (u.ut || 0) > dts;
      });
    }
    if (Array.isArray(data.users)) {      data.users.forEach(ru => {
        if (!ru || !ru.u) return;
        const clean = cleanUser(ru);
        const delTs = db.deletedTs[clean.u] || 0;
        if (delTs && delTs >= (clean.ut || 0)) return;                                   /* 本机的删除更新 → 不复活 */
        if (db.deletedUsers.indexOf(clean.u) >= 0 && !delTs) return;                      /* 兼容旧格式：只有名单无时间 */
        const lu = findUser(clean.u);
        if (!lu) { db.users.push(clean); return; }
        if ((clean.ut || 0) > (lu.ut || 0)) { Object.assign(lu, clean); return; }         /* 远端更新过 → 用远端 */
        Object.keys(clean).forEach(k => {                                                /* 本地更新 / 同版本 → 只补空字段 */
          if (k === 'ut') return;
          const empty = lu[k] === undefined || lu[k] === '' || (Array.isArray(lu[k]) && !lu[k].length);
          if (empty && clean[k] !== undefined && clean[k] !== '') lu[k] = clean[k];
        });
      });
    }
    if (data.ai && typeof data.ai === 'object') {
      const a = aiConfig();
      const rts = Number(data.ai.ut) || 0, lts = Number((db.ai && db.ai.ut) || 0);
      if (rts >= lts) {
        if (data.ai.global && typeof data.ai.global === 'object') Object.assign(a.global, data.ai.global);
        if (data.ai.teachers && typeof data.ai.teachers === 'object') {
          Object.keys(data.ai.teachers).forEach(k => {
            a.teachers[k] = Object.assign({}, a.teachers[k], data.ai.teachers[k]);
          });
        }
        if (rts > lts) db.ai.ut = rts;
      } else if (data.ai.teachers && typeof data.ai.teachers === 'object') {
        Object.keys(data.ai.teachers).forEach(k => { if (!a.teachers[k]) a.teachers[k] = data.ai.teachers[k]; });
      }
    }
    /* 各校区「科目 → 班级」配置：同样按时间戳最新优先 */
    if (data.campuses && typeof data.campuses === 'object') {
      const rcs = Number(data.campusesUt) || 0, lcs = Number(db.campusesUt || 0);
      if (rcs >= lcs) {
        CAMPUSES.forEach(c => {
          const rc = data.campuses[c];
          if (!rc || typeof rc.subjectClasses !== 'object') return;
          if (!db.campuses[c]) db.campuses[c] = { subjectClasses: {} };
          Object.keys(rc.subjectClasses).forEach(k => {
            const v = rc.subjectClasses[k];
            if (Array.isArray(v)) db.campuses[c].subjectClasses[k] = v.slice();
          });
        });
        if (rcs > lcs) db.campusesUt = rcs;
      }
    }
    migrate(db);
  }
  function scheduleSync() {
    if (!syncReady || typeof globalThis.RemoteSync === 'undefined' || !globalThis.RemoteSync) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(doPushRemote, 1200);
  }
  let pushing = false;
  let syncState = { status: 'idle', time: '', error: '' };   /* idle / pushing / ok / err，管理台顶部显示 */
  function syncLabel() {
    if (syncState.status === 'pushing') return '正在同步到 GitHub…';
    if (syncState.status === 'ok') return '已同步到 GitHub' + (syncState.time ? '（' + syncState.time + '）' : '');
    if (syncState.status === 'err') return '同步失败：' + (syncState.error || '网络异常');
    return '本地修改会稍后自动同步到 GitHub';
  }
  async function doPushRemote() {
    /* 正在推送时又被触发：排队再推一次，避免这次改动被丢掉 */
    if (pushing) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(doPushRemote, 1500);
      return syncState;
    }
    pushing = true;
    syncState = { status: 'pushing', time: syncState.time, error: '' };
    try {
      /* 1) 先取线上最新（GitHub Contents API，读的就是最新提交，不等 Pages 构建），
            再按时间戳做「最新优先」合并：别的电脑改得更晚就用它的，本机改得更晚就保留本机 */
      let remote = null;
      try { remote = await globalThis.RemoteSync.pull(); } catch (e) { remote = null; }
      if (!remote) throw new Error('读不到线上最新配置，已暂停推送以免覆盖别人的修改');
      mergeRemote(remote);
      /* 2) 本机相对上次同步真正改过的账号 / AI 配置打时间戳 */
      stampLocalChanges();
      persistDB();
      /* 3) 写回线上，并记下这次同步后的内容指纹 */
      await globalThis.RemoteSync.push(serializeRemote(), 'sync: 账号 / AI 配置更新');
      commitSnap();
      syncFailCount = 0;
      syncState = { status: 'ok', time: nowStr().slice(5), error: '' };
    } catch (e) {
      syncFailCount++;
      console.warn('[remote-sync] 自动推送失败', e);
      syncState = { status: 'err', time: syncState.time, error: String(e && e.message ? e.message : e) };
      /* 网络抖动：30 秒后自动再试（最多 5 次），改动仍留在本机，不会丢 */
      if (syncFailCount <= 5) {
        clearTimeout(syncTimer);
        syncTimer = setTimeout(doPushRemote, 30000);
      }
    }
    finally { pushing = false; }
    try { refreshSyncBars(); } catch (e) {}
    try { if (view === 'admin' || view === 'admin-newuser') renderCard(); } catch (e) {}
    return syncState;
  }
  /* 管理台 / 上传页里的同步状态条：推送结束后立即刷新文案与按钮态，不必重绘整个管理台 */
  function refreshSyncBars() {
    const bars = document.querySelectorAll('.auth-sync-bar');
    if (!bars || !bars.length) return;
    Array.prototype.forEach.call(bars, function (b) {
      b.classList.remove('idle', 'pushing', 'ok', 'err');
      b.classList.add(syncState.status);
      const t = b.querySelector('.txt');
      if (t) t.textContent = syncLabel();
      const btn = b.querySelector('[data-act="sync-now"]');
      if (btn) btn.disabled = (syncState.status === 'pushing');
    });
  }
  async function forceSync() {
    if (pushing) return syncState;
    clearTimeout(syncTimer);
    return doPushRemote();
  }
  /* 静默拉取线上最新配置（不推送）：页面已开着也能收到别的电脑的改动 */
  async function pullQuietly() {
    if (pushing || !syncReady) return;
    if (typeof globalThis.RemoteSync === 'undefined' || !globalThis.RemoteSync) return;
    try {
      const data = await globalThis.RemoteSync.pull();
      if (!data) return;
      const before = campSig() + aiSig() + (db.users || []).map(userSig).join('|');
      mergeRemote(data);
      if (campSig() + aiSig() + (db.users || []).map(userSig).join('|') === before) return;   /* 没变化就不打扰界面 */
      persistDB();
      commitSnap();
      applyAll(true);
      renderCard();
    } catch (e) { /* 静默失败，下次再试 */ }
  }
  let pullLoopTimer = null;
  function startPullLoop() {
    if (pullLoopTimer) return;
    pullLoopTimer = setInterval(pullQuietly, SYNC_PULL_MS);
    try {
      document.addEventListener('visibilitychange', function () { if (!document.hidden) pullQuietly(); });
      window.addEventListener('focus', function () { pullQuietly(); });
      window.addEventListener('storage', function (ev) { if (ev && ev.key === LS_DB) pullQuietly(); });
    } catch (e) {}
  }
  /* 启动时拉取远程共享库并合并；完成后再允许本地变更回推 */
  function pullRemote() {
    if (typeof globalThis.RemoteSync === 'undefined' || !globalThis.RemoteSync) { syncReady = true; return; }
    globalThis.RemoteSync.pull().then(data => {
      if (data) { mergeRemote(data); saveDB(); commitSnap(); }
      else { commitSnap(); }
      syncReady = true;
      applyAll(true);
      renderCard();
      startPullLoop();
    }).catch(() => {
      /* 拉取失败先不置同步就绪：后续保存时 doPushRemote 会重试拉取，成功后才回推 */
      syncReady = true;
      commitSnap();
      applyAll(true);
      renderCard();
      startPullLoop();
      setTimeout(pullQuietly, 8000);
    });
  }
  function logAct(text) {
    if (!db) return;
    if (!Array.isArray(db.logs)) db.logs = [];
    db.logs.push({ t: nowStr(), text: String(text) });
    if (db.logs.length > 200) db.logs = db.logs.slice(-200);
  }

  /* ---------------- AI（硅基流动）配置 ---------------- */
  function aiConfig() {
    if (!db.ai || typeof db.ai !== 'object') db.ai = aiDefaults();
    if (!db.ai.global) db.ai.global = aiDefaults().global;
    if (!db.ai.teachers || typeof db.ai.teachers !== 'object') db.ai.teachers = {};
    return db.ai;
  }
  function aiSaveGlobal(data) {
    const a = aiConfig();
    a.global = Object.assign({}, aiDefaults().global, a.global, data || {});
    saveDB();
    logAct('更新 AI 全局配置（地址 / 模型 / 默认 Key）');
  }
  function aiSaveTeachers(map) {
    const a = aiConfig();
    a.teachers = map || {};
    saveDB();
    logAct('更新教师 AI API 分配');
  }
  /* 解析当前登录教师实际使用的 AI 配置：共用管理员 / 独立 Key / 与某老师共用 */
  function aiConfigFor() {
    const a = aiConfig();
    const c = (typeof window !== 'undefined' && window.AI_CONFIG) || {};
    const g = Object.assign({}, aiDefaults().global, a.global || {});
    /* 本地保存为空时回退到独立配置文件里的默认值，避免清缓存/新设备后显示未配置 */
    g.baseUrl = g.baseUrl || c.baseUrl || '';
    g.textModel = g.textModel || c.textModel || '';
    g.visionModel = g.visionModel || c.visionModel || '';
    g.defaultKey = g.defaultKey || c.defaultKey || '';
    const u = currentUser();
    const cfgTeachers = c.teachers || {};
    const cfgTeacherKey = u ? (cfgTeachers[u.name] || cfgTeachers[u.u] || '') : '';
    const fallbackKey = cfgTeacherKey || g.defaultKey || '';
    if (!u || u.role !== 'admin' && u.role !== 'teacher') return { baseUrl: g.baseUrl, textModel: g.textModel, visionModel: g.visionModel, key: fallbackKey };
    const t = (a.teachers || {})[u.u] || null;
    if (t && t.mode === 'disabled') {
      return { disabled: true, baseUrl: '', textModel: '', visionModel: '', key: '' };
    }
    if (u.role === 'admin' || !t || t.mode === 'default') {
      return { baseUrl: g.baseUrl, textModel: g.textModel, visionModel: g.visionModel, key: u.role === 'admin' ? (g.defaultKey || '') : fallbackKey };
    }
    if (t.mode === 'self' && t.key) {
      return { baseUrl: g.baseUrl, textModel: g.textModel, visionModel: g.visionModel, key: t.key };
    }
    if (t.mode === 'share' && t.share) {
      const peer = (a.teachers || {})[t.share];
      if (peer && peer.key) return { baseUrl: g.baseUrl, textModel: g.textModel, visionModel: g.visionModel, key: peer.key };
    }
    return { baseUrl: g.baseUrl, textModel: g.textModel, visionModel: g.visionModel, key: fallbackKey };
  }
  function findUser(u) {
    if (!u) return null;
    if (!db) db = loadDB();   /* 成绩数据可能先于 auth 初始化回调，这里兜底 */
    if (!db || !Array.isArray(db.users)) return null;
    const key = String(u).toLowerCase();
    return db.users.find(x => String(x.u).toLowerCase() === key) || null;
  }
  /* 登录账号解析：先按账号；再按「校区名+班级名 / 校区名+姓名」；最后按班级名 / 姓名拼音别名（限定校区时优先本校区） */
  function findLoginUser(input, campusOnly) {
    const key = normLogin(input);
    if (!key) return null;
    const cands = db.users;
    const exact = cands.find(x => normLogin(x.u) === key);
    if (exact) return exact;
    const inCampus = x => !campusOnly || (x.campus || '龙泉校区') === campusOnly || x.role === 'admin';
    /* 账号去掉校区前缀后对比（如只输「三类一」能命中「龙泉三类一」） */
    const byPrefix = cands.filter(x => {
      if (!inCampus(x)) return false;
      const uu = normLogin(x.u);
      const cs = normLogin(campusShort(x.campus));
      return uu === cs + key;
    });
    if (byPrefix.length === 1) return byPrefix[0];
    if (byPrefix.length > 1) return { ambiguous: true, roles: byPrefix };
    /* 别名已废弃：登录只认「账号」本身，旧写法不再兼容 */
  }
  /* 当前上下文该读哪个会话键：上传页独立管理台 / iframe 内嵌管理台读管理员共享会话；独立打开的校区页只读校区会话 */
  function activeSessionKey() {
    if (window.__AUTH_HOST === 'admin') return LS_SESSION;
    return inIframe() ? LS_SESSION : LS_CAMPUS_SESSION;
  }
  function sessionName() {
    try { return localStorage.getItem(activeSessionKey()) || ''; } catch (e) { return ''; }
  }
  function clearSession() {
    try { localStorage.removeItem(activeSessionKey()); } catch (e) {}
  }
  function currentUser() {
    const n = sessionName();
    if (!n) return null;
    const u = findUser(n);
    if (!u || u.status !== 'active') return null;
    /* 登录态带校区：账号不属于当前校区就视为未登录（admin 除外，可跨校区） */
    if (u.role !== 'admin' && u.campus && u.campus !== CAMPUS) return null;
    return u;
  }
  function isAdmin() {
    const u = currentUser();
    return !!(u && u.role === 'admin');
  }
  function mapSubject(s) {
    if (!s) return '';
    return SUBJECT_ALIAS[s] || s;
  }
  function el(id) { return document.getElementById(id); }
  /* 是否被 iframe 内嵌（上传页的「教师管理」标签里嵌着本页管理台） */
  function inIframe() { try { return window.self !== window.top; } catch (e) { return false; } }
  /* 管理员统一在「成绩上传」页面登录；校区页独立打开时不再承载管理台 */
  function redirectToUpload() {
    try { location.href = 'upload.html'; } catch (e) { location.replace('upload.html'); }
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function statusText(u) {
    if (u.status === 'pending') return '待审核';
    if (u.status === 'disabled') return '已停用';
    return '正常';
  }
  /* 独立管理宿主（上传页）没有成绩解析状态，读取由 roster.js 装配好的本地名单缓存 */
  function hostRoster(campus) {
    try {
      const R = window.__CLASS_ROSTER__;
      return (R && R[campus]) || null;
    } catch (e) { return null; }
  }
  function classList() {
    try {
      if (typeof state !== 'undefined' && state.classList) return state.classList.slice();
      const r = hostRoster(classCampus());
      if (r && Array.isArray(r.classes)) return r.classes.slice();
    } catch (e) { /* 落到空 */ }
    return [];
  }

  /* ---------------- 布局应用：页签 + 班级锁定 + 管理台 ---------------- */
  function applyTabs() {
    if (typeof TOP_TABS === 'undefined' || !Array.isArray(TOP_TABS)) return;
    const core = TOP_TABS.find(g => g.id === 'core');
    if (!core) return;
    if (!window.__AUTH_REG) {
      const reg = {};
      TOP_TABS.forEach(g => g.pages.forEach(p => { reg[p.id] = p; }));
      window.__AUTH_REG = reg;
    }
    const reg = window.__AUTH_REG;
    const u = currentUser();
    const isAdmin = !!(u && u.role === 'admin');
    /* 未登录：只露核心分析；班主任：核心+拓展；任课老师：核心+报表+拓展；教务：全部分组 */
    let ids = PAGES_GUEST.slice();
    if (u) {
      if (u.role === 'homeroom') ids = PAGES_HOMEROOM.slice();
      else if (u.role === 'teacher') ids = PAGES_TEACHER.slice();
      else ids = PAGES_CORE.concat(PAGES_REPORT, PAGES_EXTRA);
    }

    /* 审核员登录后不再展示成绩分析页签，整页只剩管理台 */
    document.body.classList.toggle('pw-admin', isAdmin);
    const tabsBar = document.querySelector('.main-tabs');
    const subBar = document.querySelector('.sub-tabs');
    if (tabsBar) tabsBar.style.display = isAdmin ? 'none' : '';
    if (subBar) subBar.style.display = isAdmin ? 'none' : '';
    if (isAdmin) {
      /* 独立打开校区页：管理员不在这里登录/管理，直接回到成绩上传页；仅 iframe 内嵌时保留管理台 */
      if (!inIframe()) { redirectToUpload(); return; }
      renderAdminConsole(); return;
    }

    /* 核心分析：基础 5 个核心页 + 预估学习目标（从报表处理组移入） */
    core.pages = PAGES_CORE.map(id => reg[id]).filter(Boolean);

    /* 两层结构：核心分析 / 报表处理组 / 拓展分析；按角色裁剪 */
    const report = TOP_TABS.find(g => g.id === 'report');
    if (report) report.pages = PAGES_REPORT.map(id => reg[id]).filter(Boolean);
    const extra = TOP_TABS.find(g => g.id === 'extra');
    const visible = {
      core: true,
      report: !!(u && ids.indexOf('f8') >= 0 && report && report.pages.length),
      extra: !!(u && extra && extra.pages.length)
    };
    document.querySelectorAll('.main-tab').forEach(b => {
      b.style.display = visible[b.dataset.top] ? '' : 'none';
    });
    if (state && !visible[state.topTab]) {
      state.topTab = 'core';
      state.currentPage = core.pages[0] ? core.pages[0].id : 'f6';
      state.mergedSeg = {};
    }
    if (state && core.pages.length && state.topTab === 'core' && !core.pages.some(p => p.id === state.currentPage)) {
      state.currentPage = core.pages[0].id;
    }
    if (typeof renderTabs === 'function') renderTabs();
  }

  /* 未登录：默认不勾选任何班级/科目，仅保证全部可见，由用户按需勾选 */
  function applyGuestDefaults() {
    if (currentUser()) return;
    const cw = el('globalClassWrap');
    if (cw) {
      cw.querySelectorAll('.checkbox-item').forEach(it => { it.style.display = ''; });
    }
    const sw = el('globalSubjectWrap');
    if (sw) {
      sw.querySelectorAll('.checkbox-item').forEach(it => { it.style.display = ''; });
    }
  }

  /* 审核员专用：登录后直接进入整页管理台（教师管理为主界面，不再有控制台卡片） */
  function renderAdminConsole() {
    const mask = el('authMask');
    if (view === 'admin' && mask && mask.classList.contains('show')) return;
    adminTab = 'users';
    openAdmin('users');
    /* 页面成绩数据是异步载入的，稍后补刷一次，保证「默认班级」列不是暂无数据 */
    setTimeout(function () {
      try { if (view === 'admin' && isAdmin()) renderCard(); } catch (e) {}
    }, 1200);
  }

  /* 默认班级按「任课科目」划分：同一校区的同科目教师共享同一组默认班级 */
  function subjectKey(u) { return mapSubject(u && u.subject) || '未设科目'; }
  function campusSubjectClasses(campus) {
    if (!db.campuses) db.campuses = emptyCampusMap();
    const c = CAMPUSES.indexOf(campus) >= 0 ? campus : '龙泉校区';
    if (!db.campuses[c]) db.campuses[c] = { subjectClasses: {} };
    if (!db.campuses[c].subjectClasses) db.campuses[c].subjectClasses = {};
    return db.campuses[c].subjectClasses;
  }
  /* 教师按自己所在校区；admin 按后台选中的校区 */
  function classCampus() {
    const u = currentUser();
    if (u && u.role === 'admin') return adminCampus;
    return CAMPUS;
  }
  function classesOfSubject(subKey) {
    const arr = campusSubjectClasses(classCampus())[subKey];
    return Array.isArray(arr) ? arr.slice() : [];
  }
  function saveClassesOfSubject(subKey, arr) {
    campusSubjectClasses(classCampus())[subKey] = arr.slice();
    saveDB();
  }
  /* 任课科目在成绩数据里出现过的全部班级（登录后默认就是这个范围） */
  function subjectDataClasses(sub) {
    try {
      if (!sub) return [];
      if (typeof state !== 'undefined' && state.classList) {
        if (typeof getClassSubjects !== 'function') return [];
        return state.classList.filter(c => getClassSubjects(c).indexOf(sub) >= 0);
      }
      const r = hostRoster(classCampus());
      if (r && r.map) return r.classes.filter(c => (r.map[c] || []).indexOf(sub) >= 0);
      return [];
    } catch (e) { return []; }
  }
  /* 某班开出的全部科目：优先名单缓存（整份表的科目清单），其次页面已加载数据 */
  function subjectsOfClass(campus, cls) {
    try {
      if (!cls) return [];
      const r = hostRoster(campus || CAMPUS);
      if (r && r.map && Array.isArray(r.map[cls]) && r.map[cls].length) return r.map[cls].slice();
      if (typeof window.getClassSubjects === 'function' && typeof state !== 'undefined' && state.classList) {
        const arr = window.getClassSubjects(cls) || [];
        if (arr.length) return arr.slice();
      }
    } catch (e) {}
    return [];
  }
  /* 这个老师是否被管理员「按本人」指定过班级。
     老数据没有 clsSet 标记，靠「班级清单是否明显少于本科目全部班级」来推断，避免换电脑后失效 */
  function classesManuallySet(u) {
    if (!u) return false;
    if (u.clsSet === true) return true;
    if (u.clsSet === false) return false;
    if (!Array.isArray(u.classes) || !u.classes.length) return false;
    const sub = mapSubject(u.subject);
    const full = subjectDataClasses(sub);
    if (!full.length) return true;
    const same = u.classes.length === full.length && u.classes.every(c => full.indexOf(c) >= 0);
    return !same;
  }
  function effectiveClasses(u) {
    if (!u || u.role === 'admin' || u.role === 'dean') return [];
    /* 班主任：只认本班 */
    if (u.role === 'homeroom') {
      if (u.cls) return [u.cls];
      return Array.isArray(u.classes) ? u.classes.slice() : [];
    }
    /* 管理员按「单个老师」指定过的，严格按该老师自己的清单（可以是空） */
    if (classesManuallySet(u) && Array.isArray(u.classes)) return u.classes.slice();
    const sub = mapSubject(u.subject);
    const map = campusSubjectClasses(u.campus || '龙泉校区');
    const conf = Array.isArray(map[sub]) ? map[sub] : [];   /* 旧版按科目组设过，沿用 */
    if (conf.length) return conf.slice();
    return subjectDataClasses(sub);       /* 否则默认本科目全部班级 */
  }

  function lockedClasses() {
    const u = currentUser();
    if (!u) return null;
    /* 班主任：锁死本班（不因组长身份放开） */
    if (u.role === 'homeroom') {
      const own = effectiveClasses(u);
      return own.length ? own : null;
    }
    if (u.role !== 'teacher') return null;
    if (u.mode === 'leader') return null;   /* 组长视角：不限班级 */
    const arr = effectiveClasses(u);
    return arr.length ? arr : null;
  }

  function applyClassLock(reRender) {
    const box = el('globalClassWrap');
    if (!box) return;
    const lock = lockedClasses();
    if (!lock) {
      /* 从「个人」切到「组长」：把被隐藏的班级全部放出来（不自动勾选） */
      if (window.__AUTH_LOCK_SIG !== '') {
        restoreAllClasses();
        const acts0 = box.parentElement && box.parentElement.querySelector('.group-actions');
        if (acts0) acts0.style.display = '';
        window.__AUTH_LOCK_SIG = '';
        try { autoSetScoreLines && autoSetScoreLines(); } catch (e) {}
        try { if (reRender && state && state.currentPage) renderCurrentPage(); } catch (e) {}
      }
      return;
    }
    const sig = lock.join('|');
    const items = Array.prototype.slice.call(box.querySelectorAll('.checkbox-item'));
    if (!items.length) return;
    /* 只控制可见性：本人班级可见、非本人隐藏；勾选状态保持默认（不预勾），由用户自行选择 */
    window.__AUTH_LOCK_SIG = sig;
    let changed = false;
    items.forEach(it => {
      const inp = it.querySelector('input');
      if (!inp) return;
      const inLock = lock.indexOf(inp.value) >= 0;
      const show = inLock ? '' : 'none';
      if (it.style.display !== show) { it.style.display = show; changed = true; }
      inp.disabled = false;
    });
    /* 班级行的全选/清空按钮保持可见；锁定状态下只对可见（本人）班级生效 */
    const acts = box.parentElement && box.parentElement.querySelector('.group-actions');
    if (acts) acts.style.display = '';

    if (changed) {
      try { autoSetScoreLines && autoSetScoreLines(); } catch (e) {}
      try { if (reRender && state && state.currentPage) renderCurrentPage(); } catch (e) {}
    }
  }

  /* 退出登录 / 解锁后：班级全部放出，并清空勾选（默认不选） */
  function restoreAllClasses() {
    const box = el('globalClassWrap');
    if (!box) return false;
    let changed = false;
    Array.prototype.slice.call(box.querySelectorAll('.checkbox-item')).forEach(it => {
      const inp = it.querySelector('input');
      if (!inp) return;
      if (it.style.display === 'none') { it.style.display = ''; changed = true; }
      if (inp.checked) { inp.checked = false; changed = true; }
      it.classList.remove('checked');
    });
    return changed;
  }

  /* 任课老师登录后只保留本科目（与总分）可勾选；班主任/访客/组长仍然全部科目 */
  function applySubjectDefault() {
    const sw = el('globalSubjectWrap');
    if (!sw) return;
    const u = currentUser();
    const sub = (u && u.role === 'teacher' && u.mode !== 'leader') ? mapSubject(u.subject) : '';
    sw.querySelectorAll('.checkbox-item').forEach(it => {
      const inp = it.querySelector('input');
      if (!inp) return;
      const show = (!sub || inp.value === sub || inp.value === '总分') ? '' : 'none';
      if (it.style.display !== show) it.style.display = show;
    });
  }

  function applyAll(reRender) {
    if (reRender) window.__AUTH_LOCK_SIG = null;
    const admin = isAdmin();
    const area = el('contentArea') || document.querySelector('.content-area');
    if (area && !admin) area.dataset.adminConsole = '0';
    try { applyTabs(); } catch (e) { console.warn('页签应用失败', e); }
    try { applyClassLock(false); } catch (e) { console.warn('班级锁定失败', e); }
    if (reRender) { try { applySubjectDefault(); } catch (e) { console.warn('科目默认失败', e); } }
    if (!currentUser()) { try { applyGuestDefaults(); } catch (e) { console.warn('访客全选失败', e); } }
    renderEntry();
    if (reRender && !admin) {
      try {
        if (typeof renderTabs === 'function') renderTabs();
        if (typeof state !== 'undefined' && state.currentPage) renderCurrentPage();
      } catch (e) { console.warn('重绘失败', e); }
    }
  }

  /* F8 用：教师登录后默认带出自己的名字 */
  window.Auth = {
    currentUser: currentUser,
    isAdmin: isAdmin,
    role: function () { const u = currentUser(); return u ? u.role : ''; },
    isHomeroom: function () { const u = currentUser(); return !!(u && u.role === 'homeroom'); },
    teacherDefault: function (cls, sub) {
      const u = currentUser();
      if (!u || u.role !== 'teacher') return '';
      if (mapSubject(u.subject) !== sub) return '';
      return u.name;
    },
    teacherSubject: function () {
      const u = currentUser();
      return u && u.role === 'teacher' ? mapSubject(u.subject) : '';
    },
    mode: function () {
      const u = currentUser();
      return (u && u.role === 'teacher' && u.mode === 'leader') ? 'leader' : 'self';
    },
    /* 登录后可选/可导出的班级范围：班主任=本班；教师=本科目全部班级；组长=全部班级 */
    myClasses: function () {
      const u = currentUser();
      if (!u) return [];
      if (u.role === 'homeroom') return effectiveClasses(u);
      if (u.role !== 'teacher') return [];
      if (u.mode === 'leader') return (typeof state !== 'undefined' && state.classList) ? state.classList.slice() : [];
      return effectiveClasses(u);
    },
    /* 登录后显示的科目：班主任=本班开出的科目；任课老师=所带班级开出的全部科目；访客/组长=空（不限） */
    mySubjects: function () {
      const u = currentUser();
      if (!u) return [];
      if (u.role === 'homeroom') {
        return subjectsOfClass(u.campus || CAMPUS, (effectiveClasses(u)[0]) || '');
      }
      if (u.role !== 'teacher' || u.mode === 'leader') return [];
      /* 任课老师：所带班级里开出的所有科目都可见（信息技术老师带九类 → 九类全部科目） */
      const out = [];
      (effectiveClasses(u) || []).forEach(cls => {
        subjectsOfClass(u.campus || CAMPUS, cls).forEach(s => {
          if (out.indexOf(s) < 0) out.push(s);
        });
      });
      if (out.length) return out;
      const s = mapSubject(u.subject);
      return s ? [s] : [];
    },
    /* 数据加载完成后，从底层把班级/科目裁到账号范围（避免批量报表等仍看到别的班） */
    scopeState: function (st) {
      const u = currentUser();
      if (!u || !st) return;
      const cls = lockedClasses();
      if (u.role === 'homeroom' && Array.isArray(st.classList)) {
        st.classList = cls ? st.classList.filter(c => cls.indexOf(c) >= 0) : st.classList.slice();
        if (st.classes && typeof st.classes === 'object') {
          Object.keys(st.classes).forEach(c => { if (cls && cls.indexOf(c) < 0) delete st.classes[c]; });
        }
      } else if (u.role === 'teacher' && cls) {
        st.classList = st.classList.filter(c => cls.indexOf(c) >= 0);
        if (st.classes && typeof st.classes === 'object') {
          Object.keys(st.classes).forEach(c => { if (cls.indexOf(c) < 0) delete st.classes[c]; });
        }
      }
      const subs = window.Auth.mySubjects();
      if (subs.length && Array.isArray(st.subjectList)) {
        const isAgg = s => { const n = String(s || '').replace(/[（(].*$/, '').trim(); return n === '总分' || n === '职测总分' || n === '总成绩'; };
        /* 任课老师保留所带班级开出的科目 + 总分；班主任保留本班实际开出的科目 */
        const keep = st.subjectList.filter(s => subs.indexOf(s) >= 0 || isAgg(s));
        st.subjectList = keep.length ? keep : subs.slice();
      }
    },
    /* 任课老师下拉备选：本校区在职教师姓名 */
    teacherNames: function () {
      return db.users.filter(x => x.role === 'teacher' && x.status === 'active' && (x.campus || '龙泉校区') === CAMPUS).map(x => x.name);
    },
    /* ---- 教务 / 上传页使用的账号自助维护（改完即写库并自动推 GitHub） ---- */
    changePassword: function (uu, npw) {
      const u = findUser(String(uu || ''));
      if (!u) return { ok: false, error: '账号不存在' };
      const pw = String(npw || '');
      if (pw.length < 6) return { ok: false, error: '密码至少 6 位' };
      u.pwd = pw;
      u.defaultPwd = false;
      saveDB();
      logAct((u.name || u.u) + ' 修改了登录密码');
      return { ok: true };
    },
    listAccounts: function (campus, role) {
      return db.users.filter(x => x.role !== 'admin' &&
        (!campus || (x.campus || '龙泉校区') === campus) &&
        (!role || x.role === role)).map(x => ({
          u: x.u, name: x.name, role: x.role, campus: x.campus, cls: x.cls || '', subject: x.subject || '',
          pwd: x.pwd, defaultPwd: !!x.defaultPwd, status: x.status,
          label: x.label || ''
        }));
    },
    /* 补建本校区缺失的班主任账号：账号=校区名+中文班级名，密码 123456 */
    ensureHomerooms: function (campus, classes) {
      const out = { created: [], skipped: [] };
      (classes || []).forEach(clsRaw => {
        const cls = String(clsRaw == null ? '' : clsRaw).trim().replace(/班$/,'');
        if (!cls) return;
        const exists = db.users.find(x => x.role === 'homeroom' && (x.campus || '龙泉校区') === campus &&
          normLogin(x.cls || '') === normLogin(cls));
        if (exists) { out.skipped.push(cls); return; }
        let uu = homeroomUser(campus, cls);
        let n = 2;
        while (findUser(uu)) { uu = homeroomUser(campus, cls) + n; n++; }
        db.users.push({
          u: uu, name: cls + '班主任', role: 'homeroom', campus: campus, subject: '', pwd: DEFAULT_PWD,
          defaultPwd: true, status: 'active', classes: [cls], cls: cls,
          label: uu + '班主任', createdAt: nowStr()
        });
        out.created.push({ u: uu, cls: cls });
      });
      if (out.created.length) { saveDB(); logAct('自动创建班主任账号 ' + out.created.map(x => x.u).join('、')); }
      return out;
    },
    /* 教务批量建任课老师账号：账号=校区名+姓名，密码 123456；科目可留空 */
    ensureTeachers: function (campus, rows) {
      const out = { created: [], skipped: [] };
      (rows || []).forEach(r => {
        const name = String(typeof r === 'string' ? r : (r && r.name) || '').trim();
        if (!name) return;
        const subject = mapSubject(String(typeof r === 'object' && r ? (r.subject || '') : '').trim());
        const dup = db.users.find(x => x.role === 'teacher' && (x.campus || '龙泉校区') === campus && x.name === name);
        if (dup) { out.skipped.push(name + '（已存在 ' + dup.u + '）'); return; }
        let uu = teacherUser(campus, name);
        let n = 2;
        while (findUser(uu)) { uu = teacherUser(campus, name) + n; n++; }
        db.users.push({
          u: uu, name: name, role: 'teacher', campus: campus, subject: subject, pwd: DEFAULT_PWD,
          defaultPwd: true, status: 'active', classes: [], createdAt: nowStr(), mode: 'self',
          isLeader: LEADERS.indexOf(name) >= 0
        });
        out.created.push({ u: uu, name: name, subject: subject });
      });
      if (out.created.length) { saveDB(); logAct('批量创建任课老师账号 ' + out.created.map(x => x.u).join('、')); }
      return out;
    },
    /* 立即同步 + 读取状态（上传页 / 校区页共用） */
    syncNow: forceSync,
    syncState: function () { return { status: syncState.status, time: syncState.time, error: syncState.error }; },
    syncLabel: syncLabel,
    campus: CAMPUS,
    afterDataReady: function () {
      applyAll(true);
    },
    /* 原页切到「学习目标」会清空班级勾选，教师账号要立刻把锁定班级补回来 */
    afterGoalsClear: function () {
      if (!lockedClasses()) return;
      window.__AUTH_LOCK_SIG = null;
      applyClassLock(false);
    },
    /* AI 配置：读取 / 保存全局 / 保存教师分配 / 解析当前可用配置 */
    aiRaw: function () { const a = aiConfig(); return { global: a.global, teachers: a.teachers }; },
    aiSaveGlobal: aiSaveGlobal,
    aiSaveTeachers: aiSaveTeachers,
    aiConfigFor: aiConfigFor,
    closeAdmin: function () { close_(); }
  };

  /* ---------------- 顶部入口按钮 ---------------- */
  function renderEntry() {
    const btn = el('authEntry');
    if (!btn) return;
    const u = currentUser();
    const av = el('authAvatar'), nm = el('authName');
    if (!u) {
      btn.classList.remove('logged');
      if (av) av.textContent = '登';
      if (nm) nm.textContent = '登录';
      btn.title = '登录后可查看成绩分析';
    } else {
      btn.classList.add('logged');
      if (av) av.textContent = u.name.slice(-1);
      if (nm) nm.textContent = u.name + (u.role === 'admin' ? '（管理员）' : '');
      btn.title = '点击打开个人界面';
    }
  }

  /* ---------------- 弹窗骨架 ---------------- */
  function open_(v) {
    view = v || 'login';
    msg = null;
    const mask = el('authMask');
    if (!mask) return;
    mask.classList.add('show');
    mask.setAttribute('aria-hidden', 'false');
    renderCard();
  }
  function close_() {
    const mask = el('authMask');
    if (!mask) return;
    mask.classList.remove('show');
    mask.classList.remove('admin-mode');
    mask.setAttribute('aria-hidden', 'true');
  }
  /* 管理台卡片入口：直接打开后台对应页签 */
  function openAdmin(tab) {
    if (!isAdmin()) return;
    view = 'admin';
    adminTab = tab || 'pending';
    msg = null;
    open_('admin');
  }
  window.__openAdmin = openAdmin;
  function head(title, extra) {
    return '<div class="auth-head"><div class="auth-title">' + esc(title) + '</div>' +
      (extra || '') +
      '<button class="auth-x" type="button" data-act="close" aria-label="关闭">×</button></div>';
  }
  function msgHtml() {
    if (!msg) return '<div class="auth-msg"></div>';
    return '<div class="auth-msg ' + (msg.type || 'err') + '">' + esc(msg.text) + '</div>';
  }
  function loginView() {
    return head('登录 · ' + CAMPUS) +
      '<div class="auth-tabs">' +
        '<button class="on" data-act="tab-login" type="button">登录</button>' +
        (SELF_REG ? '<button data-act="tab-register" type="button">注册</button>' : '') +
      '</div>' +
      '<form id="authLoginForm" class="auth-form">' +
        '<label><span>账号</span><input id="liUser" autocomplete="username" value="' + esc(draft.u || '') + '" placeholder="如 龙泉三类一（班主任）/ 龙泉张迪楠（任课老师）"></label>' +
        '<label><span>密码</span><input id="liPwd" type="password" autocomplete="current-password" placeholder="默认密码 123456"></label>' +
        msgHtml() +
        '<button class="btn btn-primary auth-submit" type="submit">登录</button>' +
      '</form>';
  }
  function registerView() {
    const opts = SUBJECTS.map(s => '<option value="' + s + '"' + (draft.subject === s ? ' selected' : '') + '>' + s + '</option>').join('');
    return head('注册 · ' + CAMPUS) +
      '<div class="auth-tabs">' +
        '<button data-act="tab-login" type="button">登录</button>' +
        '<button class="on" data-act="tab-register" type="button">注册</button>' +
      '</div>' +
      '<form id="authRegForm" class="auth-form">' +
        '<label><span>姓名</span><input id="rgName" value="' + esc(draft.name || '') + '" placeholder="如 张三" autocomplete="name"></label>' +
        '<label><span>任课科目</span><select id="rgSubject">' + opts + '</select></label>' +
        '<label><span>账号</span><input id="rgUser" value="' + esc(draft.ru || '') + '" placeholder="留空自动：校区名+姓名，如 龙泉张三" autocomplete="username">' +
          '<button class="auth-mini" type="button" data-act="gen-pinyin">按姓名生成</button></label>' +
        '<label><span>密码</span><input id="rgPwd" type="password" value="' + esc(draft.pwd || '') + '" placeholder="至少 6 位"></label>' +
        msgHtml() +
        '<button class="btn btn-primary auth-submit" type="submit">提交注册申请</button>' +
        '<p class="auth-tip">申请会记在「' + esc(CAMPUS) + '」，提交后状态为「待审核」，管理员通过后才能登录。</p>' +
      '</form>';
  }
  function pendingView() {
    return head('提交成功') +
      '<div class="auth-body">' +
        '<div class="auth-ok">✓ 注册申请已提交</div>' +
        '<p class="auth-tip">账号 <b>' + esc(msg && msg.text || '') + '</b> 已进入待审核队列。' +
        '请等待管理员审核通过后，再用该账号登录。</p>' +
        '<button class="btn" type="button" data-act="tab-login">返回登录</button>' +
      '</div>';
  }
  function changePwdView() {
    const u = currentUser();
    const forced = !!(u && (u.pwd === DEFAULT_PWD || u.defaultPwd));
    return head('修改密码') +
      '<div class="auth-body">' +
        (forced ? '<div class="auth-warn">你正在使用初始密码，请先修改为本人的密码。</div>' : '') +
        '<form id="authPwdForm" class="auth-form">' +
          '<label><span>新密码</span><input id="npwNew" type="password" placeholder="至少 6 位"></label>' +
          '<label><span>确认新密码</span><input id="npwNew2" type="password" placeholder="再输入一次"></label>' +
          msgHtml() +
          '<div class="auth-row">' +
            '<button class="btn btn-primary" type="submit">保存新密码</button>' +
            '<button class="btn" type="button" data-act="close">稍后再说</button>' +
          '</div>' +
        '</form>' +
      '</div>';
  }
  function profileView() {
    const u = currentUser();
    if (!u) return loginView();
    const cls = effectiveClasses(u);
    const isTeacher = u.role === 'teacher';
    const leader = !!(u.isLeader && isTeacher);
    const leaderMode = leader && u.mode === 'leader';
    return head(roleText(u) + '界面') +
      '<div class="auth-body">' +
        '<div class="auth-profile">' +
          '<div class="auth-profile-avatar">' + esc(u.name.slice(-1)) + '</div>' +
          '<div class="auth-profile-main">' +
            '<div class="auth-profile-name">' + esc(u.name) +
              (u.role === 'admin' ? '<span class="auth-badge admin">管理员</span>'
                : leader ? '<span class="auth-badge">' + (leaderMode ? '组长' : '教师') + '</span>'
                : '<span class="auth-badge">' + esc(roleText(u)) + '</span>') +
            '</div>' +
            '<div class="auth-profile-sub">账号 ' + esc(u.u) +
              (u.role === 'admin' ? ' · 全校区管理员' : ' · ' + esc(u.campus || CAMPUS)) +
              (isTeacher && u.subject ? ' · 任课科目 ' + esc(u.subject) : '') +
              (u.role === 'homeroom' && (u.cls || cls.length) ? ' · 班主任班级 ' + esc(u.cls || cls[0]) : '') +
              (leader ? ' · 学科组长' : '') +
              ' · ' + statusText(u) + '</div>' +
          '</div>' +
        '</div>' +
        msgHtml() +
        (leader
          ? '<div class="auth-role-switch">' +
              '<button class="' + (leaderMode ? '' : 'on') + '" type="button" data-act="mode-self">个人</button>' +
              '<button class="' + (leaderMode ? 'on' : '') + '" type="button" data-act="mode-leader">组长</button>' +
            '</div>' +
            '<p class="auth-tip">个人视角：只统计分配给自己的默认班级；组长视角：不限班级，可查看全校区本科目数据。</p>'
          : '') +
        '<div class="auth-meta">' +
          '<div class="auth-meta-item"><span>姓名</span><b>' + esc(u.name) + '</b></div>' +
          '<div class="auth-meta-item"><span>' + (isTeacher ? '任课科目' : '身份') + '</span><b>' +
            (isTeacher ? esc(u.subject || '-') : esc(roleText(u))) + '</b></div>' +
          '<div class="auth-meta-item"><span>' + (u.role === 'homeroom' ? '所带班级' : '可见班级') + '</span><b>' +
            (leaderMode ? '<span class="auth-muted">组长视角：全部班级</span>'
              : cls.length ? esc(cls.join(' / ')) : '<span class="auth-muted">未设置（联系管理员分配）</span>') + '</b></div>' +
          '<div class="auth-meta-item"><span>密码状态</span><b>' +
            ((u.pwd === DEFAULT_PWD || u.defaultPwd) ? '<span class="auth-warn-text">默认密码 123456</span>' : '已修改') + '</b></div>' +
        '</div>' +
        (u.role === 'admin'
          ? '<div class="auth-row"><button class="btn btn-primary" type="button" data-act="admin">进入后台管理</button>' +
            '<button class="btn" type="button" data-act="change-pwd">修改密码</button>' +
            '<button class="btn" type="button" data-act="logout">退出登录</button></div>'
          : '<div class="auth-row"><button class="btn" type="button" data-act="change-pwd">修改密码</button>' +
            '<button class="btn" type="button" data-act="logout">退出登录</button></div>') +
        '<p class="auth-tip">登录后可用功能：' +
          (u.role === 'homeroom' ? '核心分析 + 拓展分析（只含本班全部科目）'
            : isTeacher ? (leaderMode ? '核心分析 + 报表处理组 + 拓展分析（组长视角：全部班级）' : '核心分析 + 报表处理组 + 拓展分析（只含本科目相关班级）')
            : '核心分析 + 报表处理组 + 拓展分析') + '。</p>' +
      '</div>';
  }

  /* ---------------- 后台 ---------------- */
  function adminView() {
    /* 「默认班级」必须落在某个真实校区上，从「全部」进来自动落到当前页面校区 */
    if (adminTab === 'classes' && adminCampus === '全部') adminCampus = CAMPUS;
    const tabs = [
      { id: 'users', label: '账号管理' },
      { id: 'pending', label: '待审核' },
      { id: 'classes', label: '默认班级' },
      { id: 'ai', label: 'AI 配置' },
      { id: 'data', label: '数据备份' },
      { id: 'secure', label: '安全设置' }
    ];
    const tabHtml = '<div class="auth-tabs">' + tabs.map(t =>
      '<button class="' + ((adminTab === t.id || (t.id === 'users' && adminTab === 'import')) ? 'on' : '') + '" data-act="admin-tab" data-tab="' + t.id + '" type="button">' +
      t.label + (t.id === 'pending' ? pendingBadge() : '') + '</button>').join('') + '</div>';
    let body = '';
    if (editingNewUser()) body = adminNewUserForm();
    else if (adminTab === 'pending') body = adminPending();
    else if (adminTab === 'users') body = adminUsers();
    else if (adminTab === 'classes') body = adminClasses();
    else if (adminTab === 'ai') body = adminAi();
    else if (adminTab === 'data') body = adminData();
    else if (adminTab === 'import') body = adminImport();
    else body = adminSecure();
    const cur = tabs.filter(x => x.id === adminTab || (x.id === 'users' && adminTab === 'import'))[0] || tabs[0];
    const syncBar = '<div class="auth-sync-bar ' + esc(syncState.status) + '">' +
      '<span class="dot"></span><span class="txt">' + esc(syncLabel()) + '</span>' +
      '<button class="auth-mini" type="button" data-act="sync-now"' + (syncState.status === 'pushing' ? ' disabled' : '') + '>立即同步</button>' +
      '</div>';
    return head('管理台 · ' + cur.label,
      '<button class="auth-link" type="button" data-act="logout">退出登录</button>') +
      tabHtml + syncBar + '<div class="auth-body">' + msgHtml() + body + '</div>';
  }
  function pendingBadge() {
    const n = db.users.filter(u => u.status === 'pending').length;
    return n ? '<span class="auth-badge warn">' + n + '</span>' : '';
  }
  function adminPending() {
    const list = db.users.filter(u => u.status === 'pending');
    if (!list.length) return '<p class="auth-empty">暂无待审核的注册申请。</p>';
    return '<div class="auth-table">' +
      '<div class="auth-tr head"><span>姓名</span><span>科目</span><span>账号</span><span>申请时间</span><span>操作</span></div>' +
      list.map(u => '<div class="auth-tr"><span>' + esc(u.name) + '</span><span>' + esc(u.subject || '-') + '</span><span>' +
        esc(u.u) + '</span><span>' + esc(u.createdAt || '-') + '</span><span class="auth-ops">' +
        '<button class="auth-mini primary" type="button" data-act="approve" data-u="' + esc(u.u) + '">通过</button>' +
        '<button class="auth-mini" type="button" data-act="reject" data-u="' + esc(u.u) + '">拒绝</button>' +
        '</span></div>').join('') + '</div>';
  }
  function adminUsers() {
    const all = db.users.filter(u => u.role !== 'admin');
    const q = adminSearch.trim().toLowerCase();
    const list = all.filter(u => (adminCampus === '全部' || (u.campus || '龙泉校区') === adminCampus) &&
        (adminRole === '全部' || u.role === adminRole) &&
        (!q || [u.u, u.name, u.cls, u.subject, u.campus].some(v => String(v || '').toLowerCase().indexOf(q) >= 0)))
      .sort((a, b) => (a.campus || '').localeCompare(b.campus || '') ||
        ['dean', 'homeroom', 'teacher'].indexOf(a.role) - ['dean', 'homeroom', 'teacher'].indexOf(b.role) ||
        String(a.cls || '').localeCompare(String(b.cls || ''), 'zh', { numeric: true }) ||
        a.name.localeCompare(b.name, 'zh'));
    const selCount = selUsers.size;
    /* 身份筛选：全部 / 教务 / 班主任 / 任课老师 */
    const roleTabs = '<div class="auth-campus-mini">' +
      ['全部', 'dean', 'homeroom', 'teacher'].map(r => {
        const n = r === '全部' ? all.length : all.filter(u => u.role === r).length;
        return '<button class="' + (adminRole === r ? 'on' : '') + '" type="button" data-act="admin-role" data-role="' +
          r + '">' + (r === '全部' ? '全部' : ROLE_TEXT[r]) + ' <b>' + n + '</b></button>';
      }).join('') + '</div>';
    /* 校区切换收成小按钮，放在工具条右侧，不再占一整行 */
    const campusTabs = '<div class="auth-campus-mini">' +
      ['全部'].concat(CAMPUSES).map(c => {
        const n = c === '全部' ? all.length : all.filter(u => (u.campus || '龙泉校区') === c).length;
        return '<button class="' + (adminCampus === c ? 'on' : '') + '" type="button" data-act="admin-campus" data-campus="' +
          esc(c) + '">' + esc(c.replace('校区', '')) + ' <b>' + n + '</b></button>';
      }).join('') + '</div>';
    function scopeCell(u) {
      if (u.role === 'dean') return '<span class="auth-muted">全校成绩上传 / 目标表</span>';
      if (u.role === 'homeroom') {
        return '本班 ' + esc(u.cls || '-') + ' <span class="auth-muted">（全部科目 · 只看不传他人）</span>';
      }
      const arr = effectiveClasses(u);
      if (!arr.length) return '<span class="auth-muted">全部（自动，暂无数据）</span>';
      return esc(arr.join('、')) + ' <span class="auth-muted">（' + esc(subjectKey(u)) + ' · ' +
        (classesManuallySet(u) ? '本人设定' : '自动全部') + '）</span>';
    }
    return '<div class="auth-toolbar">' +
      '<button class="btn btn-primary" type="button" data-act="new-user">+ 新增账号</button>' +
      '<button class="btn" type="button" data-act="import-users">导入账号</button>' +
      '<button class="btn btn-danger" type="button" data-act="bulk-delete"' + (selCount ? '' : ' disabled') +
        '>批量删除' + (selCount ? '（' + selCount + '）' : '') + '</button>' +
      '<input class="auth-search" id="adminSearch" value="' + esc(adminSearch) + '" placeholder="搜索姓名 / 账号 / 班级 / 科目">' +
      '</div>' +
      '<div class="auth-toolbar filters">' + roleTabs + campusTabs +
      '<span class="auth-muted">当前 ' + esc(adminCampus) + ' / ' + (adminRole === '全部' ? '全部身份' : ROLE_TEXT[adminRole]) +
        '：' + list.length + ' 个账号 · 全库 ' + all.length + ' 个</span></div>' +
      '<div class="auth-table wide">' +
      '<div class="auth-tr head"><span><input id="chkAll" type="checkbox" title="全选本页账号"></span>' +
        '<span>姓名 / 身份</span><span>校区</span><span>科目 / 班级</span><span>账号（登录用）</span><span>密码</span><span>状态</span><span>可见范围</span><span>操作</span></div>' +
      list.map(u => '<div class="auth-tr"><span>' +
        '<input class="chkUser" type="checkbox" data-u="' + esc(u.u) + '"' +
          (selUsers.has(u.u) ? ' checked' : '') + '></span>' +
        '<span>' + esc(u.name) + ' <em class="auth-role-tag ' + esc(u.role) + '">' + esc(roleText(u)) + '</em></span>' +
        '<span>' + esc((u.campus || '龙泉校区').replace('校区', '')) + '</span><span>' +
        (u.role === 'homeroom' ? '班级 ' + esc(u.cls || '-') : (u.role === 'dean' ? '—' : esc(u.subject || '-'))) + '</span><span>' +
        '<b class="auth-user">' + esc(u.u) + '</b>' +
          '<button class="auth-copy" type="button" data-act="copy-user" data-u="' + esc(u.u) + '" title="复制账号">复制</button></span><span>' +
        ((u.pwd === DEFAULT_PWD || u.defaultPwd) ? '<span class="auth-warn-text">123456</span>' : '已改') + '</span><span>' +
        statusText(u) + '</span><span>' + scopeCell(u) + '</span>' +
        '<span class="auth-ops">' +
          '<button class="auth-mini" type="button" data-act="toggle" data-u="' + esc(u.u) + '">' +
            (u.status === 'disabled' ? '启用' : '停用') + '</button>' +
          '<button class="auth-mini" type="button" data-act="reset" data-u="' + esc(u.u) + '">重置密码</button>' +
          (u.role === 'homeroom'
            ? '<button class="auth-mini" type="button" data-act="edit-homeroom" data-u="' + esc(u.u) + '">改班级</button>'
            : u.role === 'teacher'
              ? '<button class="auth-mini" type="button" data-act="edit-class" data-u="' + esc(u.u) + '">科目班级</button>'
              : '') +
          '<button class="auth-mini danger" type="button" data-act="del" data-u="' + esc(u.u) + '">删除</button>' +
        '</span></div>').join('') + (list.length ? '' : '<p class="auth-empty">没有匹配的账号，换个关键词或清空筛选试试。</p>') + '</div>' +
      '<p class="auth-tip dim"><b>教务</b>负责本校区整份成绩表与目标表的上传，并可批量补建本校区班主任 / 任课老师账号；<b>班主任</b>账号为「校区名+班级名」（如 龙泉三类一），登录后只看/只传本班；<b>任课老师</b>账号为「校区名+姓名」（如 龙泉张迪楠），只看本科目相关班级。默认密码均为 123456。</p>';
  }
  function adminImport() {
    return '<p class="auth-tip">支持 CSV（逗号或制表符分隔）和 JSON。列顺序：姓名, 科目, 账号, 密码, 校区（可选：龙泉/星耀/睿智）, 身份（可选，填「组长」）。' +
      '校区不填就归到当前选中的「' + esc(adminCampus) + '」；首行可以是表头，密码不填按初始密码处理。</p>' +
      '<div class="auth-row"><button class="btn" type="button" data-act="pick-import-file">选择文件（.csv / .txt / .json）</button>' +
      '<span class="auth-muted" id="impFile">未选择文件，也可以直接粘贴到下面</span></div>' +
      '<form id="importForm" class="auth-form">' +
        '<label><span>导入内容</span><textarea id="impText" rows="8" placeholder="张三, 语文, zhangsan, 123456, 星耀&#10;李四, 数学, lisi, 123456, 睿智&#10;王五, 信息技术, wangwu, 123456, 龙泉, 组长"></textarea></label>' +
        msgHtml() +
        '<div class="auth-row"><button class="btn btn-primary" type="submit">开始导入</button>' +
        '<button class="btn" type="button" data-act="admin-tab" data-tab="users">返回账号管理</button></div>' +
      '</form>' +
      '<input id="impFileInput" type="file" accept=".csv,.txt,.json" style="display:none">';
  }
  function adminData() {
    const t = db.users.filter(u => u.role !== 'admin').length;
    const groups = CAMPUSES.reduce((n, c) => n + Object.keys(campusSubjectClasses(c)).filter(k => (campusSubjectClasses(c)[k] || []).length).length, 0);
    return '<p class="auth-tip">四个校区的账号、审核状态、默认班级统一存放在<b>一个数据库对象</b>里（浏览器 localStorage 的 ' +
      '<code>pw_lq_db_v2</code>），可以整体导出备份、换电脑时导入恢复。</p>' +
      '<div class="auth-meta">' +
        '<div class="auth-meta-item"><span>数据库版本</span><b>v' + (db.v || DB_VERSION) + '</b></div>' +
        '<div class="auth-meta-item"><span>最后更新</span><b>' + esc(db.updatedAt || '-') + '</b></div>' +
        '<div class="auth-meta-item"><span>教务 / 班主任 / 教师账号</span><b>' + t + ' 个</b></div>' +
        '<div class="auth-meta-item"><span>已设班级的科目组</span><b>' + groups + ' 组</b></div>' +
      '</div>' +
      '<div class="auth-row">' +
        '<button class="btn btn-primary" type="button" data-act="export-db">导出数据库（JSON）</button>' +
        '<button class="btn" type="button" data-act="import-db">导入数据库</button>' +
        '<button class="btn btn-danger" type="button" data-act="reset-db">恢复出厂数据</button>' +
      '</div>' +
      '<p class="auth-tip dim">导出文件是纯 JSON，包含全部账号与密码、审核状态、各科目组的默认班级；请妥善保存。</p>' +
      '<div id="dbImportBox" style="display:none">' +
        '<form id="dbImportForm" class="auth-form">' +
          '<label><span>粘贴数据库 JSON</span><textarea id="dbText" rows="7" placeholder="{ &quot;users&quot;: [...] }"></textarea></label>' +
          '<div class="auth-row"><button class="btn btn-primary" type="submit">确认覆盖</button>' +
          '<button class="btn" type="button" data-act="pick-db-file">选择文件</button></div>' +
        '</form>' +
        '<input id="dbFileInput" type="file" accept=".json,.txt" style="display:none">' +
      '</div>' +
      '<div class="auth-logs">' +
        '<div class="auth-logs-title">最近操作</div>' +
        ((db.logs || []).slice(-8).reverse().map(x => '<div class="auth-log"><span>' + esc(x.t) + '</span>' + esc(x.text) + '</div>').join('') ||
          '<p class="auth-muted">暂无记录</p>') +
      '</div>';
  }
  function adminClasses() {
    const teachers = db.users.filter(u => u.role === 'teacher' && (u.campus || '龙泉校区') === adminCampus);
    if (!classList().length) return '<p class="auth-empty">暂未读取到「' + esc(adminCampus) + '」的班级名单：请先在「成绩上传」页上传该校区成绩表，再点刷新重试。</p>' +
      '<button class="btn" type="button" data-act="admin-tab" data-tab="classes">刷新</button>';
    if (!teachers.length) return '<p class="auth-empty">还没有教师账号。</p>';
    const cur = teachers.find(u => u.u === editTeacher) || teachers[0];
    editTeacher = cur.u;
    /* 该老师本科目实际有成绩的班级（老师自己带的班），没有则退回页面全部班级 */
    const sub = mapSubject(cur.subject);
    const subCls = subjectDataClasses(sub);
    const pool = subCls.length ? subCls : classList();
    const on = effectiveClasses(cur);
    return '<p class="auth-tip">按<b>单个老师</b>分配：左边选老师，右边只显示这个老师任教科目（' + esc(sub || '未设科目') +
      '）实际有成绩的班级。保存后，这位老师登录就只看到、只导出这些班；没分配过的老师默认本科目全部班级。</p>' +
      '<div class="auth-subj-tabs">' +
        teachers.map(u => '<button class="' + (u.u === cur.u ? 'on' : '') + '" type="button" data-act="pick-teacher" data-u="' + esc(u.u) + '">' +
          esc(u.name) + '<span class="n">' + esc(subjectKey(u)) + '</span></button>').join('') +
      '</div>' +
      '<div class="auth-subj-info">' +
        '<span class="label">' + esc(cur.name) + ' · ' + esc(cur.subject || '未设科目') + '</span>' +
        '<span class="names">账号 ' + esc(cur.u) + ' ｜ 可分配班级 ' + pool.length + ' 个</span>' +
        '<span class="count">' + (classesManuallySet(cur) ? '已按本人设 ' + on.length + ' 个班' : '默认全部 · 当前 ' + on.length + ' 个班') + '</span>' +
      '</div>' +
      '<div class="auth-class-grid" id="clsBox" data-user="' + esc(cur.u) + '" data-subject="' + esc(sub) + '">' +
      pool.map(c => {
        const sel = on.indexOf(c) >= 0;
        return '<label class="auth-check' + (sel ? ' on' : '') + '"><input type="checkbox" value="' + esc(c) + '"' +
          (sel ? ' checked' : '') + '><span>' + esc(c) + '</span></label>';
      }).join('') + '</div>' +
      '<div class="auth-row"><button class="btn btn-primary" type="button" data-act="save-class">保存 ' + esc(cur.name) + ' 的默认班级</button>' +
      '<button class="btn" type="button" data-act="select-all-class">全选</button>' +
      '<button class="btn" type="button" data-act="clear-all-class">全不选</button>' +
      '<button class="btn" type="button" data-act="reset-class">恢复本科目全部班级</button></div>';
  }
  function editingNewUser() { return view === 'admin-newuser'; }
  function adminNewUserForm() {
    const opts = SUBJECTS.map(s => '<option value="' + s + '">' + s + '</option>').join('');
    const cam = CAMPUSES.map(c => '<option value="' + c + '"' + (c === adminCampus || (adminCampus === '全部' && c === CAMPUS) ? ' selected' : '') + '>' + c + '</option>').join('');
    const cls = classList();
    const clsOpts = cls.length
      ? '<option value="">（选择班级）</option>' + cls.map(c => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('')
      : '';
    return '<form id="newUserForm" class="auth-form">' +
      '<label><span>身份</span><select id="nuRole">' +
        '<option value="homeroom">班主任（只看本班 / 上传本班成绩）</option>' +
        '<option value="dean">教务（本校区成绩上传）</option>' +
        '<option value="teacher">任课老师（只看本科目相关班级）</option>' +
      '</select></label>' +
      '<label><span>姓名</span><input id="nuName" placeholder="如 张三 / 3类1班主任"></label>' +
      '<label><span>校区</span><select id="nuCampus">' + cam + '</select></label>' +
      '<label class="nu-for-homeroom"><span>班主任班级</span>' +
        (clsOpts ? '<select id="nuCls">' + clsOpts + '</select>' : '<input id="nuCls" placeholder="如 3类1">') + '</label>' +
      '<label class="nu-for-teacher"><span>科目</span><select id="nuSubject">' + opts + '</select></label>' +
      '<label><span>账号</span><input id="nuUser" placeholder="留空自动：班主任=校区名+班级名（龙泉三类一），任课老师=校区名+姓名（龙泉张迪楠）"></label>' +
      '<label><span>密码</span><input id="nuPwd" value="123456"></label>' +
      msgHtml() +
      '<div class="auth-row"><button class="btn btn-primary" type="submit">创建账号</button>' +
      '<button class="btn" type="button" data-act="admin-tab" data-tab="users">取消</button></div>' +
      '<p class="auth-tip">班主任账号默认「校区名+中文班级名」（如 龙泉三类一，也可只输班级名 3类1），任课老师默认「校区名+姓名」（如 龙泉张迪楠），默认密码都是 123456；教务账号仍为 longquan / xingyao / ruizhi / langfang。</p></form>';
  }
  function adminAi() {
    const a = aiConfig();
    const cfg = (typeof window !== 'undefined' && window.AI_CONFIG) || {};
    const g = Object.assign({}, aiDefaults().global, a.global || {});
    /* 本地保存为空时回退配置文件默认值，避免输入框显示空白 */
    g.baseUrl = g.baseUrl || cfg.baseUrl || '';
    g.textModel = g.textModel || cfg.textModel || '';
    g.visionModel = g.visionModel || cfg.visionModel || '';
    g.defaultKey = g.defaultKey || cfg.defaultKey || '';
    const cfgTeachers = cfg.teachers || {};
    let teachers = db.users.filter(u => u.role === 'teacher');
    if (adminAiSearch.trim()) teachers = teachers.filter(u => [u.name, u.u, u.subject, u.campus].some(v => String(v || '').toLowerCase().indexOf(adminAiSearch.trim().toLowerCase()) >= 0));
    let selfN = 0, sharedN = 0, disabledN = 0, defaultN = 0;
    db.users.filter(u => u.role === 'teacher').forEach(u => {
      const t = (a.teachers || {})[u.u] || {};
      const cfgKey = cfgTeachers[u.name] || cfgTeachers[u.u] || '';
      const mode = t.mode || (cfgKey ? 'self' : 'default');
      if (mode === 'self') selfN++;
      else if (mode === 'share') sharedN++;
      else if (mode === 'disabled') disabledN++;
      else defaultN++;
    });
    const rows = teachers.map(u => {
      const t = (a.teachers || {})[u.u] || {};
      const cfgKey = cfgTeachers[u.name] || cfgTeachers[u.u] || '';
      /* 本地未设置时：配置文件里有 Key 的老师默认「独立 API」并带出该 Key；本地已保存的模式/Key 优先 */
      let mode = t.mode || '';
      let key = t.key || '';
      if (!mode) mode = cfgKey ? 'self' : 'default';
      if (!key) key = cfgKey;
      const share = t.share || '';
      const peerOptions = db.users.filter(p => p.role === 'teacher' && p.u !== u.u)
        .map(p => '<option value="' + esc(p.u) + '"' + (p.u === share ? ' selected' : '') + '>' + esc(p.name) + '（' + esc(p.subject || '-') + '）</option>').join('');
      const badge = mode === 'self' ? '<em class="ai-tag self">独立</em>' : mode === 'share' ? '<em class="ai-tag share">共用</em>' :
        mode === 'disabled' ? '<em class="ai-tag disabled">禁用</em>' : '<em class="ai-tag default">默认</em>';
      return '<div class="ai-tr" data-u="' + esc(u.u) + '">' +
        '<span><b>' + esc(u.name) + '</b>' + badge + '<em>' + esc((u.campus || '龙泉校区').replace('校区', '')) + ' · ' + esc(u.subject || '-') + '</em></span>' +
        '<span><select class="ai-sel" data-ai-mode data-u="' + esc(u.u) + '">' +
          '<option value="default"' + (mode === 'default' ? ' selected' : '') + '>共用管理员 API</option>' +
          '<option value="self"' + (mode === 'self' ? ' selected' : '') + '>独立 API</option>' +
          '<option value="share"' + (mode === 'share' ? ' selected' : '') + '>与某老师共用 API</option>' +
          '<option value="disabled"' + (mode === 'disabled' ? ' selected' : '') + '>禁用 API</option>' +
        '</select></span>' +
        '<span class="ai-key-cell" style="display:' + (mode === 'self' ? '' : 'none') + '"><input class="ai-key" data-ai-key data-u="' + esc(u.u) + '" placeholder="该老师自己的 Key" value="' + esc(key) + '"></span>' +
        '<span class="ai-share-cell" style="display:' + (mode === 'share' ? '' : 'none') + '"><select class="ai-sel" data-ai-share data-u="' + esc(u.u) + '"><option value="">选择老师</option>' + peerOptions + '</select></span>' +
      '</div>';
    }).join('');
    const modelList = ['Qwen/Qwen2.5-7B-Instruct', 'Qwen/Qwen2.5-72B-Instruct', 'Qwen/Qwen2.5-VL-72B-Instruct', 'Qwen/Qwen3-8B', 'deepseek-ai/DeepSeek-V3'];
    const dl = '<datalist id="aiModelList">' + modelList.map(m => '<option value="' + m + '">').join('') + '</datalist>';
    return '<p class="auth-tip">AI 读卷调用硅基流动（SiliconFlow）接口：管理员可统一配置默认地址、模型与 Key；也可为每位老师单独接入 API，或与某位老师共用一个 Key。保存后会自动同步到 GitHub。</p>' +
    '<div class="ai-sum">' +
      '<span class="ai-sum-item"><b>' + db.users.filter(u => u.role === 'teacher').length + '</b> 位任课老师</span>' +
      '<span class="ai-sum-item self">独立 <b>' + selfN + '</b></span>' +
      '<span class="ai-sum-item share">共用 <b>' + sharedN + '</b></span>' +
      '<span class="ai-sum-item default">默认 <b>' + defaultN + '</b></span>' +
      '<span class="ai-sum-item disabled">禁用 <b>' + disabledN + '</b></span>' +
      '<span class="ai-sum-item">全局 Key：<b>' + (g.defaultKey ? '已配置' : '未配置') + '</b></span>' +
    '</div>' +
    dl +
    '<form class="auth-form ai-form ai-global-card">' +
      '<label><span>API 地址</span><input id="aiBaseUrl" value="' + esc(g.baseUrl) + '" placeholder="https://api.siliconflow.cn/v1/chat/completions"></label>' +
      '<label><span>文本模型</span><input id="aiTextModel" list="aiModelList" value="' + esc(g.textModel) + '" placeholder="如 Qwen/Qwen2.5-7B-Instruct"></label>' +
      '<label><span>识图模型</span><input id="aiVisionModel" list="aiModelList" value="' + esc(g.visionModel) + '" placeholder="如 Qwen/Qwen2.5-VL-72B-Instruct"></label>' +
      '<label><span>管理员默认 Key</span><input id="aiDefaultKey" type="password" value="' + esc(g.defaultKey) + '" placeholder="sk-..."></label>' +
      '<div class="auth-row"><button class="btn btn-primary" type="button" data-act="save-ai-global">保存全局配置</button>' +
      '<button class="btn" type="button" data-act="test-ai">测试连接</button>' +
      '<span class="auth-muted" id="aiTestMsg"></span></div>' +
    '</form>' +
    '<div class="ai-list-head">' +
      '<strong>教师 API 分配</strong>' +
      '<input class="auth-search" id="adminAiSearch" value="' + esc(adminAiSearch) + '" placeholder="搜索老师 / 科目 / 校区">' +
      '<button class="auth-mini" type="button" data-act="ai-bulk-default">全部共用管理员</button>' +
      '<button class="auth-mini" type="button" data-act="ai-bulk-disabled">全部禁用</button>' +
    '</div>' +
    '<div class="ai-table"><div class="ai-tr ai-head"><span>教师</span><span>API 模式</span><span>独立 Key</span><span>共用对象</span></div>' + rows + '</div>' +
    '<div class="auth-row"><button class="btn btn-primary" type="button" data-act="save-ai-teachers">保存教师 API 配置</button></div>' +
    '<p class="auth-tip dim">「共用管理员 API」使用上面的默认 Key；「独立 API」填写该老师自己的 Key；「与某老师共用」选择一位已填独立 Key 的老师。</p>';
  }
  function adminSecure() {
    return '<form id="adminPwdForm" class="auth-form">' +
      '<label><span>新密码</span><input id="apwNew" type="password" placeholder="至少 6 位"></label>' +
      '<label><span>确认新密码</span><input id="apwNew2" type="password"></label>' +
      msgHtml() +
      '<button class="btn btn-primary" type="submit">修改审核员密码</button>' +
      '<p class="auth-tip">新密码至少 6 位，修改后请自行记牢。</p>' +
      '<p class="auth-tip dim">账号数据保存在本机浏览器（localStorage），换电脑或清缓存后需重新审核/设置。</p></form>';
  }

  function renderCard() {
    const card = el('authCard');
    if (!card) return;
    let html = '';
    if (view === 'login') html = loginView();
    else if (view === 'register') html = registerView();
    else if (view === 'pending') html = pendingView();
    else if (view === 'change-pwd') html = changePwdView();
    else if (view === 'profile') html = profileView();
    else if (view === 'admin' || view === 'admin-newuser') html = adminView();
    else html = loginView();
    card.className = 'auth-card' + (view === 'admin' || view === 'admin-newuser' ? ' wide admin-full' : '');
    card.innerHTML = html;
    const maskEl = el('authMask');
    if (maskEl) maskEl.classList.toggle('admin-mode', view === 'admin' || view === 'admin-newuser');
    bindCard();
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindCard() {
    const card = el('authCard');
    if (!card) return;
    card.querySelectorAll('[data-act]').forEach(b => {
      b.addEventListener('click', ev => {
        const act = b.dataset.act;
        if (act === 'close') return close_();
        if (act === 'tab-login') { view = 'login'; msg = null; return renderCard(); }
        if (act === 'tab-register') { view = 'register'; msg = null; return renderCard(); }
        if (act === 'profile') { view = currentUser() ? 'profile' : 'login'; msg = null; return renderCard(); }
        if (act === 'change-pwd') { view = 'change-pwd'; msg = null; return renderCard(); }
        if (act === 'admin') { view = 'admin'; adminTab = 'users'; msg = null; return renderCard(); }
        if (act === 'mode-self' || act === 'mode-leader') {
          const u = currentUser();
          if (u && u.isLeader) {
            u.mode = act === 'mode-leader' ? 'leader' : 'self';
            saveDB();
            window.__AUTH_LOCK_SIG = null;
            if (window.__REP_MODE_SYNC) window.__REP_MODE_SYNC(u.mode);
            applyAll(true);
          }
          return renderCard();
        }
        if (act === 'logout') { doLogout(); return; }
        if (act === 'gen-pinyin') {
          const n = (el('rgName') && el('rgName').value.trim()) || '';
          const u = el('rgUser');
          const box = card.querySelector('.auth-msg');
          if (n && u) {
            u.value = teacherUser(CAMPUS, n);
            draft.ru = u.value;
            if (box) { box.className = 'auth-msg ok'; box.textContent = '已按姓名生成账号：' + u.value; }
          } else if (u) {
            u.focus();
            if (box) { box.className = 'auth-msg warn'; box.textContent = '请先填写姓名，再生成账号'; }
          }
          return;
        }
        if (act === 'admin-campus') {
          adminCampus = b.dataset.campus || '全部';
          editSubject = null;
          editTeacher = null;
          msg = null;
          return renderCard();
        }
        if (act === 'admin-role') {
          adminRole = b.dataset.role || '全部';
          msg = null;
          return renderCard();
        }
        if (act === 'edit-homeroom') {
          const u = findUser(b.dataset.u);
          if (!u) return;
          const pool = classList();
          const hint = pool.length ? '（本校区：' + pool.join('、') + '）' : '';
          const val = window.prompt('修改「' + u.name + '」所带班级名称' + hint, u.cls || '');
          if (val == null) return;
          const cls = String(val).trim();
          if (!cls) { msg = { type: 'err', text: '班级名称不能为空' }; return renderCard(); }
          const oldWant = homeroomUser(u.campus, u.cls);
          const oldU = u.u;
          u.cls = cls; u.classes = [cls];
          if (normLogin(u.u) === normLogin(oldWant)) {
            const nu = homeroomUser(u.campus, cls);
            if (!findUser(nu)) {
              u.u = nu; u.label = nu + '班主任';
              try { if (sessionName() === oldU) localStorage.setItem(activeSessionKey(), nu); } catch (e) {}
            }
          }
          saveDB();
          logAct('修改班主任 ' + u.name + ' 的班级为 ' + cls);
          msg = { type: 'ok', text: '已把 ' + u.name + ' 调整为「' + cls + '」，账号：' + u.u };
          return renderCard();
        }
        if (act === 'save-ai-global') {
          const baseUrl = (el('aiBaseUrl') && el('aiBaseUrl').value.trim()) || '';
          const textModel = (el('aiTextModel') && el('aiTextModel').value.trim()) || '';
          const visionModel = (el('aiVisionModel') && el('aiVisionModel').value.trim()) || '';
          const defaultKey = (el('aiDefaultKey') && el('aiDefaultKey').value.trim()) || '';
          window.Auth.aiSaveGlobal({ baseUrl: baseUrl, textModel: textModel, visionModel: visionModel, defaultKey: defaultKey });
          msg = { type: 'ok', text: 'AI 全局配置已保存。' };
          return renderCard();
        }
        if (act === 'save-ai-teachers') {
          const map = {};
          Array.prototype.slice.call(card.querySelectorAll('[data-ai-mode]')).forEach(sel => {
            const uu = sel.dataset.u;
            const keyEl = card.querySelector('[data-ai-key][data-u="' + uu + '"]');
            const shareEl = card.querySelector('[data-ai-share][data-u="' + uu + '"]');
            map[uu] = {
              mode: sel.value || 'default',
              key: keyEl ? keyEl.value.trim() : '',
              share: shareEl ? shareEl.value : ''
            };
          });
          window.Auth.aiSaveTeachers(map);
          msg = { type: 'ok', text: '教师 API 配置已保存。' };
          return renderCard();
        }
        if (act === 'test-ai') {
          const baseUrl = (el('aiBaseUrl') && el('aiBaseUrl').value.trim()) || '';
          const model = (el('aiTextModel') && el('aiTextModel').value.trim()) || '';
          const key = (el('aiDefaultKey') && el('aiDefaultKey').value.trim()) || '';
          const box = el('aiTestMsg');
          if (!baseUrl || !model || !key) { if (box) box.textContent = '请先填写地址、模型和 Key'; return; }
          if (box) box.textContent = '正在测试…';
          fetch(baseUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
            body: JSON.stringify({ model: model, messages: [{ role: 'user', content: '只回复 OK' }], max_tokens: 8, temperature: 0 })
          }).then(r => r.text().then(t => ({ ok: r.ok, status: r.status, t: t }))).then(res => {
            if (box) box.textContent = res.ok ? '连接成功' : ('连接失败：HTTP ' + res.status + ' ' + res.t.slice(0, 80));
          }).catch(err => { if (box) box.textContent = '连接失败：' + (err && err.message ? err.message : err); });
          return;
        }
        if (act === 'admin-tab') {
          const t = b.dataset.tab;
          msg = null;
          adminTab = t; if (t !== 'classes') view = 'admin';
          if (t === 'classes' && typeof window.__AUTH_ENSURE_ROSTER__ === 'function' && !classList().length) {
            const rc = (adminCampus === '全部' ? CAMPUS : adminCampus);
            msg = { type: 'warn', text: '正在读取班级名单…' };
            renderCard();
            Promise.resolve(window.__AUTH_ENSURE_ROSTER__(rc)).then(() => {
              try { if (view === 'admin' && adminTab === 'classes') { msg = null; renderCard(); } } catch (e) {}
            });
            return;
          }
          if (t === 'classes' && !classList().length) { msg = { type: 'warn', text: '暂未读取到班级名单，请先上传该校区成绩表后刷新。' }; }
          return renderCard();
        }
        if (act === 'approve' || act === 'reject') return onApprove(b.dataset.u, act === 'approve');
        if (act === 'toggle') return onToggle(b.dataset.u);
        if (act === 'reset') return onReset(b.dataset.u);
        if (act === 'del') return onDelete(b.dataset.u);
        if (act === 'edit-class') {
          const uu = findUser(b.dataset.u);
          editUser = b.dataset.u;
          editTeacher = b.dataset.u;
          editSubject = uu ? subjectKey(uu) : editSubject;
          adminTab = 'classes';
          if (view === 'admin-newuser') view = 'admin';
          return renderCard();
        }
        if (act === 'pick-teacher') { editTeacher = b.dataset.u || null; msg = null; return renderCard(); }
        if (act === 'pick-subject') return onPickSubject(b.dataset.subject);
        if (act === 'save-class') return onSaveClass();
        if (act === 'reset-class') return onResetTeacherClass();
        if (act === 'select-all-class' || act === 'clear-all-class') {
          const on = act === 'select-all-class';
          card.querySelectorAll('#clsBox input[type=checkbox]').forEach(i => { i.checked = on; i.parentElement.classList.toggle('on', on); });
          return;
        }
        if (act === 'new-user') { view = 'admin-newuser'; adminTab = 'users'; msg = null; return renderCard(); }
        if (act === 'import-users') { view = 'admin'; adminTab = 'import'; msg = null; return renderCard(); }
        if (act === 'bulk-delete') return onBulkDelete();
        if (act === 'pick-import-file') { const f = el('impFileInput'); if (f) f.click(); return; }
        if (act === 'export-db') return onExportDB();
        if (act === 'import-db') { const box = el('dbImportBox'); if (box) box.style.display = 'block'; return; }
        if (act === 'pick-db-file') { const f = el('dbFileInput'); if (f) f.click(); return; }
        if (act === 'ai-bulk-default' || act === 'ai-bulk-disabled') {
          const a = aiConfig();
          const mode = act === 'ai-bulk-default' ? 'default' : 'disabled';
          db.users.filter(x => x.role === 'teacher').forEach(x => {
            a.teachers[x.u] = Object.assign({ mode: mode }, a.teachers[x.u] || {}, { mode: mode });
          });
          saveDB();
          msg = { type: 'ok', text: '已把所有任课老师设为「' + (mode === 'default' ? '共用管理员 API' : '禁用 API') + '」，记得点保存后同步。' };
          return renderCard();
        }
        if (act === 'sync-now') {
          msg = { type: 'warn', text: '正在同步到 GitHub…' };
          renderCard();
          forceSync().then(st => {
            msg = st.status === 'ok'
              ? { type: 'ok', text: '已同步到 GitHub（' + (st.time || '') + '），其他设备打开页面即可拉到最新账号 / API 配置。' }
              : { type: 'err', text: '同步失败：' + (st.error || '网络异常') + '。本地修改已保留，可稍后再点「立即同步」。' };
            renderCard();
          });
          return;
        }
        if (act === 'copy-user') {
          const uu = b.dataset.u || '';
          const done = () => { msg = { type: 'ok', text: '已复制账号：' + uu + '（默认密码 123456）' }; renderCard(); };
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(uu).then(done, done);
            else done();
          } catch (e) { done(); }
          return;
        }
        if (act === 'reset-db') return onResetDB();
      });
    });

    /* 账号表：单行勾选 / 全选 / 批量删除按钮状态 */
    /* 账号搜索：输入后保留焦点与光标位置，只重渲染列表 */
    const searchEl = card.querySelector('#adminSearch');
    if (searchEl) {
      searchEl.addEventListener('input', () => {
        adminSearch = searchEl.value;
        clearTimeout(window.__AUTH_SEARCH_T);
        window.__AUTH_SEARCH_T = setTimeout(() => {
          renderCard();
          const nx = el('adminSearch');
          if (nx) { nx.focus(); try { nx.setSelectionRange(nx.value.length, nx.value.length); } catch (e) {} }
        }, 260);
      });
    }
    const aiSearchEl = card.querySelector('#adminAiSearch');
    if (aiSearchEl) {
      aiSearchEl.addEventListener('input', () => {
        adminAiSearch = aiSearchEl.value;
        clearTimeout(window.__AUTH_AI_SEARCH_T);
        window.__AUTH_AI_SEARCH_T = setTimeout(() => {
          renderCard();
          const nx = el('adminAiSearch');
          if (nx) { nx.focus(); try { nx.setSelectionRange(nx.value.length, nx.value.length); } catch (e) {} }
        }, 260);
      });
    }
    const chkAll = card.querySelector('#chkAll');
    const rows = Array.prototype.slice.call(card.querySelectorAll('.chkUser'));
    if (chkAll) {
      chkAll.checked = rows.length > 0 && rows.every(c => c.checked);
      chkAll.indeterminate = !chkAll.checked && rows.some(c => c.checked);
      chkAll.addEventListener('change', () => {
        rows.forEach(c => { c.checked = chkAll.checked; if (chkAll.checked) selUsers.add(c.dataset.u); else selUsers.delete(c.dataset.u); });
        syncBulkBtn();
      });
    }
    rows.forEach(c => {
      c.addEventListener('change', () => {
        if (c.checked) selUsers.add(c.dataset.u); else selUsers.delete(c.dataset.u);
        if (chkAll) {
          chkAll.checked = rows.length > 0 && rows.every(x => x.checked);
          chkAll.indeterminate = !chkAll.checked && rows.some(x => x.checked);
        }
        syncBulkBtn();
      });
    });
    function syncBulkBtn() {
      const btn = card.querySelector('[data-act=bulk-delete]');
      if (!btn) return;
      btn.disabled = selUsers.size === 0;
      btn.textContent = '批量删除' + (selUsers.size ? '（' + selUsers.size + '）' : '');
    }
    /* 导入：选文件后读进文本框 */
    const impFile = card.querySelector('#impFileInput');
    if (impFile) impFile.addEventListener('change', () => {
      const f = impFile.files && impFile.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        const ta = el('impText'); if (ta) ta.value = String(rd.result || '');
        const lab = el('impFile'); if (lab) lab.textContent = '已读取：' + f.name;
      };
      rd.readAsText(f, 'UTF-8');
    });
    const dbFile = card.querySelector('#dbFileInput');
    if (dbFile) dbFile.addEventListener('change', () => {
      const f = dbFile.files && dbFile.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => { const ta = el('dbText'); if (ta) ta.value = String(rd.result || ''); };
      rd.readAsText(f, 'UTF-8');
    });
    const imf = card.querySelector('#importForm');
    if (imf) imf.addEventListener('submit', ev => { ev.preventDefault(); onImportUsers(el('impText').value); });
    const dbf = card.querySelector('#dbImportForm');
    if (dbf) dbf.addEventListener('submit', ev => { ev.preventDefault(); onImportDB(el('dbText').value); });

    /* AI 配置：切换 API 模式时显隐独立 Key / 共用对象 */
    card.querySelectorAll('[data-ai-mode]').forEach(sel => {
      sel.addEventListener('change', () => {
        const row = sel.closest('.ai-tr');
        if (!row) return;
        const mode = sel.value;
        const keyCell = row.querySelector('.ai-key-cell');
        const shareCell = row.querySelector('.ai-share-cell');
        if (keyCell) keyCell.style.display = mode === 'self' ? '' : 'none';
        if (shareCell) shareCell.style.display = mode === 'share' ? '' : 'none';
      });
    });

    const lf = card.querySelector('#authLoginForm');
    if (lf) lf.addEventListener('submit', ev => { ev.preventDefault(); doLogin(); });
    const rf = card.querySelector('#authRegForm');
    if (rf) rf.addEventListener('submit', ev => { ev.preventDefault(); doRegister(); });
    const pf = card.querySelector('#authPwdForm');
    if (pf) pf.addEventListener('submit', ev => { ev.preventDefault(); doChangePwd('npwNew', 'npwNew2'); });
    const af = card.querySelector('#adminPwdForm');
    if (af) af.addEventListener('submit', ev => { ev.preventDefault(); doChangePwd('apwNew', 'apwNew2'); });
    const nf = card.querySelector('#newUserForm');
    if (nf) nf.addEventListener('submit', ev => { ev.preventDefault(); doNewUser(); });
    const nr = card.querySelector('#nuRole');
    if (nr) {
      const syncRoleFields = () => {
        card.querySelectorAll('.nu-for-homeroom').forEach(n => { n.style.display = nr.value === 'homeroom' ? '' : 'none'; });
        card.querySelectorAll('.nu-for-teacher').forEach(n => { n.style.display = nr.value === 'teacher' ? '' : 'none'; });
        const nameEl = card.querySelector('#nuName');
        if (nameEl) nameEl.placeholder = nr.value === 'homeroom' ? '默认「班级名+班主任」' : '如 张三';
      };
      nr.addEventListener('change', syncRoleFields);
      syncRoleFields();
    }
    card.querySelectorAll('#clsBox .auth-check').forEach(lb => {
      lb.addEventListener('change', () => lb.classList.toggle('on', !!lb.querySelector('input').checked));
    });
    const sel = card.querySelector('#clsUser');
    if (sel) sel.addEventListener('change', () => { editUser = sel.value; renderCard(); });
  }

  /* ---------------- 业务动作 ---------------- */
  function doLogin() {
    const uu = (el('liUser').value || '').trim();
    const pp = el('liPwd').value || '';
    draft.u = uu;
    if (!uu || !pp) { msg = { type: 'err', text: '请输入账号和密码' }; return renderCard(); }
    let u = findLoginUser(uu, CAMPUS);
    if (u && u.ambiguous) {
      msg = { type: 'err', text: '「' + uu + '」在多个校区都有同名班级，请改输「校区名+班级名」，如 ' + CAMPUS + '三类一' };
      return renderCard();
    }
    if (!u) {
      msg = SELF_REG
        ? { type: 'err', text: '账号不存在，请先注册或联系审核员添加' }
        : { type: 'err', text: '账号不存在，本校区由管理员统一建号，请联系管理员添加' };
      return renderCard();
    }
    if (u.role !== 'admin' && u.campus && u.campus !== CAMPUS) {
      msg = { type: 'err', text: '这个账号属于「' + u.campus + '」，请到对应的校区页面登录' };
      return renderCard();
    }
    if (u.status === 'pending') { msg = { type: 'warn', text: '账号正在等待审核员审核，通过后才能登录' }; return renderCard(); }
    if (u.status === 'disabled') { msg = { type: 'err', text: '账号已被停用，请联系审核员' }; return renderCard(); }
    if (u.pwd !== pp) { msg = { type: 'err', text: '密码错误' }; return renderCard(); }
    /* 教务统一在「成绩上传」页面登录；校区分析页只受理班主任与任课老师 */
    if (u.role === 'dean') {
      msg = { type: 'warn', text: '教务账号请在「成绩上传」页面登录，正在跳转…' };
      renderCard();
      setTimeout(redirectToUpload, 900);
      return;
    }
    if (u.role !== 'homeroom' && u.role !== 'teacher' && u.role !== 'admin') {
      msg = { type: 'err', text: '这个账号不能在校区分析页登录' };
      return renderCard();
    }
    /* 管理员统一在「成绩上传」页面登录；校区页独立打开时不受理管理员账号 */
    if (u.role === 'admin' && !inIframe()) {
      msg = { type: 'warn', text: '管理员请在「成绩上传」页面登录，正在跳转…' };
      renderCard();
      setTimeout(redirectToUpload, 900);
      return;
    }
    try { localStorage.setItem(activeSessionKey(), u.u); } catch (e) {}
    if (window.__REP_MODE_SYNC) window.__REP_MODE_SYNC(u.mode || 'self');
    applyAll(true);
    msg = null;
    /* 审核员：登录后不进成绩分析，直接留在管理台 */
    if (u.role === 'admin') {
      /* 管理员：直接进入全屏「教师管理」，不弹小窗 */
      adminTab = 'users';
      view = 'admin';
      open_('admin');
      return;
    }
    /* 班主任 / 教务 / 任课老师统一使用 123456 初始密码：首次登录都提示改密，可点“稍后再说” */
    if (u.role !== 'admin' && (u.pwd === DEFAULT_PWD || u.defaultPwd)) {
      u.defaultPwd = true; saveDB(); view = 'change-pwd'; renderCard(); return;
    }
    /* 班主任 / 任课老师：登录后直接落在成绩分析页（弹窗关掉），个人资料从右上角头像进入 */
    view = 'profile';
    close_();
    /* 登录后按身份立即重算数据范围与页签（班主任=本班全科，任课老师=本科目相关班级） */
    try { if (window.applyAccountScopeData) window.applyAccountScopeData(); } catch (e) {}
    try { applyAll(true); } catch (e) {}
    try { logAct(roleText(u) + ' ' + u.name + ' 登录 ' + CAMPUS); } catch (e) {}
  }

  function doLogout() {
    clearSession();
    window.__AUTH_LOCK_SIG = null;
    window.__AUTH_SUBJ_SIG = null;
    view = 'login'; msg = null;
    /* 退出后恢复原版样子：清掉班级锁定（含勾选），回到未登录的页签集合 */
    const box = el('globalClassWrap');
    if (box) box.querySelectorAll('.checkbox-item').forEach(it => { it.style.display = ''; });
    restoreAllClasses();
    const acts = box && box.parentElement && box.parentElement.querySelector('.group-actions');
    if (acts) acts.style.display = '';
    /* 先把数据范围还原成全量，再应用访客态 */
    if (window.applyAccountScopeData) { try { window.applyAccountScopeData(); } catch (e) {} }
    applyAll(true);
    close_();
    /* 独立管理台宿主：登出后交由外层页面清理自身登录态 */
    if (typeof window.__AUTH_LOGOUT_HOOK === 'function') { try { window.__AUTH_LOGOUT_HOOK(); } catch (e) {} }
  }

  function doRegister() {
    if (!SELF_REG) { msg = { type: 'err', text: '本校区不开放自助注册，请联系管理员创建账号' }; return renderCard(); }
    const name = (el('rgName').value || '').trim();
    const subject = el('rgSubject').value;
    let uu = (el('rgUser').value || '').trim();
    const pp = (el('rgPwd').value || '').trim();
    draft = { name: name, subject: subject, ru: uu, pwd: pp };
    if (!name) { msg = { type: 'err', text: '请填写姓名' }; return renderCard(); }
    if (!uu) uu = teacherUser(CAMPUS, name);
    if (!/^[A-Za-z0-9\u4e00-\u9fa5_-]{2,30}$/.test(uu)) { msg = { type: 'err', text: '账号只能用中文、字母、数字、- 或 _（2-30 位）' }; return renderCard(); }
    if (findUser(uu)) { msg = { type: 'err', text: '该账号已存在，请换一个' }; return renderCard(); }
    if (!pp || pp.length < 6) { msg = { type: 'err', text: '密码至少 6 位' }; return renderCard(); }
    db.users.push({
      u: uu, name: name, role: 'teacher', subject: subject, campus: CAMPUS, pwd: pp,
      defaultPwd: pp === DEFAULT_PWD, status: 'pending', classes: [], createdAt: nowStr(),
      mode: 'self'
    });
    saveDB();
    msg = { text: uu };
    draft = {};
    view = 'pending';
    renderCard();
  }

  function doChangePwd(f1, f2) {
    const n1 = (el(f1).value || '').trim();
    const n2 = (el(f2).value || '').trim();
    const u = currentUser();
    if (!u) { view = 'login'; return renderCard(); }
    if (!n1 || n1.length < 6) { msg = { type: 'err', text: '新密码至少 6 位' }; return renderCard(); }
    if (n1 !== n2) { msg = { type: 'err', text: '两次输入的密码不一致' }; return renderCard(); }
    u.pwd = n1; u.defaultPwd = false; saveDB();
    msg = { type: 'ok', text: '密码已修改，之后请用新密码登录' };
    view = 'profile';
    renderCard();
  }

  function onApprove(uu, ok) {
    const u = findUser(uu);
    if (!u) return;
    if (ok) {
      u.status = 'active';
      u.approvedAt = nowStr();
      msg = { type: 'ok', text: '已通过：' + u.name + '（' + u.u + '）可以登录了' };
    } else {
      db.users = db.users.filter(x => x !== u);
      msg = { type: 'ok', text: '已拒绝并删除申请：' + u.name };
    }
    saveDB(); renderCard();
  }
  function onToggle(uu) {
    const u = findUser(uu); if (!u) return;
    u.status = u.status === 'disabled' ? 'active' : 'disabled';
    saveDB(); msg = { type: 'ok', text: u.name + ' 已' + statusText(u) }; renderCard();
  }
  function onReset(uu) {
    const u = findUser(uu); if (!u) return;
    u.pwd = DEFAULT_PWD; u.defaultPwd = true; saveDB();
    msg = { type: 'ok', text: u.name + ' 的密码已重置为初始密码（登录后会自动提示改密）' };
    renderCard();
  }
  function onDelete(uu) {
    const u = findUser(uu); if (!u) return;
    if (!window.confirm('确定删除账号「' + u.name + '（' + u.u + '）」？此操作不可撤销。')) return;
    db.users = db.users.filter(x => x !== u);
    if (!Array.isArray(db.deletedUsers)) db.deletedUsers = [];
    if (db.deletedUsers.indexOf(u.u) < 0) db.deletedUsers.push(u.u);
    db.deletedUsers = db.deletedUsers.slice(-200);
    saveDB(); msg = { type: 'ok', text: '已删除 ' + u.name }; renderCard();
  }
  function onPickSubject(k) {
    editSubject = k;
    renderCard();
  }
  function onSaveClass() {
    const box = el('clsBox');
    const uu = box ? box.dataset.user : editTeacher;
    const u = findUser(uu);
    if (!box || !u) { msg = { type: 'err', text: '请先选择要分配的老师' }; return renderCard(); }
    const arr = Array.prototype.slice.call(box.querySelectorAll('input[type=checkbox]'))
      .filter(i => i.checked).map(i => i.value);
    u.classes = arr;
    u.clsSet = true;
    saveDB();
    logAct('设置 ' + u.name + ' 的默认班级：' + (arr.length ? arr.join('、') : '空'));
    msg = { type: 'ok', text: '已保存 ' + u.name + '（' + (u.subject || '未设科目') + '）的默认班级：' + (arr.length ? arr.join('、') : '（空）') };
    window.__AUTH_LOCK_SIG = null;
    const me = currentUser();
    if (me && me.role === 'teacher') applyAll(true);
    renderCard();
  }
  function onResetTeacherClass() {
    const u = findUser(editTeacher);
    if (!u) { msg = { type: 'err', text: '请先选择要分配的老师' }; return renderCard(); }
    delete u.clsSet;
    delete u.classes;
    saveDB();
    logAct('恢复 ' + u.name + ' 为本科目全部班级');
    msg = { type: 'ok', text: u.name + ' 已恢复「本科目全部班级」自动范围' };
    renderCard();
  }

  /* ---------------- 导入账号 / 批量删除 / 数据库备份 ---------------- */
  function parseImportRows(text) {
    const t = (text || '').trim();
    if (!t) return [];
    if (t.charAt(0) === '[' || t.charAt(0) === '{') {
      const o = JSON.parse(t);
      const arr = Array.isArray(o) ? o : (o.users || o.teachers || []);
      return arr.map(x => ({
        name: x.name || x['姓名'] || '',
        subject: x.subject || x['科目'] || '',
        u: x.u || x.account || x['账号'] || '',
        pwd: x.pwd || x.password || x['密码'] || '',
        campus: x.campus || x['校区'] || '',
        leader: !!(x.isLeader || x.leader || x['身份'] === '组长' || x.role === 'leader')
      }));
    }
    const lines = t.split(/\r?\n/).filter(s => s.trim());
    let start = 0;
    if (/姓名|账号|科目/.test(lines[0])) start = 1;
    return lines.slice(start).map(line => {
      const sep = line.indexOf('\t') >= 0 ? '\t' : (line.indexOf('，') >= 0 && line.indexOf(',') < 0 ? '，' : ',');
      const c = line.split(sep).map(s => s.trim());
      return { name: c[0] || '', subject: c[1] || '', u: c[2] || '', pwd: c[3] || '', campus: c[4] || '', leader: c[5] === '组长' || c[5] === '是' || c[4] === '组长' };
    });
  }
  function onImportUsers(text) {
    let rows;
    try { rows = parseImportRows(text); } catch (e) { msg = { type: 'err', text: '内容格式无法解析：' + e.message }; return renderCard(); }
    if (!rows.length) { msg = { type: 'err', text: '没有解析到可导入的行' }; return renderCard(); }
    const added = [], skipped = [];
    rows.forEach((r, i) => {
      const name = (r.name || '').trim();
      let uu = (r.u || '').trim();
      const sub = mapSubject((r.subject || '').trim());
      if (!name) { skipped.push('第 ' + (i + 1) + ' 行缺姓名'); return; }
      if (!SUBJECTS.includes(sub)) { skipped.push(name + '：科目「' + (r.subject || '空') + '」不认识'); return; }
      const camp = CAMPUSES.indexOf((r.campus || '').replace('校区', '') + '校区') >= 0
        ? (r.campus || '').replace('校区', '') + '校区'
        : (CAMPUSES.indexOf(adminCampus) >= 0 ? adminCampus : CAMPUS);
      if (!uu) uu = teacherUser(camp, name);
      if (!/^[A-Za-z0-9\u4e00-\u9fa5_-]{2,30}$/.test(uu)) { skipped.push(name + '：账号「' + uu + '」不合格'); return; }
      if (findUser(uu)) { skipped.push(name + '：账号 ' + uu + ' 已存在'); return; }
      const pp = (r.pwd || '').trim() || DEFAULT_PWD;
      db.users.push({
        u: uu, name: name, role: 'teacher', subject: sub, campus: camp, pwd: pp,
        defaultPwd: pp === DEFAULT_PWD, status: 'active', classes: [],
        createdAt: '导入 ' + nowStr(), isLeader: !!r.leader, mode: 'self'
      });
      added.push(name + '（' + uu + '）');
    });
    saveDB();
    logAct('导入账号 ' + added.length + ' 个' + (skipped.length ? '，跳过 ' + skipped.length + ' 个' : ''));
    msg = added.length
      ? { type: skipped.length ? 'warn' : 'ok', text: '已导入 ' + added.length + ' 个账号：' + added.join('、') + (skipped.length ? '；跳过：' + skipped.join('；') : '') }
      : { type: 'err', text: '没有账号被导入：' + skipped.join('；') };
    adminTab = 'users';
    renderCard();
  }
  function onBulkDelete() {
    const targets = db.users.filter(u => u.role !== 'admin' && selUsers.has(u.u));
    if (!targets.length) { msg = { type: 'err', text: '请先勾选要删除的账号' }; return renderCard(); }
    const names = targets.map(u => u.name + '（' + u.u + '）').join('、');
    if (!window.confirm('确定删除以下 ' + targets.length + ' 个账号？此操作不可撤销。\n' + names)) return;
    db.users = db.users.filter(u => !(u.role !== 'admin' && selUsers.has(u.u)));
    if (!Array.isArray(db.deletedUsers)) db.deletedUsers = [];
    targets.forEach(u => { if (db.deletedUsers.indexOf(u.u) < 0) db.deletedUsers.push(u.u); });
    db.deletedUsers = db.deletedUsers.slice(-200);
    const cur = sessionName();
    if (cur && !findUser(cur)) { clearSession(); }
    selUsers.clear();
    saveDB();
    logAct('批量删除账号 ' + targets.length + ' 个：' + targets.map(u => u.name).join('、'));
    msg = { type: 'ok', text: '已删除 ' + targets.length + ' 个账号' };
    applyAll(true);
    renderCard();
  }
  function downloadText(name, text, mime) {
    const blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }
  function onExportDB() {
    downloadText('三校区账号数据库_' + nowStr().replace(/[-: ]/g, '').slice(0, 12) + '.json',
      JSON.stringify(db, null, 2));
    logAct('导出数据库（' + db.users.length + ' 个账号）');
    msg = { type: 'ok', text: '数据库已导出（包含 ' + db.users.length + ' 个账号）' };
    renderCard();
  }
  function onImportDB(text) {
    let o;
    try { o = JSON.parse(text); } catch (e) { msg = { type: 'err', text: 'JSON 解析失败：' + e.message }; return renderCard(); }
    if (!o || !Array.isArray(o.users) || !o.users.length) { msg = { type: 'err', text: '这不是有效的数据库文件（缺少 users 数组）' }; return renderCard(); }
    if (!o.users.some(u => u.role === 'admin')) { msg = { type: 'err', text: '数据库里没有审核员账号（role=admin），已拒绝导入' }; return renderCard(); }
    if (!window.confirm('导入会覆盖当前全部账号与默认班级设置，确定继续？')) return;
    migrate(o);
    saveDB(o);
    logAct('导入数据库，共 ' + o.users.length + ' 个账号');
    msg = { type: 'ok', text: '数据库已导入：' + o.users.length + ' 个账号（三校区）' };
    const cur = sessionName();
    if (cur && !findUser(cur)) { clearSession(); close_(); }
    applyAll(true);
    renderCard();
  }
  function onResetDB() {
    if (!window.confirm('恢复出厂会清空所有账号、审核记录和默认班级，只保留预置的 17 位教师和审核员。确定继续？')) return;
    saveDB(emptyDB());
    clearSession();
    selUsers.clear();
    close_();
    applyAll(true);
  }
  function doNewUser() {
    const role = (el('nuRole') && el('nuRole').value) || 'teacher';
    const name = (el('nuName').value || '').trim();
    const camp = (el('nuCampus') && el('nuCampus').value) || CAMPUS;
    const subject = (el('nuSubject') && el('nuSubject').value) || '';
    const cls = (el('nuCls') && String(el('nuCls').value || '').trim()) || '';
    let uu = (el('nuUser').value || '').trim();
    const pp = (el('nuPwd').value || '').trim() || DEFAULT_PWD;
    if (!name) { msg = { type: 'err', text: '请填写姓名' }; return renderCard(); }
    if (role === 'homeroom' && !cls) { msg = { type: 'err', text: '请填写/选择班主任所带的班级' }; return renderCard(); }
    if (!uu && role === 'homeroom') uu = homeroomUser(camp, cls);
    if (!uu && role === 'teacher') uu = teacherUser(camp, name);
    if (!uu && role === 'dean') uu = DEAN_USER[camp] || '';
    if (!uu) { msg = { type: 'err', text: '请填写账号' }; return renderCard(); }
    if (!/^[A-Za-z0-9\u4e00-\u9fa5_-]{2,30}$/.test(uu)) {
      msg = { type: 'err', text: '账号只能由中文、字母、数字、- 或 _ 组成（2-30 位）' };
      return renderCard();
    }
    if (findUser(uu) || db.users.some(x => String(x.u).toLowerCase() === uu.toLowerCase())) {
      msg = { type: 'err', text: '账号已存在' }; return renderCard();
    }
    const base = {
      u: uu, name: name, role: role, campus: camp, pwd: pp,
      defaultPwd: pp === DEFAULT_PWD, status: 'active', classes: [], createdAt: nowStr()
    };
    if (role === 'homeroom') {
      base.cls = cls; base.classes = [cls]; base.subject = ''; base.label = uu + '班主任';
      if (!name) base.name = cls + '班主任';
    } else if (role === 'dean') {
      base.subject = ''; base.label = camp + '教务';
    } else {
      base.role = 'teacher'; base.subject = subject; base.mode = 'self'; base.isLeader = false;
    }
    db.users.push(base);
    saveDB();
    logAct('新建' + ROLE_TEXT[role] + '账号 ' + name + '（' + camp + (cls ? ' · ' + cls : '') + '）');
    adminCampus = camp;
    adminRole = role;
    view = 'admin'; adminTab = 'users';
    msg = { type: 'ok', text: '已创建' + ROLE_TEXT[role] + '账号 ' + name + '（' + uu + '，' + camp + '）' };
    renderCard();
  }

  /* ---------------- 初始化 ---------------- */
  function init() {
    db = loadDB();
    if (db && db.__pinyinPurged) {
      delete db.__pinyinPurged;
      saveDB();
    }
    /* 独立打开的校区页：旧版与上传页共用的会话键不再采信；若是有效教师则迁移到校区会话，管理员/失效会话直接丢弃。上传页独立管理台不做此迁移 */
    if (!inIframe() && window.__AUTH_HOST !== 'admin') {
      let old = '';
      try { old = localStorage.getItem(LS_SESSION) || ''; } catch (e) {}
      if (old) {
        const ou = findUser(old);
        const keep = ou && ou.status === 'active' && (ou.role === 'teacher' || ou.role === 'homeroom') && (!ou.campus || ou.campus === CAMPUS);
        if (keep) { try { localStorage.setItem(LS_CAMPUS_SESSION, old); } catch (e) {} }
        try { localStorage.removeItem(LS_SESSION); } catch (e) {}
      }
    }
    /* 会话账号可能已被删除/停用 */
    const n = sessionName();
    if (n && !currentUser()) { clearSession(); }

    const mask = el('authMask');
    if (mask && window.__AUTH_HOST !== 'admin') {
      mask.addEventListener('click', ev => { if (ev.target === mask) close_(); });
      document.addEventListener('keydown', ev => { if (ev.key === 'Escape') close_(); });
    }
    const entry = el('authEntry');
    if (entry) entry.addEventListener('click', () => {
      const u = currentUser();
      msg = null;
      open_(u ? 'profile' : 'login');
    });
    renderEntry();
    applyAll(false);
    /* 拉取仓库共享的账号 / AI 配置并合并到本地，完成后自动重渲染 */
    pullRemote();
    /* 数据可能在本模块加载前就已解析完毕（双击打开走内嵌数据） */
    setTimeout(function () {
      if (typeof state !== 'undefined' && state.classList && state.classList.length) {
        window.__AUTH_LOCK_SIG = null;
        applyAll(true);
      }
    }, 0);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
