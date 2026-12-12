/* 自定义分析：多校区联合查询 + 单次快速查询
 * 模块一：iframe 读取各校区已解析 state，按勾选范围聚合，输出现有六项核心分析。
 * 模块二：本地浏览器解析 xlsx（不调用任何上传接口），输出达标率 / 平均分 / 四线 / 预估目标。
 */
(function (global) {
  'use strict';

  var App = global.AppCore || {};
  var PAGES = {
    '龙泉校区': '龙泉校区.html',
    '星耀校区': '星耀校区.html',
    '睿智校区': '睿智校区.html',
    '廊坊校区': '廊坊校区.html'
  };

  /* 四线分数线（与校区页一致） */
  var LINE_MAP = {
    '1类': { control: 330, public: 376, private: 330, estimate: 380 },
    '2类': { control: 291, public: 504, private: 291, estimate: 341 },
    '3类': { control: 309, public: 502, private: 309, estimate: 359 },
    '4类': { control: 336, public: 393, private: 336, estimate: 386 },
    '5类': { control: 333, public: 414, private: 333, estimate: 383 },
    '6类': { control: 345, public: 405, private: 345, estimate: 395 },
    '7类': { control: 273, public: 499, private: 273, estimate: 323 },
    '8类': { control: 349, public: 404, private: 349, estimate: 399 },
    '9类': { control: 349, public: 476, private: 349, estimate: 399 },
    '10类': { control: 308, public: 462, private: 308, estimate: 358 }
  };
  var CN_TYPE_MAP = { '一类': '1类', '二类': '2类', '三类': '3类', '四类': '4类', '五类': '5类', '六类': '6类', '七类': '7类', '八类': '8类', '九类': '9类', '十类': '10类' };

  var catalog = {};          // campus -> { state, classNames:[], exams:[] }
  var jointPool = [];        // 模块一聚合后的成绩行
  var quickPool = null;       // 模块二聚合后的成绩行
  var resTab = { joint: 'avg', quick: 'avg' };

  /* ---------- 基础工具 ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }
  function trim(s) { return String(s == null ? '' : s).trim(); }
  function num(v) { var n = parseFloat(v); return isNaN(n) ? null : n; }
  function avg(arr) {
    var xs = arr.filter(function (x) { return x != null; });
    if (!xs.length) return null;
    return Math.round(xs.reduce(function (a, b) { return a + b; }, 0) / xs.length * 10) / 10;
  }
  function pct(part, total) {
    if (!total) return '—';
    return Math.round(part / total * 1000) / 10 + '%';
  }
  function lineType(cls) {
    for (var k in LINE_MAP) if (cls.indexOf(k) >= 0) return k;
    for (var cn in CN_TYPE_MAP) if (cls.indexOf(cn) >= 0) return CN_TYPE_MAP[cn];
    return null;
  }
  function catKeyFromClass(cls) {
    var m = String(cls).match(/(\d+)\s*类/);
    if (!m) return null;
    var id = String(parseInt(m[1], 10));
    return (global.DANZHAO_DATA_2026 && global.DANZHAO_DATA_2026[id]) ? id : null;
  }
  function catLabel(cid) {
    var c = global.DANZHAO_DATA_2026 && global.DANZHAO_DATA_2026[cid];
    return c ? (c.fullName || ('第' + cid + '类')) : ('第' + cid + '类');
  }
  function catList() {
    if (!global.DANZHAO_DATA_2026) return [];
    return Object.keys(global.DANZHAO_DATA_2026).sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
  }
  function isMetaKey(k) { return /总分|总成绩|合计|排名|班名|级名|名次|考号|姓名/.test(k); }

  function totalOf(scores) {
    if (scores['总分'] != null) return scores['总分'];
    if (scores['职测总分'] != null) return scores['职测总分'];
    var sum = 0, has = false;
    Object.keys(scores).forEach(function (k) {
      if (isMetaKey(k)) return;
      if (scores[k] != null) { sum += scores[k]; has = true; }
    });
    return has ? Math.round(sum * 10) / 10 : null;
  }
  function subjectsOf(rows) {
    var set = [], order = App.SUBJECT_ORDER || [];
    rows.forEach(function (r) {
      Object.keys(r.scores).forEach(function (k) {
        if (!isMetaKey(k) && r.scores[k] != null && set.indexOf(k) < 0) set.push(k);
      });
    });
    set.sort(function (a, b) {
      var ia = order.indexOf(a), ib = order.indexOf(b);
      if (ia < 0) ia = 99; if (ib < 0) ib = 99;
      return ia - ib;
    });
    return set;
  }

  /* ---------- 校区数据读取（隐藏 iframe，取到即销毁，避免重页面长期占用） ---------- */
  var frameHost = null;
  function ensureHost() {
    if (frameHost) return frameHost;
    frameHost = document.createElement('div');
    frameHost.style.cssText = 'position:fixed;width:0;height:0;overflow:hidden;left:-9999px;top:0';
    document.body.appendChild(frameHost);
    return frameHost;
  }
  function destroyFrame(iframe) {
    try { if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe); } catch (e) {}
  }
  function loadCampusState(campus) {
    if (catalog[campus]) return Promise.resolve(catalog[campus]);
    return new Promise(function (resolve) {
      var page = PAGES[campus];
      if (!page) { catalog[campus] = null; resolve(null); return; }
      var iframe = document.createElement('iframe');
      iframe.style.cssText = 'width:1200px;height:900px;border:0;position:fixed;left:-10000px;top:0;visibility:hidden';
      iframe.src = page;
      ensureHost().appendChild(iframe);
      var started = Date.now();
      var loadedAt = 0;
      var done = false;
      function finish(cat) {
        if (done) return;
        done = true;
        clearInterval(timer);
        destroyFrame(iframe);
        catalog[campus] = cat;
        resolve(cat);
      }
      iframe.addEventListener('load', function () { loadedAt = Date.now(); });
      var timer = setInterval(function () {
        var w = iframe.contentWindow;
        var st = w && w.state;
        var clsN = st && st.classes ? Object.keys(st.classes).length : 0;
        var exN = st && st.examList ? st.examList.length : 0;
        if (st && (clsN > 0 || exN > 0)) {
          finish({ state: st, classNames: Object.keys(st.classes || {}), exams: st.examList.slice() });
          return;
        }
        /* 页面已加载且短时间内仍无成绩（占位校区），直接判空，不空等 */
        var settled = loadedAt && (Date.now() - loadedAt > 1500);
        if ((settled && st) || Date.now() - started > 20000) { finish(null); }
      }, 300);
    });
  }

  /* 顺序加载，避免多个重校区页同时解析导致卡顿 */
  function loadAllCampuses() {
    var names = Object.keys(PAGES);
    var chain = Promise.resolve();
    names.forEach(function (name) {
      chain = chain.then(function () { return loadCampusState(name); });
    });
    return chain;
  }

  /* ---------- 模块一：筛选与聚合 ---------- */
  function readChecked(selector) {
    return Array.prototype.slice.call(document.querySelectorAll(selector + ':checked')).map(function (el) { return el.value; });
  }
  function jointSelected() {
    var campuses = [];
    document.querySelectorAll('#jointCampusList .campus-group').forEach(function (g) {
      var campus = g.getAttribute('data-campus');
      var campusOn = g.querySelector('.campus-head input').checked;
      var cls = Array.prototype.slice.call(g.querySelectorAll('.cls-list input:checked')).map(function (i) { return i.value; });
      var exams = Array.prototype.slice.call(g.querySelectorAll('.exam-list input:checked')).map(function (i) { return i.value; });
      campuses.push({ campus: campus, campusOn: campusOn, cls: cls, exams: exams });
    });
    var cats = readChecked('#jointGoalCats input');
    return { campuses: campuses, cats: cats };
  }

  function buildJointPool(sel) {
    var rows = [];
    sel.campuses.forEach(function (cg) {
      if (!cg.campusOn || !cg.cls.length || !cg.exams.length || !catalog[cg.campus]) return;
      var st = catalog[cg.campus].state;
      cg.cls.forEach(function (cls) {
        var classObj = st.classes[cls];
        if (!classObj || !classObj.students) return;
        Object.keys(classObj.students).forEach(function (name) {
          var stu = classObj.students[name];
          cg.exams.forEach(function (exam) {
            var row = stu && stu[exam];
            if (!row || typeof row !== 'object') return;
            var scores = {};
            Object.keys(row).forEach(function (k) {
              if (isMetaKey(k) && !/^(总分|职测总分)$/.test(k)) return;
              var v = num(row[k]);
              if (v != null) scores[k] = v;
            });
            if (!Object.keys(scores).length) return;
            rows.push({ campus: cg.campus, cls: cls, name: name, exam: exam, scores: scores, total: totalOf(scores), totalMax: null });
          });
        });
      });
    });
    assignRank(rows);
    return rows;
  }

  /* 汇总各校区已勾选考试，保持目录顺序 */
  function unionSelectedExams(sel) {
    var order = [];
    Object.keys(catalog).forEach(function (c) {
      if (!catalog[c]) return;
      catalog[c].exams.forEach(function (e) { if (order.indexOf(e) < 0) order.push(e); });
    });
    var picked = {};
    sel.campuses.forEach(function (cg) { cg.exams.forEach(function (e) { picked[e] = 1; }); });
    return order.filter(function (e) { return picked[e]; });
  }

  function assignRank(rows) {
    var groups = {};
    rows.forEach(function (r) {
      var key = r.campus + '|' + r.cls + '|' + r.exam;
      (groups[key] = groups[key] || []).push(r);
    });
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      g.sort(function (a, b) { return (b.total || 0) - (a.total || 0); });
      var n = g.length;
      g.forEach(function (r, i) {
        if (r.rank != null) { r.n = r.n || n; return; }
        if (i > 0 && g[i - 1].total === r.total) { r.rank = g[i - 1].rank; } else { r.rank = i + 1; }
        r.n = n;
      });
    });
  }

  /* ---------- 成绩行：取每人最新一次 ---------- */
  function latestPerStudent(rows, exams) {
    var order = {};
    exams.forEach(function (e, i) { order[e] = i; });
    var map = {};
    rows.forEach(function (r) {
      var key = r.campus + '|' + r.cls + '|' + r.name;
      if (!map[key] || (order[r.exam] || -1) > (order[map[key].exam] || -1)) map[key] = r;
    });
    return Object.keys(map).map(function (k) { return map[k]; });
  }

  /* ---------- 六项分析渲染 ---------- */
  function fmtCell(v) { return v == null ? '—' : esc(v); }

  function renderAvg(rows, exams) {
    var subs = subjectsOf(rows);
    var head = '<tr><th>考试</th>' + subs.map(function (s) { return '<th>' + esc(s) + '</th>'; }).join('') + '<th>总分</th></tr>';
    var body = exams.map(function (exam) {
      var er = rows.filter(function (r) { return r.exam === exam; });
      var tds = subs.map(function (s) {
        var v = avg(er.map(function (r) { return r.scores[s]; }));
        return '<td>' + fmtCell(v) + '</td>';
      }).join('');
      var tv = avg(er.map(function (r) { return r.total; }));
      return '<tr><td class="l"><b>' + esc(exam) + '</b></td>' + tds + '<td class="total-cell">' + fmtCell(tv) + '</td></tr>';
    }).join('');
    return '<div class="table-wrap"><table class="grid"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
      '<div class="note">各科目为所选范围内对应考试的平均分；总分取各生总分直接平均。</div>';
  }

  function renderSubject(rows, exams) {
    var latest = latestPerStudent(rows, exams);
    var subs = subjectsOf(latest);
    var head = '<tr><th>学生</th><th>校区 / 班级</th>' + subs.map(function (s) { return '<th>' + esc(s) + '</th>'; }).join('') + '<th>总分</th></tr>';
    var body = latest.map(function (r) {
      var tds = subs.map(function (s) { return '<td>' + fmtCell(r.scores[s]) + '</td>'; }).join('');
      return '<tr><td class="l">' + esc(r.name) + '</td><td class="l">' + esc(r.campus) + ' · ' + esc(r.cls) + '</td>' + tds + '<td class="total-cell">' + fmtCell(r.total) + '</td></tr>';
    }).join('');
    var avgRow = '<tr class="avg-row"><td class="l">平均</td><td class="l">—</td>' + subs.map(function (s) {
      return '<td>' + fmtCell(avg(latest.map(function (r) { return r.scores[s]; }))) + '</td>';
    }).join('') + '<td>' + fmtCell(avg(latest.map(function (r) { return r.total; }))) + '</td></tr>';
    return '<div class="table-wrap"><table class="grid"><thead>' + head + '</thead><tbody>' + body + avgRow + '</tbody></table></div>' +
      '<div class="note">基于所选范围内每位学生最新一次考试成绩。</div>';
  }

  function renderTrend(rows, exams) {
    var map = {};
    rows.forEach(function (r) {
      var key = r.campus + '|' + r.cls + '|' + r.name;
      (map[key] = map[key] || []).push(r);
    });
    var keys = Object.keys(map);
    var head = '<tr><th>学生</th><th>校区 / 班级</th>' + exams.map(function (e) { return '<th>' + esc(e) + '</th>'; }).join('') + '<th>首末变化</th></tr>';
    var body = keys.map(function (k) {
      var rs = map[k].sort(function (a, b) { return exams.indexOf(a.exam) - exams.indexOf(b.exam); });
      var byExam = {};
      rs.forEach(function (r) { byExam[r.exam] = r; });
      var tds = exams.map(function (e) {
        var r = byExam[e];
        return '<td>' + (r ? fmtCell(r.total) : '<span class="muted">—</span>') + '</td>';
      }).join('');
      var first = rs[0], last = rs[rs.length - 1];
      var delta = (first && last && first.total != null && last.total != null) ? Math.round((last.total - first.total) * 10) / 10 : null;
      var badge = delta == null ? '<span class="muted">—</span>'
        : delta > 0 ? '<span class="good">▲ +' + delta + '</span>'
        : delta < 0 ? '<span class="bad">▼ ' + delta + '</span>' : '<span class="muted">持平</span>';
      var rep = rs[0];
      return '<tr><td class="l">' + esc(rep.name) + '</td><td class="l">' + esc(rep.campus) + ' · ' + esc(rep.cls) + '</td>' + tds + '<td>' + badge + '</td></tr>';
    }).join('');
    return '<div class="table-wrap"><table class="grid"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
  }

  function renderPass(rows, exams, minPct, stdPct) {
    var subs = subjectsOf(rows);
    var full = {};
    subs.forEach(function (s) {
      var mx = null;
      rows.forEach(function (r) { if (r.scores[s] != null && (mx == null || r.scores[s] > mx)) mx = r.scores[s]; });
      full[s] = mx || 100;
    });
    var head = '<tr><th>考试</th><th>科目</th><th>参考人数</th><th>最低达标（≥' + minPct + '%）</th><th>标准达标（≥' + stdPct + '%）</th></tr>';
    var body = [];
    exams.forEach(function (exam) {
      var er = rows.filter(function (r) { return r.exam === exam; });
      subs.forEach(function (s) {
        var valid = er.filter(function (r) { return r.scores[s] != null; });
        if (!valid.length) return;
        var fullMark = full[s];
        var minLine = Math.round(fullMark * minPct / 100 * 10) / 10;
        var stdLine = Math.round(fullMark * stdPct / 100 * 10) / 10;
        var minOk = valid.filter(function (r) { return r.scores[s] >= minLine; }).length;
        var stdOk = valid.filter(function (r) { return r.scores[s] >= stdLine; }).length;
        body.push('<tr><td class="l">' + esc(exam) + '</td><td>' + esc(s) + '</td><td>' + valid.length + '</td>' +
          '<td>' + minOk + ' 人 / ' + pct(minOk, valid.length) + '<br><span class="muted">线 ' + minLine + '</span></td>' +
          '<td>' + stdOk + ' 人 / ' + pct(stdOk, valid.length) + '<br><span class="muted">线 ' + stdLine + '</span></td></tr>');
      });
    });
    return '<div class="table-wrap"><table class="grid"><thead>' + head + '</thead><tbody>' + (body.join('') || '<tr><td colspan="5" class="empty">暂无成绩</td></tr>') + '</tbody></table></div>' +
      '<div class="note">满分为所选范围内该科目出现的最高分估算；如与试卷满分不一致，可在上方调整达标占比。</div>';
  }

  function renderFourLine(rows, exams) {
    var latest = latestPerStudent(rows, exams);
    var defs = [
      ['control', '控制线', 'red'],
      ['private', '民办线', 'amber'],
      ['public', '公办线', 'green'],
      ['estimate', '预估线', 'indigo']
    ];
    var head = '<tr><th>学生</th><th>班级</th><th>大类</th><th>总分</th>' + defs.map(function (d) { return '<th>' + d[1] + '</th>'; }).join('') + '</tr>';
    var stat = {};
    defs.forEach(function (d) { stat[d[0]] = { ok: 0, total: 0 }; });
    var body = latest.map(function (r) {
      var lt = lineType(r.cls);
      var line = lt ? LINE_MAP[lt] : null;
      var tds = defs.map(function (d) {
        if (!line || r.total == null) { stat[d[0]].total++; return '<td><span class="muted">—</span></td>'; }
        stat[d[0]].total++;
        var ok = r.total >= line[d[0]];
        if (ok) stat[d[0]].ok++;
        return '<td><span class="tag ' + (ok ? d[2] : 'gray') + '">' + (ok ? '达标 ' + line[d[0]] : '未达 ' + line[d[0]]) + '</span></td>';
      });
      return '<tr><td class="l">' + esc(r.name) + '</td><td class="l">' + esc(r.cls) + '</td><td>' + (lt ? esc(lt) : '<span class="muted">未识别</span>') + '</td><td class="total-cell">' + fmtCell(r.total) + '</td>' + tds.join('') + '</tr>';
    }).join('');
    var sum = defs.map(function (d) {
      var s = stat[d[0]];
      return '<div class="stat-chip"><div class="k">' + d[1] + '</div><div class="v">' + s.ok + ' / ' + s.total + ' · ' + pct(s.ok, s.total) + '</div></div>';
    }).join('');
    return '<div class="summary-bar">' + sum + '</div><div class="table-wrap"><table class="grid"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
  }

  function projection(r, cid) {
    if (!cid || r.rank == null || r.total == null || !global.DANZHAO_DATA_2026[cid]) return null;
    try { return App.buildProjection(cid, r.rank, r.n, r.total, r.totalMax); } catch (e) { return null; }
  }

  function renderGoals(rows, exams, chosenCats) {
    var latest = latestPerStudent(rows, exams);
    var cats = chosenCats.length ? chosenCats : catList().filter(function (cid) { return catKeyFromClass(latest.map(function (r) { return r.cls; }).join(' ')); });
    if (!cats.length) cats = catList();
    var head = '<tr><th>学生</th><th>班级</th><th>总分</th><th>班排</th>' +
      cats.map(function (c) { return '<th>' + esc(catLabel(c)) + ' 预估可达</th>'; }).join('') + '</tr>';
    var summary = cats.map(function (c) {
      var pub = 0, pri = 0, none = 0;
      latest.forEach(function (r) {
        var p = projection(r, c);
        if (!p || !p.school) none++;
        else if (p.reachablePublic) pub++;
        else if (p.reachablePrivate) pri++;
        else none++;
      });
      return '<div class="stat-chip"><div class="k">' + esc(catLabel(c)) + '</div><div class="v">' + pub + ' 公办 / ' + pri + ' 民办 / ' + none + ' 未达线</div></div>';
    }).join('');
    var body = latest.map(function (r) {
      var tds = cats.map(function (c) {
        var p = projection(r, c);
        if (!p || !p.school) return '<td><span class="muted">未达线</span></td>';
        var nature = p.school.nature === '公办' ? 'green' : p.school.nature === '民办' ? 'amber' : 'gray';
        return '<td class="l"><span class="tag ' + nature + '">' + esc(p.school.nature || '—') + '</span> ' + esc(p.school.name) + '<br><span class="muted">最低 ' + p.school.minScore + ' 分 / 第 ' + (p.school.rank || '—') + ' 位</span></td>';
      }).join('');
      return '<tr><td class="l">' + esc(r.name) + '</td><td class="l">' + esc(r.cls) + '</td><td class="total-cell">' + fmtCell(r.total) + '</td><td>' + (r.rank != null ? r.rank + ' / ' + r.n : '—') + '</td>' + tds + '</tr>';
    }).join('');
    return '<div class="summary-bar">' + summary + '</div><div class="table-wrap"><table class="grid"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
      '<div class="note">预估位次按班级排名折合全省位次；所选大类可在上方筛选区单独调整。</div>';
  }

  var TABS = [
    ['avg', '历次平均分汇总'],
    ['subject', '单科成绩汇总'],
    ['trend', '个人成绩变化'],
    ['pass', '周测达标率'],
    ['fourline', '总分四线达标率'],
    ['goals', '预估学习目标']
  ];

  function renderResult(containerId, pool, exams, opts) {
    var box = document.getElementById(containerId);
    if (!pool.length) { box.innerHTML = '<div class="card"><div class="empty">当前范围没有可分析的成绩，请检查校区 / 班级 / 考试是否勾选。</div></div>'; return; }
    var minPct = num(opts.minPct) || 60, stdPct = num(opts.stdPct) || 80;
    var tab = resTab[opts.ctx];
    var headTabs = TABS.map(function (t) {
      return '<button type="button" class="res-tab' + (t[0] === tab ? ' active' : '') + '" data-tab="' + t[0] + '" data-ctx="' + opts.ctx + '">' + t[1] + '</button>';
    }).join('');
    var panel = '';
    if (tab === 'avg') panel = renderAvg(pool, exams);
    else if (tab === 'subject') panel = renderSubject(pool, exams);
    else if (tab === 'trend') panel = renderTrend(pool, exams);
    else if (tab === 'pass') panel = renderPass(pool, exams, minPct, stdPct);
    else if (tab === 'fourline') panel = renderFourLine(pool, exams);
    else if (tab === 'goals') panel = renderGoals(pool, exams, opts.cats || []);

    var campusCount = {}, clsCount = {}, stuSet = {};
    pool.forEach(function (r) { campusCount[r.campus] = 1; clsCount[r.cls] = 1; stuSet[r.campus + '|' + r.cls + '|' + r.name] = 1; });
    var summary = '<div class="summary-bar">' +
      '<div class="stat-chip"><div class="k">纳入校区</div><div class="v">' + Object.keys(campusCount).length + '</div></div>' +
      '<div class="stat-chip"><div class="k">纳入班级</div><div class="v">' + Object.keys(clsCount).length + '</div></div>' +
      '<div class="stat-chip"><div class="k">学生人数</div><div class="v">' + Object.keys(stuSet).length + '</div></div>' +
      '<div class="stat-chip"><div class="k">考试次数</div><div class="v">' + exams.length + '</div></div>' +
      '</div>';
    box.innerHTML = '<div class="card">' + summary + '<div class="res-tabs">' + headTabs + '</div><div class="res-body">' + panel + '</div></div>';
  }

  /* ---------- 模块一 UI ---------- */
  function buildJointFilters() {
    var list = document.getElementById('jointCampusList');
    list.innerHTML = '';
    Object.keys(PAGES).forEach(function (campus) {
      var cat = catalog[campus];
      if (!cat) return;
      var group = document.createElement('div');
      group.className = 'campus-group';
      group.setAttribute('data-campus', campus);
      var classes = cat.classNames;
      var clsHtml = classes.map(function (cls) {
        return '<label class="chip"><input type="checkbox" value="' + esc(cls) + '" checked> ' + esc(cls) + '</label>';
      }).join('');
      var examHtml = cat.exams.map(function (e) {
        return '<label class="chip"><input type="checkbox" value="' + esc(e) + '" checked> ' + esc(e) + '</label>';
      }).join('');
      group.innerHTML = '<div class="campus-head"><input type="checkbox" class="campus-check" checked> <span>' + esc(campus) + '</span><span class="muted" style="font-weight:500">（' + classes.length + ' 班 · ' + cat.exams.length + ' 次考试）</span></div>' +
        '<div class="cls-list">' + (clsHtml || '<span class="muted">暂无班级</span>') + '</div>' +
        '<div class="exam-list"><span class="exam-label">考试：</span>' + (examHtml || '<span class="muted">暂无考试记录</span>') + '</div>';
      list.appendChild(group);
    });

    var catBox = document.getElementById('jointGoalCats');
    catBox.innerHTML = catList().map(function (c) {
      return '<label class="chip"><input type="checkbox" value="' + esc(c) + '"> ' + esc(catLabel(c)) + '</label>';
    }).join('');
  }

  function jointRun() {
    var sel = jointSelected();
    var hasAny = sel.campuses.some(function (cg) { return cg.campusOn && cg.cls.length && cg.exams.length; });
    if (!hasAny) { alert('请至少勾选一个校区，且勾选其班级与考试时间。'); return; }
    jointPool = buildJointPool(sel);
    var exams = unionSelectedExams(sel);
    renderResult('jointResult', jointPool, exams, { ctx: 'joint', cats: sel.cats, minPct: document.getElementById('jointMinPct').value, stdPct: document.getElementById('jointStdPct').value });
  }

  /* ---------- 模块二：本地文件解析 ---------- */
  function buildQuickPool(wb, overrideCat) {
    var out = [];
    var gd = App.parseGradeWorkbook(wb);
    (gd.classes || []).forEach(function (c) {
      var cid = overrideCat && overrideCat !== 'auto' ? overrideCat : (c.cid || catKeyFromClass(c.name));
      c.exams.forEach(function (ex) {
        ex.students.forEach(function (st) {
          var scores = {};
          Object.keys(st.scores).forEach(function (k) {
            var v = st.scores[k] && st.scores[k].v;
            if (v != null) scores[k] = num(v);
          });
          if (!Object.keys(scores).length) return;
          out.push({ campus: '本地文件', cls: c.name, name: st.name, no: st.no, exam: ex.label, scores: scores, total: totalOf(scores), totalMax: ex.totalMax, rank: st.rank, n: st.n, cid: cid });
        });
      });
    });
    assignRank(out);
    return out;
  }

  function quickRun() {
    if (!quickPool) { alert('请先选择要分析的成绩文件。'); return; }
    var cat = document.getElementById('quickCat').value;
    var exams = [];
    quickPool.forEach(function (r) { if (exams.indexOf(r.exam) < 0) exams.push(r.exam); });
    renderResult('quickResult', quickPool, exams, {
      ctx: 'quick',
      cats: cat && cat !== 'auto' ? [cat] : [],
      minPct: document.getElementById('quickMinPct').value,
      stdPct: document.getElementById('quickStdPct').value
    });
  }

  /* ---------- 事件绑定 ---------- */
  function init() {
    /* 模块切换 */
    document.getElementById('modTabs').addEventListener('click', function (e) {
      var btn = e.target.closest('.mod-tab');
      if (!btn) return;
      document.querySelectorAll('.mod-tab').forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active');
      var mod = btn.getAttribute('data-mod');
      document.getElementById('panelJoint').style.display = mod === 'joint' ? '' : 'none';
      document.getElementById('panelQuick').style.display = mod === 'quick' ? '' : 'none';
    });

    /* 结果页签（事件委托） */
    document.addEventListener('click', function (e) {
      var tab = e.target.closest('.res-tab');
      if (!tab) return;
      resTab[tab.getAttribute('data-ctx')] = tab.getAttribute('data-tab');
      var ctx = tab.getAttribute('data-ctx');
      if (ctx === 'joint') jointRun(); else quickRun();
    });

    /* 联合筛选快捷按钮 */
    document.getElementById('jointAllCls').addEventListener('click', function () {
      document.querySelectorAll('#jointCampusList .cls-list input').forEach(function (i) { i.checked = true; });
    });
    document.getElementById('jointNoneCls').addEventListener('click', function () {
      document.querySelectorAll('#jointCampusList .cls-list input').forEach(function (i) { i.checked = false; });
    });
    document.getElementById('jointAllExam').addEventListener('click', function () {
      document.querySelectorAll('#jointCampusList .exam-list input').forEach(function (i) { i.checked = true; });
    });
    document.getElementById('jointNoneExam').addEventListener('click', function () {
      document.querySelectorAll('#jointCampusList .exam-list input').forEach(function (i) { i.checked = false; });
    });
    document.getElementById('jointCampusList').addEventListener('change', function (e) {
      if (e.target.classList.contains('campus-check')) {
        var g = e.target.closest('.campus-group');
        g.querySelectorAll('.cls-list input').forEach(function (i) { i.checked = e.target.checked; });
        g.querySelectorAll('.exam-list input').forEach(function (i) { i.checked = e.target.checked; });
      }
    });
    document.getElementById('jointReset').addEventListener('click', function () {
      document.querySelectorAll('#jointCampusList input, #jointGoalCats input').forEach(function (i) { i.checked = false; });
      document.getElementById('jointResult').innerHTML = '';
    });
    document.getElementById('jointRun').addEventListener('click', jointRun);

    /* 快速查询文件选择 */
    var drop = document.getElementById('quickDrop');
    var input = document.getElementById('quickFile');
    var nameBox = document.getElementById('quickFileName');
    function handleFile(file) {
      if (!file) return;
      if (!/\.xlsx$/i.test(file.name)) { alert('仅支持 .xlsx 格式文件。'); return; }
      var reader = new FileReader();
      reader.onload = function (ev) {
        try {
          var wb = XLSX.read(ev.target.result, { type: 'array' });
          var cat = document.getElementById('quickCat').value;
          quickPool = buildQuickPool(wb, cat);
          nameBox.textContent = '已读取：' + file.name + '（' + quickPool.length + ' 条成绩记录）';
          document.getElementById('quickRun').disabled = !quickPool.length;
          document.getElementById('quickResult').innerHTML = '';
        } catch (err) {
          alert('文件解析失败：' + (err && err.message ? err.message : err));
        }
      };
      reader.readAsArrayBuffer(file);
    }
    drop.addEventListener('click', function () { input.click(); });
    input.addEventListener('change', function () { handleFile(input.files[0]); });
    ['dragover', 'dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) {
        e.preventDefault();
        if (ev === 'dragover') drop.classList.add('hover');
        else drop.classList.remove('hover');
        if (ev === 'drop' && e.dataTransfer && e.dataTransfer.files) handleFile(e.dataTransfer.files[0]);
      });
    });

    /* 大类下拉 */
    var catSel = document.getElementById('quickCat');
    var opts = '<option value="auto">自动匹配（按班级名识别大类）</option>';
    opts += catList().map(function (c) { return '<option value="' + esc(c) + '">' + esc(catLabel(c)) + '</option>'; }).join('');
    catSel.innerHTML = opts;
    catSel.addEventListener('change', function () {
      if (quickPool) {
        var cat = catSel.value;
        quickPool.forEach(function (r) { r.cid = cat && cat !== 'auto' ? cat : (r.cid || catKeyFromClass(r.cls)); });
      }
    });
    document.getElementById('quickRun').addEventListener('click', quickRun);

    /* 顺序加载各校区 state（单个失败不阻塞整体），完成后渲染筛选区 */
    loadAllCampuses().then(function () {
      buildJointFilters();
      var empty = document.getElementById('jointCampusList');
      if (!empty.querySelector('.campus-group')) {
        empty.innerHTML = '<div class="empty">各校区成绩暂未加载成功，请检查网络后刷新重试。</div>';
      }
    }).catch(function (e) {
      console.error('自定义分析：校区数据加载失败', e);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  global.CustomAnalysis = { run: { joint: jointRun, quick: quickRun } };
})(window);
