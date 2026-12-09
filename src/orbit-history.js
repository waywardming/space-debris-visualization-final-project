(() => {
  const archive = window.ORBIT_HISTORY;
  const graph = document.getElementById("year-chart");
  const canvas = graph.getContext("2d");
  const byId = (id) => document.getElementById(id);
  const format = new Intl.NumberFormat("zh-CN");
  const signed = new Intl.NumberFormat("zh-CN", { signDisplay: "exceptZero" });
  const kinds = [
    { key: "D", label: "碎片", color: "#ffc17e", dim: "#a87847", offset: 1 },
    { key: "C", label: "分离部件", color: "#8eb9ff", dim: "#5f83bd", offset: 4 },
    { key: "R", label: "火箭体", color: "#c3a4e9", dim: "#9075b0", offset: 7 },
  ];
  const payloadOffset = 10;
  const payloadColor = "#8fe8e0";
  // 取自方案 3.1 表（集合 A，近地点口径）：
  // 400–600 km 层共 13,426 个物体，其中 Starlink 9,900 个。
  // 改动须回写方案 3.1，并由数据方复算。
  const L2_TOTAL = 13426;
  const L2_STARLINK = 9900;
  // 取自 设计/实施-数据方.md 3.3 的 ORBIT3D 事件组 GP 计数；
  // 这是快照里仍能定位的枚数，不是事件总碎片数。
  const BREAKUP_GP = { fy: 1991, collision: 688, cosmos: 2, cz22: 608, cz24: 570, is33: 35 };
  const breakupSpecs = [
    { year: 2007, label: "风云一号 C", groups: ["fy"], link: "03-避碰演示.html?debris=33687", linkText: "这场碎裂的碎片在第 4 章再次出现" },
    { year: 2009, label: "铱星 33 / 宇宙 2251", groups: ["collision"] },
    { year: 2021, label: "宇宙 1408", groups: ["cosmos"], note: "同年还有 NOAA 17" },
    { year: 2022, label: "碎片集中再入", groups: ["cz22"], note: "长征六号甲 · 2022" },
    { year: 2024, label: "两组新碎裂事件", groups: ["cz24", "is33"], note: "长征六号甲 · 2024 + Intelsat 33e" },
  ];
  const deploySpecs = [
    { year: 2020, label: "北斗三号全球组网完成" },
    { year: 2022, label: "中国空间站建成" },
  ];
  const records = archive.years;
  const first = records[0][0];
  const last = records.at(-1)[0];
  const peak = records.reduce((max, row) => row[1] > max[1] ? row : max);
  const enabled = new Set(["D", "P"]);
  let year = last;
  let baseline = 2000;
  let interval = 0;
  let hover = null;
  let layout;
  const milestoneButtons = [];

  function yearRow(selected) {
    return records[selected - first];
  }

  function totals(row) {
    const amounts = [0, 0, 0];
    for (const kind of kinds) {
      if (!enabled.has(kind.key)) continue;
      amounts.forEach((_, index) => { amounts[index] += row[kind.offset + index]; });
    }
    return amounts;
  }

  function barKinds() {
    return kinds.filter((kind) => enabled.has(kind.key));
  }

  function yearDescription(selected) {
    const row = yearRow(selected);
    const visibleBars = barKinds();
    const description = [`${selected} 年`];
    if (visibleBars.length) {
      const label = visibleBars.length === 1 ? visibleBars[0].label : "所选柱状类别";
      description.push(`${label} ${format.format(totals(row)[0])} 件`);
    }
    if (enabled.has("P")) description.push(`有效载荷 ${format.format(row[payloadOffset])} 件`);
    return description.join(" · ");
  }

  function renderChart() {
    const w = graph.clientWidth;
    const h = graph.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    graph.width = Math.round(w * dpr);
    graph.height = Math.round(h * dpr);
    canvas.scale(dpr, dpr);
    const left = w < 500 ? 42 : 57;
    const top = 25;
    const right = w - 12;
    const bottom = h - 26;
    const step = (right - left) / records.length;
    layout = { left, top, right, bottom, step };
    const visibleBars = barKinds();
    const showPayload = enabled.has("P");
    const max = Math.max(1, ...records.map((row) =>
      Math.max(totals(row)[0], showPayload ? row[payloadOffset] : 0)));
    const order = 10 ** Math.floor(Math.log10(max / 5));
    const increment = order * [1, 2, 2.5, 5, 10].find((number) => number * order >= max / 5);
    const ceiling = Math.max(increment, Math.ceil(max / increment - 1e-10) * increment);
    const plotHeight = bottom - top;
    const y = (number) => bottom - number * plotHeight / ceiling;
    const x = (index) => left + (index + 0.5) * step;
    const panelYears = w > 590 ? [1957, 1970, 1980, 1990, 2000, 2010, 2020, last] : [1957, 1980, 2000, last];

    canvas.font = '11px "Cascadia Mono", Consolas, monospace';
    canvas.fillStyle = "#9caec4";
    canvas.fillText("件", left - 19, top - 11);
    for (let tick = 0; tick <= ceiling; tick += increment) {
      const py = y(tick);
      canvas.strokeStyle = "#29374d";
      canvas.beginPath();
      canvas.moveTo(left, py + 0.5);
      canvas.lineTo(right, py + 0.5);
      canvas.stroke();
      canvas.textAlign = "right";
      canvas.fillText(format.format(tick), left - 6, py + 4);
    }
    canvas.textAlign = "center";
    for (const label of panelYears) {
      const px = Math.max(left + 14, Math.min(right - 14, x(label - first)));
      canvas.fillStyle = "#9caec4";
      canvas.fillText(String(label), px, h - 7);
    }
    for (const [index, row] of records.entries()) {
      let stack = 0;
      const px = x(index);
      const barWidth = Math.max(1, step * 0.73);
      for (const kind of visibleBars) {
        const next = stack + row[kind.offset];
        if (next !== stack) {
          const yTop = y(next);
          const yBottom = y(stack);
          canvas.fillStyle = row[0] === year || row[0] === hover ? kind.color : kind.dim;
          canvas.fillRect(px - barWidth / 2, yTop, barWidth, yBottom - yTop);
          if (row[0] === last) {
            canvas.save();
            canvas.beginPath();
            canvas.rect(px - barWidth / 2, yTop, barWidth, yBottom - yTop);
            canvas.clip();
            canvas.strokeStyle = "#1d2939ba";
            canvas.beginPath();
            for (let mark = yTop - barWidth; mark <= yBottom + barWidth; mark += 5) {
              canvas.moveTo(px - barWidth / 2, mark);
              canvas.lineTo(px + barWidth / 2, mark + barWidth);
            }
            canvas.stroke();
            canvas.restore();
          }
        }
        stack = next;
      }
    }

    if (baseline !== year) {
      canvas.strokeStyle = "#83a6b66a";
      canvas.setLineDash([3, 4]);
      canvas.beginPath();
      canvas.moveTo(x(baseline - first), top);
      canvas.lineTo(x(baseline - first), bottom);
      canvas.stroke();
      canvas.setLineDash([]);
    }
    const marker = x(year - first);
    canvas.strokeStyle = "#e1f4f9a9";
    canvas.beginPath();
    canvas.moveTo(marker, top - 6);
    canvas.lineTo(marker, bottom + 2);
    canvas.stroke();
    if (visibleBars.length) {
      canvas.beginPath();
      canvas.arc(marker, y(totals(yearRow(year))[0]), 4, 0, 2 * Math.PI);
      canvas.fillStyle = "#ffc17e";
      canvas.fill();
    }
    if (showPayload) {
      const finalIndex = records.length - 1;
      canvas.beginPath();
      canvas.strokeStyle = payloadColor;
      canvas.lineWidth = 2;
      canvas.moveTo(x(0), y(records[0][payloadOffset]));
      for (let i = 1; i < finalIndex; i++) canvas.lineTo(x(i), y(records[i][payloadOffset]));
      canvas.stroke();

      canvas.beginPath();
      canvas.setLineDash([3, 3]);
      canvas.moveTo(x(finalIndex - 1), y(records[finalIndex - 1][payloadOffset]));
      canvas.lineTo(x(finalIndex), y(records[finalIndex][payloadOffset]));
      canvas.stroke();
      canvas.setLineDash([]);

      canvas.beginPath();
      canvas.arc(marker, y(yearRow(year)[payloadOffset]), 4.5, 0, 2 * Math.PI);
      canvas.fillStyle = year === last ? "#0d1522" : payloadColor;
      canvas.fill();
      canvas.stroke();
    }
    graph.setAttribute("aria-label", `截至当年的在轨存量图。选中 ${yearDescription(year)}。可用下方滑条切换。`);
  }

  function renderInspector() {
    const row = yearRow(year);
    const comparison = yearRow(baseline);
    const visibleBars = barKinds();
    const showBars = visibleBars.length > 0;
    const showPayload = enabled.has("P");
    const barLabel = visibleBars.length === 1 ? visibleBars[0].label : "所选柱状类别";
    const [stock, ...flows] = totals(row);
    const [payloadStock, payloadArrivals, payloadExits, starlinkArrivals] = row.slice(payloadOffset);
    const [arrivals, exits] = showBars ? flows : [payloadArrivals, payloadExits];
    const compare = (difference) => baseline === year
      ? `${year} 年为对照年`
      : `较 ${baseline} 年 ${signed.format(difference)} 件`;
    byId("debris-summary").hidden = !showBars;
    byId("payload-summary").hidden = !showPayload;
    byId("debris-legend").hidden = !showBars;
    byId("payload-legend").hidden = !showPayload;
    byId("year-count-label").textContent = `在轨${barLabel}`;
    byId("year-count").textContent = format.format(stock);
    byId("year-compare").textContent = compare(stock - totals(comparison)[0]);
    byId("payload-count").textContent = format.format(payloadStock);
    byId("payload-compare").textContent = compare(payloadStock - comparison[payloadOffset]);
    byId("payload-flows").hidden = !showPayload || (!showBars && !starlinkArrivals);
    byId("payload-flows-title").textContent = showBars ? "有效载荷 · 本年新增与再入" : "本年新增中的 Starlink";
    byId("payload-flow").hidden = !showBars;
    byId("payload-flow").textContent =
      `分离 ${format.format(payloadArrivals)} · 再入 ${format.format(payloadExits)} · 净变化 ${signed.format(payloadArrivals - payloadExits)}`;
    byId("payload-starlink").hidden = !starlinkArrivals;
    if (starlinkArrivals) {
      const share = Math.round(100 * starlinkArrivals / payloadArrivals);
      byId("payload-starlink").textContent = `Starlink 新增 ${format.format(starlinkArrivals)} 个，占当年载荷新增的 ${share}%`;
    }
    byId("inspector-date").textContent = year === last ? archive.lastCut + " 快照" : `${year}-12-31`;
    byId("pin-year").textContent = baseline === year ? "已设为对照年" : `将 ${year} 年设为对照`;
    byId("pin-year").disabled = baseline === year;
    byId("flow-title").textContent = `本年变化 · ${showBars ? barLabel : "有效载荷"}`;
    byId("arriving").textContent = format.format(arrivals);
    byId("leaving").textContent = format.format(exits);
    const net = arrivals - exits;
    byId("net-change").textContent = signed.format(net);
    byId("net-change").classList.toggle("drop", net < 0);
    const maximum = Math.max(arrivals, exits, 1);
    byId("arriving-bar").style.width = `${100 * arrivals / maximum}%`;
    byId("leaving-bar").style.width = `${100 * exits / maximum}%`;
    byId("story-title").textContent = year === first ? "序列起点" : `${year} 年的增减`;
    byId("story-text").textContent = year === first
      ? "这个年份是统计的起点。切换火箭体，可以查看同年分离并再入的记录。"
      : net === 0 ? "当年分离与再入数量相等，所选类别存量持平。"
        : `当年分离 ${format.format(arrivals)} 件，再入 ${format.format(exits)} 件，在轨存量${net < 0 ? "减少" : "增加"} ${format.format(Math.abs(net))} 件。`;
    const yearEvents = byId("year-events");
    byId("view-survivors").href = `02-三维图谱.html?by=${year}`;
    yearEvents.replaceChildren();
    for (const event of archive.events.filter((item) => item.date.startsWith(String(year)))) {
      const link = document.createElement("a");
      link.href = `02-三维图谱.html?event=${event.id}`;
      link.textContent = `${event.date.slice(5)} · ${event.label} · 查看快照轨道 ↗`;
      yearEvents.append(link);
    }
  }

  function selectYear(nextYear) {
    year = Math.max(first, Math.min(last, nextYear));
    byId("history-year").value = year;
    byId("slider-year").textContent = year;
    byId("history-prev").disabled = year === first;
    byId("history-next").disabled = year === last;
    for (const button of milestoneButtons) button.setAttribute("aria-pressed", Number(button.dataset.year) === year);
    renderChart();
    renderInspector();
  }

  function stop() {
    clearInterval(interval);
    interval = 0;
    byId("history-play").textContent = "▶";
    byId("history-play").setAttribute("aria-label", "播放年份");
  }

  function jump(next) {
    stop();
    selectYear(next);
  }

  function yearAt(event) {
    const bounds = graph.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    if (!layout || x < layout.left || x >= layout.right || y < layout.top - 8 || y > layout.bottom + 2) return null;
    return first + Math.floor((x - layout.left) / layout.step);
  }

  function gpCount(groups) {
    let total = 0;
    for (const key of groups) {
      if (!Number.isFinite(BREAKUP_GP[key])) return null;
      total += BREAKUP_GP[key];
    }
    return total;
  }

  function milestoneCard(spec, lines) {
    const card = document.createElement("div");
    card.className = "milestone";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "milestone-select";
    button.dataset.year = spec.year;
    const date = document.createElement("b");
    date.className = "mono";
    date.textContent = spec.year;
    const title = document.createElement("span");
    title.textContent = spec.label;
    button.append(date, title);
    for (const line of lines) {
      const span = document.createElement("span");
      span.textContent = line;
      button.append(span);
    }
    button.addEventListener("click", () => jump(spec.year));
    milestoneButtons.push(button);
    card.append(button);
    return card;
  }

  function breakupMilestone(spec) {
    const row = yearRow(spec.year);
    const lines = [`当年碎片 +${format.format(row[2])}`];
    const located = gpCount(spec.groups);
    if (located !== null) lines.push(`快照内可定位 ${format.format(located)} 枚`);
    if (spec.note) lines.push(spec.note);
    const card = milestoneCard(spec, lines);
    if (spec.link) {
      const link = document.createElement("a");
      link.id = "fy-bridge-link";
      link.href = spec.link;
      link.textContent = `${spec.linkText} ↗`;
      card.append(link);
    }
    return card;
  }

  function deployMilestone(spec) {
    const row = yearRow(spec.year);
    return milestoneCard(spec, [
      `当年在轨载荷 ${format.format(row[payloadOffset])}`,
      `在轨碎片 ${format.format(row[1])}`,
    ]);
  }

  function starlinkMilestone() {
    const series = [];
    for (let selected = 2015; selected <= 2026; selected += 1) series.push(yearRow(selected)[13]);
    const firstNonZero = 2015 + series.findIndex((value) => value > 0);
    const total = series.reduce((sum, value) => sum + value, 0);
    const card = milestoneCard(
      { year: firstNonZero, label: "Starlink 部署" },
      [
        `${firstNonZero} 首个非零年：新增 ${format.format(series[firstNonZero - 2015])} 个`,
        `2020–2026 逐年新增 ${series.slice(5).map((value) => format.format(value)).join(" / ")} 个`,
        `2015–2026 合计 ${format.format(total)} 个`,
      ]
    );
    card.id = "starlink-milestone";
    return card;
  }

  function renderBridge() {
    byId("layer-bridge").textContent = `400–600 km 的 ${format.format(L2_TOTAL)} 个里，${format.format(L2_STARLINK)} 个是 Starlink——第 1 章最挤的那一层，主要来自载荷线的增长。`;
  }

  function renderCollectionNote() {
    const row = yearRow(last);
    const total2026 = row[1] + row[4] + row[7] + row[payloadOffset];
    byId("collection-note").textContent = ` GCAT 2026 在轨 ${format.format(total2026)} 个（碎片 D + 分离部件 C + 火箭体 R + 载荷 P）；其中能画进剖面和三维的，是有可用 GP 根数的子集。`;
  }

  byId("peak-year").textContent = peak[0];
  byId("peak-note").textContent = `${format.format(peak[1])} 枚在轨碎片`;
  byId("peak-year").addEventListener("click", () => jump(peak[0]));
  renderBridge();
  renderCollectionNote();
  for (const spec of breakupSpecs) byId("breakup-milestones").append(breakupMilestone(spec));
  for (const spec of deploySpecs) byId("deploy-milestones").append(deployMilestone(spec));
  byId("deploy-milestones").append(starlinkMilestone());
  for (const button of document.querySelectorAll("[data-kind]")) {
    button.addEventListener("click", () => {
      const key = button.dataset.kind;
      if (enabled.has(key)) {
        if (enabled.size === 1) return;
        enabled.delete(key);
      } else {
        enabled.add(key);
      }
      button.setAttribute("aria-pressed", enabled.has(key));
      selectYear(year);
    });
  }
  byId("history-year").addEventListener("input", (event) => jump(Number(event.target.value)));
  byId("history-prev").addEventListener("click", () => jump(year - 1));
  byId("history-next").addEventListener("click", () => jump(year + 1));
  byId("history-play").addEventListener("click", () => {
    if (interval) return stop();
    if (year === last) selectYear(first);
    byId("history-play").textContent = "Ⅱ";
    byId("history-play").setAttribute("aria-label", "暂停年份");
    interval = setInterval(() => {
      selectYear(year + 1);
      if (year === last) stop();
    }, 330);
  });
  byId("pin-year").addEventListener("click", () => { baseline = year; selectYear(year); });
  byId("history-method").addEventListener("click", () => byId("history-dialog").showModal());
  graph.addEventListener("pointermove", (event) => {
    const next = yearAt(event);
    const hoverBox = byId("year-hover");
    hoverBox.hidden = next === null;
    if (next !== hover) {
      hover = next;
      renderChart();
      if (next !== null) hoverBox.textContent = yearDescription(next);
    }
    if (next !== null) {
      const chartBounds = graph.getBoundingClientRect();
      hoverBox.style.left = `${Math.max(0, Math.min(event.clientX - chartBounds.left + 10, graph.clientWidth - hoverBox.offsetWidth - 4))}px`;
      hoverBox.style.top = `${Math.max(0, event.clientY - chartBounds.top - 34)}px`;
    }
  });
  graph.addEventListener("pointerleave", () => {
    hover = null;
    byId("year-hover").hidden = true;
    renderChart();
  });
  graph.addEventListener("click", (event) => {
    const next = yearAt(event);
    if (next !== null) jump(next);
  });
  new ResizeObserver(renderChart).observe(graph);
  selectYear(last);
})();
