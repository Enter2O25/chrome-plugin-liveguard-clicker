/**
 * 直播弹窗自动确认选项页脚本。
 * 作者：liujl
 * 创建时间：2026-05-12 16:11:38
 *
 * 负责把用户可编辑配置保存到 chrome.storage.sync，content script 会监听配置变化并立即生效。
 */
(function manageOptions() {
  "use strict";

  /**
   * 选项页默认配置。
   * 与 content.js 的默认值保持一致，确保首次安装后无需人工配置即可进入无人值守模式。
   */
  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    targetHostPatterns: ["*"],
    confirmTexts: [
      "确定",
      "确认",
      "我知道了",
      "知道了",
      "继续观看",
      "继续播放",
      "继续",
      "同意",
      "进入直播间",
      "已满18岁",
      "我已知晓"
    ],
    rejectTexts: [
      "取消",
      "关闭",
      "暂不",
      "稍后",
      "不同意",
      "退出"
    ],
    scanIntervalMs: 1000,
    clickDelayMs: 150,
    requireDialogLikeRegion: true
  });

  /**
   * 文本列表字段集合。
   * 这些字段在界面中按一行一个值编辑，保存时转换为数组，便于 content script 精确匹配。
   */
  const LIST_FIELDS = ["targetHostPatterns", "confirmTexts", "rejectTexts"];

  const form = document.getElementById("settingsForm");
  const status = document.getElementById("status");
  const resetButton = document.getElementById("resetButton");

  /**
   * 初始化选项页。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：无。
   * 输出：无，副作用是读取配置并绑定表单事件。
   */
  function boot() {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (settings) => {
      renderSettings(settings);
    });

    form.addEventListener("submit", saveSettings);
    resetButton.addEventListener("click", resetSettings);
  }

  /**
   * 渲染配置到表单。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：配置对象。
   * 输出：无，副作用是更新页面控件。
   */
  function renderSettings(settings) {
    document.getElementById("enabled").checked = settings.enabled === true;
    document.getElementById("requireDialogLikeRegion").checked = settings.requireDialogLikeRegion !== false;
    document.getElementById("scanIntervalMs").value = settings.scanIntervalMs;
    document.getElementById("clickDelayMs").value = settings.clickDelayMs;

    for (const field of LIST_FIELDS) {
      document.getElementById(field).value = normalizeList(settings[field]).join("\n");
    }
  }

  /**
   * 保存表单配置。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：submit 事件。
   * 输出：无，副作用是写入 chrome.storage.sync。
   */
  function saveSettings(event) {
    event.preventDefault();

    const settings = {
      enabled: document.getElementById("enabled").checked,
      requireDialogLikeRegion: document.getElementById("requireDialogLikeRegion").checked,
      targetHostPatterns: parseList(document.getElementById("targetHostPatterns").value),
      confirmTexts: parseList(document.getElementById("confirmTexts").value),
      rejectTexts: parseList(document.getElementById("rejectTexts").value),
      scanIntervalMs: parseNumber("scanIntervalMs", 300, 10000),
      clickDelayMs: parseNumber("clickDelayMs", 0, 5000)
    };

    chrome.storage.sync.set(settings, () => {
      showStatus("已保存", "ok");
      console.info("======>>>>>>【直播弹窗自动确认配置已保存】<<<<<<======");
    });
  }

  /**
   * 恢复默认配置。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：无。
   * 输出：无，副作用是覆盖 storage 中的插件配置。
   */
  function resetSettings() {
    chrome.storage.sync.set(DEFAULT_SETTINGS, () => {
      renderSettings(DEFAULT_SETTINGS);
      showStatus("已恢复默认", "ok");
      console.info("======>>>>>>【直播弹窗自动确认配置已恢复默认】<<<<<<======");
    });
  }

  /**
   * 解析多行文本列表。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：textarea 原始文本。
   * 输出：去除空行后的数组。
   * 约束：不自动补充默认项，用户清空列表代表明确禁用该类匹配。
   */
  function parseList(value) {
    return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  }

  /**
   * 规整列表配置。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：storage 中的值。
   * 输出：字符串数组。
   */
  function normalizeList(value) {
    return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
  }

  /**
   * 解析数值输入。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：控件 id 和允许范围。
   * 输出：范围内整数。
   * 约束：非法值直接抛出，避免静默保存不可预期配置。
   */
  function parseNumber(id, min, max) {
    const input = document.getElementById(id);
    const numberValue = Number(input.value);
    if (!Number.isFinite(numberValue) || numberValue < min || numberValue > max) {
      showStatus(`${getFieldLabel(input)}超出范围`, "error");
      throw new Error(`配置项 ${id} 超出允许范围`);
    }

    return Math.trunc(numberValue);
  }

  /**
   * 获取输入项标签文本。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   * 修改人：liujl
   * 修改时间：2026-05-12 16:11:38
   * 修改说明：改为从 label 节点的首个文本子节点读取标题，避免 previousSibling 命中空白文本。
   *
   * 输入：数字输入框元素。
   * 输出：用于错误提示的中文字段名。
   */
  function getFieldLabel(input) {
    const label = input.closest("label");
    if (!label) {
      return input.id;
    }

    const textNode = Array.from(label.childNodes).find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
    return textNode ? textNode.textContent.trim() : input.id;
  }

  /**
   * 显示保存状态。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：状态文本和类型。
   * 输出：无，副作用是更新页面提示。
   */
  function showStatus(message, kind) {
    status.textContent = message;
    status.dataset.kind = kind;

    window.setTimeout(() => {
      status.textContent = "";
      status.dataset.kind = "";
    }, 1800);
  }

  boot();
})();
