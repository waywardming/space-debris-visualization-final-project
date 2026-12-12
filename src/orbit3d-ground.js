import { MINUTE, earthAngle, earthPoint, orbitArc } from "./orbit3d-model.js";

export function createTrackMap(canvas, texture) {
  const context = canvas.getContext("2d");
  const map = new Image();
  let current;
  let trackKey = "";
  let track = [];
  const look = { pad: 30, tint: "#193250" };
  map.onload = draw;
  map.src = texture;
  new ResizeObserver(draw).observe(canvas.parentElement);

  function geographicPoint(position, time) {
    const value = earthPoint(position, earthAngle(time));
    return { lat: value.latitude * 180 / Math.PI, lon: value.longitude * 180 / Math.PI };
  }

  function draw() {
    if (!current || canvas.hidden) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * pixelRatio);
    canvas.height = Math.round(h * pixelRatio);
    context.scale(pixelRatio, pixelRatio);
    const width = Math.min(w - 2 * look.pad, 2 * (h - 120));
    const height = width / 2;
    const left = (w - width) / 2;
    const top = (h - height) / 2;
    const px = (lon) => left + width * (180 + lon) / 360;
    const py = (lat) => top + height * (90 - lat) / 180;
    context.clearRect(0, 0, w, h);
    context.fillStyle = look.tint;
    context.fillRect(left, top, width, height);
    if (map.complete && map.naturalWidth) {
      context.globalAlpha = 0.79;
      context.drawImage(map, left, top, width, height);
      context.globalAlpha = 1;
    }

    context.strokeStyle = "#bed8f06e";
    context.fillStyle = "#abbed0";
    context.font = '10px "Cascadia Mono", Consolas, monospace';
    context.beginPath();
    for (const lon of [-120, -60, 0, 60, 120]) {
      context.moveTo(px(lon), top);
      context.lineTo(px(lon), top + height);
      context.textAlign = "center";
      context.fillText(`${Math.abs(lon)}°${lon < 0 ? "W" : lon ? "E" : ""}`, px(lon), top + height + 15);
    }
    for (const lat of [-60, -30, 0, 30, 60]) {
      context.moveTo(left, py(lat));
      context.lineTo(left + width, py(lat));
      if (lat % 60 === 0) {
        context.textAlign = "right";
        context.fillText(`${Math.abs(lat)}°${lat < 0 ? "S" : lat ? "N" : ""}`, left - 5, py(lat) + 3);
      }
    }
    context.stroke();

    const midpoint = Math.floor(track.length / 2);
    const color = current.object?.group.color || "#8fe8e0";
    const ranges = [[0, midpoint, [4, 5]], [midpoint, track.length - 1, []]];
    context.save();
    context.beginPath();
    context.rect(left, top, width, height);
    context.clip();
    for (const [start, end, dash] of ranges) {
      if (!track.length) break;
      context.setLineDash(dash);
      context.lineWidth = 1.9;
      context.strokeStyle = color;
      context.beginPath();
      for (let index = start; index <= end; index++) {
        const { lat, lon } = track[index];
        if (index === start || Math.abs(lon - track[index - 1].lon) > 180) context.moveTo(px(lon), py(lat));
        else context.lineTo(px(lon), py(lat));
      }
      context.stroke();
    }
    if (current.state) {
      const point = geographicPoint(current.state.position, current.time);
      context.setLineDash([]);
      context.strokeStyle = "#ffffff";
      context.fillStyle = color;
      context.lineWidth = 1.4;
      context.beginPath();
      context.arc(px(point.lon), py(point.lat), 4.6, 0, 2 * Math.PI);
      context.fill();
      context.stroke();
    }
    context.restore();
    context.strokeStyle = "#6989ad";
    context.strokeRect(left, top, width, height);
  }

  return function update(object, state, time) {
    current = { object, state, time };
    if (canvas.hidden) return;
    const nextKey = `${object?.id ?? ""}:${Math.floor(time / MINUTE)}:${Boolean(state)}`;
    if (nextKey !== trackKey) {
      trackKey = nextKey;
      const half = (object?.period ?? 0) * MINUTE / 2;
      const start = Math.floor(time / MINUTE) * MINUTE - half;
      track = state ? orbitArc(object, start, 360).map((position, index) =>
        geographicPoint(position, start + 2 * half * index / 360)) : [];
      canvas.setAttribute("aria-label", object
        ? `NORAD ${object.id} 地面轨迹，虚线在观测时刻之前，实线在观测时刻之后。`
        : "地面地图。选择一个轨道物体后可查看星下轨迹。");
    }
    draw();
  };
}
