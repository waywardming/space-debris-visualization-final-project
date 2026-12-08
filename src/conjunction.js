(() => {
  const byId = (id) => document.getElementById(id);
  const plane = byId("encounter-plane");
  const distanceChart = byId("distance-chart");
  const graphTime = byId("encounter-time");
  const shiftInput = byId("arrival-shift");
  const play = byId("play-encounter");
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

  function labelTime(value, signed = true) {
    const sign = value < 0 ? "−" : value > 0 && signed ? "+" : "";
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
    const pixelRatio = Math.min(devicePixelRatio || 1, 2);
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
    byId("shift-readout").textContent = labelTime(state.shift);
    byId("time-readout").textContent = labelTime(state.time);
    byId("baseline-distance").textContent = labelDistance(baseline.distance);
    byId("updated-distance").textContent = labelDistance(updated.distance);
    byId("current-distance").textContent = labelDistance(separation(state.time, state.shift));
    byId("tca-value").textContent = labelTime(updated.time);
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

  byId("encounter-cases").addEventListener("click", (event) => {
    const scenario = event.target.dataset.case;
    if (!scenario) return;
    state.scenario = scenario;
    state.shift = record[scenario].shift;
    shiftInput.value = state.shift;
    for (const button of byId("encounter-cases").children) {
      button.setAttribute("aria-pressed", button.dataset.case === scenario);
    }
    seek(0);
  });
  shiftInput.addEventListener("input", () => {
    state.shift = Number(shiftInput.value);
    render();
  });
  byId("clear-shift").addEventListener("click", () => {
    shiftInput.value = state.shift = 0;
    render();
  });
  graphTime.addEventListener("input", () => seek(Number(graphTime.value)));
  byId("nearest-time").addEventListener("click", () => seek(closest(state.shift).time));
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
