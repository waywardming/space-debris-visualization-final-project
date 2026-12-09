/* 02 页零侵入深链接：?region=near|all & ?norad=NNNNN
 * 只操作现有 DOM、派发真实事件，不读取也不修改 02 的内部状态；?by= 仍由 orbit3d.js 自己处理。
 * 经典 script（非 module），file:// 下可直接加载。 */
(function () {
  "use strict";
  var params = new URLSearchParams(window.location.search);
  var region = params.get("region");
  var norad = (params.get("norad") || "").trim();
  if (!norad && !region) return;

  var started = (window.performance && performance.now) ? performance.now() : Date.now();
  var done = false;

  function el(id) {
    return document.getElementById(id);
  }

  function regionButton(mode) {
    var group = el("region");
    return group ? group.querySelector('[data-region="' + mode + '"]') : null;
  }

  // 必须先切 region：02 的搜索结果按 region 过滤，near 会把 GEO 物体全部滤掉。
  function applyRegion() {
    if (region !== "all" && region !== "near") return;
    var button = regionButton(region);
    if (button && button.getAttribute("aria-pressed") !== "true") button.click();
  }

  function clearQuery(input) {
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function selectNorad(input, results) {
    input.value = norad;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    var button = results.querySelector("button");
    if (!button) return false;
    button.click();
    return true;
  }

  function run() {
    var input = el("object-search");
    var results = el("search-results");
    if (!input || !results) return giveUp(input);
    if (!selectNorad(input, results)) return false; // 结果尚未就绪，交给重试
    done = true;
    return true;
  }

  // 找不到编号时保持页面默认状态：清空输入、收起结果面板、不报错。
  function giveUp(input) {
    if (input) clearQuery(input);
    done = true;
    return true;
  }

  function deadlinePassed() {
    var now = (window.performance && performance.now) ? performance.now() : Date.now();
    return now - started > 2500;
  }

  function advance() {
    if (done) return;
    if (run()) return;
    // 结果列表由 02 的 update() 同步生成，通常第一帧就有；这里只做短重试兜底。
    if (deadlinePassed()) {
      giveUp(el("object-search"));
      return;
    }
    window.setTimeout(advance, 16);
  }

  function start() {
    applyRegion();
    if (!norad) return;
    advance();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
