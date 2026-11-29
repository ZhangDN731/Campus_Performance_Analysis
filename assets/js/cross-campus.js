/* 跨校区往期成绩查询
 * 场景：龙泉 2 类学生转到星耀 6 类后，星耀的班主任/任课老师仍可按姓名或考号
 * 查到该生在原校区、原班级的历史周测成绩。
 * 数据来源：学生主档 history 里的旧考号 + 各校区页已解析的成绩 state。
 */
(function (global) {
  'use strict';
  var PAGES = {
    '龙泉校区': '龙泉校区.html',
    '星耀校区': '星耀校区.html',
    '睿智校区': '睿智校区.html',
    '廊坊校区': '廊坊校区.html'
  };
  var frameCache = {};
  var frameHost = null;
  var overlay = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }
  function trim(s) { return String(s == null ? '' : s).trim(); }
  function isNo(s) { return /^\d{10}$/.test(trim(s)); }
  function sumScore(stu, exam) {
    var row = stu && stu[exam];
    if (!row || typeof row !== 'object') return null;
    if (typeof row['总分'] === 'number') return row['总分'];
    var sum = 0, has = false;
    Object.keys(row).forEach(function (k) {
      if (/总分|总成绩|合计/.test(k)) return;
      if (typeof row[k] === 'number') { sum += row[k]; has = true; }
    });
    return has ? Math.round(sum * 10) / 10 : null;
  }
  function subjectsOf(stu) {
    var set = [];
    Object.keys(stu || {}).forEach(function (exam) {
      Object.keys(stu[exam] || {}).forEach(function (sub) {
        if (/总分|总成绩|合计|班名|级名|排名/.test(sub)) return;
        if (typeof stu[exam][sub] === 'number' && set.indexOf(sub) < 0) set.push(sub);
      });
    });
    return set;
  }

  function ensureHost() {
    if (frameHost) return frameHost;
    frameHost = document.createElement('div');
    frameHost.id = 'ccFrameHost';
    frameHost.style.cssText = 'position:fixed;width:0;height:0;overflow:hidden;left:-9999px;top:0';
    document.body.appendChild(frameHost);
    return frameHost;
  }

  function loadCampusState(campus) {
    if (campus === (global.CAMPUS_NAME || '') && global.state && global.state.examList) {
      return Promise.resolve(global.state);
    }
    if (frameCache[campus]) return frameCache[campus];
    frameCache[campus] = new Promise(function (resolve, reject) {
      var page = PAGES[campus];
      if (!page) { reject(new Error('未知校区：' + campus)); return; }
      var iframe = document.createElement('iframe');
      iframe.style.cssText = 'width:1200px;height:900px;border:0';
      iframe.src = page;
      ensureHost().appendChild(iframe);
      var started = Date.now();
      var timer = setInterval(function () {
        var w = iframe.contentWindow;
        var st = w && w.state;
        if (st && st.examList && st.examList.length && Object.keys(st.classes || {}).length) {
          clearInterval(timer);
          resolve(st);
          return;
        }
        if (Date.now() - started > 25000) {
          clearInterval(timer);
          reject(new Error(campus + ' 成绩数据加载超时，请稍后重试'));
        }
      }, 400);
    });
    return frameCache[campus];
  }

  function findStudents(q) {
    var d = global.StudentRegistry && global.StudentRegistry.getData && global.StudentRegistry.getData();
    if (!d || !Array.isArray(d.students)) return [];
    q = trim(q);
    if (!q) return [];
    if (isNo(q)) {
      var exact = d.students.filter(function (s) {
        return trim(s.no) === q || trim(s.id) === q;
      });
      if (exact.length) return exact;
    }
    return d.students.filter(function (s) {
      return trim(s.name).indexOf(q) >= 0 || trim(s.no).indexOf(q) >= 0 || trim(s.id).indexOf(q) >= 0;
    }).slice(0, 30);
  }

  function timeline(rec, data) {
    var out = [];
    (data.history || []).forEach(function (h) {
      if (h.id !== rec.id) return;
      var moved = /转班|转校区/.test(h.type || '') || h.campus !== rec.campus || trim(h.cls) !== trim(rec.cls);
      if (!moved) return;
      out.push({ campus: h.campus, cls: h.cls, no: h.no, from: h.from || '', to: h.to || '', type: h.type || '调整' });
    });
    out.push({ campus: rec.campus, cls: rec.cls, no: rec.no, from: rec.lastChange || '', to: '现在', type: '当前', current: true });
    out.sort(function (a, b) { return String(a.from).localeCompare(String(b.from)); });
    return out;
  }

  function findStu(state, seg, name) {
    var classes = state.classes || {};
    var prefer = classes[seg.cls];
    if (prefer && prefer.students) {
      if (prefer.students[name]) return { cls: seg.cls, key: name, stu: prefer.students[name] };
      var keys = Object.keys(prefer.students);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] === trim(seg.no)) return { cls: seg.cls, key: keys[i], stu: prefer.students[keys[i]] };
      }
    }
    var clsNames = Object.keys(classes);
    for (var c = 0; c < clsNames.length; c++) {
      var students = classes[clsNames[c]].students || {};
      if (students[name]) return { cls: clsNames[c], key: name, stu: students[name] };
      var ks = Object.keys(students);
      for (var k = 0; k < ks.length; k++) {
        if (ks[k] === trim(seg.no)) return { cls: clsNames[c], key: ks[k], stu: students[ks[k]] };
      }
    }
    return null;
  }

  function renderRows(rec, data) {
    var segs = timeline(rec, data);
    var body = overlay.querySelector('#ccBody');
    body.innerHTML = '<div class="cc-loading">正在读取各校区成绩…</div>';
    var jobs = segs.map(function (seg) {
      return loadCampusState(seg.campus).then(function (state) {
        var hit = findStu(state, seg, rec.name);
        return { seg: seg, state: state, hit: hit };
      }).catch(function (e) {
        return { seg: seg, error: e.message || String(e) };
      });
    });
    Promise.all(jobs).then(function (results) {
      var subjects = [];
      results.forEach(function (r) {
        if (r.hit) subjectsOf(r.hit.stu).forEach(function (s) { if (subjects.indexOf(s) < 0) subjects.push(s); });
      });
      var head = '<div class="cc-student"><b>' + esc(rec.name) + '</b><span>永久档案 ' + esc(rec.id) + '</span>' +
        '<span class="cc-now">当前：' + esc(rec.campus) + ' · ' + esc(rec.cls) + ' · ' + esc(rec.no) + '</span></div>' +
        '<div class="cc-path">' + segs.map(function (s, i) {
          return (i ? '<span class="cc-arrow">→</span>' : '') + '<span class="cc-seg">' + esc(s.campus) + ' · ' + esc(s.cls) +
            '<em>' + esc(s.no) + '</em><small>' + esc(s.from) + (s.to ? ' ~ ' + esc(s.to) : '') + '</small></span>';
        }).join('') + '</div>';
      var rows = [];
      results.forEach(function (r) {
        if (r.error) {
          rows.push('<tr><td colspan="' + (subjects.length + 5) + '" class="cc-err">' + esc(r.seg.campus) + '：' + esc(r.error) + '</td></tr>');
          return;
        }
        if (!r.hit) {
          rows.push('<tr><td colspan="' + (subjects.length + 5) + '" class="cc-err">' + esc(r.seg.campus) + ' · ' + esc(r.seg.cls) + '：成绩表中未找到该生（可能该学期尚未上传）</td></tr>');
          return;
        }
        r.state.examList.forEach(function (exam) {
          var row = r.hit.stu[exam] || {};
          var cells = subjects.map(function (sub) {
            return '<td>' + (typeof row[sub] === 'number' ? row[sub] : '—') + '</td>';
          }).join('');
          rows.push('<tr><td>' + esc(r.seg.campus) + '</td><td>' + esc(r.hit.cls) + '</td><td class="mono">' + esc(r.seg.no) + '</td><td>' + esc(exam) + '</td><td class="cc-total">' + (sumScore(r.hit.stu, exam) == null ? '—' : sumScore(r.hit.stu, exam)) + '</td>' + cells + '</tr>');
        });
      });
      body.innerHTML = head +
        '<div class="cc-table-wrap"><table class="cc-table"><thead><tr><th>校区</th><th>班级</th><th>当时考号</th><th>考试</th><th>总分</th>' +
        subjects.map(function (s) { return '<th>' + esc(s) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        (rows.join('') || '<tr><td colspan="' + (subjects.length + 5) + '" class="cc-err">没有可显示的成绩</td></tr>') +
        '</tbody></table></div>' +
        '<div class="cc-foot">说明：只读取浏览器内已解析的成绩，不跨设备上传；旧考号来自学生主档的异动记录。</div>';
    });
  }

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'cc-mask';
    overlay.innerHTML =
      '<div class="cc-modal" role="dialog" aria-modal="true">' +
        '<div class="cc-head"><div><b>跨校区查往期成绩</b><span>按姓名或 10 位考号，自动串起转班/转校区前后的成绩</span></div>' +
        '<button type="button" class="cc-close" aria-label="关闭">×</button></div>' +
        '<div class="cc-search"><input id="ccInput" placeholder="输入学生姓名或考号，如 安一航 / 2701100101">' +
        '<button type="button" id="ccGo">查询</button></div>' +
        '<div id="ccHint" class="cc-hint">星耀的老师可直接查从龙泉转来的学生；系统会按永久档案号还原旧考号。</div>' +
        '<div id="ccBody"></div>' +
      '</div>';
    document.body.appendChild(overlay);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    overlay.querySelector('.cc-close').addEventListener('click', close);
    var input = overlay.querySelector('#ccInput');
    var go = overlay.querySelector('#ccGo');
    function run() {
      var q = trim(input.value);
      var body = overlay.querySelector('#ccBody');
      var hint = overlay.querySelector('#ccHint');
      if (!q) { hint.textContent = '请先输入姓名或考号。'; return; }
      body.innerHTML = '<div class="cc-loading">正在匹配学生…</div>';
      Promise.resolve(global.StudentRegistry && global.StudentRegistry.load ? global.StudentRegistry.load() : null).then(function () {
        var list = findStudents(q);
        if (!list.length) {
          hint.textContent = '没有匹配到学生。可只输入姓名，或核对 10 位考号。';
          body.innerHTML = '';
          return;
        }
        if (list.length > 1) {
          hint.innerHTML = '匹配到 ' + list.length + ' 人，请选择：';
          body.innerHTML = '<div class="cc-picks">' + list.map(function (s, i) {
            return '<button type="button" data-i="' + i + '"><b>' + esc(s.name) + '</b><span>' + esc(s.campus) + ' · ' + esc(s.cls) + ' · ' + esc(s.no) + '</span></button>';
          }).join('') + '</div>';
          body.querySelectorAll('.cc-picks button').forEach(function (b) {
            b.addEventListener('click', function () {
              var rec = list[Number(b.getAttribute('data-i'))];
              hint.textContent = '查询：' + rec.name + '（' + rec.id + '）';
              renderRows(rec, global.StudentRegistry.getData());
            });
          });
          return;
        }
        var rec = list[0];
        hint.textContent = '查询：' + rec.name + '（' + rec.id + '）';
        renderRows(rec, global.StudentRegistry.getData());
      }).catch(function (e) {
        hint.textContent = '学生主档读取失败：' + (e.message || '网络异常');
        body.innerHTML = '';
      });
    }
    go.addEventListener('click', run);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') run(); });
    return overlay;
  }

  function open() {
    ensureOverlay().classList.add('show');
    setTimeout(function () { var i = overlay.querySelector('#ccInput'); if (i) i.focus(); }, 50);
  }
  function close() { if (overlay) overlay.classList.remove('show'); }

  var css = document.createElement('style');
  css.textContent = [
    '.cc-mask{position:fixed;inset:0;background:rgba(15,23,42,.5);backdrop-filter:blur(4px);display:none;align-items:center;justify-content:center;z-index:9999;padding:24px}',
    '.cc-mask.show{display:flex}',
    '.cc-modal{width:min(1180px,96vw);max-height:88vh;overflow:auto;background:#fff;border-radius:18px;box-shadow:0 30px 80px rgba(15,23,42,.35);padding:20px 22px 18px}',
    '.cc-head{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}',
    '.cc-head b{font-size:1.15rem;color:#1e293b;display:block}.cc-head span{font-size:.76rem;color:#64748b;display:block;margin-top:4px}',
    '.cc-close{border:0;background:#f1f5f9;width:34px;height:34px;border-radius:10px;font-size:20px;line-height:1;cursor:pointer;color:#475569}',
    '.cc-search{display:flex;gap:10px;margin:16px 0 8px}.cc-search input{flex:1;border:1px solid #cbd5e1;border-radius:10px;padding:10px 13px;font-size:.9rem;outline:none}.cc-search input:focus{border-color:#6366f1;box-shadow:0 0 0 3px rgba(99,102,241,.13)}',
    '.cc-search button{border:0;border-radius:10px;padding:0 22px;background:#4f46e5;color:#fff;font-weight:800;cursor:pointer}',
    '.cc-hint{font-size:.76rem;color:#64748b;margin:4px 0 10px}',
    '.cc-picks{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px;margin-top:8px}.cc-picks button{text-align:left;border:1px solid #e2e8f0;background:#f8fafc;border-radius:10px;padding:9px 11px;cursor:pointer}.cc-picks button:hover{border-color:#818cf8;background:#eef2ff}.cc-picks b{display:block;color:#1e293b}.cc-picks span{font-size:.7rem;color:#64748b}',
    '.cc-student{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:9px 12px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0}.cc-student b{font-size:1rem;color:#312e81}.cc-student span{font-size:.74rem;color:#64748b}.cc-now{color:#047857!important;font-weight:700}',
    '.cc-path{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:9px 0 12px}.cc-seg{font-size:.72rem;background:#eef2ff;color:#3730a3;border-radius:8px;padding:5px 8px}.cc-seg em{font-style:normal;font-family:monospace;margin-left:5px}.cc-seg small{color:#64748b;margin-left:5px}.cc-arrow{color:#94a3b8}',
    '.cc-table-wrap{overflow:auto;max-height:48vh;border:1px solid #e2e8f0;border-radius:10px}.cc-table{width:100%;border-collapse:collapse;font-size:.76rem}.cc-table th{position:sticky;top:0;background:#f5f3ff;color:#4338ca;padding:8px 7px;border-bottom:1px solid #ddd6fe;white-space:nowrap}.cc-table td{padding:7px;border-bottom:1px solid #f1f5f9;text-align:center;white-space:nowrap}.cc-table td.mono{font-family:monospace}.cc-table td.cc-total{font-weight:800;color:#1e293b}.cc-table tr:hover td{background:#fafaff}',
    '.cc-err{color:#b45309;background:#fffbeb;font-size:.78rem}',
    '.cc-loading{padding:24px;text-align:center;color:#64748b;font-size:.82rem}',
    '.cc-foot{font-size:.68rem;color:#94a3b8;margin-top:9px}',
    '@media(max-width:900px){.cc-mask{padding:8px}.cc-modal{padding:14px}.cc-table{font-size:.7rem}}'
  ].join('');
  document.head.appendChild(css);

  global.CrossCampus = { open: open, close: close };
})(window);
