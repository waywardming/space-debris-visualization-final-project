(() => {
  const archive = window.ORBIT_HISTORY;
  const graph = document.getElementById("year-chart");
  const canvas = graph.getContext("2d");
  const byId = (id) => document.getElementById(id);
  const format = new Intl.NumberFormat("zh-CN");
  const signed = new Intl.NumberFormat("zh-CN", { signDisplay: "exceptZero" });
  const kinds = [
    { key: "D", color: "#ffc17e", dim: "#a87847", offset: 1 },
    { key: "C", color: "#8eb9ff", dim: "#5f83bd", offset: 4 },
    { key: "R", color: "#c3a4e9", dim: "#9075b0", offset: 7 },
  ];
  const milestones = [
    [1957, "最早的年份"],
    [2007, "风云一号 C"],
    [2009, "铱星与宇宙卫星碰撞"],
    [2021, "宇宙 1408"],
    [2022, "碎片集中再入"],
    [2024, "两组新碎裂事件"],
  ];
  const records = archive.years;
  const first = records[0][0];
  const last = records.at(-1)[0];
  const peak = records.reduce((max, row) => row[1] > max[1] ? row : max);
  const enabled = new Set(["D"]);
  let year = last;
  let baseline = 2000;
  let interval = 0;
  let hover = null;
  let layout;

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
    const max = Math.max(1, ...records.map((row) => totals(row)[0]));
    const order = 10 ** Math.floor(Math.log10(max / 4));
    const increment = order * [1, 2, 2.5, 5, 10].find((number) => number * order >= max / 4);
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
      for (const kind of kinds) {
        if (!enabled.has(kind.key)) continue;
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
    const markerY = y(totals(yearRow(year))[0]);
    canvas.strokeStyle = "#e1f4f9a9";
    canvas.beginPath();
    canvas.moveTo(marker, top - 6);
    canvas.lineTo(marker, bottom + 2);
    canvas.stroke();
    canvas.beginPath();
    canvas.arc(marker, markerY, 4, 0, 2 * Math.PI);
    canvas.fillStyle = "#effaff";
    canvas.fill();
    graph.setAttribute("aria-label",
      `逐年在轨存量柱状图，选中 ${year} 年 ${format.format(totals(yearRow(year))[0])} 件，可用下方滑条切换。`);
  }

  function renderInspector() {
    const [stock, arrivals, exits] = totals(yearRow(year));
    const before = totals(yearRow(baseline))[0];
    byId("year-count-label").textContent = enabled.size === 1 && enabled.has("D") ? "在轨碎片" : "所选类别在轨";
    byId("year-count").textContent = format.format(stock);
    byId("inspector-date").textContent = year === last ? archive.lastCut + " 快照" : `${year}-12-31`;
    byId("year-compare").textContent = baseline === year
      ? `${year} 年为对照年`
      : `与 ${baseline} 年相比 ${signed.format(stock - before)} 件`;
    byId("pin-year").textContent = baseline === year ? "已设为对照年" : `将 ${year} 年设为对照`;
    byId("pin-year").disabled = baseline === year;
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
    for (const button of byId("milestone-buttons").children) button.setAttribute("aria-pressed", Number(button.dataset.year) === year);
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

  byId("peak-year").textContent = peak[0];
  byId("peak-note").textContent = `${format.format(peak[1])} 枚在轨碎片`;
  byId("peak-year").addEventListener("click", () => jump(peak[0]));
  for (const [eventYear, label] of milestones) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "milestone";
    button.dataset.year = eventYear;
    const date = document.createElement("b");
    date.className = "mono";
    date.textContent = eventYear;
    const title = document.createElement("span");
    title.textContent = label;
    button.append(date, title);
    button.addEventListener("click", () => jump(eventYear));
    byId("milestone-buttons").append(button);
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
      if (next !== null) hoverBox.textContent = `${next} 年 · ${format.format(totals(yearRow(next))[0])} 件`;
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
