/* 第 5 章 · 尺寸分级 / 编目外（V1）
   一条 1 mm – 10 m 的对数标尺，只服务 #sim-scale-chart。
   分段边界按真实对数位置计算：5 cm 与 10 cm 在对数轴上只差 0.301 个数量级，
   所以"边界模糊"带本来就很窄，不能为了好看拉宽。 */
(function () {
  'use strict';

  var canvas = document.getElementById('sim-scale-chart');
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;

  var CSS_HEIGHT = 110;
  var MIN = 1e-3;  /* 1 mm */
  var MAX = 1e1;   /* 10 m */
  var LMIN = Math.log(MIN);
  var LSPAN = Math.log(MAX) - LMIN;
  var CM5 = 0.05;
  var CM10 = 0.10;
  var NOTE = '神舟二十号 舷窗裂纹 · 初步判断不到 1 毫米';

  var C = {
    track: '#08111d',
    trackLine: '#2c3c53',
    out: 'rgba(93,116,137,0.22)',
    outLine: 'rgba(93,116,137,0.85)',
    hatch: 'rgba(151,168,189,0.13)',
    gradMid: 'rgba(55,84,92,0.74)',
    cat: '#1b4a51',
    catLine: 'rgba(143,232,224,0.62)',
    tick: '#5d7489',
    tickText: '#97a8bd',
    catText: '#a7f4ee',
    outText: '#b8c7d7',
    edgeText: '#f7c473',
    edge: 'rgba(247,196,115,0.85)',
    note: '#f7c473',
    offFill: 'rgba(247,196,115,0.08)',
    offLine: 'rgba(247,196,115,0.5)',
    offText: '#d9a75e'
  };

  function pathRound(x, y, w, h, r) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, r);
      return;
    }
    r = Math.min(r, w / 2, h / 2);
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

  function arrow(x1, y1, x2, y2) {
    var a = Math.atan2(y2 - y1, x2 - x1);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - 5 * Math.cos(a - 0.5), y2 - 5 * Math.sin(a - 0.5));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - 5 * Math.cos(a + 0.5), y2 - 5 * Math.sin(a + 0.5));
    ctx.stroke();
  }

  function draw(w) {
    var h = CSS_HEIGHT;
    var narrow = w < 480;
    var padL = narrow ? 24 : 30;
    var padR = narrow ? 12 : 24;
    var x0 = padL;
    var x1 = w - padR;
    var plotW = Math.max(40, x1 - x0);
    var bandY = 41;
    var bandH = 36;
    var bandBottom = bandY + bandH;

    function lx(m) {
      return x0 + (Math.log(m) - LMIN) / LSPAN * plotW;
    }

    var x5 = lx(CM5);
    var x10 = lx(CM10);
    var x1cm = lx(0.01);
    var x1m = lx(1);
    var bandW = x10 - x5;

    ctx.clearRect(0, 0, w, h);

    /* 轨道底 */
    pathRound(x0, bandY, plotW, bandH, 6);
    ctx.fillStyle = C.track;
    ctx.fill();

    ctx.save();
    pathRound(x0, bandY, plotW, bandH, 6);
    ctx.clip();

    /* 编目外：半透明 + 斜纹（虚线描边在下面单独画） */
    ctx.fillStyle = C.out;
    ctx.fillRect(x0, bandY, Math.max(0, x5 - x0), bandH);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, bandY, Math.max(0, x5 - x0), bandH);
    ctx.clip();
    ctx.strokeStyle = C.hatch;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var hx = x0 - bandH; hx < x5 + bandH; hx += 9) {
      ctx.moveTo(hx, bandBottom);
      ctx.lineTo(hx + bandH, bandY);
    }
    ctx.stroke();
    ctx.restore();

    /* 约 5–10 cm：从"编目外"的颜色渐变到"可编目"的实色，不是硬切 */
    var grad = ctx.createLinearGradient(x5, 0, x10, 0);
    grad.addColorStop(0, C.out);
    grad.addColorStop(0.45, C.gradMid);
    grad.addColorStop(1, C.cat);
    ctx.fillStyle = grad;
    ctx.fillRect(x5, bandY, Math.max(0.5, x10 - x5), bandH);

    /* > 约 10 cm：实色区带 */
    ctx.fillStyle = C.cat;
    ctx.fillRect(x10, bandY, Math.max(0, x1 - x10), bandH);

    ctx.restore();

    /* 轨道描边 */
    pathRound(x0, bandY, plotW, bandH, 6);
    ctx.strokeStyle = C.trackLine;
    ctx.lineWidth = 1;
    ctx.stroke();

    /* 区带边缘：编目外虚线，过渡带渐变，可编目实线 */
    ctx.lineWidth = 1;
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = C.outLine;
    ctx.beginPath();
    ctx.moveTo(x0, bandY + 0.5);
    ctx.lineTo(x5, bandY + 0.5);
    ctx.moveTo(x0, bandBottom - 0.5);
    ctx.lineTo(x5, bandBottom - 0.5);
    ctx.stroke();
    ctx.restore();

    var edgeGrad = ctx.createLinearGradient(x5, 0, x10, 0);
    edgeGrad.addColorStop(0, C.outLine);
    edgeGrad.addColorStop(1, C.catLine);
    ctx.strokeStyle = edgeGrad;
    ctx.beginPath();
    ctx.moveTo(x5, bandY + 0.5);
    ctx.lineTo(x10, bandY + 0.5);
    ctx.moveTo(x5, bandBottom - 0.5);
    ctx.lineTo(x10, bandBottom - 0.5);
    ctx.stroke();

    ctx.strokeStyle = C.catLine;
    ctx.beginPath();
    ctx.moveTo(x10, bandY + 0.5);
    ctx.lineTo(x1 - 1, bandY + 0.5);
    ctx.moveTo(x10, bandBottom - 0.5);
    ctx.lineTo(x1 - 1, bandBottom - 0.5);
    ctx.stroke();

    /* 刻度：1 mm / 1 cm / 1 m / 10 m 是十倍刻度；5 cm 与 10 cm 单独标记 */
    var mono = '"Cascadia Mono", "Consolas", monospace';
    var sans = '"Microsoft YaHei", "Segoe UI", sans-serif';
    var ticks = [
      { x: x0, label: '1 mm' },
      { x: x1cm, label: '1 cm' },
      { x: x1m, label: '1 m' },
      { x: x1, label: '10 m' }
    ];

    ctx.strokeStyle = C.tick;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var i = 0; i < ticks.length; i++) {
      ctx.moveTo(ticks[i].x + 0.5, bandBottom);
      ctx.lineTo(ticks[i].x + 0.5, bandBottom + 5);
    }
    ctx.moveTo(x10 + 0.5, bandBottom);
    ctx.lineTo(x10 + 0.5, bandBottom + 5);
    ctx.stroke();

    ctx.font = '9.5px ' + mono;
    ctx.fillStyle = C.tickText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (var j = 0; j < ticks.length; j++) {
      ctx.fillText(ticks[j].label, ticks[j].x, bandBottom + 16);
    }

    /* 5 cm 与 10 cm 的边界标签。
       宽度足够时保留两个：5 cm 右对齐到 x5、10 cm 左对齐到 x10，
       这样即使带子很窄，左→右仍然是 5 cm 在前。放不下就只画一个范围标签。 */
    var labelY = bandBottom + 16;
    var roomForTwo = (x10 - x5) >= 64;
    ctx.save();
    ctx.strokeStyle = C.edge;
    ctx.setLineDash([3, 2]);
    ctx.beginPath();
    ctx.moveTo(x5 + 0.5, bandBottom);
    ctx.lineTo(x5 + 0.5, bandBottom + 5);
    ctx.stroke();
    ctx.restore();

    ctx.font = '9.5px ' + mono;
    ctx.fillStyle = C.edgeText;
    ctx.textBaseline = 'alphabetic';
    if (roomForTwo) {
      ctx.textAlign = 'right';
      ctx.fillText('5 cm', x5, labelY);
      ctx.textAlign = 'left';
      ctx.fillText('10 cm', x10, labelY);
    } else {
      ctx.font = '9.5px ' + sans;
      ctx.textAlign = 'center';
      ctx.fillText('约 5–10 cm', (x5 + x10) / 2, labelY);
    }

    /* 段标注 */
    ctx.font = '10px ' + sans;
    ctx.textAlign = 'center';
    ctx.fillStyle = C.outText;
    ctx.fillText('编目外', (x0 + x5) / 2, bandY - 7);

    ctx.fillStyle = C.catText;
    ctx.fillText('可编目', (x10 + x1) / 2, bandY - 7);

    ctx.fillStyle = C.edgeText;
    if (bandW >= 38) {
      ctx.font = (bandW < 60 ? 9 : 10) + 'px ' + sans;
      ctx.fillText('边界模糊', (x5 + x10) / 2, bandY - 7);
    } else {
      /* 420 px 下这条带只有约 25 px 宽：缩短标签，不硬塞四个字 */
      var shortSize = Math.max(7, Math.min(8.5, (bandW - 3) / 2));
      ctx.font = shortSize + 'px ' + sans;
      ctx.fillText('模糊', (x5 + x10) / 2, bandY - 7);
    }

    /* < 1 mm 刻度外：神舟二十号舷窗裂纹的撞击碎片 */
    var offL = 4;
    var offR = x0 - 10;
    if (offR - offL >= 8) {
      pathRound(offL, bandY, offR - offL, bandH, 4);
      ctx.fillStyle = C.offFill;
      ctx.fill();
      ctx.save();
      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = C.offLine;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate((offL + offR) / 2, bandY + bandH / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.font = '7.5px ' + mono;
      ctx.fillStyle = C.offText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('< 1 mm', 0, 0);
      ctx.restore();
    }

    /* 注记：一行小字 + 箭头指向 1 mm 左侧的编目外区带 */
    var noteX = x0 + 3;
    var noteSize = narrow ? 10 : 10.5;
    ctx.font = noteSize + 'px ' + sans;
    while (ctx.measureText(NOTE).width > w - noteX - 8 && noteSize > 8) {
      noteSize -= 0.5;
      ctx.font = noteSize + 'px ' + sans;
    }
    ctx.fillStyle = C.note;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(NOTE, noteX, 11);

    ctx.strokeStyle = C.note;
    ctx.lineWidth = 1.1;
    arrow(noteX + 1, 16, offR - 1, bandY - 2);

    /* 给验收脚本读的只读布局快照（CSS 像素） */
    window.SIM_SCALE_METRICS = {
      canvasWidth: w,
      plotLeft: x0,
      plotRight: x1,
      x5cm: x5,
      x10cm: x10,
      log5cm: Math.log(CM5) / Math.LN10,
      log10cm: Math.log(CM10) / Math.LN10,
      decades: Math.log(MAX / MIN) / Math.LN10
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
    if (!(w > 0)) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    var pw = Math.max(1, Math.round(w * dpr));
    var ph = Math.max(1, Math.round(CSS_HEIGHT * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(w);
  }

  resize();
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  if (window.ResizeObserver) new ResizeObserver(schedule).observe(canvas);
})();
