/**
 * 网页长截图后台脚本。
 * 作者：liujl
 * 创建时间：2026-12-03
 *
 * 第一次点击图标注入 capture.js 开始录制，用户手动滚动，每次停顿时由 capture.js 请求截取当前屏，
 * 这里只保留新露出的那一条，再次点击图标时把所有条带拼成一张 PNG 下载。
 */
const sessions = new Map(); // tabId -> ImageBitmap[]

chrome.action.onClicked.addListener((tab) => {
  // capture.js 自己判断：未录制则开始，录制中则结束
  chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["capture.js"] }).catch((error) => {
    console.error("======>>>>>>【长截图无法注入页面】<<<<<<======", tab.url, error);
    setBadge(tab.id, "ERR");
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender.tab).then(
    () => sendResponse({}),
    (error) => {
      console.error("======>>>>>>【长截图失败】<<<<<<======", sender.tab.url, error);
      setBadge(sender.tab.id, "ERR");
      sendResponse({ error: String(error) });
    }
  );
  return true;
});

async function handleMessage(message, tab) {
  if (message.type === "start") {
    sessions.set(tab.id, []);
    return setBadge(tab.id, "REC");
  }
  if (message.type === "ping") {
    return; // 仅用于防止录制期间 service worker 空闲被回收
  }

  const strips = sessions.get(tab.id);
  if (!strips) {
    throw new Error("录制数据已丢失，请重新开始");
  }

  if (message.type === "frame") {
    return addStrip(tab, strips, message);
  }
  if (message.type === "undo") {
    strips.pop()?.close();
    return;
  }
  if (message.type === "stop") {
    sessions.delete(tab.id);
    await setBadge(tab.id, "...");
    await downloadStitched(strips);
    return setBadge(tab.id, "");
  }
}

/**
 * 截取当前可见区域，只裁出滚动区域底部新露出的 dy 高度（首帧取整个滚动区域）。
 * region / dy 都是 CSS 像素，按截图实际宽度换算成设备像素。
 */
async function addStrip(tab, strips, { region, viewportWidth, dy }) {
  const full = await createImageBitmap(await (await fetch(await captureTab(tab.windowId))).blob());
  const scale = full.width / viewportWidth;
  const take = dy == null ? region.h : Math.min(dy, region.h);
  const bottom = Math.round((region.y + region.h) * scale);
  const sy = Math.round((region.y + region.h - take) * scale);
  strips.push(await createImageBitmap(full, Math.round(region.x * scale), sy, Math.round(region.w * scale), bottom - sy));
  full.close();
}

/** captureVisibleTab 每秒最多 2 次，超限时稍等重试。 */
async function captureTab(windowId) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
    } catch (error) {
      if (attempt >= 4 || !String(error.message).includes("MAX_CAPTURE")) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }
}

async function downloadStitched(strips) {
  if (!strips.length) {
    throw new Error("没有截到任何画面");
  }

  const width = strips[0].width;
  const height = strips.reduce((sum, strip) => sum + strip.height, 0);
  // Chrome 画布单边上限 32767px、总像素约 2.68 亿，超出时整体等比缩小
  const k = Math.min(1, 32767 / height, Math.sqrt(268435456 / (width * height)));
  const canvas = new OffscreenCanvas(Math.floor(width * k), Math.floor(height * k));
  const context = canvas.getContext("2d");
  let y = 0;
  for (const strip of strips) {
    context.drawImage(strip, 0, Math.round(y * k), Math.floor(width * k), Math.round((y + strip.height) * k) - Math.round(y * k));
    y += strip.height;
    strip.close();
  }

  const blob = await canvas.convertToBlob({ type: "image/png" });
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  await chrome.downloads.download({
    url,
    filename: `long-screenshot-${new Date().toISOString().replace(/[:.]/g, "-")}.png`
  });
}

function setBadge(tabId, text) {
  return chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}
