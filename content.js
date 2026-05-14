/**
 * 直播弹窗自动确认内容脚本。
 * 作者：liujl
 * 创建时间：2026-05-12 16:11:38
 *
 * 该脚本运行在直播网页及其 iframe 中，持续监听 DOM 变化并扫描确认类按钮。
 * 设计目标是无人值守：页面加载后不需要人工选择元素，符合配置的弹窗按钮会被自动点击。
 */
(function autoConfirmLiveDialog() {
  "use strict";

  /**
   * 默认配置。
   * enabled：默认开启，保证无人值守场景中插件加载后即可工作。
   * targetHostPatterns：默认匹配所有域名；生产使用时建议在选项页收窄到直播平台域名，降低误点风险。
   * confirmTexts：只点击这些确认语义文本，文本会被规整后再比较，适合常见直播弹窗。
   * rejectTexts：候选按钮文本包含这些拒绝语义时绝不点击，避免把“取消/退出”误判为确认。
   * scanIntervalMs：兜底轮询间隔，仅用于处理未触发 DOM 变更的弹窗渲染方式，不参与高频点击。
   * clickDelayMs：点击前延迟，给弹窗动画和布局稳定留出时间，避免元素刚插入时坐标/状态未稳定。
   * requireDialogLikeRegion：默认要求按钮处在弹窗样式区域中，减少页面普通“确定”按钮被误点的概率。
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
   * 可点击元素选择器。
   * 覆盖原生按钮、表单按钮、ARIA 按钮和常见前端组件库用 div/span 模拟的按钮。
   * 不包含任意 div，避免扩大误点范围。
   */
  const CLICKABLE_SELECTOR = [
    "button",
    "input[type='button']",
    "input[type='submit']",
    "input[type='reset']",
    "a[href]",
    "[role='button']",
    ".btn",
    ".button",
    ".el-button",
    ".ant-btn",
    ".van-button"
  ].join(",");

  /**
   * 弹窗区域关键字。
   * 这些关键字来自常见组件库和业务弹窗命名，只用于识别上下文，不会单独触发点击。
   */
  const DIALOG_KEYWORDS = [
    "modal",
    "dialog",
    "popup",
    "pop",
    "confirm",
    "alert",
    "layer",
    "toast",
    "mask",
    "overlay",
    "el-dialog",
    "ant-modal",
    "van-popup"
  ];

  /**
   * MutationObserver 扫描防抖时间。
   * 多个节点连续插入时只触发一次扫描，避免直播页面弹幕和播放器状态变化造成重复遍历。
   */
  const MUTATION_SCAN_DEBOUNCE_MS = 120;

  /**
   * 已经点击过的元素记录。
   * 使用 WeakSet 不阻止 DOM 被回收，避免长时间无人值守时保留无用节点引用。
   */
  const clickedElements = new WeakSet();

  /**
   * 待点击元素记录。
   * 同一个按钮在延迟点击期间不会重复排队，防止动画期间多次触发 DOM 变化导致重复点击。
   */
  const pendingElements = new WeakSet();

  let settings = DEFAULT_SETTINGS;
  let scanTimer = 0;
  let intervalId = 0;

  /**
   * 读取插件配置并启动监听。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：无，依赖 chrome.storage.sync 中的用户配置。
   * 输出：无，副作用是启动 DOM 观察器、轮询扫描器和配置变更监听。
   */
  function boot() {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (storedSettings) => {
      settings = normalizeSettings(storedSettings);
      console.info("======>>>>>>【直播弹窗自动确认已启动，host={}, enabled={}】<<<<<<======", location.hostname, settings.enabled);

      observeDocument();
      configureInterval();
      scanNow();
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "sync") {
        return;
      }

      settings = normalizeSettings({
        ...settings,
        ...Object.fromEntries(Object.entries(changes).map(([key, change]) => [key, change.newValue]))
      });
      console.info("======>>>>>>【直播弹窗自动确认配置已更新，host={}, enabled={}】<<<<<<======", location.hostname, settings.enabled);
      configureInterval();
      scheduleScan();
    });
  }

  /**
   * 规整配置对象。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：storage 中读取到的配置对象。
   * 输出：字段完整且类型稳定的配置对象。
   * 约束：对数值只接受有限范围内的显式配置，避免异常配置导致过高频扫描或长时间不点击。
   */
  function normalizeSettings(rawSettings) {
    return {
      enabled: rawSettings.enabled === true,
      targetHostPatterns: normalizeStringList(rawSettings.targetHostPatterns, DEFAULT_SETTINGS.targetHostPatterns),
      confirmTexts: normalizeStringList(rawSettings.confirmTexts, DEFAULT_SETTINGS.confirmTexts),
      rejectTexts: normalizeStringList(rawSettings.rejectTexts, DEFAULT_SETTINGS.rejectTexts),
      scanIntervalMs: normalizeNumber(rawSettings.scanIntervalMs, 300, 10000, DEFAULT_SETTINGS.scanIntervalMs),
      clickDelayMs: normalizeNumber(rawSettings.clickDelayMs, 0, 5000, DEFAULT_SETTINGS.clickDelayMs),
      requireDialogLikeRegion: rawSettings.requireDialogLikeRegion !== false
    };
  }

  /**
   * 规整字符串列表。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：用户配置的数组或其它值，以及默认列表。
   * 输出：去除空白项后的字符串数组。
   * 约束：如果用户保存为空列表，则保留空列表含义，不自动恢复默认值；这样可以明确关闭对应文本匹配。
   */
  function normalizeStringList(value, defaultValue) {
    if (!Array.isArray(value)) {
      return defaultValue;
    }

    return value.map((item) => String(item).trim()).filter(Boolean);
  }

  /**
   * 规整数值配置。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：原始值、允许的最小/最大值和默认值。
   * 输出：落在允许范围内的整数。
   * 约束：非法值直接使用默认值，避免把异常配置静默解释成其它语义。
   */
  function normalizeNumber(value, min, max, defaultValue) {
    const numberValue = Number(value);
    if (!Number.isFinite(numberValue)) {
      return defaultValue;
    }

    return Math.min(max, Math.max(min, Math.trunc(numberValue)));
  }

  /**
   * 配置轮询扫描器。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：无，读取当前 settings。
   * 输出：无，副作用是重建 setInterval。
   * 约束：轮询只作为 DOM 监听的补充，主要用于第三方播放器内部异步改变可见性的情况。
   */
  function configureInterval() {
    if (intervalId) {
      clearInterval(intervalId);
      intervalId = 0;
    }

    intervalId = window.setInterval(scanNow, settings.scanIntervalMs);
  }

  /**
   * 监听 DOM 变化。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：无。
   * 输出：无，副作用是注册 MutationObserver。
   * 约束：监听整个 documentElement，保证覆盖直播平台动态插入的全局弹窗容器。
   */
  function observeDocument() {
    const root = document.documentElement;
    if (!root) {
      console.info("======>>>>>>【直播弹窗自动确认未找到 documentElement，host={}】<<<<<<======", location.hostname);
      return;
    }

    const observer = new MutationObserver(scheduleScan);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "aria-hidden", "hidden"]
    });
  }

  /**
   * 防抖触发扫描。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：无。
   * 输出：无，副作用是在短延迟后执行一次扫描。
   */
  function scheduleScan() {
    if (scanTimer) {
      window.clearTimeout(scanTimer);
    }

    scanTimer = window.setTimeout(() => {
      scanTimer = 0;
      scanNow();
    }, MUTATION_SCAN_DEBOUNCE_MS);
  }

  /**
   * 扫描并处理当前页面中的确认按钮。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：无。
   * 输出：无，副作用是对匹配的确认按钮排队点击。
   */
  function scanNow() {
    if (!settings.enabled || !isHostAllowed(location.hostname, settings.targetHostPatterns)) {
      return;
    }

    const candidates = collectClickableElements(document);
    for (const element of candidates) {
      if (shouldClickElement(element)) {
        queueClick(element);
      }
    }
  }

  /**
   * 收集当前根节点中的可点击元素，并递归进入 open shadowRoot。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：Document、ShadowRoot 或 Element。
   * 输出：候选可点击元素数组。
   * 约束：只能访问开放的 Shadow DOM；closed shadowRoot 属于浏览器隔离边界，扩展无法读取。
   */
  function collectClickableElements(root) {
    const results = [];
    if (root.querySelectorAll) {
      results.push(...root.querySelectorAll(CLICKABLE_SELECTOR));
    }

    const allElements = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const element of allElements) {
      if (element.shadowRoot) {
        results.push(...collectClickableElements(element.shadowRoot));
      }
    }

    return results;
  }

  /**
   * 判断当前按钮是否应被自动点击。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：候选 DOM 元素。
   * 输出：布尔值，表示是否满足无人值守点击条件。
   * 约束：必须同时满足“未点击过、可见可用、文本为确认语义、上下文像弹窗”这些条件。
   */
  function shouldClickElement(element) {
    if (clickedElements.has(element) || pendingElements.has(element)) {
      return false;
    }

    if (!isElementUsable(element)) {
      return false;
    }

    const label = getElementLabel(element);
    if (!isConfirmLabel(label)) {
      return false;
    }

    if (settings.requireDialogLikeRegion && !isInsideDialogLikeRegion(element)) {
      return false;
    }

    return true;
  }

  /**
   * 判断元素是否可见且可点击。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：候选 DOM 元素。
   * 输出：布尔值。
   * 约束：被禁用、隐藏、无尺寸或不可接收指针事件的元素不会被点击。
   */
  function isElementUsable(element) {
    if (element.disabled || element.getAttribute("aria-disabled") === "true") {
      return false;
    }

    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return false;
    }

    const style = window.getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none" && style.pointerEvents !== "none" && Number(style.opacity) > 0;
  }

  /**
   * 提取按钮可读文本。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：候选 DOM 元素。
   * 输出：来自 value、innerText、aria-label 或 title 的文本。
   * 约束：只读取用户能感知的按钮标签，不读取大量上下文文本，避免误把弹窗正文当作按钮文字。
   */
  function getElementLabel(element) {
    const value = element.value || "";
    const text = element.innerText || element.textContent || "";
    const ariaLabel = element.getAttribute("aria-label") || "";
    const title = element.getAttribute("title") || "";
    return [value, text, ariaLabel, title].find((part) => String(part).trim()) || "";
  }

  /**
   * 判断文本是否属于确认语义。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：按钮文本。
   * 输出：布尔值。
   * 约束：拒绝语义优先级更高；确认语义支持完全匹配和短语包含匹配，用于覆盖“确定并继续观看”等按钮。
   */
  function isConfirmLabel(label) {
    const normalizedLabel = normalizeText(label);
    if (!normalizedLabel) {
      return false;
    }

    const rejectLabels = settings.rejectTexts.map(normalizeText);
    if (rejectLabels.some((text) => text && normalizedLabel.includes(text))) {
      return false;
    }

    return settings.confirmTexts.map(normalizeText).some((text) => {
      if (!text) {
        return false;
      }

      return normalizedLabel === text || normalizedLabel.includes(text);
    });
  }

  /**
   * 规整比较文本。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：原始按钮文本。
   * 输出：去掉空白和常见标点后的文本。
   * 约束：不做翻译或拼音转换，避免把用户未配置的按钮语义扩展得过宽。
   */
  function normalizeText(text) {
    return String(text).replace(/[\s:：,，.。!！?？]/g, "").trim();
  }

  /**
   * 判断元素是否位于弹窗样式区域中。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：候选 DOM 元素。
   * 输出：布尔值。
   * 约束：最多向上检查 8 层父节点，兼顾组件库嵌套和扫描成本。
   */
  function isInsideDialogLikeRegion(element) {
    let current = element;
    let depth = 0;

    while (current && current !== document.documentElement && depth < 8) {
      if (hasDialogRole(current) || hasDialogClassName(current) || isFloatingLayer(current)) {
        return true;
      }

      current = current.parentElement || current.getRootNode().host;
      depth += 1;
    }

    return false;
  }

  /**
   * 判断节点是否声明了弹窗角色。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：DOM 元素。
   * 输出：布尔值。
   */
  function hasDialogRole(element) {
    const role = element.getAttribute("role");
    return role === "dialog" || role === "alertdialog" || element.getAttribute("aria-modal") === "true";
  }

  /**
   * 判断节点命名是否像弹窗容器。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：DOM 元素。
   * 输出：布尔值。
   */
  function hasDialogClassName(element) {
    const signature = `${element.id || ""} ${element.className || ""}`.toLowerCase();
    return DIALOG_KEYWORDS.some((keyword) => signature.includes(keyword));
  }

  /**
   * 判断节点是否是高层级浮层。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：DOM 元素。
   * 输出：布尔值。
   * 约束：仅把 fixed/sticky 且 z-index 明确大于等于 10 的节点视为浮层，避免普通布局被误判。
   */
  function isFloatingLayer(element) {
    const style = window.getComputedStyle(element);
    const zIndex = Number.parseInt(style.zIndex, 10);
    return (style.position === "fixed" || style.position === "sticky") && Number.isFinite(zIndex) && zIndex >= 10;
  }

  /**
   * 排队点击确认按钮。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：待点击 DOM 元素。
   * 输出：无，副作用是在延迟后触发鼠标事件和 click。
   * 约束：点击前再次校验元素仍然可用，避免弹窗消失后误点复用位置上的其它元素。
   */
  function queueClick(element) {
    pendingElements.add(element);

    window.setTimeout(() => {
      pendingElements.delete(element);
      if (!isElementUsable(element) || !isConfirmLabel(getElementLabel(element))) {
        return;
      }

      clickedElements.add(element);
      dispatchMouseSequence(element);
      element.click();
      console.info("======>>>>>>【已自动点击直播确认按钮，host={}, text={}】<<<<<<======", location.hostname, getElementLabel(element));
    }, settings.clickDelayMs);
  }

  /**
   * 派发鼠标事件序列。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：待点击 DOM 元素。
   * 输出：无，副作用是触发 mouseover、mousedown、mouseup 事件。
   * 约束：这些事件不能伪装成浏览器真实用户手势；如果网站强依赖 trusted event，扩展无法绕过该限制。
   */
  function dispatchMouseSequence(element) {
    for (const eventName of ["mouseover", "mousedown", "mouseup"]) {
      element.dispatchEvent(new MouseEvent(eventName, {
        bubbles: true,
        cancelable: true,
        view: window
      }));
    }
  }

  /**
   * 判断当前域名是否在允许范围内。
   * 作者：liujl
   * 创建时间：2026-05-12 16:11:38
   *
   * 输入：当前 hostname 和用户配置的域名模式列表。
   * 输出：布尔值。
   * 约束：支持 `*`、精确域名、`*.example.com` 和 `example.com` 子域匹配。
   */
  function isHostAllowed(hostname, patterns) {
    return patterns.some((pattern) => {
      const normalizedPattern = pattern.trim().toLowerCase();
      const normalizedHostname = hostname.trim().toLowerCase();

      if (normalizedPattern === "*") {
        return true;
      }

      if (normalizedPattern.startsWith("*.")) {
        const domain = normalizedPattern.slice(2);
        return normalizedHostname === domain || normalizedHostname.endsWith(`.${domain}`);
      }

      return normalizedHostname === normalizedPattern || normalizedHostname.endsWith(`.${normalizedPattern}`);
    });
  }

  boot();
})();
