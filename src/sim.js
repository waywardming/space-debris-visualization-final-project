/* 第 5 章 · 未来模拟（05-未来模拟.html）
   读 window.SIM_FUTURE 与 window.SIM_COLLISION：本页所有数字都由数据文件算出，不在这里手写序列值。
   绘图用 2D canvas；三维推演点云由前端方接入 #sim-3d。 */
(function () {
  'use strict';

  var DATA = window.SIM_FUTURE;
  var canvas = document.getElementById('sim-chart');
  var fallback = document.getElementById('sim-chart-fallback');
  var ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;

  if (!DATA || !DATA.years || !DATA.series || !canvas || !ctx) {
    if (fallback) fallback.hidden = false;
    if (canvas) canvas.hidden = true;
    return;
  }

  function $(id) { return document.getElementById(id); }
  function setText(id, text) {
    var el = $(id);
    if (el) el.textContent = text;
  }
  function esc(text) {
    return String(text).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtInt(n) { return Math.round(n).toLocaleString('en-US'); }
  function fmtDec(n, d) { return Number(n).toFixed(d); }
  function fmtAnchor(n) {
    return Math.abs(n - Math.round(n)) < 1e-9 ? fmtInt(n) : fmtDec(n, 2);
  }

  /* ---------- 数据骨架 ---------- */
  var YEARS = DATA.years.slice();
  var N = YEARS.length;
  var FIRST = YEARS[0];
  var LAST = YEARS[N - 1];

  var snapshotMatch = /^(\d{4})/.exec(String(DATA.baseSnapshot || ''));
  var ANCHOR = snapshotMatch ? Number(snapshotMatch[1]) : 0;
  if (YEARS.indexOf(ANCHOR) < 0 || ANCHOR >= LAST) ANCHOR = 2026;
  if (YEARS.indexOf(ANCHOR) < 0) ANCHOR = YEARS[N - 2];
  var SPLIT = YEARS.indexOf(ANCHOR);

  var SCENARIO_COLORS = { freeze: '#8fe8e0', trend: '#f7c473', expand: '#b5a5ff' };
  var SCN = ['freeze', 'trend', 'expand'].map(function (key) {
    var found = (DATA.scenarios || []).filter(function (s) { return s && s.key === key; })[0];
    return { key: key, label: found ? found.label : key, color: SCENARIO_COLORS[key] };
  });

  function seriesOf(key, scn) {
    var group = DATA.series[key];
    if (!group || !group[scn] || group[scn].length !== N) return null;
    return group[scn];
  }

  /* 碰撞项情景：β 由 (K/2)·σ·v_rel/V_shell 物理标定，σ 取 2–10 m² 的假设区间。
     数据文件存低/中/高三档（cases.low/mid/high），每档各有 stop/keep 两条曲线；
     渲染层不做递推：模型只在 src/prepare_collision.mjs 里实现一次。 */
  var COLLISION_COLORS = { stop: '#8fe8e0', keep: '#f7c473' };
  /* 生成端在 1e8 截断：截断后的数只说明方程发散，不能当读数报。 */
  var COLL_CLAMP = 1e8;
  function fmtCollEnd(value) {
    return value >= COLL_CLAMP * 0.999 ? '≥1×10⁸' : fmtInt(value);
  }
  var COLLISION_LABELS = {
    stop: '停止注入（新发射不再产生碎片）',
    keep: '维持注入'
  };

  /* 只做数据搬运：三档的 ratio 与 31 年序列都来自 window.SIM_COLLISION。 */
  function collisionAtBeta() {
    var coll = window.SIM_COLLISION;
    if (!coll || !coll.cases) return null;
    var levels = ['low', 'mid', 'high'];
    for (var i = 0; i < levels.length; i++) {
      var item = coll.cases[levels[i]];
      if (!item || !Array.isArray(item.stop) || !Array.isArray(item.keep)) return null;
    }
    return { coll: coll, low: coll.cases.low, mid: coll.cases.mid, high: coll.cases.high };
  }

  function collisionSeries(model) {
    var obs = DATA.series['leo-debris'] && DATA.series['leo-debris'].trend;
    if (!obs || !model) return null;
    var data = obs.slice(0, SPLIT + 1).concat(model.slice(1));
    return data.length === N ? data : null;
  }

  function fmtBetaC(value) {
    var exp = Math.floor(Math.log10(value));
    var mantissa = value / Math.pow(10, exp);
    var sup = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
    var exponent = String(exp).split('').map(function (ch) { return sup[ch] || ch; }).join('');
    return mantissa.toFixed(3) + '×10' + exponent;
  }

  /* 载荷再入率不写死在页面里：利用「expand 的载荷注入是 trend 的 2 倍」从序列反解。
     P(2027) = P(2026) × (1 − r) + L；两情景相减得 L，再回代求 r（本数据约 6.11%/年）。 */
  function payloadDecayRate() {
    var payload = DATA.series['leo-payloads'];
    var i = YEARS.indexOf(ANCHOR);
    if (!payload || !payload.trend || !payload.expand || i < 0 || i + 1 >= N) return null;
    var inject = payload.expand[i + 1] - payload.trend[i + 1];
    var base = payload.trend[i];
    if (!(inject > 0) || !(base > 0)) return null;
    var rate = 1 - (payload.trend[i + 1] - inject) / base;
    return isFinite(rate) && rate > 0 && rate < 1 ? rate : null;
  }

  /* 碎片 vs 载荷：颜色表示类别（与第 2 章同色），情景由按钮切换 */
  var COMPARE_LINES = [
    { key: 'debris', label: '碎片', color: '#f7c473', series: 'leo-debris' },
    { key: 'payloads', label: '载荷', color: '#8fe8e0', series: 'leo-payloads' }
  ];

  var METRICS = [
    { key: 'leo-debris', label: 'LEO 碎片总量（<2,000 km）', short: 'LEO 碎片总量', unit: '个', decimals: 0, mode: 'scenario' },
    { key: 'station-conj-20km', label: '天宫 72 h 内 <20 km 交会', short: '72 h <20 km', unit: '次 / 72 h', decimals: 2, mode: 'scenario' },
    { key: 'layers', label: '六层碎片数 L1–L6', short: '六层 L1–L6', unit: '个', decimals: 0, mode: 'layers' },
    { key: 'compare', label: '碎片 vs 载荷（<2,000 km）', short: '碎片 vs 载荷', unit: '枚', decimals: 0, mode: 'compare' },
    { key: 'collision', label: 'LEO 碎片 · 带碰撞项 N²（情景假设）', short: '碰撞项 N²', unit: '枚', decimals: 0, mode: 'collision' }
  ].filter(function (m) {
    if (m.mode === 'compare') {
      return !!(DATA.series['leo-debris'] && DATA.series['leo-payloads']);
    }
    if (m.mode === 'collision') return !!window.SIM_COLLISION;
    return m.mode !== 'scenario' || !!DATA.series[m.key];
  });

  var LAYERS = [
    { key: 'layer-L1', code: 'L1', range: '100–400 km', color: '#8fe8e0' },
    { key: 'layer-L2', code: 'L2', range: '400–600 km', color: '#7fc4ff' },
    { key: 'layer-L3', code: 'L3', range: '600–900 km', color: '#b5a5ff' },
    { key: 'layer-L4', code: 'L4', range: '900–2,000 km', color: '#f7c473' },
    { key: 'layer-L5', code: 'L5', range: '2,000–21,000 km', color: '#f98f9a' },
    { key: 'layer-L6', code: 'L6', range: '21,000–40,000 km', color: '#c4e88a' }
  ].filter(function (l) { return !!DATA.series[l.key]; });

  function metricByKey(key) {
    return METRICS.filter(function (m) { return m.key === key; })[0] || METRICS[0];
  }

  /* ---------- 状态与深链 ---------- */
  var state = { metric: METRICS[0] ? METRICS[0].key : 'leo-debris', scenario: 'trend', year: ANCHOR };
  if (state.metric === 'layers' && !LAYERS.length) state.metric = METRICS[0].key;

  var params = null;
  try { params = new URLSearchParams(window.location.search); } catch (e) { params = null; }
  if (params) {
    var caseParam = params.get('case');
    if (caseParam && SCN.some(function (s) { return s.key === caseParam; })) state.scenario = caseParam;
    if (params.has('year')) {
      var yearParam = Math.round(Number(params.get('year')));
      if (YEARS.indexOf(yearParam) >= 0) state.year = yearParam;
    }
  }

  /* ---------- DOM ---------- */
  var metricGroup = $('sim-metric-group');
  var scenarioGroup = $('sim-scenario-group');
  var range = $('sim-year-range');
  var yearOut = $('sim-year-output');
  var readout = $('sim-readout');

  METRICS.forEach(function (m) {
    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = m.short;
    button.title = m.label + ' · ' + m.unit;
    button.dataset.metric = m.key;
    button.addEventListener('click', function () { setMetric(m.key); });
    if (metricGroup) metricGroup.appendChild(button);
  });

  SCN.forEach(function (s) {
    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = s.label;
    button.title = '高亮「' + s.label + '」，其余情景变淡但保留';
    button.dataset.scenario = s.key;
    button.style.setProperty('--c', s.color);
    button.addEventListener('click', function () { setScenario(s.key); });
    if (scenarioGroup) scenarioGroup.appendChild(button);
  });

  function syncPressed() {
    if (metricGroup) {
      Array.prototype.forEach.call(metricGroup.querySelectorAll('button'), function (b) {
        b.setAttribute('aria-pressed', String(b.dataset.metric === state.metric));
      });
    }
    if (scenarioGroup) {
      Array.prototype.forEach.call(scenarioGroup.querySelectorAll('button'), function (b) {
        b.setAttribute('aria-pressed', String(b.dataset.scenario === state.scenario));
      });
    }
  }

  /* 碰撞项视图的六条线由三档情景给出：情景按钮不参与分线，视觉上置灰并禁用指针。 */
  function syncModeChrome() {
    var isCollision = metricByKey(state.metric).mode === 'collision';
    if (scenarioGroup) {
      if (isCollision) {
        scenarioGroup.classList.add('is-inert');
        scenarioGroup.setAttribute('aria-disabled', 'true');
      } else {
        scenarioGroup.classList.remove('is-inert');
        scenarioGroup.removeAttribute('aria-disabled');
      }
    }
  }

  function buildLegend() {
    var box = $('sim-legend-scenarios');
    if (!box) return;
    var m = metricByKey(state.metric);
    if (m.mode === 'collision') {
      box.innerHTML = [
        { key: 'stop', label: '停止注入', color: COLLISION_COLORS.stop },
        { key: 'keep', label: '维持现状注入', color: COLLISION_COLORS.keep }
      ].map(function (line) {
        return '<span class="sim-key" style="--c:' + line.color + '"><i aria-hidden="true"></i>' + esc(line.label) + '</span>';
      }).join('');
      setText('sim-legend-note', 'β = (K/2)·σ·v_rel/V_shell；v_rel 与 K 为实测，σ 取 2–10 m² 假设区间的中位（5 m²）；区间端点值见下方读数');
    } else if (m.mode === 'layers') {
      box.innerHTML = LAYERS.map(function (l) {
        return '<span class="sim-key" style="--c:' + l.color + '"><i aria-hidden="true"></i>' + esc(l.code) + '</span>';
      }).join('');
      var active = SCN.filter(function (s) { return s.key === state.scenario; })[0];
      setText('sim-legend-note', '分层视图只画高亮情景：' + (active ? active.label : state.scenario));
    } else if (m.mode === 'compare') {
      box.innerHTML = COMPARE_LINES.map(function (line) {
        return '<span class="sim-key" style="--c:' + line.color + '"><i aria-hidden="true"></i>' + esc(line.label) + '</span>';
      }).join('');
      setText('sim-legend-note', '本视图颜色表示类别；情景由下方按钮切换');
    } else {
      box.innerHTML = SCN.map(function (s) {
        return '<span class="sim-key" style="--c:' + s.color + '"><i aria-hidden="true"></i>' + esc(s.label) + '</span>';
      }).join('');
      setText('sim-legend-note', '');
    }
  }

  function compareLine(where, debris, payload) {
    return '<p class="sim-compare-line"><span class="sim-compare-where">' + where + '：</span>' +
      '<span class="sim-compare-eq">碎片 <b class="sim-c-debris">' + fmtInt(debris) + '</b> + 载荷 <b class="sim-c-payload">' + fmtInt(payload) + '</b> = <b class="sim-c-total">' + fmtInt(debris + payload) + '</b></span></p>';
  }

  function renderReadout() {
    if (!readout) return;
    var m = metricByKey(state.metric);
    var idx = YEARS.indexOf(state.year);
    var isObs = idx <= SPLIT;
    var html = '';
    if (m.mode === 'collision') {
      var coll = collisionAtBeta();
      if (!coll) {
        readout.innerHTML = '<p class="sim-readout-note">缺少碰撞项情景数据，读数不可用。</p>';
        return;
      }
      var endIdx = coll.mid.stop.length - 1;
      var collParams = coll.coll.params || {};
      var caseParams = collParams.cases || {};
      var lowP = caseParams.low || {};
      var midP = caseParams.mid || {};
      var highP = caseParams.high || {};
      var lowStop = coll.low.stop[endIdx];
      var highStop = coll.high.stop[endIdx];
      var lowKeep = coll.low.keep[endIdx];
      var highKeep = coll.high.keep[endIdx];
      var midStop = coll.mid.stop[endIdx];
      var midKeep = coll.mid.keep[endIdx];
      var ratioText = function (item) {
        var value = Number(item.ratio);
        return isFinite(value) ? value.toFixed(3) : '—';
      };
      var betaC = collParams.betaC ? fmtBetaC(collParams.betaC) : '—';
      /* 相对 2026 锚点的变化：超过 10 倍就报倍数，避免 +49250% 那种噪音。 */
      var n0 = Number(collParams.anchorN) || 0;
      var pct = function (value) {
        if (value >= COLL_CLAMP * 0.999) return '已截断';
        if (!(n0 > 0)) return '';
        var ratio = value / n0;
        if (ratio >= 10) return '较 ' + ANCHOR + ' ×' + Math.round(ratio) + ' 倍';
        var p = Math.round((ratio - 1) * 100);
        return '较 ' + ANCHOR + ' ' + (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p) + '%';
      };
      html = '<p class="sim-beta-line">β/β_c = <b class="mono">' + ratioText(midP) + '</b>（σ=' + fmtAnchor(midP.sigma) + ' m²、K=' + fmtInt(midP.K) + '）· ' + LAST + ' 年：停止注入 <b class="mono">' + fmtCollEnd(midStop) + '</b> 枚（' + pct(midStop) + '） · 维持注入 <b class="mono">' + fmtCollEnd(midKeep) + '</b> 枚（' + pct(midKeep) + '）</p>' +
        '<p class="sim-beta-rule">β = (K/2)·σ·v_rel/V_shell：v_rel 与 K 是实测，σ 是本页的假设区间 2–10 m²，图上取中位 σ=' + fmtAnchor(midP.sigma) + ' m²。β_c = r²/(4I) ≈ ' + betaC + ' 是碎片口径解析阈值。</p>' +
        '<p class="sim-readout-note">σ 取 2–10 m² 时 β/β_c 在 ' + ratioText(lowP) + '–' + ratioText(highP) + ' 之间，' + LAST + ' 年停注 ' + fmtCollEnd(lowStop) + '–' + fmtCollEnd(highStop) + ' 枚、维持 ' + fmtCollEnd(lowKeep) + '–' + fmtCollEnd(highKeep) + ' 枚；临界线 β/β_c = 1 落在 σ ≈ 6 m²，落在区间中部——「会不会失控」是区间结论，图上只画中位档。</p>';
      readout.innerHTML = html;
      return;
    }
    if (m.mode === 'compare') {
      var l2Debris = seriesOf('layer-L2', state.scenario);
      var l2Payload = seriesOf('l2-payloads', state.scenario);
      var activeScn = SCN.filter(function (s) { return s.key === state.scenario; })[0];
      if (!l2Debris || !l2Payload) {
        readout.innerHTML = '<p class="sim-readout-note">缺少 400–600 km 的分层序列，读数不可用。</p>';
        return;
      }
      var endIdx = N - 1;
      html = '<div class="sim-compare-lines">' +
        compareLine('400–600 km · ' + ANCHOR, l2Debris[SPLIT], l2Payload[SPLIT]) +
        compareLine('400–600 km · ' + LAST + '（' + esc(activeScn ? activeScn.label : state.scenario) + '）', l2Debris[endIdx], l2Payload[endIdx]) +
        '</div>';
      if (state.scenario === 'freeze') {
        html += '<p class="sim-compare-note">不新增碎裂不改变发射，所以载荷曲线与维持现状重合。</p>';
      }
      readout.innerHTML = html;
      return;
    }
    html = '<div class="sim-readout-head">' +
      '<span class="sim-readout-year mono">' + state.year + '</span>' +
      '<span class="sim-readout-tag' + (isObs ? '' : ' sim-fut') + '">' + (isObs ? '观测段' : '推演段') + '</span>' +
      '<span class="sim-readout-metric">' + esc(m.label) + ' · ' + esc(m.unit) + '</span>' +
      '</div>';
    if (m.mode === 'layers') {
      var active = SCN.filter(function (s) { return s.key === state.scenario; })[0];
      html += '<ul class="sim-readout-list">' + LAYERS.map(function (l) {
        var value = DATA.series[l.key][state.scenario][idx];
        return '<li style="--c:' + l.color + '"><i aria-hidden="true"></i><span>' + esc(l.code) + '</span>' +
          '<small>' + esc(l.range) + '</small><b class="mono">' + fmtInt(value) + '</b></li>';
      }).join('') + '</ul>';
      html += '<p class="sim-readout-note">分层视图只画高亮情景：' + esc(active ? active.label : state.scenario) + '。切换上面的情景会换一整组层线。</p>';
    } else {
      html += '<ul class="sim-readout-list">' + SCN.map(function (s) {
        var data = seriesOf(m.key, s.key);
        if (!data) return '';
        var value = m.decimals ? fmtDec(data[idx], m.decimals) : fmtInt(data[idx]);
        var cls = s.key === state.scenario ? '' : ' class="sim-quiet"';
        return '<li style="--c:' + s.color + '"' + cls + '><i aria-hidden="true"></i><span>' + esc(s.label) + '</span>' +
          '<b class="mono">' + value + '</b></li>';
      }).join('') + '</ul>';
    }
    readout.innerHTML = html;
  }

  /* ---------- 交互 ---------- */
  var urlTimer = null;
  function scheduleUrl() {
    if (urlTimer) clearTimeout(urlTimer);
    urlTimer = setTimeout(syncUrl, 180);
  }
  function syncUrl() {
    try {
      var url = new URL(window.location.href);
      url.searchParams.set('case', state.scenario);
      url.searchParams.set('year', String(state.year));
      window.history.replaceState(null, '', url.href);
    } catch (e) { /* 深链同步失败不影响页面 */ }
  }

  function setMetric(key) {
    if (state.metric === key) return;
    state.metric = key;
    syncPressed();
    syncModeChrome();
    buildLegend();
    renderReadout();
    draw();
  }

  function setScenario(key) {
    if (state.scenario === key) return;
    state.scenario = key;
    syncPressed();
    buildLegend();
    renderReadout();
    scheduleUrl();
    draw();
  }

  function setYear(year, silent) {
    year = Math.round(year);
    if (YEARS.indexOf(year) < 0) return;
    state.year = year;
    if (range) range.value = String(year);
    if (yearOut) yearOut.textContent = String(year);
    renderReadout();
    if (!silent) scheduleUrl();
    draw();
  }

  var hovering = null;
  var dragging = false;

  function yearAt(ev) {
    if (!geo) return state.year;
    var rect = canvas.getBoundingClientRect();
    var x = ev.clientX - rect.left;
    var t = (x - geo.x0) / Math.max(1, geo.x1 - geo.x0);
    t = Math.max(0, Math.min(1, t));
    return Math.round(FIRST + t * (LAST - FIRST));
  }

  canvas.addEventListener('pointerdown', function (ev) {
    if (ev.button !== undefined && ev.button !== 0) return;
    dragging = true;
    hovering = null;
    if (canvas.setPointerCapture) {
      try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }
    }
    setYear(yearAt(ev));
  });

  canvas.addEventListener('pointermove', function (ev) {
    if (dragging) {
      setYear(yearAt(ev));
      return;
    }
    hovering = yearAt(ev);
    draw();
  });

  function endDrag(ev) {
    dragging = false;
    if (canvas.releasePointerCapture) {
      try { canvas.releasePointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }
    }
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', function () {
    hovering = null;
    dragging = false;
    draw();
  });

  canvas.addEventListener('keydown', function (ev) {
    var i = YEARS.indexOf(state.year);
    var next = null;
    if (ev.key === 'ArrowLeft') next = Math.max(0, i - 1);
    else if (ev.key === 'ArrowRight') next = Math.min(N - 1, i + 1);
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = N - 1;
    else if (ev.key === 'PageUp') next = Math.max(0, i - 10);
    else if (ev.key === 'PageDown') next = Math.min(N - 1, i + 10);
    if (next !== null) {
      ev.preventDefault();
      setYear(YEARS[next]);
    }
  });

  if (range) {
    range.min = String(FIRST);
    range.max = String(LAST);
    range.value = String(state.year);
    range.addEventListener('input', function () { setYear(Number(range.value)); });
  }
  if (yearOut) yearOut.textContent = String(state.year);

  /* ---------- 画布 ---------- */
  var FONT_MONO = '10px "Cascadia Mono", Consolas, "Courier New", monospace';
  var FONT_MONO_SMALL = '9.5px "Cascadia Mono", Consolas, "Courier New", monospace';
  var FONT_UI = '11px "Microsoft YaHei", "Segoe UI", system-ui, sans-serif';
  var FONT_UI_SMALL = '10px "Microsoft YaHei", "Segoe UI", system-ui, sans-serif';
  var FONT_TOOL = '10.5px "Microsoft YaHei", "Segoe UI", system-ui, sans-serif';

  var view = { w: 0, h: 0 };
  var geo = null;

  function geom() {
    var w = view.w, h = view.h;
    var narrow = w < 620;
    var padL = narrow ? 48 : 56;
    var padR = narrow ? 58 : 92;
    var padT = narrow ? 26 : 30;
    var padB = narrow ? 26 : 30;
    var x0 = padL;
    var x1 = Math.max(padL + 80, w - padR);
    var y0 = padT;
    var y1 = Math.max(padT + 80, h - padB);
    var span = LAST - FIRST || 1;
    return {
      w: w, h: h, x0: x0, x1: x1, y0: y0, y1: y1, narrow: narrow,
      x: function (year) { return x0 + (year - FIRST) / span * (x1 - x0); }
    };
  }

  function currentLines() {
    var m = metricByKey(state.metric);
    if (m.mode === 'layers') {
      return LAYERS.map(function (l) {
        var data = seriesOf(l.key, state.scenario);
        return data ? { key: l.key, label: l.code, color: l.color, data: data } : null;
      }).filter(Boolean);
    }
    if (m.mode === 'compare') {
      return COMPARE_LINES.map(function (line) {
        var data = seriesOf(line.series, state.scenario);
        return data ? { key: line.key, label: line.label, color: line.color, data: data } : null;
      }).filter(Boolean);
    }
    if (m.mode === 'collision') {
      var coll = collisionAtBeta();
      if (!coll) return [];
      var midKeep = collisionSeries(coll.mid.keep);
      var midStop = collisionSeries(coll.mid.stop);
      if (!midKeep || !midStop) return [];
      /* 只画中位档：σ=5 m²、K=2,000（β/β_c≈0.83）。低/高三档留在数据文件里作审计，
         区间值写进读数第二行，不再上屏，避免六条线互相压。 */
      return [
        { key: 'keep', label: COLLISION_LABELS.keep, color: COLLISION_COLORS.keep, data: midKeep },
        { key: 'stop', label: COLLISION_LABELS.stop, color: COLLISION_COLORS.stop, data: midStop }
      ];
    }
    return SCN.map(function (s) {
      var data = seriesOf(m.key, s.key);
      return data ? { key: s.key, label: s.label, color: s.color, data: data } : null;
    }).filter(Boolean);
  }

  function niceStep(raw) {
    if (!isFinite(raw) || raw <= 0) return 1;
    var mag = Math.pow(10, Math.floor(Math.log10(raw)));
    var norm = raw / mag;
    var mult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 3 ? 3 : norm <= 5 ? 5 : 10;
    return mult * mag;
  }

  function buildScale(lines) {
    var max = 0;
    lines.forEach(function (line) {
      for (var i = 0; i < N; i++) if (line.data[i] > max) max = line.data[i];
    });
    var target = max * 1.1;
    if (!(target > 0)) target = 1;
    var step = niceStep(target / 4);
    if (!isFinite(step) || step <= 0) step = 1;
    return { max: Math.ceil(target / step) * step, step: step };
  }

  /* 仅碰撞项视图用倍数轴：g(v) = log10(v / N0)，N0 = params.anchorN（2026 锚点）。
     起点 g = 0 固定落在 1/4 高度：gBottom = −0.25S、gTop = 0.75S；
     S 取包住六条线全部点的最小值，再加 8% 余量。其它视图继续走 buildScale 的线性轴。 */
  function buildRatioScale(lines) {
    var coll = window.SIM_COLLISION;
    var n0 = coll && coll.params ? Number(coll.params.anchorN) : NaN;
    if (!(n0 > 0)) n0 = 1;
    var gMin = 0;
    var gMax = 0;
    lines.forEach(function (line) {
      for (var i = 0; i < line.data.length; i++) {
        var v = line.data[i];
        if (!(v > 0) || !isFinite(v)) continue;
        var gv = Math.log10(v / n0);
        if (gv < gMin) gMin = gv;
        if (gv > gMax) gMax = gv;
      }
    });
    var span = 1.08 * Math.max((0 - gMin) / 0.25, (gMax - 0) / 0.75);
    if (!(span > 0) || !isFinite(span)) span = 1;
    return { n0: n0, bottom: -0.25 * span, top: 0.75 * span, span: span };
  }

  function ratioTickLabel(k) {
    if (k === 0) return '×1';
    var value = Math.pow(2, k);
    return '×' + (k > 0 ? value : Number(value.toFixed(3)));
  }

  /* 刻度候选为 2 的整数次幂（×0.125 … ×64），只留落在 [bottom, top] 里的。
     相邻标签屏幕距离不足 34px 时从 ×1 向两侧按步长 2 抽稀；×1 永不删除。 */
  function ratioTicks(scale, Y) {
    var ticks = [];
    for (var k = -3; k <= 6; k++) {
      var gv = k * Math.log10(2);
      if (gv < scale.bottom || gv > scale.top) continue;
      ticks.push({ k: k, y: Y(Math.pow(2, k) * scale.n0) });
    }
    var one = -1;
    for (var i = 0; i < ticks.length; i++) if (ticks[i].k === 0) one = i;
    if (one < 0) return ticks;
    var step = 1;
    var kept = ticks;
    while (step <= 64) {
      kept = ticks.filter(function (tick, index) { return Math.abs(index - one) % step === 0; });
      var ok = true;
      for (var j = 1; j < kept.length; j++) {
        if (Math.abs(kept[j].y - kept[j - 1].y) < 34) { ok = false; break; }
      }
      if (ok) break;
      step *= 2;
    }
    return kept;
  }

  function fmtAxis(value, step) {
    if (step < 1) return value.toFixed(step < 0.1 ? 2 : 1);
    return fmtInt(value);
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function haloText(text, x, y, color, font, align, baseline) {
    ctx.font = font;
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = '#0b1422';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  function drawLine(line, fallbackAlpha, width, g, Y) {
    ctx.save();
    ctx.globalAlpha = line.alpha != null ? line.alpha : fallbackAlpha;
    ctx.strokeStyle = line.color;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash([]);
    ctx.beginPath();
    for (var i = 0; i <= SPLIT; i++) {
      var px = g.x(YEARS[i]), py = Y(line.data[i]);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    for (var j = SPLIT; j < N; j++) {
      var qx = g.x(YEARS[j]), qy = Y(line.data[j]);
      if (j === SPLIT) ctx.moveTo(qx, qy); else ctx.lineTo(qx, qy);
    }
    ctx.stroke();
    ctx.restore();
  }

  function stackLabels(items, gap, top, bottom) {
    var sorted = items.slice().sort(function (a, b) { return a.y - b.y; });
    var placed = [];
    for (var i = 0; i < sorted.length; i++) {
      var y = Math.max(sorted[i].y, top);
      if (i > 0 && y < placed[i - 1].y + gap) y = placed[i - 1].y + gap;
      placed.push({ y: y, item: sorted[i] });
    }
    var overflow = placed.length ? placed[placed.length - 1].y - bottom : 0;
    if (overflow > 0) {
      for (var j = 0; j < placed.length; j++) placed[j].y -= overflow;
    }
    return placed;
  }

  function drawHover(g, Y, lines, m) {
    var idx = YEARS.indexOf(hovering);
    if (idx < 0) return;
    var px = g.x(hovering);
    ctx.save();
    ctx.strokeStyle = 'rgba(234,241,248,0.26)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(px, g.y0);
    ctx.lineTo(px, g.y1);
    ctx.stroke();
    ctx.restore();

    lines.forEach(function (line) {
      ctx.beginPath();
      ctx.arc(px, Y(line.data[idx]), 3, 0, Math.PI * 2);
      ctx.fillStyle = '#0b1422';
      ctx.fill();
      ctx.strokeStyle = line.color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });

    var rows = lines.map(function (line) {
      return {
        color: line.color,
        label: line.tip || line.label,
        value: m.decimals ? fmtDec(line.data[idx], m.decimals) : fmtInt(line.data[idx])
      };
    });
    var title = hovering + ' · ' + (idx <= SPLIT ? '观测段' : '推演');

    ctx.font = FONT_TOOL;
    var boxW = ctx.measureText(title).width + 20;
    rows.forEach(function (row) {
      var w = ctx.measureText(row.label).width + ctx.measureText(row.value).width + 40;
      if (w > boxW) boxW = w;
    });
    boxW = Math.min(Math.max(boxW, 116), 196);
    var rowH = 14;
    var boxH = 24 + rows.length * rowH + 4;
    var bx = px + 14;
    if (bx + boxW > g.x1 - 2) bx = px - 14 - boxW;
    bx = Math.max(g.x0 + 2, Math.min(bx, g.x1 - boxW - 2));
    var by = g.y0 + 6;
    if (by + boxH > g.y1 - 2) by = g.y1 - boxH - 2;

    ctx.fillStyle = 'rgba(13,23,38,0.96)';
    ctx.strokeStyle = '#3b5166';
    ctx.lineWidth = 1;
    roundRect(bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.stroke();

    ctx.font = FONT_TOOL;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#eaf1f8';
    ctx.fillText(title, bx + 9, by + 12);

    rows.forEach(function (row, i) {
      var ty = by + 24 + i * rowH + rowH / 2 - 1;
      ctx.fillStyle = row.color;
      ctx.fillRect(bx + 9, ty - 3.5, 7, 7);
      ctx.fillStyle = '#97a8bd';
      ctx.font = FONT_UI_SMALL;
      ctx.textAlign = 'left';
      var labelText = row.label;
      var maxLabelW = boxW - 7 - 9 - 8 - ctx.measureText(row.value).width - 16;
      while (labelText.length > 2 && ctx.measureText(labelText).width > maxLabelW) {
        labelText = labelText.slice(0, -1);
      }
      ctx.fillText(labelText, bx + 21, ty);
      ctx.fillStyle = '#eaf1f8';
      ctx.font = FONT_MONO;
      ctx.textAlign = 'right';
      ctx.fillText(row.value, bx + boxW - 9, ty);
    });
  }

  function draw() {
    if (!view.w || !view.h) return;
    var g = geom();
    geo = g;
    var m = metricByKey(state.metric);
    var lines = currentLines();
    if (!lines.length) return;
    var isRatio = m.mode === 'collision';
    var scale = isRatio ? null : buildScale(lines);
    var ratioScale = isRatio ? buildRatioScale(lines) : null;
    function Y(v) {
      if (isRatio) {
        var gv = Math.log10((v > 0 ? v : 1e-9) / ratioScale.n0);
        return g.y1 - (gv - ratioScale.bottom) / ratioScale.span * (g.y1 - g.y0);
      }
      return g.y1 - (v / scale.max) * (g.y1 - g.y0);
    }
    var ratioTickList = isRatio ? ratioTicks(ratioScale, Y) : null;

    ctx.clearRect(0, 0, view.w, view.h);

    /* 观测段底纹：2015–2026 */
    ctx.fillStyle = 'rgba(143,232,224,0.032)';
    ctx.fillRect(g.x(FIRST), g.y0, Math.max(0, g.x(ANCHOR) - g.x(FIRST)), g.y1 - g.y0);

    /* 横向网格 + 纵轴刻度 */
    if (isRatio) {
      ratioTickList.forEach(function (tick) {
        var ry = Math.round(tick.y) + 0.5;
        ctx.beginPath();
        ctx.strokeStyle = tick.k === 0 ? '#2f445a' : '#172433';
        ctx.lineWidth = 1;
        ctx.moveTo(g.x0, ry);
        ctx.lineTo(g.x1, ry);
        ctx.stroke();
        haloText(ratioTickLabel(tick.k), g.x0 - 8, ry, tick.k === 0 ? '#d8e4f0' : '#7f93a8', FONT_MONO, 'right', 'middle');
      });
    } else {
      var tickCount = Math.round(scale.max / scale.step);
      for (var i = 0; i <= tickCount; i++) {
        var value = i * scale.step;
        var gy = Math.round(Y(value)) + 0.5;
        ctx.beginPath();
        ctx.strokeStyle = i === 0 ? '#2f445a' : '#172433';
        ctx.lineWidth = 1;
        ctx.moveTo(g.x0, gy);
        ctx.lineTo(g.x1, gy);
        ctx.stroke();
        haloText(fmtAxis(value, scale.step), g.x0 - 8, gy, '#7f93a8', FONT_MONO, 'right', 'middle');
      }
    }

    /* 纵轴：指标名 + 单位 */
    ctx.font = FONT_UI_SMALL;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#8094a9';
    ctx.fillText(isRatio
      ? m.label + ' · 相对 ' + ANCHOR + ' 锚点（×1 = ' + fmtInt(ratioScale.n0) + ' 枚）'
      : m.label + ' · ' + m.unit, g.x0, g.y0 - 11);

    /* 横轴年份 */
    var ticks = [];
    var stepYears = (g.x1 - g.x0) < 300 ? 10 : 5;
    for (var ty = FIRST; ty <= LAST; ty += stepYears) ticks.push(ty);
    if (ticks[ticks.length - 1] !== LAST) {
      if (LAST - ticks[ticks.length - 1] < 4) ticks[ticks.length - 1] = LAST;
      else ticks.push(LAST);
    }
    ctx.font = FONT_MONO;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ticks.forEach(function (year) {
      ctx.fillStyle = year === ANCHOR ? '#8fe8e0' : '#7f93a8';
      ctx.fillText(String(year), g.x(year), g.y1 + 16);
    });

    /* 2026 分界线 */
    var xSplit = Math.round(g.x(ANCHOR)) + 0.5;
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(143,232,224,0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(xSplit, g.y0);
    ctx.lineTo(xSplit, g.y1);
    ctx.stroke();
    ctx.restore();

    var dividerLabel = ANCHOR + ' · 观测 → 推演';
    ctx.font = FONT_UI_SMALL;
    var labelW = ctx.measureText(dividerLabel).width + 12;
    var labelX = g.x(ANCHOR) + 5;
    if (labelX + labelW > g.x1) labelX = g.x(ANCHOR) - 5 - labelW;
    ctx.fillStyle = 'rgba(9,18,30,0.92)';
    ctx.strokeStyle = 'rgba(143,232,224,0.35)';
    ctx.lineWidth = 1;
    roundRect(labelX, g.y0 + 4, labelW, 18, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#8fe8e0';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(dividerLabel, labelX + 6, g.y0 + 13);

    /* 曲线：实线观测段 + 虚线推演段 */
    lines.forEach(function (line) {
      var active = (m.mode === 'layers' || m.mode === 'compare' || m.mode === 'collision')
        ? true
        : line.key === state.scenario;
      drawLine(line, active ? 1 : 0.38, active ? 2.2 : 1.4, g, Y);
    });

    /* 2026 锚点圆点 */
    if (m.mode === 'layers' || m.mode === 'compare') {
      lines.forEach(function (line) {
        ctx.beginPath();
        ctx.arc(g.x(ANCHOR), Y(line.data[SPLIT]), 3, 0, Math.PI * 2);
        ctx.fillStyle = '#0b1422';
        ctx.fill();
        ctx.strokeStyle = line.color;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      });
    } else {
      ctx.beginPath();
      ctx.arc(g.x(ANCHOR), Y(lines[0].data[SPLIT]), 3.6, 0, Math.PI * 2);
      ctx.fillStyle = '#eaf1f8';
      ctx.fill();
      ctx.strokeStyle = '#8fe8e0';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    /* 选中年份的圆点 */
    var idx = YEARS.indexOf(state.year);
    if (idx >= 0 && idx !== SPLIT) {
      var dotLines = (m.mode === 'layers' || m.mode === 'compare' || m.mode === 'collision' || idx > SPLIT)
        ? lines
        : lines.filter(function (line) { return line.key === state.scenario; });
      dotLines.forEach(function (line) {
        ctx.beginPath();
        ctx.arc(g.x(state.year), Y(line.data[idx]), 3.4, 0, Math.PI * 2);
        ctx.fillStyle = '#0b1422';
        ctx.fill();
        ctx.strokeStyle = line.color;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      });
    }

    /* 2026 观测读数（保证锚点数值能被直接读出） */
    if (m.mode === 'compare') {
      lines.slice().sort(function (a, b) { return b.data[SPLIT] - a.data[SPLIT]; }).forEach(function (line, i) {
        var value = line.data[SPLIT];
        var text = (g.narrow ? '' : line.label + ' ') + fmtInt(value);
        haloText(text, g.x(ANCHOR) - 8, Y(value) + (i === 0 ? -12 : 14), line.color, FONT_MONO, 'right', 'middle');
      });
    } else if (m.mode !== 'layers') {
      var anchorValue = lines[0].data[SPLIT];
      var anchorText = ANCHOR + ' · ' + (m.decimals ? fmtDec(anchorValue, m.decimals) : fmtInt(anchorValue));
      haloText(anchorText, g.x(ANCHOR) - 8, Y(anchorValue) + 16, '#d8e4f0', FONT_MONO, 'right', 'middle');
    }

    /* 2056 端点读数 */
    var endItems = lines.filter(function (line) {
      return line.labelEnd !== false;
    }).map(function (line) {
      return {
        y: Y(line.data[N - 1]),
        color: line.color,
        text: ((m.mode === 'layers' || (m.mode === 'compare' && !g.narrow)) ? line.label + ' ' : '') +
          (m.mode === 'collision' ? fmtCollEnd(line.data[N - 1])
            : m.decimals ? fmtDec(line.data[N - 1], m.decimals) : fmtInt(line.data[N - 1]))
      };
    });
    stackLabels(endItems, 15, g.y0 + 6, g.y1 - 6).forEach(function (placed) {
      var item = placed.item;
      ctx.strokeStyle = item.color;
      ctx.globalAlpha = 0.4;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(g.x1, item.y);
      ctx.lineTo(g.x1 + 5, placed.y);
      ctx.lineTo(g.x1 + 7, placed.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
      haloText(item.text, g.x1 + 8, placed.y, item.color, FONT_MONO_SMALL, 'left', 'middle');
    });

    if (hovering !== null) drawHover(g, Y, lines, m);

    /* 给自验脚本留可读的测量值（CSS 像素；自验时 dpr = 1） */
    canvas.dataset.splitYear = String(ANCHOR);
    canvas.dataset.splitX = xSplit.toFixed(1);
    canvas.dataset.axis = isRatio ? 'ratio' : 'linear';
    canvas.dataset.plotY0 = g.y0.toFixed(1);
    canvas.dataset.plotY1 = g.y1.toFixed(1);
    if (isRatio) {
      canvas.dataset.axisN0 = String(ratioScale.n0);
      canvas.dataset.axisOneY = Y(ratioScale.n0).toFixed(1);
      canvas.dataset.axisStartY = Y(lines[0].data[SPLIT]).toFixed(1);
      canvas.dataset.axisBottom = ratioScale.bottom.toFixed(6);
      canvas.dataset.axisTop = ratioScale.top.toFixed(6);
      canvas.dataset.axisTicks = ratioTickList.map(function (tick) { return ratioTickLabel(tick.k); }).join('|');
      canvas.dataset.collisionLines = lines.map(function (line) { return line.key; }).join('|');
      canvas.dataset.collisionLabelEnd = lines.filter(function (line) {
        return line.labelEnd !== false;
      }).map(function (line) { return line.key; }).join('|');
      canvas.dataset.collisionAlphas = lines.map(function (line) {
        return line.alpha == null ? 'auto' : String(line.alpha);
      }).join('|');
    } else {
      canvas.dataset.axisN0 = '';
      canvas.dataset.axisOneY = '';
      canvas.dataset.axisStartY = '';
      canvas.dataset.axisBottom = '';
      canvas.dataset.axisTop = '';
      canvas.dataset.axisTicks = '';
      canvas.dataset.collisionLines = '';
      canvas.dataset.collisionLabelEnd = '';
      canvas.dataset.collisionAlphas = '';
    }
  }

  function resize() {
    var rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    var w = Math.max(240, Math.round(rect.width));
    var h = Math.max(180, Math.round(rect.height));
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var pw = Math.round(w * dpr);
    var ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    view.w = w;
    view.h = h;
    draw();
  }

  /* ---------- 页面上的静态读数 ---------- */
  function fillPage() {
    var leo = DATA.series['leo-debris'];
    var conj = DATA.series['station-conj-20km'];
    var conj50 = DATA.series['station-conj-50km'];
    var last = N - 1;
    var annual = 365 * 24 / 72;

    if (leo) {
      var obs = leo.trend[SPLIT];
      setText('sim-c-obs-leo', fmtInt(obs));
      setText('sim-c-trend-obs', fmtInt(obs));
      setText('sim-c-freeze-leo', fmtInt(leo.freeze[last]));
      setText('sim-c-trend-leo', fmtInt(leo.trend[last]));
      setText('sim-c-expand-leo', fmtInt(leo.expand[last]));
      var drop = obs > 0 ? Math.round((1 - leo.freeze[last] / obs) * 100) : 0;
      setText('sim-c-freeze-drop', '约 ' + drop + '%');
      setText('sim-c-freeze-drop2', '−' + drop + '%');
      var delta = leo.trend[last] > 0 ? Math.round((leo.expand[last] / leo.trend[last] - 1) * 100) : 0;
      setText('sim-c-expand-delta', '约 ' + delta + '%');
      setText('sim-c-expand-delta2', '约 ' + delta + '%');
      var vsObs = obs > 0 ? Math.round((leo.expand[last] / obs - 1) * 100) : 0;
      setText('sim-c-expand-vs-obs', '约 ' + vsObs + '%');
    }

    if (conj) {
      ['freeze', 'trend', 'expand'].forEach(function (key) {
        var value = conj[key][last];
        setText('sim-c-' + key + '-conj', fmtDec(value, 2));
        setText('sim-c-' + key + '-annual', fmtInt(value * annual));
      });
      setText('sim-c-obs-20', fmtAnchor(conj.trend[SPLIT]));
    }
    if (conj50) setText('sim-c-obs-50', fmtAnchor(conj50.trend[SPLIT]));
    setText('sim-c-annual-factor', annual.toFixed(1));

    var paramsData = DATA.parameters || {};
    var launch = paramsData.launchPerYear ? paramsData.launchPerYear.trend : null;
    var breakup = paramsData.breakupPerYear ? paramsData.breakupPerYear.trend : null;
    var fragments = paramsData.fragmentsPerBreakup ? paramsData.fragmentsPerBreakup.trend : null;
    if (typeof launch === 'number' && typeof breakup === 'number' && typeof fragments === 'number') {
      var injection = launch + breakup * fragments;
      if (injection > 0) setText('sim-c-launch-share', '约 ' + Math.round(launch / injection * 100) + '%');
    }

    var l6 = DATA.series['layer-L6'];
    if (l6 && l6.trend) setText('sim-zero-l6', fmtInt(l6.trend[SPLIT]));

    var l2Debris = DATA.series['layer-L2'];
    var l2Payload = DATA.series['l2-payloads'];
    if (l2Debris && l2Payload && l2Debris.trend && l2Payload.trend) {
      setText('sim-c-l2-debris-2026', fmtInt(l2Debris.trend[SPLIT]));
      setText('sim-c-l2-debris-2056', fmtInt(l2Debris.trend[last]));
      setText('sim-c-l2-payload-2026', fmtInt(l2Payload.trend[SPLIT]));
      setText('sim-c-l2-payload-2056', fmtInt(l2Payload.trend[last]));
    }

    var payloadRate = payloadDecayRate();
    setText('sim-method-payload-decay', payloadRate === null ? '—' : fmtDec(payloadRate * 100, 2));
    var payloadSeries = DATA.series['leo-payloads'];
    if (payloadSeries && payloadSeries.trend) setText('sim-method-payload-anchor', fmtInt(payloadSeries.trend[SPLIT]));

    if (LAYERS.length) {
      var facts = LAYERS.map(function (l) {
        var data = DATA.series[l.key].trend;
        return l.code + ' ' + fmtInt(data[SPLIT]);
      }).join(' · ');
      setText('sim-3d-facts', ANCHOR + ' 年六层碎片数：' + facts + '（个）');
    }

    setText('sim-method-text', DATA.method || '—');
    setText('sim-method-version', 'SIM_FUTURE ' + (DATA.version || '—'));
    setText('sim-method-generated', DATA.generatedAt || '—');
    setText('sim-method-snapshot', DATA.baseSnapshot || '—');
    setText('sim-credit-version', DATA.version || '—');
    setText('sim-credit-generated', DATA.generatedAt || '—');
    setText('sim-credit-snapshot', DATA.baseSnapshot || '—');
  }

  /* ---------- 启动 ---------- */
  syncModeChrome();
  buildLegend();
  syncPressed();
  fillPage();
  renderReadout();
  resize();
  window.addEventListener('resize', resize);
  if (window.ResizeObserver) {
    new ResizeObserver(function () { resize(); }).observe(canvas);
  }
})();
