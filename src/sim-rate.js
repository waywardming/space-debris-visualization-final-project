/* 第 5 章 · 实测计数与标度（V1）
   只读 window.CONJ_RATE：72 h / 30 d 的实测计数与幂律拟合，外加一条 d² 参考线。
   绘图用 2D canvas；观测用实色，d² 用细虚线，翻倍读数只作文字并带推演角标。 */
(function () {
  'use strict';

  var canvas = document.getElementById('sim-rate-chart');
  var section = document.getElementById('sim-rate');
  var fallback = document.getElementById('sim-rate-fallback');
  var DATA = window.CONJ_RATE;
  var ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;

  function fail() {
    if (fallback) fallback.hidden = false;
    if (canvas) canvas.hidden = true;
    var legend = document.getElementById('sim-rate-legend');
    if (legend) legend.hidden = true;
  }

  if (!DATA || !DATA.windows || !DATA.thresholdsKm || !DATA.fit || !canvas || !ctx) {
    fail();
    return;
  }

  function byKey(key) {
    var list = DATA.windows || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].key === key) return list[i];
    }
    return null;
  }

  var H72 = byKey('h72');
  var D30 = byKey('d30');
  var TH = DATA.thresholdsKm.slice();
  var C72 = H72 && H72.counts && H72.counts.total;
  var C30 = D30 && D30.counts && D30.counts.total;

  if (!H72 || !D30 || !C72 || !C30 || C72.length !== TH.length || C30.length !== TH.length) {
    fail();
    return;
  }

  var FIT72 = DATA.fit.h72;
  var FIT30 = DATA.fit.d30;
  if (!FIT72 || !FIT30 || !(FIT72.amp > 0) || !(FIT30.amp > 0)) {
    fail();
    return;
  }

  var X_MIN = TH[0];
  var X_MAX = TH[TH.length - 1];
  var Y_MIN = 1;
  var Y_MAX = 100;
  var ANCHOR_D = 20;
  var anchorIdx = TH.indexOf(ANCHOR_D);
  if (anchorIdx < 0) anchorIdx = Math.min(1, TH.length - 1);
  ANCHOR_D = TH[anchorIdx];
  var ANCHOR_N = C72[anchorIdx];
  var D2_EXP = 2;
  var D2_AMP = ANCHOR_N / Math.pow(ANCHOR_D, D2_EXP);

  var LX_MIN = Math.log(X_MIN);
  var LX_SPAN = Math.log(X_MAX / X_MIN);
  var LY_MIN = Math.log(Y_MIN);
  var LY_SPAN = Math.log(Y_MAX / Y_MIN);

  var MONO = '"Cascadia Mono", "Consolas", monospace';
  var SANS = '"Microsoft YaHei", "Segoe UI", sans-serif';

  var C = {
    plot: '#08111d',
    plotLine: '#2c3c53',
    grid: 'rgba(151,168,189,0.13)',
    tick: '#5d7489',
    tickText: '#97a8bd',
    axisText: '#8094a9',
    h72: '#8fe8e0',
    d30: '#f7c473',
    h72Text: '#c9fbf6',
    d30Text: '#ffe1b3',
    d2: 'rgba(151,168,189,0.58)',
    d2Text: '#8094a9',
    halo: '#0b1422',
    pointText: '#eaf1f8'
  };

  function esc(text) {
    return String(text).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function setText(id, text) {
    var el = document.getElementById(id);
    if (el) el.textContent = text;
  }
  function setHTML(id, html) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = html;
  }
  function fmt1(n) { return Number(n).toFixed(1); }
  function fmt2(n) { return Number(n).toFixed(2); }
  function fmtKm(n) { return Number(n).toFixed(1).replace(/\.0$/, ''); }
  function r2(n) { return Math.round(n * 100) / 100; }

  function refreshAriaLabel() {
    var hText = TH.map(function (d, i) { return d + ' 公里 ' + C72[i] + ' 次'; }).join('、');
    var dText = TH.map(function (d, i) { return d + ' 公里 ' + C30[i] + ' 次'; }).join('、');
    canvas.setAttribute('aria-label',
      '对数坐标图：横轴为阈值 d，' + X_MIN + ' 到 ' + X_MAX + ' 公里；纵轴为计数，1 到 100。' +
      '72 小时窗口实测点为 ' + hText + '，30 天窗口为 ' + dText + '。' +
      '两条实测拟合线斜率都约为 1，近似平行且相差约一个数量级。' +
      '灰色虚线为过 72 小时 ' + ANCHOR_D + ' 公里点的 d² 参考线，在 ' + X_MIN +
      ' 公里处低于实测、在 ' + X_MAX + ' 公里处高于实测。');
  }
  refreshAriaLabel();

  /* ---------- 文案由数据回填（HTML 里保留同值的静态副本） ---------- */
  if (DATA.candidates && DATA.candidates.total) {
    setText('sim-rate-sub', '穿越天宫高度带的 ' + DATA.candidates.total + ' 个候选；每枚物体只计一次最近点。');
  }

  var combinedExp = DATA.fit.combined && isFinite(DATA.fit.combined.exponent)
    ? DATA.fit.combined.exponent
    : 1.0;
  setHTML('sim-rate-caption-1',
    '实测计数按 <span class="mono">d^' + fmt1(combinedExp) + '</span> 增长（72 h 拟合 ' +
    fmt2(FIT72.exponent) + '、30 d 拟合 ' + fmt2(FIT30.exponent) +
    '），明显慢于 <span class="mono">d²</span>。');

  /* 共轨枚数有两个口径，不能混：mean 根数整条在带内 / 瞬时地心距整条在带内。
   * 后者几乎不可能为真——壳层只有 10.9 km 厚，而 J2 短周期项让瞬时地心距每圈摆 ±9 km。 */
  if (DATA.target && DATA.flux && (DATA.flux.colocatedMean || DATA.flux.colocated)) {
    var meanCol = DATA.flux.colocatedMean || DATA.flux.colocated;
    var oscCol = DATA.flux.colocatedOsculating;
    setHTML('sim-rate-caption-2',
      '贡献主体是与天宫同高度的近圆载荷：<b class="mono">' + meanCol.count +
      '</b> 枚的<b>平均轨道</b>整条落在 <span class="mono">' + fmtKm(DATA.target.periKm) + '–' +
      fmtKm(DATA.target.apoKm) + ' km</span> 内，与天宫几乎是同一条轨道面，最近距离由沿迹相位而非截面积决定。' +
      (oscCol && isFinite(oscCol.count)
        ? '（按瞬时地心距算只剩 <b class="mono">' + oscCol.count + '</b> 枚能把整圈装进这 10.9 km 的壳层——壳层比 J2 的每圈摆动还薄，所以这个口径不是判据。）'
        : '') +
      '这是计数增长慢于 <span class="mono">d²</span> 的原因。');
  }

  if (DATA.doubling && DATA.doubling.a && DATA.doubling.b) {
    var a = DATA.doubling.a;
    var b = DATA.doubling.b;
    setHTML('sim-rate-doubling-lines',
      '<span class="sim-rate-doubling-line" title="' + esc(a.derivation || '') + '"><b>× ' +
      fmt1(a.ratio) + '</b> ' + esc(a.label) + '（该层 f = 0）</span>' +
      '<span class="sim-rate-doubling-line" title="' + esc(b.derivation || '') + '"><b>× ' +
      fmt1(b.ratio) + '</b> ' + esc(b.label) + '</span>');
  }

  /* ---------- 绘图 ---------- */
  var X_PAD = 4;
  var Y_PAD = 5;

  function draw(w, h) {
    var legendSpace = 0;
    if (section) {
      var raw = window.getComputedStyle(section).getPropertyValue('--sim-rate-legend-space');
      legendSpace = parseFloat(raw);
      if (!isFinite(legendSpace)) legendSpace = 0;
    }

    var padL = 44;
    var padR = 9;
    var padTop = 10;
    var padBottom = 28;
    var x0 = padL;
    var x1 = w - padR;
    var plotW = Math.max(60, x1 - x0);
    var plotTop = padTop;
    var plotBottom = h - legendSpace - padBottom;
    var plotH = Math.max(60, plotBottom - plotTop);

    function sx(d) {
      return x0 + X_PAD + (Math.log(d) - LX_MIN) / LX_SPAN * (plotW - 2 * X_PAD);
    }
    function sy(n) {
      return plotBottom - Y_PAD - (Math.log(n) - LY_MIN) / LY_SPAN * (plotH - 2 * Y_PAD);
    }

    var narrowPoint = w < 520;
    var radius = narrowPoint ? 3.5 : 4;
    var labelFont = (w < 420 ? 9 : 9.5) + 'px ' + MONO;

    ctx.clearRect(0, 0, w, h);

    /* 绘图区底 */
    ctx.fillStyle = C.plot;
    ctx.fillRect(x0, plotTop, plotW, plotH);
    ctx.strokeStyle = C.plotLine;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, plotTop + 0.5, plotW - 1, plotH - 1);

    /* 网格：x 只画内部的 10 / 20；y 画 2–50 */
    ctx.save();
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    [10, 20].forEach(function (d) {
      var x = Math.round(sx(d)) + 0.5;
      ctx.moveTo(x, plotTop + 2);
      ctx.lineTo(x, plotBottom - 1);
    });
    [2, 5, 10, 20, 50].forEach(function (n) {
      var y = Math.round(sy(n)) + 0.5;
      ctx.moveTo(x0 + 1, y);
      ctx.lineTo(x1 - 1, y);
    });
    ctx.stroke();
    ctx.restore();

    /* 轴线 */
    ctx.strokeStyle = C.plotLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0 + 0.5, plotTop);
    ctx.lineTo(x0 + 0.5, plotBottom + 0.5);
    ctx.moveTo(x0, plotBottom + 0.5);
    ctx.lineTo(x1, plotBottom + 0.5);
    ctx.stroke();

    function powerLine(amp, exp) {
      ctx.beginPath();
      var steps = 180;
      for (var i = 0; i <= steps; i++) {
        var d = X_MIN * Math.pow(X_MAX / X_MIN, i / steps);
        var n = amp * Math.pow(d, exp);
        var x = sx(d);
        var y = sy(n);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 + 1, plotTop + 1, plotW - 2, plotH - 2);
    ctx.clip();

    /* d² 参考线：过 72 h 在 d = 20 的点 */
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = C.d2;
    ctx.lineWidth = 1;
    powerLine(D2_AMP, D2_EXP);

    /* 两条实测拟合：实色 */
    ctx.setLineDash([]);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = C.h72;
    ctx.lineWidth = 1.7;
    powerLine(FIT72.amp, FIT72.exponent);
    ctx.strokeStyle = C.d30;
    powerLine(FIT30.amp, FIT30.exponent);

    ctx.restore();

    /* 实测点 + 数值标签 */
    var points = [];
    var TAU = Math.PI * 2;

    function textHalo(text, x, y, align, color) {
      ctx.font = labelFont;
      ctx.textAlign = align;
      ctx.textBaseline = 'alphabetic';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = C.halo;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    }

    function drawPoint(series, d, n, color, textColor) {
      var x = sx(d);
      var y = sy(n);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, TAU);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = C.halo;
      ctx.stroke();

      var align = d === X_MAX ? 'right' : 'left';
      var dx = align === 'right' ? -7 : 7;
      var labelAbove = (y - 7) > (plotTop + 9);
      textHalo(String(n), x + dx, labelAbove ? y - 7 : y + 14, align, textColor);

      points.push({
        series: series,
        d: d,
        count: n,
        x: r2(x),
        y: r2(y)
      });
    }

    TH.forEach(function (d, i) {
      drawPoint('h72', d, C72[i], C.h72, C.h72Text);
    });
    TH.forEach(function (d, i) {
      drawPoint('d30', d, C30[i], C.d30, C.d30Text);
    });

    /* d² 标注：宽屏放在线的右端上方；窄屏拆成两行放到左上角的空白区 */
    if (plotW < 880) {
      var bx = x0 + 8;
      var by = plotTop + 11;
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = C.d2;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bx, by - 4);
      ctx.lineTo(bx + 14, by - 4);
      ctx.stroke();
      ctx.restore();

      ctx.font = '9.5px ' + SANS;
      ctx.fillStyle = C.d2Text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('d²（三维气体模型）', bx + 19, by);
      ctx.fillText('在这个带里不成立', bx + 19, by + 13);
    } else {
      var note = 'd²（三维气体模型）：在这个带里不成立';
      ctx.font = '9.5px ' + SANS;
      var noteW = ctx.measureText(note).width;
      var noteX = x1 - 6 - noteW;
      var noteY = sy(36);
      ctx.fillStyle = C.d2Text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(note, noteX, noteY);

      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = C.d2;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(noteX - 18, noteY - 4);
      ctx.lineTo(noteX - 6, noteY - 4);
      ctx.stroke();
      ctx.restore();
    }

    /* x 轴刻度：5 / 10 / 20 / 50 */
    var xTicks = [5, 10, 20, 50];
    ctx.font = '9.5px ' + MONO;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = C.tickText;
    for (var xi = 0; xi < xTicks.length; xi++) {
      var xd = xTicks[xi];
      var xx = sx(xd);
      ctx.strokeStyle = C.tick;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(xx) + 0.5, plotBottom);
      ctx.lineTo(Math.round(xx) + 0.5, plotBottom + 4);
      ctx.stroke();

      ctx.textAlign = xi === 0 ? 'left' : (xi === xTicks.length - 1 ? 'right' : 'center');
      ctx.fillText(String(xd), xx, plotBottom + 15);
    }

    /* y 轴刻度：1 / 2 / 5 / 10 / 20 / 50 / 100 */
    var yTicks = [1, 2, 5, 10, 20, 50, 100];
    ctx.font = '9.5px ' + MONO;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = C.tickText;
    for (var yi = 0; yi < yTicks.length; yi++) {
      var yn = yTicks[yi];
      var yy = sy(yn);
      ctx.strokeStyle = C.tick;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0 - 4, Math.round(yy) + 0.5);
      ctx.lineTo(x0, Math.round(yy) + 0.5);
      ctx.stroke();
      ctx.fillText(String(yn), x0 - 7, yy);
    }

    /* 轴标题 */
    ctx.font = '9px ' + SANS;
    ctx.fillStyle = C.axisText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('阈值 d / km', (x0 + x1) / 2, plotBottom + 25);

    ctx.save();
    ctx.translate(11, (plotTop + plotBottom) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('计数', 0, 0);
    ctx.restore();

    /* 给验收脚本读回的只读快照（CSS 像素，相对 canvas 左上角） */
    var plot = {
      left: r2(x0),
      right: r2(x1),
      top: r2(plotTop),
      bottom: r2(plotBottom),
      width: r2(plotW),
      height: r2(plotH),
      legendSpace: r2(legendSpace)
    };
    canvas.dataset.points = JSON.stringify(points);
    canvas.dataset.plot = JSON.stringify(plot);
    window.SIM_RATE_METRICS = {
      width: r2(w),
      height: r2(h),
      plot: plot,
      points: points,
      fits: {
        h72: { amp: FIT72.amp, exponent: FIT72.exponent },
        d30: { amp: FIT30.amp, exponent: FIT30.exponent }
      },
      d2: {
        anchorD: ANCHOR_D,
        anchorN: ANCHOR_N,
        exponent: D2_EXP,
        amp: D2_AMP
      }
    };
  }

  var raf = 0;
  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(function () {
      raf = 0;
      resize();
    });
  }

  function resize() {
    var rect = canvas.getBoundingClientRect();
    var w = Math.round(rect.width * 100) / 100;
    var h = Math.round(rect.height * 100) / 100;
    if (!(w > 0) || !(h > 0)) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    var pw = Math.max(1, Math.round(w * dpr));
    var ph = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(w, h);
  }

  resize();
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  if (window.ResizeObserver) new ResizeObserver(schedule).observe(canvas);
})();
