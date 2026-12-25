/* ============================================================
   common.js — 数据解析与计算核心（无页面依赖）
   全局数据：window.DANZHAO_DATA_2026（assets/data/data_2026.js）
   ============================================================ */

(function (global) {
  'use strict';

  /* 页面要求的科目横向排列顺序 */
  var SUBJECT_ORDER = ['总分', '语文', '数学', '英语', '物理', '化学', '生物',
    '历史', '地理', '政治', '美术', '信息', '职测总分'];

  /* 科目表头别名 → 标准名 */
  var SUBJECT_ALIAS = {
    '信息技术': '信息',
    '信息': '信息',
    '美术': '美术',
    '职测总分': '职测总分',
    '职业技能测试总分': '职测总分',
    '职业适应性测试总分': '职测总分',
    '总分': '总分',
    '总分合计': '总分'
  };

  var SUBJECT_RE = /(语文|数学|英语|物理|化学|生物|历史|地理|政治|美术|信息技术|信息|职测总分|职业技能测试总分|总分)/;

  /* ---------- 基础工具 ---------- */
  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v).trim().replace(/,/g, '');
    if (s === '') return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }

  function trim(s) { return String(s == null ? '' : s).trim(); }

  /* 解析 "语文（100）" / "职测总分(350)" → {key, max} */
  function parseSubjectHeader(cell) {
    if (cell === null || cell === undefined) return null;
    var raw = String(cell).trim();
    var m = raw.match(SUBJECT_RE);
    if (!m) return null;
    var key = SUBJECT_ALIAS[m[1]] || m[1];
    var max = null;
    var mm = raw.match(/[（(](\d+(?:\.\d+)?)\s*[）)]?/);
    if (mm) max = Number(mm[1]);
    return { key: key, max: max };
  }

  /* 班级名 → 考试类 id（"2类1"→2, "10类"→10, "8类"→8） */
  function classToCategory(className) {
    var m = String(className).match(/\s*(\d+)\s*类/);
    if (!m) return null;
    var id = String(parseInt(m[1], 10));
    return global.DANZHAO_DATA_2026[id] ? id : null;
  }

  /* ---------- 成绩工作簿解析（输出每次考试，各自独立排名） ---------- */
  function parseGradeWorkbook(wb) {
    var classes = [];
    wb.SheetNames.forEach(function (sheetName) {
      var ws = wb.Sheets[sheetName];
      if (!ws) return;
      var mat = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
      if (!mat.length) return;

      /* 识别表头行：第1行若直接含科目名，则无“考试名称行”，否则表头在第2行 */
      var headerRow = 1;
      var row0 = mat[0] || [];
      for (var c = 1; c < row0.length; c++) {
        if (row0[c] != null && SUBJECT_RE.test(String(row0[c]))) { headerRow = 0; break; }
      }
      var headRow = mat[headerRow] || [];

      /* 表头定位：兼容「考号在前、姓名在后」与「姓名在前」两类成绩表 */
      var headerText = function (v) { return trim(v).replace(/\s+/g, ''); };
      var findHeaderCol = function (row, keys) {
        var hs = (row || []).map(headerText);
        for (var i = 0; i < hs.length; i++) {
          for (var k = 0; k < keys.length; k++) {
            if (hs[i] && hs[i].indexOf(keys[k]) >= 0) return i;
          }
        }
        return -1;
      };
      var nameCol = findHeaderCol(headRow, ['姓名', '学生姓名', '名字']);
      if (nameCol < 0) nameCol = findHeaderCol(row0, ['姓名', '学生姓名', '名字']);
      var noCol = findHeaderCol(headRow, ['考号', '学号']);
      if (noCol < 0) noCol = findHeaderCol(row0, ['考号', '学号']);
      if (nameCol < 0) {
        /* 旧表无表头时，若第 1 列是长数字、第 2 列是文字，则第 2 列才是姓名 */
        var sample = mat[headerRow + 1] || [];
        nameCol = (/^\d{8,}$/.test(trim(sample[0])) && trim(sample[1]) && !/^\d+$/.test(trim(sample[1]))) ? 1 : 0;
      }
      if (noCol === nameCol) noCol = -1;

      /* 计算每一列的科目归属（排除姓名/考号列） */
      var colSubj = {};
      var lastHeaderCol = 0;
      for (var c2 = 1; c2 < headRow.length; c2++) {
        if (c2 === nameCol || c2 === noCol) continue;
        var p = parseSubjectHeader(headRow[c2]);
        if (p) { colSubj[c2] = p; lastHeaderCol = c2; }
      }
      if (!lastHeaderCol) return;

      /* 考试分组（按第1行标签，保留全部考试） */
      var groups = [];
      if (headerRow === 1) {
        for (var c3 = 1; c3 < row0.length; c3++) {
          if (row0[c3] != null && trim(row0[c3]) !== '') groups.push({ c: c3, label: trim(row0[c3]) });
        }
      }
      if (!groups.length) groups = [{ c: 1, label: '最新成绩' }];
      groups.sort(function (a, b) { return a.c - b.c; });
      groups.forEach(function (g, i) { g.end = (i + 1 < groups.length) ? groups[i + 1].c - 1 : lastHeaderCol; });

      /* 学生名单（全部考试并集，按首次出现顺序） */
      var roster = [];
      var rowByName = {};
      for (var r = headerRow + 1; r < mat.length; r++) {
        var row = mat[r] || [];
        var name = trim(row[nameCol]);
        if (!name) continue;
        if (/均分|平均|人数|统计|合计|最高|最低|备注/.test(name)) continue;
        if (!(name in rowByName)) { roster.push(name); rowByName[name] = row; }
      }
      if (!roster.length) return;

      /* 逐次考试生成成绩与排名 */
      var exams = groups.map(function (g) {
        var students = roster.map(function (name) {
          var rawRow = rowByName[name] || [];
          var no = noCol >= 0 ? trim(rawRow[noCol]) : '';
          var scores = {};
          for (var cc = g.c; cc <= g.end; cc++) {
            var sp = colSubj[cc];
            if (!sp) continue;
            var v = num(rawRow[cc]);
            if (!(sp.key in scores)) scores[sp.key] = { v: v, max: sp.max };
          }
          return { name: name, no: no, scores: scores };
        });

        var rankKey = students.some(function (s) { return s.scores['总分'] && s.scores['总分'].v != null; })
          ? '总分' : '职测总分';
        var ranked = students.filter(function (s) { return s.scores[rankKey] && s.scores[rankKey].v != null; });
        ranked.sort(function (a, b) { return b.scores[rankKey].v - a.scores[rankKey].v; });
        var n = ranked.length;
        ranked.forEach(function (s, i) {
          s.rank = (i > 0 && ranked[i - 1].scores[rankKey].v === s.scores[rankKey].v)
            ? ranked[i - 1].rank : i + 1;
          s.n = n;
        });
        students.forEach(function (s) { if (s.rank == null) { s.rank = null; s.n = n; } });

        var subjectKeys = SUBJECT_ORDER.filter(function (k) {
          return students.some(function (s) { return s.scores[k]; });
        });

        var maxes = students.map(function (s) { return s.scores['总分'] ? s.scores['总分'].max : null; })
          .filter(function (x) { return x != null; });
        var totalMax = maxes.length ? maxes.sort(function (a, b) { return b - a; })[0] : null;

        return {
          label: g.label,
          students: students,
          subjectKeys: subjectKeys,
          rankKey: rankKey,
          totalMax: totalMax,
          rankedCount: n
        };
      });

      classes.push({
        name: sheetName,
        cid: classToCategory(sheetName),
        exams: exams,
        roster: roster,
        examCount: exams.length
      });
    });
    return { classes: classes };
  }

  /* ---------- 目标院校工作簿解析 ---------- */
  function parseTargetWorkbook(wb) {
    var classes = {};
    var sheetNames = [];
    wb.SheetNames.forEach(function (sheetName) {
      var ws = wb.Sheets[sheetName];
      if (!ws) return;
      var mat = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
      if (!mat.length) return;
      var startRow = 0;
      var first = mat[0] || [];
      var a = trim(first[0]), b = trim(first[1]);
      if (a.indexOf('姓名') >= 0 || b.indexOf('院校') >= 0 || b.indexOf('目标') >= 0) startRow = 1;
      var map = {};
      for (var r = startRow; r < mat.length; r++) {
        var row = mat[r] || [];
        var name = trim(row[0]);
        var target = trim(row[1]);
        if (name && target) map[name] = target;
      }
      classes[sheetName] = map;
      sheetNames.push(sheetName);
    });
    return { classes: classes, sheetNames: sheetNames };
  }

  /* ---------- 院校匹配 ---------- */
  function normKey(s) {
    return trim(s).replace(/\s+/g, '').replace(/[（）]/g, function (ch) {
      return ch === '（' ? '(' : ')';
    }).toLowerCase();
  }

  /* 在某类中按名称找院校（精确 → 包含），返回标准院校名 */
  function matchSchoolName(cid, name) {
    var c = global.DANZHAO_DATA_2026[cid];
    if (!c) return null;
    var names = {};
    c.majors.forEach(function (m) { names[m['院校名称']] = 1; });
    var key = normKey(name);
    var list = Object.keys(names);
    var exact = list.filter(function (n) { return normKey(n) === key; });
    if (exact.length) return exact[0];
    var inc = list.filter(function (n) {
      var k = normKey(n);
      return k.indexOf(key) >= 0 || key.indexOf(k) >= 0;
    });
    if (inc.length) {
      inc.sort(function (x, y) { return x.length - y.length; });
      return inc[0];
    }
    return null;
  }

  /* 全类别搜索院校 */
  function findSchoolEverywhere(name) {
    var ids = Object.keys(global.DANZHAO_DATA_2026);
    for (var i = 0; i < ids.length; i++) {
      var hit = matchSchoolName(ids[i], name);
      if (hit) return { cid: ids[i], name: hit };
    }
    return null;
  }

  /* ---------- 一分一档查询 ---------- */
  function totalPopulation(cid) {
    var yy = global.DANZHAO_DATA_2026[cid].yifenyidang;
    var max = 0;
    yy.forEach(function (r) { var n = num(r['累计人数']); if (n != null && n > max) max = n; });
    return max;
  }

  /* 分数 → 累计位次（找分数 ≤ score 的第一行） */
  function rankAtScore(cid, score) {
    if (score == null) return null;
    var yy = global.DANZHAO_DATA_2026[cid].yifenyidang;
    var rows = yy.map(function (r) {
      return { s: num(r['分数']), n: num(r['累计人数']) };
    }).filter(function (r) { return r.s != null && r.n != null; });
    rows.sort(function (a, b) { return b.s - a.s; });
    if (score >= rows[0].s) return Math.max(1, rows[0].n - 50);
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].s <= score) return rows[i].n;
    }
    /* 分数低于一分一档表的最低分段：表里没有该分数段，位次应视为未知，
       不能拿末行的累计人数顶替（否则所有低分都会被算成同一个位次并错配到最低分院校） */
    return null;
  }

  /* 累计位次 → 分数（找累计人数 ≥ rank 的第一行） */
  function scoreAtRank(cid, rank) {
    var yy = global.DANZHAO_DATA_2026[cid].yifenyidang;
    var rows = yy.map(function (r) {
      return { s: num(r['分数']), n: num(r['累计人数']) };
    }).filter(function (r) { return r.s != null && r.n != null; });
    rows.sort(function (a, b) { return b.s - a.s; });
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].n >= rank) return rows[i].s;
    }
    return rows[rows.length - 1].s;
  }

  /* ---------- 院校信息聚合 ---------- */
  function buildSchoolInfo(cid, schoolName) {
    var c = global.DANZHAO_DATA_2026[cid];
    if (!c) return null;
    var stdName = matchSchoolName(cid, schoolName);
    if (!stdName) return null;

    var majorRows = c.majors.filter(function (m) { return m['院校名称'] === stdName; });
    var majors = majorRows.map(function (m) {
      return {
        major: trim(m['专业名称']),
        score: num(m['2026投档最低分']),
        plan: trim(m['计划数']),
        years: trim(m['学制']),
        fee: trim(m['学费(元/年)'])
      };
    });
    var scores = majors.map(function (m) { return m.score; }).filter(function (x) { return x != null; });
    var minScore = scores.length ? Math.min.apply(null, scores) : null;
    var maxScore = scores.length ? Math.max.apply(null, scores) : null;

    var sRow = c.schools.filter(function (s) { return s['院校名称'] === stdName; })[0] || null;
    var address = majorRows.length ? trim(majorRows[0]['院校地址']) : '';

    return {
      cid: cid,
      name: stdName,
      categoryName: c.fullName,
      region: sRow ? trim(sRow['所在地区']) : '',
      nature: sRow ? trim(sRow['办学性质']) : '',
      address: address,
      majors: majors,
      minScore: minScore,
      maxScore: maxScore,
      rank: minScore != null ? rankAtScore(cid, minScore) : null
    };
  }

  /* 给定目标院校名（可能不在本类），返回 {cid, info} */
  function resolveSchool(cid, name) {
    if (cid) {
      var info = buildSchoolInfo(cid, name);
      if (info) return info;
    }
    var ev = findSchoolEverywhere(name);
    if (ev) return buildSchoolInfo(ev.cid, ev.name);
    return null;
  }

  /* 每所院校的最低投档分清单（用于“可达院校”匹配） */
  function schoolMinScoreList(cid) {
    var c = global.DANZHAO_DATA_2026[cid];
    var map = {};
    c.majors.forEach(function (m) {
      var n = m['院校名称'];
      var s = num(m['2026投档最低分']);
      if (s == null) return;
      if (!(n in map) || s < map[n]) map[n] = s;
    });
    return Object.keys(map).map(function (n) { return { name: n, score: map[n] }; });
  }

  /* 候选下限：低于预估分 10 分以上的院校不列入 */
  var TIER_REACH = -10;

  /* ---------- 大类「省内位次」：按投档分从高到低累加招生计划 ----------
     与「河北省高职单招数据查询系统」同口径：
     同一大类内按投档分降序（同分时计划数多的在前），第一条位次 = 其招生计划，
     之后每条 = 前一条位次 + 本条招生计划；结果缓存，与任何排序无关。 */
  var PLAN_RANK_CACHE = {};
  function planRankRows(cid) {
    if (PLAN_RANK_CACHE[cid]) return PLAN_RANK_CACHE[cid];
    var c = global.DANZHAO_DATA_2026[cid];
    if (!c || !c.majors) { PLAN_RANK_CACHE[cid] = []; return []; }
    var rows = [];
    c.majors.forEach(function (m, i) {
      var plan = num(m['计划数']);
      rows.push({
        school: trim(m['院校名称']),
        major: trim(m['专业名称']),
        score: num(m['2026投档最低分']),
        plan: plan == null ? 0 : plan,
        idx: i
      });
    });
    rows.sort(function (a, b) {
      if (a.score == null && b.score == null) return b.plan - a.plan || a.idx - b.idx;
      if (a.score == null) return 1;
      if (b.score == null) return -1;
      if (b.score !== a.score) return b.score - a.score;
      if (b.plan !== a.plan) return b.plan - a.plan;
      return (a.school + a.major).localeCompare(b.school + b.major, 'zh');
    });
    var acc = 0;
    rows.forEach(function (r) { acc += r.plan; r.rank = acc; });
    PLAN_RANK_CACHE[cid] = rows;
    return rows;
  }

  /* 按「院校专业的投档位次」找最接近的一条院校专业。
     说明：学生侧用的是「考生位次」（总分查一分一档得到的累计人数），
     所以院校侧也必须换算成考生口径——即该专业投档最低分在同一张一分一档表里的
     累计人数（行业内称「投档位次」），两者才可比。
     「省内位次」（按投档分从高到低累加招生计划）是名额口径，数量级与考生位次不同，
     直接相减会把学生系统性地压低到低分院校，仅作参考展示，不参与匹配。 */
  function nearestSchoolByRank(cid, rank, preferScore) {
    if (rank == null) return null;
    var rows = planRankRows(cid);
    if (!rows.length) return null;
    var c = global.DANZHAO_DATA_2026[cid];
    var natureMap = {};
    if (c && c.schools) c.schools.forEach(function (s) { natureMap[s['院校名称']] = trim(s['办学性质']); });
    var bestD = null, pool = [];
    rows.forEach(function (r) {
      if (r.score == null) return;
      var kr = rankAtScore(cid, r.score);
      if (kr == null) return;
      var d = Math.abs(kr - rank);
      if (bestD == null || d < bestD - 1e-9) { bestD = d; pool = [r]; }
      else if (Math.abs(d - bestD) < 1e-9) pool.push(r);
    });
    if (!pool.length) return null;
    /* 顶端一段一分一档很稀疏（如 9 类表首 629 分累计 52 人），多个院校会落成同一个投档位次；
       此时优先取投档分不高于考生分的院校（避免“够不上还推荐”），仍再优先公办 */
    var asc = false;
    if (preferScore != null) {
      var under = pool.filter(function (r) { return r.score <= preferScore; });
      if (under.length) pool = under;
      else asc = true;   /* 连最低投档分都高于考生分：取该池里最低分的院校，把差距说得最小 */
    }
    var pub = pool.filter(function (r) { return (natureMap[r.school] || '').indexOf('公办') >= 0; });
    var chosen = (pub.length ? pub : pool).slice().sort(function (a, b) {
      if (a.score !== b.score) return asc ? a.score - b.score : b.score - a.score;
      return a.rank - b.rank;
    })[0];
    return {
      name: chosen.school,
      major: chosen.major,
      minScore: chosen.score,
      rank: rankAtScore(cid, chosen.score),   /* 投档位次：与预估位次同口径 */
      seatRank: chosen.rank,                  /* 省内位次：计划累计，仅作参考 */
      plan: chosen.plan,
      nature: natureMap[chosen.school] || ''
    };
  }

  /* ---------- 学生升学投影 ----------
     输入：cid, classRank(所选范围排名), n(范围参与排名人数),
           totalScore(当前总分, 原始满分), totalMax(本次考试满分)
     预估位次 = 学生总分（按 750 分制折算）查本大类一分一档得到的累计位次（考生口径）；
     可达院校 = 把各院校专业的投档最低分查同一张一分一档表得到「投档位次」，
     与预估位次逐条比较取最接近的一条（同距时公办优先）。
     注意：「省内位次」（按投档分累加招生计划）的名额口径与考生位次数量级不同，
     直接比较会系统性把学生匹配到低分院校，故只作参考展示，不参与匹配。
     分数低于该大类最低投档分时不再给院校，直接判为未达线。
     排名口径 R_rank 仍保留，仅在没有总分时兜底。 */
  function buildProjection(cid, classRank, n, totalScore, totalMax) {
    var N = totalPopulation(cid);
    var c = global.DANZHAO_DATA_2026[cid];

    /* 口径①：排名等比放大（无总分时兜底） */
    var R_rank = (classRank && n) ? Math.ceil(classRank / n * N) : null;

    /* 口径②：总分折算到 750 分制后查一分一档 */
    var convertedScore = null;
    if (totalScore != null) {
      if (totalMax && totalMax > 0 && Math.abs(totalMax - 750) > 1) {
        convertedScore = Math.round(totalScore * 750 / totalMax);
      } else {
        convertedScore = totalScore;
      }
    }
    var R_score = convertedScore != null ? rankAtScore(cid, convertedScore) : null;

    /* 预估位次：一分一档位次为准；仅当完全没有总分时才退回排名口径兜底，
       有总分但分数低于一分一档最低分段时位次视为未知（不能拿排名口径硬折） */
    var R = R_score != null ? R_score : (convertedScore == null ? R_rank : null);
    var projectedScore = convertedScore != null ? convertedScore : (R != null ? scoreAtRank(cid, R) : null);

    var list = schoolMinScoreList(cid);

    /* 院校办学性质映射（公办 / 民办） */
    var natureMap = {};
    if (c) c.schools.forEach(function (s) { natureMap[s['院校名称']] = trim(s['办学性质']); });

    /* 分数口径候选：仅用于「是否达到公办/民办线」的统计 */
    var matches = [];
    list.forEach(function (x) {
      if (projectedScore == null) return;
      var gap = Math.round((projectedScore - x.score) * 10) / 10;
      if (gap < TIER_REACH) return;
      matches.push({
        name: x.name,
        minScore: x.score,
        rank: rankAtScore(cid, x.score),
        nature: natureMap[x.name] || '',
        gap: gap
      });
    });

    var all = list.slice().sort(function (a, b) { return a.score - b.score; });
    var lowest = all.length ? all[0] : null;

    /* 位次口径：与「院校投档位次」最接近的一条院校专业（同口径可比） */
    var rankMatch = nearestSchoolByRank(cid, R, convertedScore);
    /* 分数低于该大类最低投档分 → 一所院校都报不上，直接判未达线，避免错配到最低分院校 */
    if (convertedScore != null && lowest && convertedScore < lowest.score) rankMatch = null;

    var reachablePublic = matches.some(function (x) { return x.nature === '公办'; });
    var reachablePrivate = matches.some(function (x) { return x.nature === '民办'; });

    return {
      N: N,
      R_rank: R_rank,
      R_score: R_score,
      R: R,
      convertedScore: convertedScore,
      projectedScore: projectedScore,
      matches: matches,
      reachablePublic: reachablePublic,
      reachablePrivate: reachablePrivate,
      school: rankMatch ? {
        name: rankMatch.name,
        major: rankMatch.major,
        minScore: rankMatch.minScore,
        rank: rankMatch.rank,
        seatRank: rankMatch.seatRank,
        plan: rankMatch.plan,
        nature: rankMatch.nature,
        rankGap: (R != null && rankMatch.rank != null) ? (rankMatch.rank - R) : null,
        gap: (projectedScore != null && rankMatch.minScore != null)
          ? Math.round((projectedScore - rankMatch.minScore) * 10) / 10 : null
      } : null,
      lowest: lowest ? {
        name: lowest.name,
        minScore: lowest.score,
        rank: rankAtScore(cid, lowest.score),
        nature: natureMap[lowest.name] || ''
      } : null
    };
  }

  /* ---------- 导出 ---------- */
  global.AppCore = {
    SUBJECT_ORDER: SUBJECT_ORDER,
    num: num,
    trim: trim,
    classToCategory: classToCategory,
    parseSubjectHeader: parseSubjectHeader,
    parseGradeWorkbook: parseGradeWorkbook,
    parseTargetWorkbook: parseTargetWorkbook,
    matchSchoolName: matchSchoolName,
    findSchoolEverywhere: findSchoolEverywhere,
    rankAtScore: rankAtScore,
    scoreAtRank: scoreAtRank,
    totalPopulation: totalPopulation,
    buildSchoolInfo: buildSchoolInfo,
    resolveSchool: resolveSchool,
    schoolMinScoreList: schoolMinScoreList,
    planRankRows: planRankRows,
    nearestSchoolByRank: nearestSchoolByRank,
    buildProjection: buildProjection
  };

})(window);
