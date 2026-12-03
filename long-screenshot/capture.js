/**
 * 网页长截图页面脚本，由 background.js 在点击图标时注入。
 * 作者：liujl
 * 创建时间：2026-12-03
 *
 * 首次注入：找到页面主滚动区域，截首屏，之后用户每次滚动停顿就请求截一屏。
 * 再次注入（录制中再点图标）：结束录制，通知后台拼接下载。
 * 只记录往下滚动的进度，往回滚不会重复截取。
 */
(() => {
  "use strict";

  if (window.__longScreenshot) {
    window.__longScreenshot.stop().catch((error) => console.error("======>>>>>>【长截图失败】<<<<<<======", error));
    return;
  }

  const SETTLE_MS = 200;
  const root = document.scrollingElement || document.documentElement;
  const scroller = findScroller();
  const scrollTarget = scroller === root ? window : scroller;
  const hiddenFixed = [];
  let lastTop = scroller.scrollTop;
  let first = true;
  let busy = false;
  let timer = 0;
  let stopped = false;
  let frames = 0;
  const toast = createToast();
  const pingId = setInterval(() => send({ type: "ping" }), 20000);

  window.__longScreenshot = { stop };
  scrollTarget.addEventListener("scroll", onScroll, { passive: true });
  showToast("正在截取第 1 屏，请稍候…", "#1a73e8");
  send({ type: "start" }).then(capture).catch(fail);
  console.info("======>>>>>>【长截图开始，请往下滚动，完成后再次点击图标】<<<<<<======", scroller);

  /** 文档本身能滚动就用文档；否则取面积最大的可纵向滚动元素（如整页放在内部滚动容器的页面）。 */
  function findScroller() {
    if (root.scrollHeight - root.clientHeight > 50) {
      return root;
    }

    let best = root;
    let bestArea = 0;
    for (const element of document.querySelectorAll("body *")) {
      if (element.scrollHeight - element.clientHeight <= 50) {
        continue;
      }
      const overflowY = getComputedStyle(element).overflowY;
      const area = element.clientWidth * element.clientHeight;
      if ((overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") && area > bestArea) {
        best = element;
        bestArea = area;
      }
    }
    return best;
  }

  /** 滚动区域在视口中的可见矩形（CSS 像素，不含滚动条）。 */
  function getRegion() {
    if (scroller === root) {
      return { x: 0, y: 0, w: root.clientWidth, h: root.clientHeight };
    }

    const rect = scroller.getBoundingClientRect();
    const left = Math.max(0, rect.left + scroller.clientLeft);
    const top = Math.max(0, rect.top + scroller.clientTop);
    const right = Math.min(innerWidth, rect.left + scroller.clientLeft + scroller.clientWidth);
    const bottom = Math.min(innerHeight, rect.top + scroller.clientTop + scroller.clientHeight);
    return { x: left, y: top, w: right - left, h: bottom - top };
  }

  function onScroll() {
    if (stopped) {
      return;
    }
    if (!busy) {
      showToast("滚动中…停住后自动截取", "#555");
    }
    clearTimeout(timer);
    timer = setTimeout(() => capture().catch(fail), SETTLE_MS);
  }

  async function capture() {
    const top = scroller.scrollTop;
    if (busy || (!first && top <= lastTop)) {
      return;
    }

    const region = getRegion();
    if (!first && top - lastTop > region.h) {
      // 一次滚过超过一屏，中间会漏，不截，让用户往回滚
      showToast("⚠ 滚过头了（超过一屏），请往回滚一点", "#d93025");
      return;
    }

    busy = true;
    try {
      toast.style.display = "none";
      await nextPaint(); // 确保提示已从画面上消失再截图
      await send({ type: "frame", region, viewportWidth: innerWidth, dy: first ? null : top - lastTop });
      if (scroller.scrollTop !== top) {
        // 截图过程中用户又滚了，这一帧位置不可信，丢弃后重截
        await send({ type: "undo" });
      } else {
        lastTop = top;
        frames += 1;
        if (first) {
          first = false;
          hideFixedElements();
        }
        showToast(`✓ 已截取第 ${frames} 屏，请继续往下滚动（每次不超过一屏），截完点插件图标结束`, "#188038");
      }
    } finally {
      busy = false;
      if (!stopped) {
        toast.style.display = "block";
      }
    }

    if (scroller.scrollTop > lastTop || first) {
      onScroll();
    }
  }

  /** 首屏之后隐藏 fixed 元素（悬浮栏、侧边卡片等），避免它们在每一条里重复出现。 */
  function hideFixedElements() {
    for (const element of document.querySelectorAll("body *")) {
      if (element !== toast && !element.contains(scroller) && getComputedStyle(element).position === "fixed") {
        hiddenFixed.push([element, element.style.visibility]);
        element.style.visibility = "hidden";
      }
    }
  }

  async function stop() {
    stopped = true;
    clearTimeout(timer);
    clearInterval(pingId);
    scrollTarget.removeEventListener("scroll", onScroll);
    delete window.__longScreenshot;

    try {
      while (busy) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await capture(); // 补上最后一次停顿还没来得及截的位置
    } finally {
      toast.remove();
      for (const [element, visibility] of hiddenFixed) {
        element.style.visibility = visibility;
      }
    }

    await send({ type: "stop" });
    console.info("======>>>>>>【长截图已结束，正在拼接下载】<<<<<<======");
  }

  /** 页面右上角的状态提示；截图瞬间会隐藏，不会出现在长图里。 */
  function createToast() {
    const element = document.createElement("div");
    element.style.cssText = "all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;max-width:360px;"
      + "padding:10px 14px;border-radius:6px;color:#fff;font:14px/1.5 system-ui,sans-serif;"
      + "box-shadow:0 2px 8px rgba(0,0,0,.3);pointer-events:none;display:block";
    document.documentElement.appendChild(element);
    return element;
  }

  function showToast(text, color) {
    toast.textContent = text;
    toast.style.background = color;
  }

  function nextPaint() {
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  async function send(message) {
    const response = await chrome.runtime.sendMessage(message);
    if (response?.error) {
      throw new Error(response.error);
    }
    return response;
  }

  function fail(error) {
    showToast(`✗ 截图失败：${error.message}`, "#d93025");
    console.error("======>>>>>>【长截图失败】<<<<<<======", error);
  }
})();
