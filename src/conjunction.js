(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const data = window.CONJUNCTIONS;
  const events = data && Array.isArray(data.events) ? data.events : [];
  const orderedEvents = [...events].sort((a, b) => a.missDistanceKm - b.missDistanceKm);
  const DEFAULT_NORAD = 33687;
  // 设计/实施-数据方.md 第 5 节：TCA 时刻天宫的沿迹速度。
  const ALONG_TRACK_SPEED_KMS = 7.6682;
  const SHIFT_LIMIT = 3;
  const SHIFT_STEP = 0.05;

  if (!events.length) {
    const note = document.createElement("p");
    note.className = "demo-note";
    note.textContent = "交会数据没有加载，无法显示真实算例。";
    const main = document.querySelector("main.conjunction");
    if (main) main.prepend(note);
    return;
  }

  const state = {
    event: null,
    shiftSeconds: 0,
  };

  function shiftKm(seconds) {
    return ALONG_TRACK_SPEED_KMS * seconds;
  }

  function signed(value, digits = 2) {
    const sign = value < 0 ? "−" : "+";
    return `${sign}${Math.abs(value).toFixed(digits)}`;
  }

  function shiftLabel(seconds) {
    return `${signed(seconds, 2)} s`;
  }

  function formatDistanceRounded(km) {
    return `约 ${Math.round(km)} km`;
  }

  function formatTca(iso) {
    return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
  }

  function formatTcaShort(iso) {
    return `${iso.slice(5, 10)} ${iso.slice(11, 16)}`;
  }

  function sourceLabel(event) {
    if (event.sourceEvent === "fy") return `${event.breakupYear} 风云一号 C`;
    if (event.sourceEvent) return `${event.breakupYear || ""} ${event.sourceEvent}`.trim();
    return "来源事件不在现有数据内";
  }

  function sourceLabelCard(event) {
    return event.sourceEvent ? sourceLabel(event) : "来源事件：快照外";
  }

  function minDistance(event, deltaKm) {
    const { r, t, n } = event.rtn;
    let min = Infinity;
    let index = -1;
    for (let i = 0; i < r.length; i += 1) {
      const distance = Math.hypot(r[i], t[i] - deltaKm, n[i]);
      if (distance < min) {
        min = distance;
        index = i;
      }
    }
    return { distance: min, index };
  }

  function findRequestedEvent() {
    const raw = new URLSearchParams(window.location.search).get("debris");
    const wanted = Number(raw);
    if (Number.isInteger(wanted)) {
      const found = events.find((event) => event.debris.norad === wanted);
      if (found) return found;
    }
    return events.find((event) => event.debris.norad === DEFAULT_NORAD) || events[0];
  }

  function updateUrl() {
    const url = new URL(window.location.href);
    url.searchParams.set("debris", String(state.event.debris.norad));
    window.history.replaceState(null, "", url);
  }

  function prepare(canvas) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * pixelRatio);
    const pixelHeight = Math.round(height * pixelRatio);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = '11px "Cascadia Mono", "Microsoft YaHei", monospace';
    return { ctx, width, height };
  }

  function line(ctx, ax, ay, bx, by, color, width = 1, dash = []) {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function dot(ctx, x, y, color, radius) {
    ctx.beginPath();
    ctx.fillStyle = color;
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  function renderEventList() {
    const box = byId("conjunction-events");
    box.replaceChildren();
    for (const event of orderedEvents) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "event";
      button.dataset.norad = String(event.debris.norad);
      button.setAttribute("aria-pressed", String(event === state.event));
      button.title = `${event.debris.name} · ${formatDistanceRounded(event.missDistanceKm)} · TCA ${formatTca(event.tcaUtc)} · ${sourceLabelCard(event)}`;
      button.setAttribute(
        "aria-label",
        `${event.debris.name}，NORAD ${event.debris.norad}，最近距离 ${formatDistanceRounded(event.missDistanceKm)}，TCA ${formatTca(event.tcaUtc)}，${sourceLabelCard(event)}`
      );
      const miss = document.createElement("span");
      miss.className = "event-miss";
      miss.textContent = formatDistanceRounded(event.missDistanceKm);
      const norad = document.createElement("span");
      norad.className = "event-norad";
      norad.textContent = String(event.debris.norad);
      const tca = document.createElement("span");
      tca.className = "event-tca";
      tca.textContent = formatTcaShort(event.tcaUtc);
      button.append(miss, norad, tca);
      button.addEventListener("click", () => selectEvent(event));
      box.append(button);
    }
  }

  function renderCaseDetail() {
    const event = state.event;
    byId("case-name").textContent = event.debris.name;
    byId("case-norad").textContent = `NORAD ${event.debris.norad}`;
    byId("case-miss").textContent = formatDistanceRounded(event.missDistanceKm);
    byId("case-tca").textContent = formatTca(event.tcaUtc);
    byId("case-speed").textContent = `${event.relativeSpeedKmS.toFixed(1)} km/s`;

    const source = byId("case-source");
    source.replaceChildren();
    source.append(document.createTextNode(sourceLabel(event)));
    if (event.sourceEvent) {
      const link = document.createElement("a");
      link.href = `02-三维图谱.html?event=${encodeURIComponent(event.sourceEvent)}`;
      link.textContent = "看这场碎裂的全部碎片 ↗";
      source.append(document.createTextNode(" · "), link);
    }

    const fyEvents = orderedEvents.filter((item) => item.sourceEvent === "fy");
    const pairNote = byId("pair-note");
    if (fyEvents.length >= 2 && fyEvents.includes(event)) {
      const parts = fyEvents.map((item) =>
        `${item.debris.norad} ${formatDistanceRounded(item.missDistanceKm)}（${formatTcaShort(item.tcaUtc)} UTC）`);
      pairNote.textContent = `同一场碎裂的两块碎片，72 小时内两次经过天宫附近：${parts.join("、")}。`;
      pairNote.hidden = false;
    } else {
      pairNote.hidden = true;
    }

    const ageHours = Number.isFinite(Number(event.epochAgeHours)) ? Number(event.epochAgeHours) : null;
    const actorAgeHours = Number.isFinite(Number(data.actorEpochAgeHours)) ? Number(data.actorEpochAgeHours) : null;
    const epochParts = [];
    if (ageHours !== null) epochParts.push(`这块碎片 ${ageHours.toFixed(2)} h`);
    if (actorAgeHours !== null) epochParts.push(`天宫参考根数 ${actorAgeHours.toFixed(2)} h`);
    byId("case-epoch").textContent = epochParts.length
      ? `历元龄：${epochParts.join(" · ")}`
      : "历元龄：现有数据未给出";

    const tcaHours = (Date.parse(event.tcaUtc) - Date.parse(data.baseTime)) / 3600000;
    let precision;
    if (event.debris.norad === 33687) {
      precision = ageHours !== null
        ? `约 ${Math.round(event.missDistanceKm)} km，模型值；这块碎片的根数已有 ${Math.round(ageHours / 24)} 天龄。2026-12-09 用新根数复核同类目标：5 天外推的沿迹误差约 170 km（≈22 秒相位），所以 17 km 是量级、不是精确值。这块碎片至今没有更新的根数，无法复核。`
        : `约 ${Math.round(event.missDistanceKm)} km，模型值；这块碎片的根数龄未知，沿迹误差不可忽略。`;
    } else if (event.debris.norad === 40507) {
      const gap = Number.isFinite(tcaHours) && ageHours !== null ? ageHours - tcaHours : null;
      precision = `约 ${Math.round(event.missDistanceKm)} km，模型值；${gap !== null ? `TCA 比根数历元早 ${gap.toFixed(2)} h，` : ""}传播跨度不到半天，拖曳敏感度只有 0.2 km——2026-12-09 用新根数复核，距离只差 1.5 km。`;
    } else if (event.debris.norad === 5599) {
      const spanDays = Number.isFinite(tcaHours) && ageHours !== null ? (tcaHours + ageHours) / 24 : null;
      precision = `约 ${Math.round(event.missDistanceKm)} km，模型值；${ageHours !== null ? `历元龄 ${ageHours.toFixed(2)} h，` : ""}${Number.isFinite(tcaHours) ? `但 TCA 在 baseTime + ${tcaHours.toFixed(1)} h，` : ""}${spanDays !== null ? `实际传播 ${spanDays.toFixed(2)} 天，` : ""}BSTAR = 0.0130，同样带误差。`;
    } else if (ageHours !== null) {
      precision = `约 ${Math.round(event.missDistanceKm)} km，模型值；这颗碎片的历元龄 ${ageHours.toFixed(2)} h，沿迹误差不可忽略。`;
    } else {
      precision = `约 ${Math.round(event.missDistanceKm)} km，模型值；这颗碎片的历元龄没有写进现有数据，无法判断沿迹误差。`;
    }
    byId("case-precision").textContent = precision;

    const seconds = event.missDistanceKm / event.relativeSpeedKmS;
    byId("case-scale").textContent =
      `以 ${event.relativeSpeedKmS.toFixed(1)} km/s 的相对速度，${Math.round(event.missDistanceKm)} km 只够走约 ${seconds.toFixed(1)} 秒。`;
  }

  function renderProjection() {
    const canvas = byId("tn-plane");
    const { ctx, width, height } = prepare(canvas);
    const event = state.event;
    const delta = shiftKm(state.shiftSeconds);
    const left = 40;
    const right = width - 16;
    const top = 18;
    const bottom = height - 30;
    const points = event.rtn.t.map((t, index) => ({ t: t - delta, n: event.rtn.n[index] }));
    const extent = Math.max(
      20,
      ...points.map((point) => Math.max(Math.abs(point.t), Math.abs(point.n)))
    ) * 1.12;
    const centerX = (left + right) / 2;
    const centerY = (top + bottom) / 2;
    const unit = Math.min(right - left, bottom - top) / (2 * extent);
    const gridStep = extent > 150 ? 50 : extent > 80 ? 20 : 10;
    const limit = Math.ceil(extent / gridStep) * gridStep;

    ctx.fillStyle = "#97a8bd";
    ctx.textAlign = "center";
    for (let value = -limit; value <= limit; value += gridStep) {
      const x = centerX + value * unit;
      const y = centerY - value * unit;
      const axis = value === 0;
      line(ctx, x, top, x, bottom, axis ? "#425b74" : "#223348", 1);
      line(ctx, left, y, right, y, axis ? "#425b74" : "#223348", 1);
      if (value !== 0) {
        ctx.fillText(String(value), x, bottom + 14);
        ctx.textAlign = "right";
        ctx.fillText(String(value), left - 5, y + 4);
        ctx.textAlign = "center";
      }
    }

    function trace(deltaKm, color, dash, lineWidth) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dash);
      event.rtn.t.forEach((t, index) => {
        const x = centerX + (t - deltaKm) * unit;
        const y = centerY - event.rtn.n[index] * unit;
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (state.shiftSeconds !== 0) trace(0, "#5f7892", [3, 4], 1.3);
    trace(delta, "#8fe8e0", [], 1.9);

    const closest = minDistance(event, delta);
    const closestX = centerX + (event.rtn.t[closest.index] - delta) * unit;
    const closestY = centerY - event.rtn.n[closest.index] * unit;
    ctx.beginPath();
    ctx.strokeStyle = "#ffd24a";
    ctx.lineWidth = 1.4;
    ctx.arc(closestX, closestY, 5, 0, Math.PI * 2);
    ctx.stroke();

    dot(ctx, centerX, centerY, "#f4f8ff", 4.2);
    ctx.beginPath();
    ctx.strokeStyle = "#8fe8e0";
    ctx.lineWidth = 1.4;
    ctx.arc(centerX, centerY, 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#c3d1e1";
    ctx.textAlign = "left";
    ctx.fillText("天宫", centerX + 11, centerY + 4);

    ctx.fillStyle = "#97a8bd";
    ctx.textAlign = "right";
    ctx.fillText("沿迹 T (km)", right, centerY + 15);
    ctx.textAlign = "left";
    ctx.fillText("法向 N (km)", centerX + 7, top + 10);
    ctx.textAlign = "left";
    ctx.fillStyle = "#ffd24a";
    ctx.fillText(formatDistanceRounded(closest.distance), closestX + 8, closestY - 7);
  }

  function renderDistanceChart() {
    const canvas = byId("distance-chart");
    const { ctx, width, height } = prepare(canvas);
    const event = state.event;
    const left = 44;
    const right = width - 14;
    const top = 18;
    const bottom = height - 30;
    const yMin = 1;
    const yMax = 200;
    const logMin = Math.log10(yMin);
    const logMax = Math.log10(yMax);
    const firstTime = event.rtn.t0;
    const lastTime = firstTime + (event.rtn.r.length - 1) * event.rtn.dt;
    const scaleX = (time) => left + (time - firstTime) / (lastTime - firstTime) * (right - left);
    const scaleY = (distance) => bottom - (Math.log10(Math.max(distance, yMin)) - logMin) / (logMax - logMin) * (bottom - top);

    ctx.fillStyle = "#97a8bd";
    ctx.textAlign = "right";
    for (const tick of [1, 2, 5, 10, 20, 50, 100, 200]) {
      const y = scaleY(tick);
      line(ctx, left, y, right, y, "#23334a", 1);
      ctx.fillText(String(tick), left - 6, y + 4);
    }
    ctx.textAlign = "center";
    for (const tick of [-10, -5, 0, 5, 10]) {
      const x = scaleX(tick);
      ctx.fillText(`${tick > 0 ? "+" : ""}${tick} s`, x, bottom + 17);
    }
    ctx.textAlign = "right";
    ctx.fillText("距离 km（对数）", right, top - 5);

    function curve(deltaKm, color, dash, lineWidth) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dash);
      event.rtn.r.forEach((r, index) => {
        const distance = Math.hypot(r, event.rtn.t[index] - deltaKm, event.rtn.n[index]);
        const x = scaleX(firstTime + index * event.rtn.dt);
        const y = scaleY(distance);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const delta = shiftKm(state.shiftSeconds);
    const base = minDistance(event, 0);
    const adjusted = minDistance(event, delta);
    if (state.shiftSeconds !== 0) curve(0, "#8a9db6", [4, 4], 1.5);
    curve(delta, "#8fe8e0", [], 1.9);

    const baseX = scaleX(firstTime + base.index * event.rtn.dt);
    const baseY = scaleY(base.distance);
    dot(ctx, baseX, baseY, "#8a9db6", 3);
    ctx.fillStyle = "#ffd24a";
    ctx.textAlign = "center";
    ctx.fillText(formatDistanceRounded(base.distance), baseX, baseY - 8);

    if (state.shiftSeconds !== 0) {
      const adjustedX = scaleX(firstTime + adjusted.index * event.rtn.dt);
      const adjustedY = scaleY(adjusted.distance);
      dot(ctx, adjustedX, adjustedY, "#8fe8e0", 3.4);
      ctx.fillStyle = "#9af2e6";
      ctx.fillText(formatDistanceRounded(adjusted.distance), adjustedX, adjustedY + 16);
    }

    line(ctx, scaleX(0), top, scaleX(0), bottom, "#b0c8de80", 1, [3, 4]);
    ctx.fillStyle = "#97a8bd";
    ctx.fillText("TCA", scaleX(0), top + 10);
  }

  function renderMetrics() {
    const event = state.event;
    const base = minDistance(event, 0);
    const adjusted = minDistance(event, shiftKm(state.shiftSeconds));
    const baselineNode = byId("baseline-distance");
    const adjustedNode = byId("updated-distance");
    const atOriginal = Math.abs(state.shiftSeconds) < 0.005;
    baselineNode.textContent = formatDistanceRounded(base.distance);
    adjustedNode.textContent = atOriginal ? "同原方案" : formatDistanceRounded(adjusted.distance);
    baselineNode.dataset.km = base.distance.toFixed(1);
    adjustedNode.dataset.km = adjusted.distance.toFixed(1);
    byId("shift-readout").textContent = shiftLabel(state.shiftSeconds);
    byId("clear-shift").disabled = state.shiftSeconds === 0;
    const delta = shiftKm(state.shiftSeconds);
    const precise = atOriginal
      ? `原方案 约 ${base.distance.toFixed(1)} km，调整后同原方案`
      : `原方案 约 ${base.distance.toFixed(1)} km，调整后 约 ${adjusted.distance.toFixed(1)} km`;
    byId("shift-explain").textContent = atOriginal
      ? `δt = 0：δ = 0.00 km；${precise}。`
      : `δt = ${shiftLabel(state.shiftSeconds)} → δ = ${signed(delta)} km（沿迹方向）；${precise}。`;

    const note = byId("sensitivity-note");
    const minusHalf = minDistance(event, shiftKm(-0.5)).distance - base.distance;
    const plusHalf = minDistance(event, shiftKm(0.5)).distance - base.distance;
    const relativeSpeed = Number(event.relativeSpeedKmS);
    const passSeconds = relativeSpeed > 0 ? base.distance / relativeSpeed : 0;
    const speedNote =
      passSeconds > 0
        ? `错开时刻改变的是沿迹相位，由天宫沿迹速度 7.7 km/s 决定；约 ${passSeconds.toFixed(1)} 秒那个数用的是相对速度 ${relativeSpeed.toFixed(1)} km/s。`
        : `错开时刻改变的是沿迹相位，由天宫沿迹速度 7.7 km/s 决定。`;
    if (event.debris.norad === 33687) {
      let best = { seconds: 0, distance: Infinity };
      for (let seconds = -SHIFT_LIMIT; seconds <= SHIFT_LIMIT + 1e-9; seconds += SHIFT_STEP) {
        const distance = minDistance(event, shiftKm(seconds)).distance;
        if (distance < best.distance) best = { seconds, distance };
      }
      note.textContent =
        `时机差半秒就是公里级：±0.5 s 让最近距离变化 ${signed(minusHalf)} / ${signed(plusHalf)} km；` +
        `全窗口最好只能到约 ${best.distance.toFixed(1)} km（δt ≈ ${signed(best.seconds)} s），压不到 5 km 以下` +
        `——沿迹平移消不掉径向 / 法向分量。` +
        speedNote;
    } else {
      note.textContent =
        `时机差半秒就是公里级：±0.5 s 让最近距离变化 ${signed(minusHalf)} / ${signed(plusHalf)} km。` +
        `沿迹平移只能改变沿迹分量，消不掉径向 / 法向分量。` +
        speedNote;
    }
  }

  function renderConclusion() {
    const counts = data.counts || {};
    const under20 = Number.isFinite(counts.under20km) ? counts.under20km : "—";
    const under50 = Number.isFinite(counts.under50km) ? counts.under50km : "—";
    byId("conclusion-meta").textContent =
      `计数口径：每枚碎片只计一次；<20 km ${under20} 个、<50 km ${under50} 个。`;
    const anchor = events.find((event) => event.debris.norad === 40507);
    const anchorAge = anchor ? Number(anchor.epochAgeHours) : NaN;
    if (anchor && Number.isFinite(anchorAge)) {
      const tcaHours = (Date.parse(anchor.tcaUtc) - Date.parse(data.baseTime)) / 3600000;
      byId("magnitude-note").textContent =
        `量级锚点：40507 的${formatDistanceRounded(anchor.missDistanceKm)} 交会，传播跨度只有 ${(anchorAge - tcaHours).toFixed(2)} h，拖曳敏感度 0.2 km——编目内最近的都在十几到几十公里。`;
    }
  }

  function renderAll() {
    for (const button of byId("conjunction-events").children) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.norad) === state.event.debris.norad));
    }
    renderCaseDetail();
    renderMetrics();
    renderProjection();
    renderDistanceChart();
  }

  function selectEvent(event) {
    state.event = event;
    state.shiftSeconds = 0;
    byId("along-shift").value = "0";
    updateUrl();
    renderAll();
  }

  state.event = findRequestedEvent();
  updateUrl();
  renderEventList();
  renderConclusion();
  renderAll();

  byId("along-shift").addEventListener("input", (inputEvent) => {
    state.shiftSeconds = Number(inputEvent.target.value);
    renderAll();
  });
  byId("clear-shift").addEventListener("click", () => {
    state.shiftSeconds = 0;
    byId("along-shift").value = "0";
    renderAll();
  });
  const observer = new ResizeObserver(() => {
    renderProjection();
    renderDistanceChart();
  });
  observer.observe(byId("tn-plane"));
  observer.observe(byId("distance-chart"));
})();

(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const plane = byId("model-plane");
  const distanceChart = byId("model-distance-chart");
  const graphTime = byId("model-time");
  const shiftInput = byId("model-shift");
  const play = byId("model-play");
  const teal = "#9af2e6";
  const amber = "#ffc188";
  const muted = "#a8bcd3";
  const relativePlaneKm = 0.12;
  const spacecraftSpeed = 7.55;
  const debrisSpeed = 7.15;
  const heading = 62 * Math.PI / 180;
  const debrisVx = debrisSpeed * Math.cos(heading);
  const debrisVy = debrisSpeed * Math.sin(heading);
  const record = {
    close: { arrival: 0.04, shift: 1.2 },
    staggered: { arrival: 2.20, shift: 0 },
  };
  const windowStart = -5;
  const windowEnd = 5;
  const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
  const state = { scenario: "close", shift: 1.2, time: 0 };
  let animation = 0;
  let previousFrame = 0;
  let plot;

  if (!plane || !distanceChart) return;

  function labelTime(value, withSign = true) {
    const sign = value < 0 ? "−" : value > 0 && withSign ? "+" : "";
    return `${sign}${Math.abs(value).toFixed(2)} s`;
  }

  function labelDistance(value) {
    return value < 1 ? `${number.format(value * 1000)} m` : `${value.toFixed(2)} km`;
  }

  function points(time, shift) {
    const elapsed = time - record[state.scenario].arrival;
    return {
      craft: [(time - shift) * spacecraftSpeed, 0],
      debris: [elapsed * debrisVx, elapsed * debrisVy],
    };
  }

  function separation(time, shift) {
    const { craft, debris } = points(time, shift);
    return Math.hypot(craft[0] - debris[0], craft[1] - debris[1], relativePlaneKm);
  }

  function closest(shift) {
    const { craft, debris } = points(0, shift);
    const dx = craft[0] - debris[0];
    const dy = craft[1] - debris[1];
    const vx = spacecraftSpeed - debrisVx;
    const vy = -debrisVy;
    const time = -(dx * vx + dy * vy) / (vx ** 2 + vy ** 2);
    const withinWindow = Math.max(windowStart, Math.min(windowEnd, time));
    return { time: withinWindow, distance: separation(withinWindow, shift) };
  }

  function prepare(canvas) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * pixelRatio);
    const pixelHeight = Math.round(height * pixelRatio);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = '11px "Cascadia Mono", "Microsoft YaHei", monospace';
    return { ctx, width, height };
  }

  function line(ctx, a, b, color, width = 1, dash = []) {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function dot(ctx, point, color, radius) {
    ctx.beginPath();
    ctx.fillStyle = color;
    ctx.arc(...point, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  function renderPlane() {
    const { ctx, width, height } = prepare(plane);
    const unit = Math.min((width - 40) / 122, (height - 36) / 98);
    const screen = ([x, y]) => [width / 2 + x * unit, height / 2 - y * unit];
    const left = screen([-60, 0])[0], right = screen([60, 0])[0];
    const top = screen([0, 48])[1], bottom = screen([0, -48])[1];
    for (let i = -60; i <= 60; i += 10) {
      const x = screen([i, 0])[0];
      line(ctx, [x, top], [x, bottom], i === 0 ? "#425b74" : "#223348");
    }
    for (let i = -40; i <= 40; i += 10) {
      const y = screen([0, i])[1];
      line(ctx, [left, y], [right, y], i === 0 ? "#425b74" : "#223348");
    }
    const debrisDirection = [Math.cos(heading) * 53, Math.sin(heading) * 53];
    line(ctx, screen(debrisDirection.map((value) => -value)), screen(debrisDirection), "#d595627d", 1.7);
    line(ctx, screen([-59, 0]), screen([59, 0]), "#78cec380", 1.7);
    ctx.font = '10px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = muted;
    ctx.fillText("投影交叉点", width / 2 + 8, height / 2 - 11);
    dot(ctx, screen([0, 0]), "#c7d8ea", 2.1);
    ctx.fillStyle = "#c3d1e1";
    ctx.fillText("10 km", 15, height - 19);
    line(ctx, [15, height - 11], [15 + unit * 10, height - 11], "#a2b8cc", 1.2);

    const displayed = points(state.time, state.shift);
    const craft = screen(displayed.craft);
    const debris = screen(displayed.debris);
    const original = screen(points(state.time, 0).craft);
    if (state.shift !== 0) {
      ctx.beginPath();
      ctx.strokeStyle = "#7db4bd";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([2, 2]);
      ctx.arc(...original, 6, 0, 2 * Math.PI);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    line(ctx, craft, debris, "#dbe8f4", 1.15, [4, 3]);
    dot(ctx, craft, "#9af2e62c", 11);
    dot(ctx, debris, "#ffc1882c", 11);
    dot(ctx, craft, teal, 4.9);
    dot(ctx, debris, amber, 4.9);
  }

  function renderDistances(original, adjusted) {
    const { ctx, width, height } = prepare(distanceChart);
    const left = 37, right = width - 14, top = 18, bottom = height - 26;
    plot = { left, right, top, bottom };
    const scaleX = (time) => left + (time - windowStart) * (right - left) / (windowEnd - windowStart);
    const scaleY = (distance) => bottom - distance / 65 * (bottom - top);
    ctx.fillStyle = muted;
    ctx.fillText("km", 9, top - 3);
    ctx.textAlign = "right";
    for (let tick = 0; tick <= 60; tick += 15) {
      const py = scaleY(tick);
      line(ctx, [left, py], [right, py], "#23334a");
      ctx.fillStyle = muted;
      ctx.fillText(String(tick), left - 7, py + 4);
    }
    ctx.textAlign = "center";
    for (const tick of [-5, -2.5, 0, 2.5, 5]) {
      ctx.fillText(`${tick} s`, scaleX(tick), bottom + 17);
    }
    for (const { shift, color, dash } of [
      { shift: 0, color: "#8a9db6", dash: [5, 4] },
      { shift: state.shift, color: teal, dash: [] },
    ]) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      ctx.setLineDash(dash);
      for (let i = 0; i <= 160; i++) {
        const time = windowStart + (windowEnd - windowStart) * i / 160;
        const pos = [scaleX(time), scaleY(separation(time, shift))];
        if (i === 0) ctx.moveTo(...pos);
        else ctx.lineTo(...pos);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const x = scaleX(state.time);
    line(ctx, [x, top], [x, bottom], "#b0c8de", 1, [3, 4]);
    dot(ctx, [scaleX(original.time), scaleY(original.distance)], "#9caec5", 3);
    dot(ctx, [scaleX(adjusted.time), scaleY(adjusted.distance)], teal, 3.5);
    dot(ctx, [x, scaleY(separation(state.time, state.shift))], "#f3faff", 2.5);
  }

  function render() {
    const baseline = closest(0);
    const updated = closest(state.shift);
    byId("model-shift-readout").textContent = labelTime(state.shift);
    byId("model-time-readout").textContent = labelTime(state.time);
    byId("model-baseline-distance").textContent = labelDistance(baseline.distance);
    byId("model-updated-distance").textContent = labelDistance(updated.distance);
    byId("model-current-distance").textContent = labelDistance(separation(state.time, state.shift));
    byId("model-tca-value").textContent = labelTime(updated.time);
    graphTime.value = state.time;
    renderPlane();
    renderDistances(baseline, updated);
  }

  function pause() {
    cancelAnimationFrame(animation);
    animation = 0;
    play.textContent = "▶";
    play.setAttribute("aria-label", "播放交会");
  }

  function frame(now) {
    state.time = Math.min(windowEnd, state.time + Math.min(now - previousFrame, 100) * 0.001);
    previousFrame = now;
    render();
    if (state.time >= windowEnd) pause();
    else animation = requestAnimationFrame(frame);
  }

  function seek(time) {
    pause();
    state.time = time;
    render();
  }

  byId("model-baseline").textContent =
    `虚拟模型基线值：约 ${labelDistance(closest(0).distance)}（δt = 0）。这是教学值，不是真实交会。`;

  byId("model-cases").addEventListener("click", (event) => {
    const scenario = event.target.dataset.case;
    if (!scenario) return;
    state.scenario = scenario;
    state.shift = record[scenario].shift;
    shiftInput.value = state.shift;
    for (const button of byId("model-cases").children) {
      button.setAttribute("aria-pressed", button.dataset.case === scenario);
    }
    seek(0);
  });
  shiftInput.addEventListener("input", () => {
    state.shift = Number(shiftInput.value);
    render();
  });
  byId("model-clear-shift").addEventListener("click", () => {
    shiftInput.value = state.shift = 0;
    render();
  });
  graphTime.addEventListener("input", () => seek(Number(graphTime.value)));
  byId("model-nearest-time").addEventListener("click", () => seek(closest(state.shift).time));
  distanceChart.addEventListener("click", (event) => {
    const bounds = distanceChart.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    if (x >= plot.left && x <= plot.right && y >= plot.top && y <= plot.bottom) {
      seek(windowStart + (x - plot.left) / (plot.right - plot.left) * (windowEnd - windowStart));
    }
  });
  play.addEventListener("click", () => {
    if (animation) {
      pause();
      return;
    }
    if (state.time >= windowEnd) state.time = windowStart;
    previousFrame = performance.now();
    play.textContent = "Ⅱ";
    play.setAttribute("aria-label", "暂停交会");
    animation = requestAnimationFrame(frame);
  });
  const resize = new ResizeObserver(render);
  resize.observe(plane);
  resize.observe(distanceChart);
  render();
})();
