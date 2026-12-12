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
  const records = archive.years;
  const starlinkOffset = payloadOffset + 3;
  const firstStarlink = records.find((row) => row[starlinkOffset] > 0);
  const debrisArrivals = { label: "全年分离碎片", offset: kinds[0].offset + 1 };
  const payloadStock = { label: "年末在轨载荷", offset: payloadOffset };
  const milestones = [
    { year: 2007, title: "风云一号 C", metric: debrisArrivals },
    { year: 2009, title: "铱星 33 / 宇宙 2251", metric: debrisArrivals },
    { year: 2020, title: "北斗三号组网", metric: payloadStock },
    { year: 2021, title: "宇宙 1408", metric: debrisArrivals },
    { year: 2022, title: "碎片集中再入", metric: { label: "全年再入碎片", offset: kinds[0].offset + 2 } },
    { year: 2022, title: "中国空间站建成", metric: payloadStock },
    { year: 2024, title: "两起碎裂事件", detail: "长征六号甲与 Intelsat 33e", metric: debrisArrivals },
  ];
  if (firstStarlink) {
    milestones.push({
      year: firstStarlink[0], title: "Starlink 部署",
      metric: { label: "当年新增 Starlink", offset: starlinkOffset },
    });
  }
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
  let selectedMilestone = null;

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
    graph.setAttribute("aria-label", `截至当年的在轨存量图。选中 ${yearDescription(year)}。点击图表或按左右方向键切换年份。`);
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
    byId("selected-year").textContent = `${year} 年`;
    byId("history-prev").disabled = year === first;
    byId("history-next").disabled = year === last;
    if (selectedMilestone?.year !== year) selectedMilestone = null;
    for (const { button, milestone } of milestoneButtons) {
      button.setAttribute("aria-pressed", String(milestone === selectedMilestone));
    }
    const detail = byId("milestone-detail");
    detail.hidden = !selectedMilestone;
    if (selectedMilestone) {
      const { title, detail: name, metric } = selectedMilestone;
      detail.textContent = `${name || title} · ${metric.label} ${format.format(yearRow(year)[metric.offset])} 个`;
    } else {
      detail.textContent = "";
    }
    renderChart();
    renderInspector();
  }

  function stop() {
    clearInterval(interval);
    interval = 0;
    byId("history-play").textContent = "▶";
    byId("history-play").setAttribute("aria-label", "播放年份");
    byId("history-play").title = "播放年份";
  }

  function jump(next, milestone = null) {
    stop();
    selectedMilestone = milestone;
    selectYear(next);
  }

  function yearAt(event) {
    const bounds = graph.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    if (!layout || x < layout.left || x >= layout.right || y < layout.top - 8 || y > layout.bottom + 2) return null;
    return first + Math.floor((x - layout.left) / layout.step);
  }

  function renderCollectionNote() {
    const row = yearRow(last);
    const total2026 = row[1] + row[4] + row[7] + row[payloadOffset];
    byId("collection-note").textContent = ` GCAT 2026 在轨 ${format.format(total2026)} 个（碎片 D + 分离部件 C + 火箭体 R + 载荷 P）；其中能画进剖面和三维的，是有可用 GP 根数的子集。`;
  }

  byId("peak-year").textContent = peak[0];
  byId("peak-note").textContent = `${format.format(peak[1])} 枚在轨碎片`;
  byId("peak-year").addEventListener("click", () => jump(peak[0]));
  renderCollectionNote();
  for (const milestone of milestones.sort((a, b) => a.year - b.year)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "milestone-select";
    const date = document.createElement("b");
    date.className = "mono";
    date.textContent = milestone.year;
    button.append(date, milestone.title);
    button.addEventListener("click", () => jump(milestone.year, milestone));
    byId("year-milestones").append(button);
    milestoneButtons.push({ button, milestone });
  }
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
  byId("history-prev").addEventListener("click", () => jump(year - 1));
  byId("history-next").addEventListener("click", () => jump(year + 1));
  byId("history-play").addEventListener("click", () => {
    if (interval) return stop();
    if (year === last) selectYear(first);
    byId("history-play").textContent = "Ⅱ";
    byId("history-play").setAttribute("aria-label", "暂停年份");
    byId("history-play").title = "暂停年份";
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
  graph.addEventListener("keydown", (event) => {
    const targets = { ArrowLeft: year - 1, ArrowRight: year + 1, Home: first, End: last };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    jump(targets[event.key]);
  });
  new ResizeObserver(renderChart).observe(graph);
  selectYear(last);
})();
