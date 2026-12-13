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

  /* ---------- 聚合辅助（对齐原页面口径） ---------- */
  function clsLabel(r) { return r.campus && r.campus !== '本地文件' ? r.campus + ' · ' + r.cls : r.cls; }
  function groupByCls(rows) {
    var m = {};
    rows.forEach(function (r) {
      var g = m[r.cls] = m[r.cls] || { campus: r.campus, exams: {} };
      (g.exams[r.exam] = g.exams[r.exam] || []).push(r);
    });
    return m;
  }
  function maxScore(list, sub) {
    var mx = null;
    list.forEach(function (r) { var v = r.scores[sub]; if (v != null && (mx == null || v > mx)) mx = v; });
    return mx;
  }
  function validVals(list, sub) { return list.map(function (r) { return r.scores[sub]; }).filter(function (v) { return v != null; }); }
  function fmtDelta(v) { return v == null ? '—' : (v > 0 ? '▲ +' + v : v < 0 ? '▼ ' + v : '持平'); }
  var uiState = { joint: {}, quick: {} };
  var lastPool = {}, lastExams = {}, lastOpts = {};

  /* ---------- 与龙泉同源的渲染辅助 ---------- */
  var charts = [];
  var pendingCharts = [];
  function destroyCharts() { charts.forEach(function (c) { try { c.destroy(); } catch (e) {} }); charts = []; pendingCharts = []; pendingGrids = []; }
  function flushCharts() {
    pendingCharts.forEach(function (sp) { makeLineChart(sp.id, sp.labels, sp.datasets); });
    pendingCharts = [];
  }
  function pctRate(f) { return f == null ? '—' : Math.round(f * 1000) / 10 + '%'; }
  function rateCls(r) { if (r == null) return ''; if (r >= 0.7) return 'rate-good'; if (r >= 0.45) return 'rate-mid'; return 'rate-low'; }
  function metric(label, value, cls) {
    return '<div class="analysis-metric"><div class="analysis-metric-label">' + esc(label) + '</div>' +
      '<div class="analysis-metric-value ' + (cls || '') + '">' + value + '</div></div>';
  }
  function analysisPanel(sections) {
    if (!sections || !sections.length) return '';
    var html = '<div class="analysis-panel"><div class="analysis-panel-title">综合分析总结<span class="tip">教学洞察</span></div>';
    sections.forEach(function (sec) {
      if (!sec) return;
      var hasItems = sec.items && sec.items.length;
      var hasParas = sec.paras && sec.paras.filter(Boolean).length;
      if (!hasItems && !hasParas) return;
      html += '<div class="analysis-section">';
      if (sec.title) html += '<div class="analysis-section-title">' + sec.title + '</div>';
      if (hasItems) html += '<div class="analysis-grid">' + sec.items.map(function (it) {
        var tipAttr = it.tipItems && it.tipItems.length
          ? ' data-tip-title="' + esc(it.label) + '" data-tip-items=\'' + JSON.stringify(it.tipItems).replace(/'/g, '&#39;') + '\''
          : '';
        return '<div class="analysis-metric"' + tipAttr + '><div class="analysis-metric-label">' + esc(it.label) + '</div>' +
          '<div class="analysis-metric-value ' + (it.cls || '') + '">' + it.value + '</div></div>';
      }).join('') + '</div>';
      if (hasParas) html += '<div class="analysis-text">' + sec.paras.filter(Boolean).map(function (p) { return '<p>' + p + '</p>'; }).join('') + '</div>';
      html += '</div>';
    });
    return html + '</div>';
  }
  /* ---------- 悬浮名单提示（对齐龙泉 attachHover / bindHoverTips） ---------- */
  function ensureHoverTip() {
    var tip = document.getElementById('hoverTip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'hoverTip';
      tip.className = 'hover-tip';
      document.body.appendChild(tip);
    }
    return tip;
  }
  function positionTip(e) {
    var tip = ensureHoverTip(), pad = 14;
    var x = e.clientX + pad, y = e.clientY + pad;
    var rect = tip.getBoundingClientRect();
    if (x + rect.width > window.innerWidth - 8) x = e.clientX - rect.width - pad;
    if (y + rect.height > window.innerHeight - 8) y = e.clientY - rect.height - pad;
    tip.style.left = Math.max(6, x) + 'px';
    tip.style.top = Math.max(6, y) + 'px';
  }
  function attachHover(el, title, items) {
    if (!el) return;
    el.addEventListener('mouseenter', function (e) {
      var tip = ensureHoverTip();
      var html = '<div class="hover-tip-title">' + esc(title) + '</div>';
      if (!items || !items.length) html += '<div class="hover-tip-empty">无相关数据</div>';
      else items.forEach(function (it) {
        var cls = 'hover-tip-item';
        if (it.tone === 'good') cls += ' good';
        else if (it.tone === 'bad') cls += ' bad';
        html += '<div class="' + cls + '"><span class="nm">' + esc(it.name) + '</span><span class="val">' + (it.value != null ? esc(it.value) : '') + '</span></div>';
      });
      tip.innerHTML = html;
      tip.classList.add('show');
      positionTip(e);
    });
    el.addEventListener('mousemove', positionTip);
    el.addEventListener('mouseleave', function () { ensureHoverTip().classList.remove('show'); });
  }
  function bindHoverTips() {
    document.querySelectorAll('[data-tip-title]').forEach(function (el) {
      if (el.dataset.tipBound) return;
      el.dataset.tipBound = '1';
      var items = [];
      try { items = JSON.parse(el.dataset.tipItems || '[]'); } catch (e) {}
      attachHover(el, el.dataset.tipTitle, items);
    });
  }
  function makeLineChart(id, labels, datasets) {
    var canvas = document.getElementById(id);
    if (!canvas || typeof Chart === 'undefined') return null;
    var ds = datasets.map(function (d) {
      return Object.assign({}, d, { borderWidth: d.borderWidth || 2, pointRadius: d.pointRadius != null ? d.pointRadius : 3, pointHoverRadius: 5 });
    });
    var ch = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: { labels: labels, datasets: ds },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 320 },
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 6, right: 6, bottom: 2 } },
        plugins: { legend: { display: ds.length > 1, position: 'bottom', labels: { boxWidth: 12, boxHeight: 8, font: { size: 10 }, padding: 6, usePointStyle: true, pointStyle: 'line' } }, tooltip: { mode: 'index', intersect: false, padding: 8 } },
        scales: { x: { grid: { display: false }, ticks: { font: { size: 10 }, maxRotation: 45, autoSkip: true, maxTicksLimit: 8 } }, y: { beginAtZero: false, grace: '10%', ticks: { font: { size: 10 } } } }
      }
    });
    charts.push(ch);
    return ch;
  }
  var CHART_COLORS = ['#4f46e5', '#06b6d4', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#65a30d', '#e11d48', '#6366f1'];
  function chipBlock(label, chips) {
    return '<div class="summary-chip-block"><div class="sum-row-label">' + esc(label) + '</div><div class="summary-chips">' +
      chips.map(function (c) { return '<span class="sum-chip"><i>' + esc(c[0]) + '</i><b class="' + (c[2] || '') + '">' + c[1] + '</b></span>'; }).join('') + '</div></div>';
  }
  function computeStreaks(scores) {
    var n = scores.length, up = new Array(n).fill(false), down = new Array(n).fill(false), cu = 0, cd = 0;
    for (var i = 0; i < n; i++) {
      if (i === 0 || scores[i] == null || scores[i - 1] == null) { cu = 0; cd = 0; }
      else if (scores[i] > scores[i - 1]) { cu++; cd = 0; }
      else if (scores[i] < scores[i - 1]) { cd++; cu = 0; }
      else { cu = 0; cd = 0; }
      up[i] = cu >= 3; down[i] = cd >= 3;
    }
    return { up: up, down: down };
  }
  var gridSortState = {};
  var pendingGrids = [];
  function renderGridTable(cols, rows, wrapId, sortKey) {
    var wrap = document.getElementById(wrapId);
    if (!wrap) return;
    var st = gridSortState[sortKey] || (gridSortState[sortKey] = { col: -1, asc: true });
    var sorted = rows.slice();
    if (st.col >= 0 && cols[st.col].getValue) {
      sorted.sort(function (a, b) {
        var va = cols[st.col].getValue(a), vb = cols[st.col].getValue(b);
        if (va == null && vb == null) return 0;
        if (va == null) return 1;
        if (vb == null) return -1;
        if (typeof va === 'string' || typeof vb === 'string') { var cmp = String(va).localeCompare(String(vb), 'zh'); return st.asc ? cmp : -cmp; }
        return st.asc ? va - vb : vb - va;
      });
    }
    var left = 0;
    var stickyLeft = cols.map(function (c) { if (c.sticky) { var v = left; left += (c.width || 100); return v; } return null; });
    var totalW = cols.reduce(function (s, c) { return s + (c.width || 100); }, 0);
    var html = '<div class="grid-table-scroll"><table class="data-table" style="min-width:' + totalW + 'px"><colgroup>' +
      cols.map(function (c) { return '<col style="width:' + (c.width || 100) + 'px">'; }).join('') + '</colgroup><thead><tr>';
    cols.forEach(function (c, i) {
      var cls = [];
      if (c.sortable !== false) cls.push('sortable');
      if (st.col === i) cls.push(st.asc ? 'sort-asc' : 'sort-desc');
      if (c.sticky) cls.push('sticky-col');
      var style = c.sticky ? ' style="left:' + stickyLeft[i] + 'px"' : '';
      html += '<th class="' + cls.join(' ') + '" data-col="' + i + '"' + style + '>' + (c.label || '') + '</th>';
    });
    html += '</tr></thead><tbody>';
    if (!sorted.length) html += '<tr><td class="grid-empty" colspan="' + cols.length + '">无数据</td></tr>';
    else sorted.forEach(function (r, ri) {
      html += '<tr>';
      cols.forEach(function (c, ci) {
        var cell = c.render(r, ri);
        var m = String(cell).match(/^<td([^>]*)>([\s\S]*)<\/td>$/);
        var cls = [], style = '';
        if (c.sticky) { cls.push('sticky-col'); style = ' style="left:' + stickyLeft[ci] + 'px"'; }
        if (m) { var cm = m[1].match(/class="([^"]*)"/); if (cm) cls.push(cm[1]); html += '<td class="' + cls.join(' ') + '"' + style + '>' + m[2] + '</td>'; }
        else html += '<td class="' + cls.join(' ') + '"' + style + '>' + cell + '</td>';
      });
      html += '</tr>';
    });
    html += '</tbody></table></div>';
    wrap.innerHTML = html;
    bindHoverTips();
    wrap.querySelectorAll('th.sortable').forEach(function (th) {
      th.onclick = function () {
        var idx = parseInt(th.dataset.col, 10);
        if (st.col === idx) st.asc = !st.asc; else { st.col = idx; st.asc = true; }
        renderGridTable(cols, rows, wrapId, sortKey);
      };
    });
  }
  function flushGrids() {
    pendingGrids.forEach(function (g) { renderGridTable(g.cols, g.rows, g.wrapId, g.sortKey); });
    pendingGrids = [];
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
      var prevSig = -1, stableTicks = 0;
      function sig() {
        var ww = iframe.contentWindow;
        var ss = ww && ww.state;
        if (!ss) return -1;
        var n = 0;
        Object.keys(ss.classes || {}).forEach(function (k) {
          var s = ss.classes[k].students;
          if (s) n += Object.keys(s).length;
        });
        return Object.keys(ss.classes || {}).length + ':' + ss.examList.length + ':' + n;
      }
      var timer = setInterval(function () {
        var w = iframe.contentWindow;
        var st = w && w.state;
        var clsN = st && st.classes ? Object.keys(st.classes).length : 0;
        var exN = st && st.examList ? st.examList.length : 0;
        if (st && (clsN > 0 || exN > 0)) {
          var s = sig();
          if (s === prevSig) stableTicks++; else { prevSig = s; stableTicks = 0; }
          /* 学生数连续两拍稳定，且页面已加载超过 300ms，再收口，避免取到半填充数据 */
          if (stableTicks >= 1 && loadedAt && Date.now() - loadedAt > 300) {
            finish({ state: st, classNames: Object.keys(st.classes || {}), exams: st.examList.slice() });
          }
          return;
        }
        /* 页面已加载且短时间内仍无成绩（占位校区），直接判空，不空等 */
        var settled = loadedAt && (Date.now() - loadedAt > 1500);
        if ((settled && st) || Date.now() - started > 20000) { finish(null); }
      }, 300);
    });
  }

  /* 并发加载各校区，每个 iframe 取到数据后立即销毁，不长时间占用重页面 */
  function loadAllCampuses() {
    return Promise.allSettled(Object.keys(PAGES).map(loadCampusState));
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
    assignRank(rows, 'global');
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

  function assignRank(rows, scope) {
    /* scope='global'：同一次考试跨所选全部班级/校区统一排总分（联合大排名）；
       scope='class'：按校区+班级+考试分别排名（快速查询） */
    var groups = {};
    rows.forEach(function (r) {
      var key = scope === 'global' ? r.exam : r.campus + '|' + r.cls + '|' + r.exam;
      (groups[key] = groups[key] || []).push(r);
    });
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      g.sort(function (a, b) { return (b.total || 0) - (a.total || 0); });
      var n = g.length;
      g.forEach(function (r, i) {
        if (scope !== 'global' && r.rank != null) { r.n = r.n || n; return; }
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

  /* F5 历次平均分汇总：科目×班级 为行，各次考试为列（班级各科平均分） */
  /* F5 历次平均分汇总：科目×班级 为行，各次考试为列；维度可选平均/最高/最低 */
  function statVal(list, sub, mode) {
    var vals = list.map(function (r) { return r.scores[sub]; }).filter(function (v) { return v != null; });
    if (!vals.length) return null;
    if (mode === 'max') return Math.max.apply(null, vals);
    if (mode === 'min') return Math.min.apply(null, vals);
    return Math.round(vals.reduce(function (a, b) { return a + b; }, 0) / vals.length * 10) / 10;
  }
  function renderAvg(rows, exams, state) {
    var subs = subjectsOf(rows);
    var mode = (state && state.mode) || 'avg';
    var clsMap = groupByCls(rows);
    var modeLabel = { avg: '平均分', max: '最高分', min: '最低分' };
    var opts = Object.keys(modeLabel).map(function (m) {
      return '<option value="' + m + '"' + (m === mode ? ' selected' : '') + '>' + esc(modeLabel[m]) + '</option>';
    }).join('');
    var rows5 = [];
    subs.forEach(function (sub) {
      Object.keys(clsMap).forEach(function (cls) {
        var vals = exams.map(function (ex) {
          var er = clsMap[cls].exams[ex] || [];
          return statVal(er, sub, mode);
        });
        rows5.push({ sub: sub, campus: clsMap[cls].campus, cls: cls, vals: vals });
      });
    });
    var panel = analysisPanel([{ title: '班级 × 科目 · ' + modeLabel[mode], items: [
      { label: '纳入班级', value: Object.keys(clsMap).length + ' 个' },
      { label: '科目', value: subs.length + ' 门' },
      { label: '考试次数', value: exams.length + ' 次' }
    ] }]);
    var cols5 = [
      { label: '科目', width: 96, sticky: true, getValue: function (r) { return r.sub; }, render: function (r) { return '<td class="cell-subject">' + esc(r.sub) + '</td>'; } },
      { label: '班级', width: 170, sticky: true, getValue: function (r) { return r.cls; }, render: function (r) { return '<td class="l">' + esc(clsLabel(r)) + '</td>'; } }
    ];
    exams.forEach(function (ex, i) {
      cols5.push({ label: ex, width: 100, getValue: function (r) { return r.vals[i] == null ? -Infinity : r.vals[i]; }, render: function (r) { return '<td>' + fmtCell(r.vals[i]) + '</td>'; } });
    });
    var wrap5 = 'avg-grid-' + (state.ctx || 'j');
    pendingGrids.push({ wrapId: wrap5, cols: cols5, rows: rows5, sortKey: 'avg-' + (state.ctx || 'j') });
    var picker = '<div class="filter-row" style="margin-bottom:10px"><label>维度</label><select data-ctx="' + (state && state.ctx ? state.ctx : '') + '" data-ui="mode" style="border:1px solid #cbd5e1;border-radius:10px;padding:8px 11px;font-size:.85rem;outline:none">' + opts + '</select></div>';
    return picker + panel + '<div id="' + wrap5 + '"></div>' +
      '<div class="note">各单元格为所选范围内「该班级·该科目·该次考试」的' + esc(modeLabel[mode]) + '。</div>';
  }

  /* F3a 全班单科成绩汇总：学生为行，各科目 + 总分为列，默认按总分降序 */
  function renderSubject(rows, exams, state) {
    var subs = subjectsOf(rows);
    if (!subs.length) return '<div class="empty">暂无成绩</div>';
    var latest = latestPerStudent(rows, exams);
    var srows = latest.map(function (r) {
      return { campus: r.campus, cls: r.cls, name: r.name, no: r.no || '', scores: r.scores, total: r.total };
    });
    srows.sort(function (a, b) { return (b.total == null ? -1 : b.total) - (a.total == null ? -1 : a.total); });
    var totals = srows.map(function (r) { return r.total; }).filter(function (v) { return v != null; });
    var avgT = avg(totals);
    var maxT = totals.length ? Math.max.apply(null, totals) : null;
    var minT = totals.length ? Math.min.apply(null, totals) : null;
    var subAvg = subs.map(function (sub) {
      var vals = srows.map(function (r) { return r.scores[sub]; }).filter(function (v) { return v != null; });
      var a = avg(vals);
      return [sub, a == null ? '—' : a + ' 分'];
    });
    var panel = analysisPanel([{ title: '全班总分汇总', items: [
      { label: '参考人数', value: srows.length + ' 人' },
      { label: '总分平均', value: avgT == null ? '—' : avgT },
      { label: '总分最高', value: maxT == null ? '—' : maxT },
      { label: '总分最低', value: minT == null ? '—' : minT }
    ], paras: ['各科平均：' + subAvg.map(function (x) { return '<b>' + esc(x[0]) + '</b> ' + x[1]; }).join('、')] }]);
    var cols = [
      { label: '序号', width: 56, sticky: true, sortable: false, render: function (r, i) { return '<td style="font-weight:700">' + (i + 1) + '</td>'; } },
      { label: '考号', width: 110, sticky: true, getValue: function (r) { return r.no; }, render: function (r) { return '<td style="font-family:monospace">' + esc(r.no || '—') + '</td>'; } },
      { label: '姓名', width: 100, sticky: true, getValue: function (r) { return r.name; }, render: function (r) { return '<td style="font-weight:700">' + esc(r.name) + '</td>'; } },
      { label: '班级', width: 150, sticky: true, getValue: function (r) { return r.cls; }, render: function (r) { return '<td class="l">' + esc(clsLabel(r)) + '</td>'; } }
    ];
    subs.forEach(function (sub) {
      cols.push({ label: sub, width: 90, getValue: function (r) { return r.scores[sub] == null ? -Infinity : r.scores[sub]; }, render: function (r) {
        var s = r.scores[sub];
        return '<td><span class="score-main">' + (s == null ? '—' : s) + '</span></td>';
      } });
    });
    cols.push({ label: '总分', width: 90, sortable: true, getValue: function (r) { return r.total == null ? -Infinity : r.total; }, render: function (r) { return '<td class="total-cell">' + fmtCell(r.total) + '</td>'; } });
    var wrapId = 'sub-grid-' + (state.ctx || 'j');
    pendingGrids.push({ wrapId: wrapId, cols: cols, rows: srows, sortKey: 'sub-' + (state.ctx || 'j') });
    return panel + '<div id="' + wrapId + '"></div>' +
      '<div class="note">展示所选范围内每位学生各科成绩与总分，默认按总分由高到低排序；点击表头可按该列排序。</div>';
  }

  /* F1a 个人成绩变化：选学生，生成个人综合表现面板 + 每科跨考试折线图 */
  function renderTrend(rows, exams, state) {
    var subs = subjectsOf(rows);
    if (!subs.length) return '<div class="empty">暂无成绩</div>';
    var latest = latestPerStudent(rows, exams);
    var stuMap = {};
    latest.forEach(function (r) { stuMap[r.campus + '|' + r.cls + '|' + r.name] = r; });
    var keys = Object.keys(stuMap).sort(function (a, b) {
      return String(stuMap[a].name).localeCompare(String(stuMap[b].name), 'zh');
    });
    var sel = state.trendStudent || '';
    var opts = '<option value="">请选择学生</option>' + keys.map(function (k) {
      var r = stuMap[k];
      return '<option value="' + esc(k) + '"' + (k === sel ? ' selected' : '') + '>' + esc(r.name) + '（' + esc(clsLabel(r)) + '）</option>';
    }).join('');
    var picker = '<div class="filter-row" style="margin-bottom:10px"><label>学生</label><select data-ctx="' + state.ctx + '" data-ui="trendStudent" style="border:1px solid #cbd5e1;border-radius:10px;padding:8px 11px;font-size:.85rem;outline:none;min-width:220px">' + opts + '</select></div>';
    if (!sel || !stuMap[sel]) {
      return picker + '<div class="empty" style="padding:34px 16px">请先选择学生，查看其各科成绩趋势。</div>';
    }
    var s = stuMap[sel];
    var byExam = {};
    rows.forEach(function (r) { if (r.campus + '|' + r.cls + '|' + r.name === sel) byExam[r.exam] = r; });
    var last = exams[exams.length - 1];
    var lastRow = byExam[last];
    var totalLast = lastRow ? totalOf(lastRow.scores) : null;
    var prev = exams.length > 1 ? exams[exams.length - 2] : null;
    var prevRow = prev ? byExam[prev] : null;
    var totalPrev = prevRow ? totalOf(prevRow.scores) : null;
    var totDelta = (totalLast != null && totalPrev != null) ? Math.round((totalLast - totalPrev) * 10) / 10 : null;
    var upCount = 0, downCount = 0, bestUp = null, bestDown = null, highestSub = null, lowestSub = null;
    subs.forEach(function (sub) {
      var b = lastRow && lastRow.scores[sub];
      if (typeof b === 'number') {
        if (!highestSub || b > highestSub.v) highestSub = { sub: sub, v: b };
        if (!lowestSub || b < lowestSub.v) lowestSub = { sub: sub, v: b };
      }
      var a = prevRow && prevRow.scores[sub];
      if (typeof a === 'number' && typeof b === 'number') {
        var d = Math.round((b - a) * 10) / 10;
        if (d > 0) { upCount++; if (!bestUp || d > bestUp.d) bestUp = { sub: sub, d: d }; }
        else if (d < 0) { downCount++; if (!bestDown || d < bestDown.d) bestDown = { sub: sub, d: d }; }
      }
    });
    var items = [
      { label: '学生', value: esc(s.name) },
      { label: '当前班级', value: esc(clsLabel(s)) },
      { label: '最近考试', value: esc(last) },
      { label: '最新总分', value: totalLast == null ? '—' : totalLast }
    ];
    if (exams.length >= 2) {
      items.push({ label: '较上次总分', value: fmtDelta(totDelta), cls: totDelta == null ? '' : totDelta > 0 ? 'font-up' : totDelta < 0 ? 'font-down' : 'font-flat' });
      items.push({ label: '进步科目', value: upCount + ' 科', cls: upCount ? 'font-up' : '' });
      items.push({ label: '退步科目', value: downCount + ' 科', cls: downCount ? 'font-down' : '' });
    }
    var paras = [];
    if (highestSub) paras.push('最强科目：<b class="hl">' + esc(highestSub.sub) + '</b>（' + highestSub.v + ' 分）。');
    if (lowestSub && highestSub && lowestSub.sub !== highestSub.sub) paras.push('最薄弱科目：<b class="hl">' + esc(lowestSub.sub) + '</b>（' + lowestSub.v + ' 分）。');
    if (bestUp && bestUp.d > 0) paras.push('进步最明显：<b>' + esc(bestUp.sub) + '</b>，<b class="font-up">+' + bestUp.d + '</b> 分。');
    if (bestDown && bestDown.d < 0) paras.push('退步最明显：<b>' + esc(bestDown.sub) + '</b>，<b class="font-down">' + bestDown.d + '</b> 分。');
    var panel = analysisPanel([{ title: '个人综合表现', items: items, paras: paras }]);
    var cards = '<div class="chart-grid-5">';
    subs.forEach(function (sub, idx) {
      var cid = 'trend-' + state.ctx + '-' + idx;
      var data = exams.map(function (ex) {
        var rr = byExam[ex]; var v = rr && rr.scores[sub];
        return typeof v === 'number' ? v : null;
      });
      pendingCharts.push({ id: cid, labels: exams, datasets: [{
        label: sub, data: data, borderColor: CHART_COLORS[idx % CHART_COLORS.length],
        backgroundColor: 'rgba(59,130,246,.15)', tension: .4, fill: true,
        pointRadius: 3, pointHoverRadius: 5, spanGaps: true
      }] });
      cards += '<div class="chart-card"><h4 title="' + esc(sub) + '">' + esc(sub) + ' 成绩趋势</h4><div class="chart-box"><canvas id="' + cid + '"></canvas></div></div>';
    });
    cards += '</div>';
    return picker + panel + cards;
  }

  /* F6 周测达标率：选一次考试，科目×班级 为行，满分/最低线/标准线/人数/率/与上次对比 */
  function renderPass(rows, exams, minPct, stdPct, state) {
    if (!exams.length) return '<div class="empty">暂无考试记录</div>';
    var curExam = state.exam || exams[exams.length - 1];
    var prevIdx = exams.indexOf(curExam) - 1;
    var prevExam = prevIdx >= 0 ? exams[prevIdx] : null;
    var clsMap = groupByCls(rows);
    var subs = subjectsOf(rows);
    var opts = exams.map(function (e) {
      return '<option value="' + esc(e) + '"' + (e === curExam ? ' selected' : '') + '>' + esc(e) + '</option>';
    }).join('');
    var rows6 = [];
    var minRates = [], stdRates = [], totalRef = 0;
    subs.forEach(function (sub) {
      Object.keys(clsMap).forEach(function (cls) {
        var er = clsMap[cls].exams[curExam] || [];
        var valid = er.filter(function (r) { return r.scores[sub] != null; });
        if (!valid.length) return;
        var fm = maxScore(er, sub) || 100;
        var minLine = Math.round(fm * minPct / 100 * 10) / 10;
        var stdLine = Math.round(fm * stdPct / 100 * 10) / 10;
        var minPassList = valid.filter(function (r) { return r.scores[sub] >= minLine; }).map(function (r) { return { name: r.name, value: r.scores[sub] + ' 分' }; });
        var stdPassList = valid.filter(function (r) { return r.scores[sub] >= stdLine; }).map(function (r) { return { name: r.name, value: r.scores[sub] + ' 分' }; });
        var minPass = minPassList.length, stdPass = stdPassList.length;
        var minRate = minPass / valid.length, stdRate = stdPass / valid.length;
        minRates.push(minRate); stdRates.push(stdRate); totalRef += valid.length;
        var prevMinRate = null, prevStdRate = null;
        if (prevExam) {
          var pr = (clsMap[cls].exams[prevExam] || []).filter(function (r) { return r.scores[sub] != null; });
          if (pr.length) {
            var pf = maxScore(pr, sub) || fm;
            var pmin = Math.round(pf * minPct / 100 * 10) / 10, pstd = Math.round(pf * stdPct / 100 * 10) / 10;
            prevMinRate = pr.filter(function (r) { return r.scores[sub] >= pmin; }).length / pr.length;
            prevStdRate = pr.filter(function (r) { return r.scores[sub] >= pstd; }).length / pr.length;
          }
        }
        var deltaHtml = function (cur, prev) {
          if (prev == null) return '<span class="rate-delta flat">—</span>';
          var d = (cur - prev) * 100;
          if (Math.abs(d) < 0.05) return '<span class="rate-delta flat">0.0pp</span>';
          return '<span class="rate-delta ' + (d > 0 ? 'up' : 'down') + '">' + (d > 0 ? '+' : '') + d.toFixed(1) + 'pp</span>';
        };
        rows6.push({ sub: sub, campus: clsMap[cls].campus, cls: cls, n: valid.length, fm: fm, minLine: minLine, minPass: minPass, minPassList: minPassList, minRate: minRate, minDelta: deltaHtml(minRate, prevMinRate), stdLine: stdLine, stdPass: stdPass, stdPassList: stdPassList, stdRate: stdRate, stdDelta: deltaHtml(stdRate, prevStdRate) });
      });
    });
    var avgMin = minRates.length ? avg(minRates) : null, avgStd = stdRates.length ? avg(stdRates) : null;
    var panel = analysisPanel([{ title: '达标率 · ' + esc(curExam), items: [
      { label: '参考人次', value: totalRef + ' 人次' },
      { label: '最低线平均达标率', value: avgMin == null ? '—' : pctRate(avgMin) },
      { label: '标准线平均达标率', value: avgStd == null ? '—' : pctRate(avgStd) }
    ] }]);
    var cols6 = [
      { label: '科目', width: 96, sticky: true, getValue: function (r) { return r.sub; }, render: function (r) { return '<td class="cell-subject">' + esc(r.sub) + '</td>'; } },
      { label: '班级', width: 170, sticky: true, getValue: function (r) { return r.cls; }, render: function (r) { return '<td class="l">' + esc(clsLabel(r)) + '</td>'; } },
      { label: '参考人数', width: 80, getValue: function (r) { return r.n; }, render: function (r) { return '<td>' + r.n + '</td>'; } },
      { label: '本次满分', width: 80, getValue: function (r) { return r.fm; }, render: function (r) { return '<td>' + r.fm + '</td>'; } },
      { label: '最低线', width: 76, getValue: function (r) { return r.minLine; }, render: function (r) { return '<td>' + r.minLine + '</td>'; } },
      { label: '最低达标人数', width: 90, getValue: function (r) { return r.minPass; }, render: function (r) { return '<td><span class="count-cell" data-tip-title="最低达标名单（' + r.minPass + ' 人）" data-tip-items=\'' + JSON.stringify(r.minPassList).replace(/'/g, '&#39;') + '\'>' + r.minPass + '</span></td>'; } },
      { label: '最低达标率', width: 96, getValue: function (r) { return r.minRate; }, render: function (r) { return '<td class="rate-cell ' + rateCls(r.minRate) + '">' + pctRate(r.minRate) + '</td>'; } },
      { label: '最低·对比', width: 96, sortable: false, render: function (r) { return '<td>' + r.minDelta + '</td>'; } },
      { label: '标准线', width: 76, getValue: function (r) { return r.stdLine; }, render: function (r) { return '<td>' + r.stdLine + '</td>'; } },
      { label: '标准达标人数', width: 90, getValue: function (r) { return r.stdPass; }, render: function (r) { return '<td><span class="count-cell" data-tip-title="标准达标名单（' + r.stdPass + ' 人）" data-tip-items=\'' + JSON.stringify(r.stdPassList).replace(/'/g, '&#39;') + '\'>' + r.stdPass + '</span></td>'; } },
      { label: '标准达标率', width: 96, getValue: function (r) { return r.stdRate; }, render: function (r) { return '<td class="rate-cell ' + rateCls(r.stdRate) + '">' + pctRate(r.stdRate) + '</td>'; } },
      { label: '标准·对比', width: 96, sortable: false, render: function (r) { return '<td>' + r.stdDelta + '</td>'; } }
    ];
    var wrap6 = 'pass-grid-' + (state.ctx || 'j');
    pendingGrids.push({ wrapId: wrap6, cols: cols6, rows: rows6, sortKey: 'pass-' + (state.ctx || 'j') });
    return '<div class="filter-row" style="margin-bottom:10px"><label>考试</label><select data-ctx="' + state.ctx + '" data-ui="exam" style="border:1px solid #cbd5e1;border-radius:10px;padding:8px 11px;font-size:.85rem;outline:none">' + opts + '</select></div>' + panel +
      '<div id="' + wrap6 + '"></div>' +
      '<div class="note">满分按所选范围内该科目本次出现的最高分估算；对比为与上一次考试达标率之差。</div>';
  }

  /* F7 总分四线达标率：单次考试，按班级汇总，四线各线人数/率，另附 +50 达标率 */
  function renderFourLine(rows, exams, state) {
    if (!exams.length) return '<div class="empty">暂无考试记录</div>';
    var curExam = state && state.exam ? state.exam : exams[exams.length - 1];
    var er = rows.filter(function (r) { return r.exam === curExam; });
    var defs = [['control', '控制线'], ['private', '民办线'], ['public', '公办线'], ['estimate', '预估线']];
    var agg = {};
    er.forEach(function (r) {
      if (r.total == null) return;
      var g = agg[r.cls] = agg[r.cls] || { campus: r.campus, type: lineType(r.cls), scores: [] };
      g.scores.push(r.total);
    });
    var list = Object.keys(agg).map(function (cls) {
      var g = agg[cls];
      var preset = g.type ? LINE_MAP[g.type] : null;
      var row = { cls: cls, campus: g.campus, type: g.type, n: g.scores.length, preset: preset };
      defs.forEach(function (d) {
        var lv = preset ? preset[d[0]] : null;
        row[d[0] + 'Line'] = lv;
        row[d[0] + 'Pass'] = lv != null ? g.scores.filter(function (s) { return s >= lv; }).length : null;
        row[d[0] + 'Rate'] = lv != null ? row[d[0] + 'Pass'] / g.scores.length : null;
        row[d[0] + 'Pass50'] = lv != null ? g.scores.filter(function (s) { return s >= lv + 50; }).length : null;
        row[d[0] + 'Rate50'] = lv != null ? row[d[0] + 'Pass50'] / g.scores.length : null;
      });
      return row;
    });
    list.sort(function (a, b) {
      var ta = parseInt(a.type, 10), tb = parseInt(b.type, 10);
      if (!isNaN(ta) && !isNaN(tb) && ta !== tb) return ta - tb;
      return a.cls.localeCompare(b.cls, 'zh');
    });
    /* 按大类汇总 */
    var typeAgg = {};
    list.forEach(function (r) {
      var a = typeAgg[r.type] = typeAgg[r.type] || { type: r.type, students: 0, pass: {}, den: {} };
      a.students += r.n;
      defs.forEach(function (d) {
        if (r[d[0] + 'Pass'] != null) { a.pass[d[0]] = (a.pass[d[0]] || 0) + r[d[0] + 'Pass']; a.den[d[0]] = (a.den[d[0]] || 0) + r.n; }
      });
    });
    var f7RateCls = function (v) { return v == null ? '' : v >= 0.8 ? 'rate-good' : v >= 0.5 ? 'rate-mid' : 'rate-low'; };
    var shortLine = { control: '控', private: '民', public: '公', estimate: '预' };
    var f7Chips = Object.keys(typeAgg).map(function (k) {
      var a = typeAgg[k];
      var segs = defs.map(function (d) {
        var v = a.den[d[0]] ? a.pass[d[0]] / a.den[d[0]] : null;
        var cls = v == null ? '' : f7RateCls(v);
        return '<span class="seg ' + cls + '">' + shortLine[d[0]] + ' ' + (v == null ? '-' : pctRate(v)) + '</span>';
      }).join(' · ');
      return '<span class="sum-chip"><i>' + esc(a.type || '未识别') + '</i><b>' + a.students + '人</b>' + segs + '</span>';
    }).join('');
    var chipsHtml = '<div class="analysis-panel"><div class="analysis-panel-title">综合分析总结<span class="tip">教学洞察</span></div><div class="summary-chips">' + f7Chips + '</div></div>';
    var leadingCols = [
      { label: '大类', width: 70, sticky: true, sortable: true, getValue: function (r) { return r.type; }, render: function (r) { return '<td class="cell-class" style="font-weight:700">' + esc(r.type || '未识别') + '</td>'; } },
      { label: '班级', width: 170, sticky: true, sortable: true, getValue: function (r) { return r.cls; }, render: function (r) { return '<td class="cell-subject">' + esc(clsLabel(r)) + '</td>'; } },
      { label: '参考人数', width: 86, sortable: true, getValue: function (r) { return r.n; }, render: function (r) { return '<td>' + r.n + '</td>'; } }
    ];
    function lineCols(plus) {
      return defs.map(function (d) {
        var passKey = d[0] + (plus ? 'Pass50' : 'Pass'), rateKey = d[0] + (plus ? 'Rate50' : 'Rate'), lineKey = d[0] + 'Line';
        return [
          { label: d[1] + (plus ? ' +50' : ''), width: 100, sortable: true,
            getValue: function (r) { return r[lineKey] == null ? -99999 : r[lineKey] + (plus ? 50 : 0); },
            render: function (r) { return '<td>' + (r[lineKey] != null ? r[lineKey] + (plus ? 50 : 0) : '-') + '</td>'; } },
          { label: '达标人数', width: 90, sortable: true,
            getValue: function (r) { return r[passKey] == null ? -99999 : r[passKey]; },
            render: function (r) { return '<td>' + (r[passKey] != null ? r[passKey] : '-') + '</td>'; } },
          { label: '达标率', width: 90, sortable: true,
            getValue: function (r) { return r[rateKey] == null ? -99999 : r[rateKey]; },
            render: function (r) { var v = r[rateKey]; return '<td class="rate-cell ' + (v == null ? '' : f7RateCls(v)) + '">' + (v == null ? '-' : pctRate(v)) + '</td>'; } }
        ];
      }).flat();
    }
    var wrapB = 'f7-base-' + (state.ctx || 'j'), wrapP = 'f7-plus-' + (state.ctx || 'j');
    pendingGrids.push({ wrapId: wrapB, cols: leadingCols.concat(lineCols(false)), rows: list, sortKey: 'f7b-' + (state.ctx || 'j') });
    pendingGrids.push({ wrapId: wrapP, cols: leadingCols.concat(lineCols(true)), rows: list, sortKey: 'f7p-' + (state.ctx || 'j') });
    var opts = exams.map(function (e) {
      return '<option value="' + esc(e) + '"' + (e === curExam ? ' selected' : '') + '>' + esc(e) + '</option>';
    }).join('');
    var picker = '<div class="filter-row" style="margin-bottom:10px"><label>考试</label><select data-ctx="' + (state && state.ctx ? state.ctx : '') + '" data-ui="exam" style="border:1px solid #cbd5e1;border-radius:10px;padding:8px 11px;font-size:.85rem;outline:none">' + opts + '</select></div>';
    return picker + chipsHtml +
      '<div id="' + wrapB + '"></div>' +
      '<div id="' + wrapP + '" style="margin-top:12px"></div>' +
      '<div class="note">按班级对照所属大类预制四线（控制线 / 民办线 / 公办线 / 预估线）统计总分达标率；+50 表为各线上浮 50 分后的达标情况。</div>';
  }

  function projection(r, cid) {
    if (!cid || r.rank == null || r.total == null || !global.DANZHAO_DATA_2026[cid]) return null;
    try { return App.buildProjection(cid, r.rank, r.n, r.total, r.totalMax); } catch (e) { return null; }
  }

  function renderGoals(rows, exams, chosenCats, state) {
    if (!exams.length) return '<div class="empty">暂无考试记录</div>';
    var curExam = state && state.exam ? state.exam : exams[exams.length - 1];
    var latest = latestPerStudent(rows, exams);
    var cats = chosenCats.length ? chosenCats : catList();
    if (!cats.length) cats = catList();
    var opts = exams.map(function (e) {
      return '<option value="' + esc(e) + '"' + (e === curExam ? ' selected' : '') + '>' + esc(e) + '</option>';
    }).join('');
    var picker = '<div class="filter-row" style="margin-bottom:10px"><label>考试</label><select data-ctx="' + (state && state.ctx ? state.ctx : '') + '" data-ui="exam" style="border:1px solid #cbd5e1;border-radius:10px;padding:8px 11px;font-size:.85rem;outline:none">' + opts + '</select></div>';
    var chipsHtml = cats.map(function (c) {
      var pub = 0, pri = 0, none = 0;
      latest.forEach(function (r) {
        var p = projection(r, c);
        if (!p || !p.school) none++;
        else if (p.reachablePublic) pub++;
        else if (p.reachablePrivate) pri++;
        else none++;
      });
      return chipBlock(catLabel(c), [['公办', pub + ' 人', 'font-up'], ['民办', pri + ' 人'], ['未达线', none + ' 人']]);
    }).join('');
    var rowsG = latest.map(function (r) {
      var proj = {};
      cats.forEach(function (c) { proj[c] = projection(r, c); });
      return { name: r.name, cls: r.cls, total: r.total, rank: r.rank, n: r.n, proj: proj };
    });
    rowsG.sort(function (a, b) { return (b.total == null ? -1 : b.total) - (a.total == null ? -1 : a.total); });
    var rankLabel = state.ctx === 'joint' ? '总排' : '班排';
    var colsG = [
      { label: '学生', width: 110, sticky: true, getValue: function (r) { return r.name; }, render: function (r) { return '<td class="l" style="font-weight:700">' + esc(r.name) + '</td>'; } },
      { label: '班级', width: 150, sticky: true, getValue: function (r) { return r.cls; }, render: function (r) { return '<td class="l">' + esc(r.cls) + '</td>'; } },
      { label: '总分', width: 80, getValue: function (r) { return r.total == null ? -Infinity : r.total; }, render: function (r) { return '<td class="total-cell">' + fmtCell(r.total) + '</td>'; } },
      { label: rankLabel, width: 90, getValue: function (r) { return r.rank == null ? -Infinity : r.rank; }, render: function (r) { return '<td>' + (r.rank != null ? r.rank + ' / ' + r.n : '—') + '</td>'; } }
    ];
    cats.forEach(function (c) {
      colsG.push({ label: catLabel(c) + ' 预估可达', width: 230, sortable: false, render: function (r) {
        var p = r.proj[c];
        if (!p || !p.school) return '<td><span class="muted">未达线</span><br><span class="muted">预估位次 —</span></td>';
        var nature = p.school.nature === '公办' ? 'green' : p.school.nature === '民办' ? 'amber' : 'gray';
        var rk = p.R_scale == null ? '—' : p.R_scale;
        return '<td class="l"><span class="tag ' + nature + '">' + esc(p.school.nature || '—') + '</span> ' + esc(p.school.name) + '<br><span class="muted">最低 ' + p.school.minScore + ' 分 / 第 ' + (p.school.rank || '—') + ' 位</span><br><span class="muted">预估位次 第 ' + rk + ' 位</span></td>';
      } });
    });
    var wrapG = 'goals-grid-' + (state.ctx || 'j');
    pendingGrids.push({ wrapId: wrapG, cols: colsG, rows: rowsG, sortKey: 'goals-' + (state.ctx || 'j') });
    var methodNote = '计算方法：预估位次 = 本次参考排名 ÷ 参考人数 × 该类别总人数（等比例折合，向上取整）；再按一分一档表反查预估分，筛出 2026 年最低投档分不高于预估分的院校，取其中最低投档分最高的一所作为可达院校。' + (state.ctx === 'joint' ? '联合查询按总排名折合，快速查询按班级排名折合。' : '本表按班级排名折合。');
    return picker + chipsHtml + '<div id="' + wrapG + '"></div>' +
      '<div class="note">' + methodNote + '</div>';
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
    var state = Object.assign({ ctx: opts.ctx }, uiState[opts.ctx]);
    destroyCharts();
    var panel = '';
    if (tab === 'avg') panel = renderAvg(pool, exams, state);
    else if (tab === 'subject') panel = renderSubject(pool, exams, state);
    else if (tab === 'trend') panel = renderTrend(pool, exams, state);
    else if (tab === 'pass') panel = renderPass(pool, exams, minPct, stdPct, state);
    else if (tab === 'fourline') panel = renderFourLine(pool, exams, state);
    else if (tab === 'goals') panel = renderGoals(pool, exams, opts.cats || [], state);
    lastPool[opts.ctx] = pool; lastExams[opts.ctx] = exams; lastOpts[opts.ctx] = opts;

    var campusCount = {}, clsCount = {}, stuSet = {};
    pool.forEach(function (r) { campusCount[r.campus] = 1; clsCount[r.cls] = 1; stuSet[r.campus + '|' + r.cls + '|' + r.name] = 1; });
    var summary = '<div class="summary-bar">' +
      '<div class="stat-chip"><div class="k">纳入校区</div><div class="v">' + Object.keys(campusCount).length + '</div></div>' +
      '<div class="stat-chip"><div class="k">纳入班级</div><div class="v">' + Object.keys(clsCount).length + '</div></div>' +
      '<div class="stat-chip"><div class="k">学生人数</div><div class="v">' + Object.keys(stuSet).length + '</div></div>' +
      '<div class="stat-chip"><div class="k">考试次数</div><div class="v">' + exams.length + '</div></div>' +
      '</div>';
    box.innerHTML = '<div class="card">' + summary + '<div class="res-tabs">' + headTabs + '</div><div class="res-body">' + panel + '</div></div>';
    flushCharts();
    flushGrids();
    bindHoverTips();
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
      return '<label class="chip"><input type="checkbox" value="' + esc(c) + '" checked> ' + esc(catLabel(c)) + '</label>';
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
    assignRank(out, 'class');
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

    /* 分析内部下拉（科目 / 学生 / 考试）切换 */
    document.addEventListener('change', function (e) {
      var s = e.target.closest('select[data-ui]');
      if (!s) return;
      uiState[s.dataset.ctx][s.dataset.ui] = s.value;
      if (s.dataset.ctx === 'joint') jointRun(); else quickRun();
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
