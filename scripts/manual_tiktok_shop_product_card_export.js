#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline/promises");
const { stdin, stdout } = require("node:process");
const { chromium } = require("playwright");

const LOGIN_URL = "https://seller.tiktokshopglobalselling.com/account/login";
const PRODUCT_CARD_DETAIL_URL = "https://seller.tiktokshopglobalselling.com/compass/product-card-details";
const PRODUCT_CARD_LIST_URL = "https://seller.tiktokshopglobalselling.com/compass/single-product-card";
const PRODUCT_MANAGE_URL = "https://seller.tiktokshopglobalselling.com/product/manage";
const MODULE_NAME = "SellerPC_ProductCard_ProductCardDetails";
const DEFAULT_TIMEZONE_OFFSET = 28800;
const CONTEXT_TIMEOUT_MS = 30000;
const DEFAULT_PAGE_SIZE = 50;
const PRODUCT_MANAGE_ALL_TAB_ID = "1";
const PRODUCT_MANAGE_SKU_NUMBER = "100";
const PRODUCT_MANAGE_LIST_PATH = "/api/v1/product/local/products/list";
const PRODUCT_CARD_LIST_PATH = "/api/v4/insights/seller/shop/product/card/list";
const PRODUCT_CARD_LIST_EXPORT_PATH = "/api/v4/insights/seller/shop/product/card/list/export";
const PRODUCT_CARD_EXPORT_FILE_PATH = "/api/v1/insights/seller/shop/export/file";
const PERFORMANCE_HEADER_TEXT = "关键指标";
const TRAFFIC_SOURCES_HEADER_TEXT = "流量来源";
const PERFORMANCE_STATS_TYPES = [2, 30, 31, 32, 33, 60, 61, 62, 64, 20, 21, 22, 23, 50, 51, 52, 53];
const TRAFFIC_SOURCE_STATS_TYPES = [30, 20, 31, 21, 22, 32, 33, 23, 10, 64, 60, 61, 63, 62, 3];
const PRODUCT_CARD_LIST_EXPORT_STATS_TYPES = [1, 2, 30, 20, 31, 21, 22, 32, 33, 23, 10, 64, 60, 61, 63, 62, 11];
const PRODUCT_CARD_LIST_SORT_FIELD = "SHOP_PRODUCT_CARD_LIST_VIEW_USERS_CNT";
const TRAFFIC_SOURCE_LABELS = {
  10: "搜索",
  11: "在商城首页搜索",
  12: "在TikTok首页搜索",
  20: "推荐",
  21: "商城页推荐",
  22: "其他推荐页面",
  30: "店铺",
  40: "橱窗",
  50: "活动",
  51: "其他促销活动",
  54: "商城页秒杀",
  60: "其他",
};

const CARD_ENDPOINTS = {
  legacyTrafficStats: "/api/v4/insights/seller/shop/product/card/traffic/stats",
  performanceStats: "/api/v2/insights/seller/shop/product/card/traffic/stats",
  trafficSources: "/api/v2/insights/seller/shop/product/card/traffic/sources/list",
};

const CARD_ENDPOINT_PATHS = Object.values(CARD_ENDPOINTS);

function parseArgs(argv) {
  const args = {};
  for (let index = 2; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") {
      args.help = true;
      continue;
    }
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected argument: ${token}`);
    }
    const rawKey = token.slice(2);
    const key = rawKey.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      args[key] = true;
      continue;
    }
    args[key] = next;
    index += 1;
  }
  return args;
}

function printHelp() {
  const lines = [
    "Manual TikTok Shop product card performance export script",
    "",
    "Required:",
    "  --region                   站点，例如 PH",
    "  --product-id               商品 ID",
    "",
    "Optional:",
    "  --merchant-account-hint    账号标识或备注，例如 13380930116",
    "  --preset-name              店铺分类名，例如 Cyberik",
    "  --shop-label               店铺显示名，例如 Philippines (Cyberik.PH)",
    "  --profile-key              浏览器资料目录标识；不传则按店铺信息生成",
    "  --profile-dir              浏览器资料目录；不传时使用当前线程自己的 .playwright-profile",
    "  --output-dir               输出根目录，默认 output/",
    "  --start-date               自定义开始日期，格式 YYYY-MM-DD",
    "  --end-date                 自定义结束日期，格式 YYYY-MM-DD（按页面展示日期填写）",
    "  --daily-export             是否额外导出每日关键指标 CSV，默认 true",
    "  --headless                 true/false，默认 false",
    "  --include-raw              是否额外写出 raw JSON，默认 true",
    "",
    "Example:",
    "  node scripts/manual_tiktok_shop_product_card_export.js --preset-name Cyberik --merchant-account-hint Cyberik --region PH --product-id 1733027306646505294 --start-date 2026-03-20 --end-date 2026-03-26 --daily-export true --headless true",
  ];
  console.log(lines.join("\n"));
}

function requireArg(args, key) {
  const value = args[key];
  if (!value || value === true) {
    throw new Error(`Missing required argument --${key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`);
  }
  return String(value);
}

function parseBoolean(value, defaultValue) {
  if (value === undefined) {
    return defaultValue;
  }
  if (typeof value === "boolean") {
    return value;
  }
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "y"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "n"].includes(normalized)) {
    return false;
  }
  throw new Error(`Invalid boolean value: ${value}`);
}

function sanitizeSlug(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

function sanitizePathSegment(value, fallback = "default") {
  const normalized = String(value ?? "")
    .normalize("NFKC")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "");
  return normalized || fallback;
}

function sanitizeMetricKey(value) {
  return String(value || "")
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowIso() {
  return new Date().toISOString();
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function formatLocalDate(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatUtcDate(date = new Date()) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function formatLocalStamp(date = new Date()) {
  return `${formatLocalDate(date)}_${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

function parseDateOnly(value, label) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new Error(`${label}格式无效，必须是 YYYY-MM-DD。`);
  }
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || formatUtcDate(parsed) !== text) {
    throw new Error(`${label}不是有效日期：${text}`);
  }
  return text;
}

function shiftDateString(dateText, days) {
  const normalized = parseDateOnly(dateText, "日期");
  if (!normalized) {
    return "";
  }
  const parsed = new Date(`${normalized}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + Number(days || 0));
  return formatUtcDate(parsed);
}

function calculateInclusiveDaySpan(startDate, endDate) {
  const start = parseDateOnly(startDate, "开始日期");
  const end = parseDateOnly(endDate, "结束日期");
  if (!start || !end) {
    return 0;
  }
  const startMs = new Date(`${start}T00:00:00Z`).getTime();
  const endMs = new Date(`${end}T00:00:00Z`).getTime();
  return Math.floor((endMs - startMs) / (24 * 60 * 60 * 1000)) + 1;
}

function listDateStringsInclusive(startDate, endDate) {
  const totalDays = calculateInclusiveDaySpan(startDate, endDate);
  if (!totalDays) {
    return [];
  }
  return Array.from({ length: totalDays }, (_, index) => shiftDateString(startDate, index));
}

function normalizeOptionalDateRange(rawStartDate, rawEndDate) {
  const startDate = parseDateOnly(rawStartDate, "开始日期");
  const endDate = parseDateOnly(rawEndDate, "结束日期");

  if (Boolean(startDate) !== Boolean(endDate)) {
    throw new Error("开始日期和结束日期必须同时填写，或者同时留空。");
  }

  if (!startDate || !endDate) {
    return {
      startDate: "",
      endDate: "",
      apiEndDateExclusive: "",
      hasCustomDateRange: false,
      selectedDaysCount: 0,
      selectedDates: [],
      isSingleDayRange: false,
    };
  }

  if (startDate > endDate) {
    throw new Error(`结束日期不能早于开始日期：${startDate} ~ ${endDate}`);
  }

  return {
    startDate,
    endDate,
    apiEndDateExclusive: shiftDateString(endDate, 1),
    hasCustomDateRange: true,
    selectedDaysCount: calculateInclusiveDaySpan(startDate, endDate),
    selectedDates: listDateStringsInclusive(startDate, endDate),
    isSingleDayRange: startDate === endDate,
  };
}

function buildDataDateLabel(startDate, endDate, fallbackLabel = "") {
  const start = parseDateOnly(startDate, "开始日期");
  const end = parseDateOnly(endDate, "结束日期");
  if (start && end) {
    return start === end ? start : `${start}_to_${end}`;
  }
  return sanitizePathSegment(fallbackLabel || formatLocalDate(), "unknown-date");
}

function formatDateFromTimestamp(timestampSeconds, timezoneOffsetSeconds = DEFAULT_TIMEZONE_OFFSET) {
  if (!timestampSeconds && timestampSeconds !== 0) {
    return "";
  }
  const parsed = new Date((Number(timestampSeconds) + Number(timezoneOffsetSeconds || 0)) * 1000);
  if (Number.isNaN(parsed.getTime())) {
    return "";
  }
  return formatUtcDate(parsed);
}

function formatInclusiveEndDateFromTimestamp(timestampSeconds, timezoneOffsetSeconds = DEFAULT_TIMEZONE_OFFSET) {
  const exclusiveDate = formatDateFromTimestamp(timestampSeconds, timezoneOffsetSeconds);
  return exclusiveDate ? shiftDateString(exclusiveDate, -1) : "";
}

function deepClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function stripRichTextTags(value) {
  return String(value || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

function escapeCsv(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function resolveProfileDir(rawOptions, profileKey) {
  if (rawOptions.profileDir) {
    return path.resolve(String(rawOptions.profileDir));
  }

  const localRoot = path.join(process.cwd(), ".playwright-profile", "tiktok-shop");
  const localProfile = path.join(localRoot, profileKey);
  return localProfile;
}

function buildProductCardDetailUrl(region, productId) {
  const url = new URL(PRODUCT_CARD_DETAIL_URL);
  url.search = new URLSearchParams({
    id: String(productId),
    shop_region: String(region),
  }).toString();
  return url.toString();
}

function buildProductManageUrl(region) {
  const url = new URL(PRODUCT_MANAGE_URL);
  url.search = new URLSearchParams({
    shop_region: String(region),
  }).toString();
  return url.toString();
}

function buildProductCardListUrl(region) {
  const url = new URL(PRODUCT_CARD_LIST_URL);
  url.search = new URLSearchParams({
    shop_region: String(region),
  }).toString();
  return url.toString();
}

function buildRequestHeaders(region) {
  return {
    "content-type": "application/json",
    origin: "https://seller.tiktokshopglobalselling.com",
    referer: "https://seller.tiktokshopglobalselling.com/",
    "x-tt-oec-region": region,
  };
}

function normalizeOptions(rawOptions = {}) {
  const presetName = rawOptions.presetName ? String(rawOptions.presetName).trim() : "";
  const merchantAccountHint = rawOptions.merchantAccountHint
    ? String(rawOptions.merchantAccountHint).trim()
    : (presetName || "目标账号");
  const shopLabel = rawOptions.shopLabel ? String(rawOptions.shopLabel).trim() : "";
  const region = requireArg(rawOptions, "region").trim().toUpperCase();
  const productId = requireArg(rawOptions, "productId").trim();
  const timeRange = normalizeOptionalDateRange(rawOptions.startDate, rawOptions.endDate);
  const dailyExport = parseBoolean(rawOptions.dailyExport, true);
  const includeRaw = parseBoolean(rawOptions.includeRaw, true);
  const snapshotDate = formatLocalDate();
  const snapshotStamp = formatLocalStamp();
  const outputRoot = path.resolve(rawOptions.outputDir ? String(rawOptions.outputDir) : path.join(process.cwd(), "output"));
  const storeFolderName = sanitizePathSegment(presetName || shopLabel || merchantAccountHint, "default-store");
  const dataDateLabel = buildDataDateLabel(timeRange.startDate, timeRange.endDate, snapshotDate);
  const profileKey = sanitizeSlug(
    rawOptions.profileKey
      ? String(rawOptions.profileKey)
      : (presetName || `${merchantAccountHint}_${region}_${shopLabel || "default"}`)
  ) || "default";
  const outputBase = path.join(
    outputRoot,
    storeFolderName,
    sanitizePathSegment(region, "unknown-region"),
    sanitizePathSegment(productId, "unknown-product")
  );

  return {
    presetName,
    merchantAccountHint,
    shopLabel,
    region,
    productId,
    startDate: timeRange.startDate,
    endDate: timeRange.endDate,
    apiEndDateExclusive: timeRange.apiEndDateExclusive,
    hasCustomDateRange: timeRange.hasCustomDateRange,
    selectedDaysCount: timeRange.selectedDaysCount,
    selectedDates: timeRange.selectedDates,
    isSingleDayRange: timeRange.isSingleDayRange,
    dailyExport,
    includeRaw,
    headless: parseBoolean(rawOptions.headless, false),
    snapshotDate,
    snapshotStamp,
    dataDateLabel,
    outputBase,
    outputDir: outputBase,
    profileKey,
    profileDir: resolveProfileDir(rawOptions, profileKey),
    targetUrl: buildProductCardDetailUrl(region, productId),
  };
}

function createHooks(hooks = {}) {
  const log = (level, message) => {
    if (hooks.log) {
      hooks.log(level, message);
      return;
    }
    if (level === "error") {
      console.error(message);
      return;
    }
    if (level === "warn") {
      console.warn(message);
      return;
    }
    console.log(message);
  };

  return {
    log,
    info(message) {
      log("info", message);
    },
    warn(message) {
      log("warn", message);
    },
    error(message) {
      log("error", message);
    },
    setPhase(phase, extra = {}) {
      if (hooks.setPhase) {
        hooks.setPhase(phase, extra);
      }
    },
    setProgress(progress) {
      if (hooks.setProgress) {
        hooks.setProgress(progress);
      }
    },
    async awaitUserConfirmation(message, details = {}) {
      if (hooks.awaitUserConfirmation) {
        return hooks.awaitUserConfirmation(message, details);
      }
      throw new Error("awaitUserConfirmation hook is not configured");
    },
  };
}

function buildUnsignedUrl(templateUrl, pathnameOverride = "") {
  const parsed = new URL(templateUrl);
  if (pathnameOverride) {
    parsed.pathname = pathnameOverride;
  }
  parsed.searchParams.delete("msToken");
  parsed.searchParams.delete("X-Bogus");
  parsed.searchParams.delete("X-Gnarly");
  return parsed;
}

function decodeBase64Url(text) {
  const normalized = String(text || "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  return Buffer.from(padded, "base64").toString("utf8");
}

function parseUnifiedSellerToken(tokenValue) {
  if (!tokenValue) {
    return [];
  }
  const parts = String(tokenValue).split(".");
  if (parts.length < 2) {
    return [];
  }
  const rawPayload = decodeBase64Url(parts[1]);
  const sanitizedPayload = rawPayload
    .replace(/"UserID":(\d+)/g, '"UserID":"$1"')
    .replace(/"SellerID":(\d+)/g, '"SellerID":"$1"')
    .replace(/"IMShopID":(\d+)/g, '"IMShopID":"$1"')
    .replace(/"IMCustomerServiceID":(\d+)/g, '"IMCustomerServiceID":"$1"');
  const parsed = JSON.parse(sanitizedPayload);
  const entries = [];

  for (const [globalSellerId, group] of Object.entries(parsed.GlobalSellerMap || {})) {
    for (const seller of group.Sellers || []) {
      entries.push({
        globalSellerId: String(globalSellerId),
        sellerId: String(seller.SellerID || ""),
        shopId: String(seller.IMShopID || ""),
        customerServiceId: String(seller.IMCustomerServiceID || ""),
        region: String(seller.ShopRegion || "").toUpperCase(),
        isAcross: Boolean(seller.IsAcross),
      });
    }
  }

  return entries;
}

function findSellerEntryById(entries, sellerId) {
  return entries.find((item) => item.sellerId === String(sellerId || "")) || null;
}

async function validateSellerAlignment(context, options, contextInfo, runtimeHooks) {
  const cookies = await context.cookies("https://seller.tiktokshopglobalselling.com");
  const activeSellerId = cookies.find((item) => item.name === "oec_seller_id_unified_seller_env")?.value || "";
  const unifiedSellerToken = cookies.find((item) => item.name === "UNIFIED_SELLER_TOKEN")?.value || "";
  const sellerEntries = parseUnifiedSellerToken(unifiedSellerToken);
  const capturedSellerEntry = findSellerEntryById(sellerEntries, contextInfo.oecSellerId);
  const activeSellerEntry = findSellerEntryById(sellerEntries, activeSellerId);

  contextInfo.activeSellerId = activeSellerId;
  contextInfo.activeSellerRegion = activeSellerEntry?.region || "";
  contextInfo.capturedSellerRegion = capturedSellerEntry?.region || "";
  contextInfo.shopId = capturedSellerEntry?.shopId || "";

  if (!capturedSellerEntry) {
    runtimeHooks.warn(`无法从 UNIFIED_SELLER_TOKEN 反查 oec_seller_id=${contextInfo.oecSellerId} 对应站点，将继续使用已捕获上下文。`);
    return;
  }

  if (capturedSellerEntry.region !== options.region) {
    throw new Error(
      [
        "当前 seller 上下文与所选站点不一致，已阻止抓取。",
        `所选站点: ${options.region}`,
        `实际 seller_id: ${contextInfo.oecSellerId}`,
        `实际站点: ${capturedSellerEntry.region}`,
        `活动 seller_id(cookie): ${activeSellerId || "unknown"}`,
        `活动站点(cookie): ${activeSellerEntry?.region || "unknown"}`,
        "请先在浏览器里切到正确站点后再重试。",
      ].join("\n")
    );
  }

  runtimeHooks.info(`站点已对齐: ${options.region} -> seller_id=${contextInfo.oecSellerId}`);
}

function assertOnExpectedProductCardPage(currentUrl, options) {
  const parsed = new URL(currentUrl);
  const currentRegion = parsed.searchParams.get("shop_region") || "";
  const currentProductId = parsed.searchParams.get("id") || "";
  if (parsed.pathname !== "/compass/product-card-details" || currentRegion !== String(options.region) || currentProductId !== String(options.productId)) {
    throw new Error(
      [
        "当前页面没有停留在指定商品卡明细页，已阻止抓取。",
        `期望：/compass/product-card-details?id=${options.productId}&shop_region=${options.region}`,
        `实际：${currentUrl}`,
      ].join("\n")
    );
  }
}

function assertOnExpectedProductCardListPage(currentUrl, options) {
  const parsed = new URL(currentUrl);
  const currentRegion = parsed.searchParams.get("shop_region") || "";
  if (parsed.pathname !== "/compass/single-product-card" || currentRegion !== String(options.region)) {
    throw new Error(
      [
        "当前页面没有停留在指定站点的商品卡列表页，已阻止列表导出。",
        `期望：/compass/single-product-card?shop_region=${options.region}`,
        `实际：${currentUrl}`,
      ].join("\n")
    );
  }
}

function assertOnExpectedProductManagePage(currentUrl, options) {
  const parsed = new URL(currentUrl);
  const currentRegion = parsed.searchParams.get("shop_region") || "";
  if (parsed.pathname !== "/product/manage" || currentRegion !== String(options.region)) {
    throw new Error(
      [
        "当前页面没有停留在指定站点的商品管理页，已阻止商品归属校验。",
        `期望：/product/manage?shop_region=${options.region}`,
        `实际：${currentUrl}`,
      ].join("\n")
    );
  }
}

async function openPerformanceTab(page) {
  const tabCandidates = page.locator(".theme-arco-tabs-header-title[role='tab']");
  await tabCandidates.first().waitFor({ state: "visible", timeout: 15000 });
  const count = await tabCandidates.count();
  const performanceTab = count >= 2
    ? tabCandidates.nth(1)
    : page.getByRole("tab", { name: /^表现$/ }).first();
  await performanceTab.click({ force: true });
  await page.getByText(PERFORMANCE_HEADER_TEXT).first().waitFor({ state: "visible", timeout: 15000 });
  await page.getByText(TRAFFIC_SOURCES_HEADER_TEXT).first().waitFor({ state: "visible", timeout: 15000 });
}

async function waitForProductCardDetailReady(page, options) {
  const productIdPattern = new RegExp(String(options.productId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const readyChecks = [
    async () => {
      await page.locator(".theme-arco-tabs-header-title[role='tab']").first().waitFor({ state: "visible", timeout: 15000 });
    },
    async () => {
      await page.getByText(productIdPattern).first().waitFor({ state: "visible", timeout: 15000 });
    },
    async () => {
      await page.locator(".theme-arco-picker-range").first().waitFor({ state: "visible", timeout: 15000 });
    },
  ];

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      for (const check of readyChecks) {
        await check();
      }
      return;
    } catch (error) {
      if (attempt >= 2) {
        throw new Error(`商品卡详情页未完成渲染：${error.message}`);
      }
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(1500);
    }
  }
}

async function waitForPerformancePanelReady(page) {
  await page.getByText(PERFORMANCE_HEADER_TEXT).first().waitFor({ state: "visible", timeout: 15000 });
  await page.getByText(TRAFFIC_SOURCES_HEADER_TEXT).first().waitFor({ state: "visible", timeout: 15000 });
  await page.locator(".theme-arco-picker-range").first().waitFor({ state: "visible", timeout: 15000 });
  await page.waitForFunction(
    () => {
      const picker = document.querySelector(".theme-arco-picker-range");
      return Boolean(picker && !picker.className.includes("theme-arco-picker-disabled"));
    },
    { timeout: 15000 }
  );
}

function buildSingleDateOptions(baseOptions, metricDate) {
  return {
    ...baseOptions,
    startDate: metricDate,
    endDate: metricDate,
    apiEndDateExclusive: shiftDateString(metricDate, 1),
    hasCustomDateRange: true,
    selectedDaysCount: 1,
    selectedDates: [metricDate],
    isSingleDayRange: true,
    dataDateLabel: metricDate,
  };
}

function parseYearMonthLabel(value) {
  const match = String(value || "").trim().match(/^(\d{4})-(\d{2})$/);
  if (!match) {
    throw new Error(`无法解析日期面板月份：${value}`);
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
  };
}

function calculateMonthDelta(currentYear, currentMonth, targetYear, targetMonth) {
  return (targetYear - currentYear) * 12 + (targetMonth - currentMonth);
}

async function ensureNaturalDayMode(page) {
  const activeMode = page.locator(".theme-m4b-date-picker-range-mode-item-active").first();
  const activeText = String(await activeMode.innerText().catch(() => "")).trim();
  if (activeText === "自然日") {
    return;
  }
  const naturalDayMode = page.locator(".theme-m4b-date-picker-range-mode-item", { hasText: /^自然日$/ }).first();
  await naturalDayMode.click({ force: true });
}

async function openProductCardDatePicker(page) {
  const picker = page.locator(".theme-arco-picker-range").first();
  const tryWaitPanel = async () => {
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll(".theme-arco-picker-header-value"))
        .some((node) => {
          const rect = node.getBoundingClientRect();
          return Boolean(node.textContent && node.textContent.trim() && rect.width > 0 && rect.height > 0);
        }),
      { timeout: 3000 }
    );
  };

  await picker.click({ force: true }).catch(() => {});
  try {
    await tryWaitPanel();
  } catch (error) {
    const box = await picker.boundingBox().catch(() => null);
    if (!box) {
      throw error;
    }
    await page.mouse.click(box.x + (box.width / 2), box.y + (box.height / 2));
    try {
      await tryWaitPanel();
    } catch (secondError) {
      await page.mouse.click(box.x + box.width - 16, box.y + (box.height / 2));
      await tryWaitPanel();
    }
  }
  await ensureNaturalDayMode(page);
  await page.waitForTimeout(800);
}

async function readDatePickerHeaderLabel(page, timeoutMs = 5000) {
  const startedAt = Date.now();
  let lastLabel = "";

  while ((Date.now() - startedAt) < timeoutMs) {
    const label = await page.evaluate(() => Array.from(document.querySelectorAll(".theme-arco-picker-header-value"))
      .map((node) => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 ? (node.textContent || "").trim() : "";
      })
      .filter(Boolean)
      .pop() || "");
    if (label) {
      return label;
    }
    lastLabel = label;
    await page.waitForTimeout(200);
  }

  const label = lastLabel;
  if (!label) {
    throw new Error("未找到可见的日期面板月份标题。");
  }
  return label;
}

async function navigateDatePickerMonth(page, targetDate) {
  const target = parseDateOnly(targetDate, "目标日期");
  const targetYear = Number(target.slice(0, 4));
  const targetMonth = Number(target.slice(5, 7));

  for (let index = 0; index < 24; index += 1) {
    const currentLabel = await readDatePickerHeaderLabel(page);
    const current = parseYearMonthLabel(currentLabel);
    const delta = calculateMonthDelta(current.year, current.month, targetYear, targetMonth);
    if (delta === 0) {
      return;
    }

    const iconIndex = delta < 0 ? 1 : 2;
    await page.locator(".theme-arco-picker-header-icon").nth(iconIndex).click();

    const switchStartedAt = Date.now();
    while ((Date.now() - switchStartedAt) < 5000) {
      const nextLabel = await readDatePickerHeaderLabel(page, 800).catch(() => "");
      if (nextLabel && nextLabel !== currentLabel) {
        break;
      }
      await page.waitForTimeout(200);
    }
  }

  throw new Error(`日期面板月份切换失败：${targetDate}`);
}

async function selectSingleDateFromPicker(page, targetDate) {
  await openProductCardDatePicker(page);
  await navigateDatePickerMonth(page, targetDate);
  const day = String(Number(targetDate.slice(8, 10)));
  const dayCell = page
    .locator(".theme-arco-picker-cell.theme-arco-picker-cell-in-view:not(.theme-arco-picker-cell-disabled)")
    .filter({ hasText: new RegExp(`^${day}$`) })
    .first();
  await dayCell.waitFor({ state: "visible", timeout: 15000 });
  await dayCell.click({ force: true });
  await page.waitForTimeout(300);
}

async function selectPerformanceDateAndCapture(page, metricDate) {
  const performanceResponsePromise = page.waitForResponse(
    (response) => response.url().includes(CARD_ENDPOINTS.performanceStats) && response.status() === 200,
    { timeout: 30000 }
  ).catch(() => null);
  const trafficSourceResponsePromise = page.waitForResponse(
    (response) => response.url().includes(CARD_ENDPOINTS.trafficSources) && response.status() === 200,
    { timeout: 30000 }
  ).catch(() => null);

  try {
    await selectSingleDateFromPicker(page, metricDate);
  } catch (error) {
    const debugDir = path.join(process.cwd(), "output", "playwright");
    ensureDir(debugDir);
    const debugPath = path.join(debugDir, `product-card-date-failure-${sanitizePathSegment(metricDate, "date")}.png`);
    await page.screenshot({ path: debugPath, fullPage: false }).catch(() => {});
    throw new Error(`页面点选日期失败（${metricDate}）：${error.message}\n调试截图: ${debugPath}`);
  }

  const [performanceResponse, trafficSourceResponse] = await Promise.all([
    performanceResponsePromise,
    trafficSourceResponsePromise,
  ]);

  if (!performanceResponse) {
    throw new Error(`页面点选日期后未等到表现接口响应：${metricDate}`);
  }
  if (!trafficSourceResponse) {
    throw new Error(`页面点选日期后未等到流量来源接口响应：${metricDate}`);
  }

  return {
    metricDate,
    pickerText: String(await page.locator(".theme-arco-picker-range").first().innerText()).replace(/\s+/g, " ").trim(),
    performanceStatsJson: await performanceResponse.json(),
    trafficSourcesJson: await trafficSourceResponse.json(),
  };
}

async function capturePerformancePageSeries(page, options, runtimeHooks) {
  await page.bringToFront().catch(() => {});
  await openWithLoginRecovery(page, options.targetUrl, options, runtimeHooks);
  assertOnExpectedProductCardPage(page.url(), options);
  await waitForProductCardDetailReady(page, options);
  await openPerformanceTab(page);
  await waitForPerformancePanelReady(page);
  const days = [];

  for (let index = 0; index < (options.selectedDates || []).length; index += 1) {
    const metricDate = options.selectedDates[index];
    runtimeHooks.setProgress({
      currentLabel: `按页面日期抓取表现数据（${metricDate}，${index + 1}/${options.selectedDates.length}）`,
    });
    await page.bringToFront().catch(() => {});
    await page.waitForTimeout(500);
    days.push(await selectPerformanceDateAndCapture(page, metricDate));
    await page.waitForTimeout(1000);
  }

  return {
    generated_at: nowIso(),
    mode: "page_selected_single_days",
    selected_start_date: options.startDate || "",
    selected_end_date: options.endDate || "",
    days,
  };
}

async function openWithLoginRecovery(page, targetUrl, options, runtimeHooks) {
  const accountLabel = options.merchantAccountHint || options.presetName || "目标账号";

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    runtimeHooks.info(`按当前店铺登录态直达商品卡明细页: ${options.region} / ${options.productId}`);
    runtimeHooks.info(`目标页面: ${targetUrl}`);
    await page.goto(targetUrl, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});

    if (!page.url().includes("/account/login")) {
      return;
    }

    if (attempt === 2) {
      break;
    }

    runtimeHooks.setPhase("waiting_for_login", { loginUrl: LOGIN_URL, targetUrl });
    await runtimeHooks.awaitUserConfirmation(
      [
        "当前登录态失效，脚本已跳到商品卡明细页，但页面要求重新登录：",
        `1. 登录账号 ${accountLabel}`,
        "2. 如果该账号下有多个店铺，确认顶部已切到这次要抓取的店铺",
        `3. 确认站点是 ${options.region}`,
        "4. 登录完成后回到抓取台点击“我已完成，继续”",
      ].join("\n"),
      { type: "login" }
    );
    runtimeHooks.setPhase("resolving_context", { targetUrl });
  }

  throw new Error("Login required, but the page still redirected to /account/login after retry.");
}

async function resolveProductManageListContext(page, options, runtimeHooks) {
  const manageUrl = buildProductManageUrl(options.region);
  const listContext = {
    listRequestUrl: "",
    oecSellerId: "",
    sellerId: "",
  };

  const tryExtractFromUrl = (urlString) => {
    try {
      const parsed = new URL(urlString);
      if (!parsed.pathname.endsWith(PRODUCT_MANAGE_LIST_PATH)) {
        return;
      }
      if (!listContext.listRequestUrl) {
        listContext.listRequestUrl = urlString;
      }
      const oecSellerId = parsed.searchParams.get("oec_seller_id") || "";
      const sellerId = parsed.searchParams.get("seller_id") || "";
      if (!listContext.oecSellerId && oecSellerId) {
        listContext.oecSellerId = oecSellerId;
      }
      if (!listContext.sellerId && sellerId) {
        listContext.sellerId = sellerId;
      }
    } catch (error) {
      // Ignore malformed URLs.
    }
  };

  const onRequest = (request) => {
    tryExtractFromUrl(request.url());
  };

  page.on("request", onRequest);
  runtimeHooks.setPhase("validating_product", { manageUrl, productId: options.productId });
  try {
    await openWithLoginRecovery(page, manageUrl, options, runtimeHooks);
    assertOnExpectedProductManagePage(page.url(), options);

    const deadline = Date.now() + CONTEXT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (listContext.listRequestUrl && listContext.oecSellerId && listContext.sellerId) {
        break;
      }
      await sleep(250);
    }
  } finally {
    page.off("request", onRequest);
  }

  if (!listContext.listRequestUrl || !listContext.oecSellerId || !listContext.sellerId) {
    throw new Error("Could not resolve product manage list request context. Open the correct product manage page and retry.");
  }

  return listContext;
}

function loadTemplateFallback() {
  const fallbackPath = path.join(process.cwd(), "output", "playwright", "product-card-details-templates.json");
  if (!fs.existsSync(fallbackPath)) {
    return {};
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(fallbackPath, "utf8"));
    const templates = {};
    for (const [urlString, record] of Object.entries(parsed || {})) {
      try {
        const templateUrl = new URL(urlString);
        if (!CARD_ENDPOINT_PATHS.includes(templateUrl.pathname)) {
          continue;
        }
        templates[templateUrl.pathname] = {
          url: urlString,
          body: record?.postDataJson || null,
        };
      } catch (error) {
        // Ignore malformed fallback URLs.
      }
    }
    return templates;
  } catch (error) {
    return {};
  }
}

function tryCaptureEndpoint(contextInfo, request) {
  const urlString = request.url();
  try {
    const parsed = new URL(urlString);
    if (!CARD_ENDPOINT_PATHS.includes(parsed.pathname)) {
      return;
    }
    if (!contextInfo.templateUrl) {
      contextInfo.templateUrl = urlString;
      contextInfo.oecSellerId = parsed.searchParams.get("oec_seller_id") || "";
    }
    if (!contextInfo.endpointTemplates[parsed.pathname]) {
      let body = null;
      try {
        body = request.postDataJSON();
      } catch (error) {
        body = null;
      }
      contextInfo.endpointTemplates[parsed.pathname] = {
        url: urlString,
        body,
      };
    }
  } catch (error) {
    // Ignore malformed URLs.
  }
}

function tryCaptureProductCardListRequest(contextInfo, request) {
  const urlString = request.url();
  try {
    const parsed = new URL(urlString);
    if (parsed.pathname !== PRODUCT_CARD_LIST_PATH) {
      return;
    }
    let body = null;
    try {
      body = request.postDataJSON();
    } catch (error) {
      body = null;
    }
    contextInfo.listTemplate = {
      url: urlString,
      body,
    };
    contextInfo.oecSellerId = parsed.searchParams.get("oec_seller_id") || contextInfo.oecSellerId || "";
  } catch (error) {
    // Ignore malformed URLs.
  }
}

async function resolveProductCardContext(page, options, runtimeHooks) {
  const contextInfo = {
    templateUrl: "",
    oecSellerId: "",
    activeSellerId: "",
    activeSellerRegion: "",
    capturedSellerRegion: "",
    shopId: "",
    endpointTemplates: {},
    capturedAt: "",
  };

  const fallbackTemplates = loadTemplateFallback();
  const routeHandler = async (route) => {
    tryCaptureEndpoint(contextInfo, route.request());
    await route.continue();
  };

  await page.route("**/api/v*/insights/seller/shop/**", routeHandler);

  runtimeHooks.setPhase("resolving_context", { targetUrl: options.targetUrl });
  try {
    await openWithLoginRecovery(page, options.targetUrl, options, runtimeHooks);
    assertOnExpectedProductCardPage(page.url(), options);
    await openPerformanceTab(page);

    const deadline = Date.now() + CONTEXT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const capturedCount = CARD_ENDPOINT_PATHS.filter((pathname) => contextInfo.endpointTemplates[pathname]).length;
      if (capturedCount >= CARD_ENDPOINT_PATHS.length) {
        break;
      }
      await sleep(250);
    }

    await page.waitForTimeout(1200);
  } finally {
    await page.unroute("**/api/v*/insights/seller/shop/**", routeHandler);
  }

  for (const endpointPath of CARD_ENDPOINT_PATHS) {
    if (!contextInfo.endpointTemplates[endpointPath] && fallbackTemplates[endpointPath]) {
      contextInfo.endpointTemplates[endpointPath] = deepClone(fallbackTemplates[endpointPath]);
    }
  }

  if (!contextInfo.templateUrl) {
    const firstTemplate = CARD_ENDPOINT_PATHS.map((pathname) => contextInfo.endpointTemplates[pathname]).find(Boolean);
    contextInfo.templateUrl = firstTemplate?.url || "";
    if (firstTemplate?.url) {
      contextInfo.oecSellerId = new URL(firstTemplate.url).searchParams.get("oec_seller_id") || "";
    }
  }

  const missingPaths = CARD_ENDPOINT_PATHS.filter((pathname) => !contextInfo.endpointTemplates[pathname]);
  if (!contextInfo.templateUrl || missingPaths.length > 0) {
    throw new Error(`Could not resolve product card detail API context. Missing: ${missingPaths.join(", ") || "templateUrl"}`);
  }

  contextInfo.capturedAt = nowIso();
  return contextInfo;
}

async function resolveProductCardListContext(page, options, runtimeHooks) {
  const contextInfo = {
    oecSellerId: "",
    listTemplate: null,
    capturedAt: "",
  };

  const routeHandler = async (route) => {
    tryCaptureProductCardListRequest(contextInfo, route.request());
    await route.continue();
  };

  await page.route("**/api/v*/insights/seller/shop/product/card/list**", routeHandler);

  try {
    await openWithLoginRecovery(page, buildProductCardListUrl(options.region), options, runtimeHooks);
    assertOnExpectedProductCardListPage(page.url(), options);

    const deadline = Date.now() + CONTEXT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (contextInfo.listTemplate?.url) {
        break;
      }
      await sleep(250);
    }

    await page.waitForTimeout(1200);
  } finally {
    await page.unroute("**/api/v*/insights/seller/shop/product/card/list**", routeHandler);
  }

  if (!contextInfo.listTemplate?.url) {
    throw new Error("Could not resolve product card list API context.");
  }

  contextInfo.capturedAt = nowIso();
  return contextInfo;
}

function ensureRequestEnvelope(payload) {
  if (!payload || typeof payload !== "object") {
    return { request: {} };
  }
  if (!payload.request || typeof payload.request !== "object") {
    payload.request = {};
  }
  return payload;
}

function buildPayloadFromTemplate(template, fallbackFactory) {
  return ensureRequestEnvelope(deepClone(template) || fallbackFactory());
}

function resolveTimezoneOffset(contextInfo) {
  const templateRequest =
    contextInfo.endpointTemplates?.[CARD_ENDPOINTS.performanceStats]?.body?.request
    || contextInfo.endpointTemplates?.[CARD_ENDPOINTS.legacyTrafficStats]?.body?.request
    || contextInfo.listTemplate?.body?.request;
  const firstParam = templateRequest?.params?.[0] || {};
  const timeDescriptor = firstParam?.time_descriptor || {};
  return Number(timeDescriptor.timezone_offset || DEFAULT_TIMEZONE_OFFSET);
}

function resolveNumericTimezoneOffset(value, fallback = DEFAULT_TIMEZONE_OFFSET) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function buildRequestedTimeDescriptor(contextInfo, options, { granularity = "7D", withPreviousPeriod = false } = {}) {
  const templateRequest =
    contextInfo.endpointTemplates?.[CARD_ENDPOINTS.performanceStats]?.body?.request
    || contextInfo.listTemplate?.body?.request;
  const firstParam = templateRequest?.params?.[0] || {};
  const templateDescriptor = firstParam?.time_descriptor && typeof firstParam.time_descriptor === "object"
    ? firstParam.time_descriptor
    : {};

  return {
    ...templateDescriptor,
    start: options.startDate,
    end: options.apiEndDateExclusive,
    timezone_offset: resolveNumericTimezoneOffset(templateDescriptor.timezone_offset, resolveTimezoneOffset(contextInfo)),
    scenario: templateDescriptor.scenario === undefined ? 4 : templateDescriptor.scenario,
    granularity,
    with_previous_period: withPreviousPeriod,
  };
}

function buildExpandedDailyWindow(options) {
  if (!options.hasCustomDateRange) {
    return null;
  }
  const requestEndDateExclusive = options.apiEndDateExclusive;
  const requestStartDate = options.selectedDaysCount >= 7
    ? options.startDate
    : shiftDateString(requestEndDateExclusive, -7);

  return {
    requestStartDate,
    requestEndDateExclusive,
  };
}

function resolveSegmentTimezoneOffset(segment, fallback = DEFAULT_TIMEZONE_OFFSET) {
  return resolveNumericTimezoneOffset(
    segment?.time_selector?.timezone_offset ?? segment?.time_descriptor?.timezone_offset,
    fallback
  );
}

function ensureTimeSelector(param, { period, granularity }) {
  const selector = param.time_selector && typeof param.time_selector === "object"
    ? param.time_selector
    : {};
  selector.period = period;
  selector.granularity = granularity;
  selector.base_timestamp = Math.floor(Date.now() / 1000);
  param.time_selector = selector;
}

function buildPerformanceSummaryPayload(contextInfo, options) {
  if (options.hasCustomDateRange) {
    const payload = buildPayloadFromTemplate(
      contextInfo.endpointTemplates[CARD_ENDPOINTS.performanceStats]?.body,
      () => ({
        request: {
          params: [
            {
              filter: {
                product_id: options.productId,
              },
              stats_types: PERFORMANCE_STATS_TYPES,
            },
          ],
        },
      })
    );

    const firstParam = payload.request.params?.[0] || {};
    payload.request.params = [firstParam];
    firstParam.filter = firstParam.filter && typeof firstParam.filter === "object" ? firstParam.filter : {};
    firstParam.filter.product_id = options.productId;
    firstParam.stats_types = [...PERFORMANCE_STATS_TYPES];
    firstParam.time_descriptor = buildRequestedTimeDescriptor(contextInfo, options, {
      granularity: "7D",
      withPreviousPeriod: true,
    });
    delete firstParam.time_selector;
    return payload;
  }

  const payload = buildPayloadFromTemplate(
    contextInfo.endpointTemplates[CARD_ENDPOINTS.performanceStats]?.body,
    () => ({
      request: {
        params: [
          {
            time_selector: {
              period: 31,
              granularity: 30,
              base_timestamp: Math.floor(Date.now() / 1000),
            },
            filter: {
              product_id: options.productId,
            },
            stats_types: PERFORMANCE_STATS_TYPES,
          },
          {
            time_selector: {
              period: 32,
              granularity: 30,
              base_timestamp: Math.floor(Date.now() / 1000),
            },
            filter: {
              product_id: options.productId,
            },
            stats_types: PERFORMANCE_STATS_TYPES,
          },
          {
            time_selector: {
              period: 31,
              granularity: 11,
              base_timestamp: Math.floor(Date.now() / 1000),
            },
            filter: {
              product_id: options.productId,
            },
            stats_types: PERFORMANCE_STATS_TYPES,
          },
        ],
      },
    })
  );

  const existingParams = Array.isArray(payload.request.params) ? payload.request.params : [];
  const normalizedParams = [
    existingParams[0] || {},
    existingParams[1] || {},
    existingParams[2] || {},
  ];
  const paramConfigs = [
    { period: 31, granularity: 30 },
    { period: 32, granularity: 30 },
    { period: 31, granularity: 11 },
  ];

  payload.request.params = normalizedParams.map((param, index) => {
    const nextParam = param && typeof param === "object" ? param : {};
    nextParam.filter = nextParam.filter && typeof nextParam.filter === "object" ? nextParam.filter : {};
    nextParam.filter.product_id = options.productId;
    nextParam.stats_types = [...PERFORMANCE_STATS_TYPES];
    ensureTimeSelector(nextParam, paramConfigs[index]);
    return nextParam;
  });

  return payload;
}

function buildDailyPerformancePayload(contextInfo, options) {
  const payload = buildPayloadFromTemplate(
    contextInfo.endpointTemplates[CARD_ENDPOINTS.performanceStats]?.body,
    () => ({
      request: {
        params: [
          {
            filter: {
              product_id: options.productId,
            },
            stats_types: PERFORMANCE_STATS_TYPES,
          },
        ],
      },
    })
  );

  const templateParams = Array.isArray(payload.request.params) ? payload.request.params : [];
  const firstParam = templateParams[2] || templateParams[0] || {};
  payload.request.params = [firstParam];
  firstParam.filter = firstParam.filter && typeof firstParam.filter === "object" ? firstParam.filter : {};
  firstParam.filter.product_id = options.productId;
  firstParam.stats_types = [...PERFORMANCE_STATS_TYPES];

  if (options.hasCustomDateRange) {
    const dailyWindow = buildExpandedDailyWindow(options);
    firstParam.time_descriptor = buildRequestedTimeDescriptor(contextInfo, options, {
      granularity: "1D",
      withPreviousPeriod: false,
    });
    firstParam.time_descriptor.start = dailyWindow?.requestStartDate || options.startDate;
    firstParam.time_descriptor.end = dailyWindow?.requestEndDateExclusive || options.apiEndDateExclusive;
    delete firstParam.time_selector;
    return payload;
  }

  ensureTimeSelector(firstParam, { period: 31, granularity: 11 });
  delete firstParam.time_descriptor;
  return payload;
}

function buildTrafficSourcesPayload(contextInfo, options, timeDescriptorOverride = null) {
  const payload = buildPayloadFromTemplate(
    contextInfo.endpointTemplates[CARD_ENDPOINTS.trafficSources]?.body,
    () => ({
      request: {
        params: [
          {
            time_selector: {
              period: 31,
              granularity: 30,
              base_timestamp: Math.floor(Date.now() / 1000),
            },
            filter: {
              product_id: options.productId,
            },
            stats_types: TRAFFIC_SOURCE_STATS_TYPES,
          },
        ],
      },
    })
  );

  const firstParam = payload.request.params?.[0] || {};
  payload.request.params = [firstParam];
  firstParam.filter = firstParam.filter && typeof firstParam.filter === "object" ? firstParam.filter : {};
  firstParam.filter.product_id = options.productId;
  firstParam.stats_types = [...TRAFFIC_SOURCE_STATS_TYPES];

  if (timeDescriptorOverride || options.hasCustomDateRange) {
    firstParam.time_descriptor = timeDescriptorOverride || buildRequestedTimeDescriptor(contextInfo, options, {
      granularity: "7D",
      withPreviousPeriod: false,
    });
    delete firstParam.time_selector;
    return payload;
  }

  ensureTimeSelector(firstParam, { period: 31, granularity: 30 });
  delete firstParam.time_descriptor;
  return payload;
}

function buildProductCardListRollingDescriptor(metricDate, contextInfo) {
  const endDateExclusive = shiftDateString(metricDate, 1);
  return {
    start: shiftDateString(endDateExclusive, -7),
    end: endDateExclusive,
    timezone_offset: resolveTimezoneOffset(contextInfo),
    scenario: 4,
    granularity: "7D",
    with_previous_period: false,
  };
}

function buildProductCardListPayload(listContext, options, { exportMode = false, timeDescriptorOverride = null } = {}) {
  const payload = buildPayloadFromTemplate(
    listContext.listTemplate?.body,
    () => ({
      request: {
        params: [
          {
            time_selector: {
              period: 31,
              granularity: 30,
              base_timestamp: Math.floor(Date.now() / 1000),
            },
            time_descriptor: {
              start: formatLocalDate(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)),
              end: formatLocalDate(new Date(Date.now() - 24 * 60 * 60 * 1000)),
              timezone_offset: DEFAULT_TIMEZONE_OFFSET,
              scenario: 4,
              granularity: "7D",
              with_previous_period: false,
            },
            filter: {
              query_type: 1,
              is_diagnosis_mode: false,
            },
            list_control: {
              rules: [
                {
                  field: PRODUCT_CARD_LIST_SORT_FIELD,
                  direction: 2,
                },
              ],
              pagination: {
                size: exportMode ? 10000 : DEFAULT_PAGE_SIZE,
                page: 0,
              },
            },
            stats_types: exportMode ? PRODUCT_CARD_LIST_EXPORT_STATS_TYPES : [1, 2, 3, 30, 31, 60, 33, 23, 10, 64],
          },
        ],
      },
    })
  );

  const firstParam = payload.request.params?.[0] || {};
  payload.request.params = [firstParam];
  firstParam.filter = firstParam.filter && typeof firstParam.filter === "object" ? firstParam.filter : {};
  firstParam.filter.query_type = 1;
  firstParam.filter.is_diagnosis_mode = false;
  firstParam.list_control = firstParam.list_control && typeof firstParam.list_control === "object"
    ? firstParam.list_control
    : {};
  firstParam.list_control.rules = [
    {
      field: PRODUCT_CARD_LIST_SORT_FIELD,
      direction: 2,
    },
  ];
  firstParam.list_control.pagination = {
    size: exportMode ? 10000 : 10000,
    page: 0,
  };
  firstParam.time_descriptor = firstParam.time_descriptor && typeof firstParam.time_descriptor === "object"
    ? firstParam.time_descriptor
    : {};
  if (firstParam.time_descriptor.timezone_offset === undefined) {
    firstParam.time_descriptor.timezone_offset = resolveTimezoneOffset(listContext);
  }
  if (firstParam.time_descriptor.with_previous_period === undefined) {
    firstParam.time_descriptor.with_previous_period = false;
  }
  if (!firstParam.time_descriptor.granularity || options.hasCustomDateRange) {
    firstParam.time_descriptor.granularity = "7D";
  }
  if (firstParam.time_descriptor.scenario === undefined) {
    firstParam.time_descriptor.scenario = 4;
  }
  if (timeDescriptorOverride || options.hasCustomDateRange) {
    const resolvedDescriptor = timeDescriptorOverride || {
      start: options.selectedDaysCount >= 7
        ? options.startDate
        : shiftDateString(options.apiEndDateExclusive, -7),
      end: options.apiEndDateExclusive,
    };
    firstParam.time_descriptor = {
      ...firstParam.time_descriptor,
      ...resolvedDescriptor,
    };
    firstParam.time_descriptor.with_previous_period = false;
  }
  firstParam.stats_types = exportMode
    ? [...PRODUCT_CARD_LIST_EXPORT_STATS_TYPES]
    : [1, 2, 3, 30, 31, 60, 33, 23, 10, 64];

  return payload;
}

async function apiPostJson(api, url, payload, options, pathLabel) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await api.post(url, {
        data: payload,
        headers: buildRequestHeaders(options.region),
      });
      if (response.status() !== 200) {
        throw new Error(`HTTP ${response.status()}`);
      }
      const json = await response.json();
      if (json.code !== 0) {
        throw new Error(`API code ${json.code}: ${json.message || ""}`.trim());
      }
      return json;
    } catch (error) {
      lastError = error;
      await sleep(250 * attempt);
    }
  }
  throw lastError || new Error(`Failed to call API: ${pathLabel}`);
}

function buildEndpointUrl(contextInfo, endpointPath) {
  const templateUrl = contextInfo.endpointTemplates[endpointPath]?.url || contextInfo.templateUrl;
  if (!templateUrl) {
    throw new Error(`Missing endpoint template for ${endpointPath}`);
  }
  return buildUnsignedUrl(templateUrl, endpointPath).toString();
}

async function fetchSingleReport(api, contextInfo, endpointPath, payload, options) {
  return apiPostJson(api, buildEndpointUrl(contextInfo, endpointPath), payload, options, endpointPath);
}

async function fetchBinaryReport(api, url, options, pathLabel) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await api.get(url, {
        headers: {
          origin: "https://seller.tiktokshopglobalselling.com",
          referer: "https://seller.tiktokshopglobalselling.com/",
          "x-tt-oec-region": options.region,
        },
      });
      if (response.status() !== 200) {
        throw new Error(`HTTP ${response.status()}`);
      }
      return response;
    } catch (error) {
      lastError = error;
      await sleep(250 * attempt);
    }
  }
  throw lastError || new Error(`Failed to download file: ${pathLabel}`);
}

async function downloadExportFileWithRetry(api, url, options, pathLabel) {
  let lastJsonMessage = "";

  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const response = await fetchBinaryReport(api, url, options, pathLabel);
    const headers = response.headers();
    const binary = await response.body();
    const contentType = String(headers["content-type"] || "");

    if (!contentType.includes("application/json")) {
      return { response, headers, binary };
    }

    try {
      const json = JSON.parse(binary.toString("utf8"));
      lastJsonMessage = `API code ${json.code}: ${json.message || ""}`.trim();
    } catch (error) {
      lastJsonMessage = `JSON parse failed: ${String(error)}`;
    }

    await sleep(Math.min(1500 * attempt, 5000));
  }

  throw new Error(`导出文件下载未就绪: ${lastJsonMessage || pathLabel}`);
}

function buildProductCardListEndpointUrl(templateUrl, pathname) {
  if (!templateUrl) {
    throw new Error(`Missing product card list template for ${pathname}`);
  }
  return buildUnsignedUrl(templateUrl, pathname).toString();
}

function buildExportFileDownloadUrl(sellerId, fileId) {
  const url = new URL(`${PRODUCT_CARD_EXPORT_FILE_PATH}/${fileId}`, "https://seller.tiktokshopglobalselling.com");
  url.search = new URLSearchParams({
    aid: "6556",
    language: "zh-CN",
    oec_seller_id: String(sellerId || ""),
    use_content_type_definition: "1",
  }).toString();
  return url.toString();
}

function parseContentDispositionFilename(headerValue) {
  const header = String(headerValue || "");
  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    return decodeURIComponent(utf8Match[1]);
  }
  const quotedMatch = header.match(/filename=\"([^\"]+)\"/i);
  if (quotedMatch?.[1]) {
    return quotedMatch[1];
  }
  const simpleMatch = header.match(/filename=([^;]+)/i);
  if (simpleMatch?.[1]) {
    return simpleMatch[1].trim();
  }
  return "";
}

function buildProductManageListRequestUrl(templateUrl, pageNumber, pageSize = DEFAULT_PAGE_SIZE) {
  const parsed = buildUnsignedUrl(templateUrl, PRODUCT_MANAGE_LIST_PATH);
  parsed.searchParams.set("page_number", String(pageNumber));
  parsed.searchParams.set("page_size", String(pageSize));
  parsed.searchParams.set("tab_id", PRODUCT_MANAGE_ALL_TAB_ID);
  parsed.searchParams.set("sku_number", PRODUCT_MANAGE_SKU_NUMBER);
  parsed.searchParams.set("same_product_page_size", "3");
  parsed.searchParams.set("is_need_target_stock", "true");
  parsed.searchParams.set("product_sort_fields", "3");
  parsed.searchParams.set("product_sort_types", "0");
  return parsed.toString();
}

async function fetchProductManageListPage(api, templateUrl, pageNumber) {
  let lastError = null;
  const requestUrl = buildProductManageListRequestUrl(templateUrl, pageNumber);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await api.get(requestUrl);
      if (response.status() !== 200) {
        throw new Error(`HTTP ${response.status()}`);
      }
      const json = await response.json();
      if (json.code !== 0) {
        throw new Error(`API code ${json.code}: ${json.message || ""}`.trim());
      }
      return json;
    } catch (error) {
      lastError = error;
      await sleep(250 * attempt);
    }
  }
  throw lastError || new Error(`Failed to fetch product manage list page ${pageNumber}`);
}

function getSameProductRegions(product) {
  return (product?.same_product_info_list || [])
    .map((item) => {
      const regionCode = String(item?.region?.code || "").trim().toUpperCase();
      const displayStatus = item?.product_status_view?.product_display_status;
      return regionCode ? `${regionCode}:${displayStatus ?? ""}` : "";
    })
    .filter(Boolean)
    .join(" | ");
}

async function validateProductOwnership(context, options, contextInfo, runtimeHooks) {
  runtimeHooks.info(`[VERIFY] 校验商品归属: ${options.region} / ${options.productId}`);
  const validationPage = await context.newPage();
  try {
    const listContext = await resolveProductManageListContext(validationPage, options, runtimeHooks);
    const firstPage = await fetchProductManageListPage(context.request, listContext.listRequestUrl, 1);
    const pageSize = Number(firstPage?.data?.page_size || DEFAULT_PAGE_SIZE);
    const totalProductCount = Number(firstPage?.data?.total_product_count || 0);
    const totalPages = Math.max(1, Math.ceil(totalProductCount / Math.max(pageSize, 1)));
    let matchedProduct = (firstPage?.data?.products || []).find((item) => String(item?.product_id || "") === options.productId) || null;

    for (let pageNumber = 2; !matchedProduct && pageNumber <= totalPages; pageNumber += 1) {
      const pageJson = await fetchProductManageListPage(context.request, listContext.listRequestUrl, pageNumber);
      const products = Array.isArray(pageJson?.data?.products) ? pageJson.data.products : [];
      matchedProduct = products.find((item) => String(item?.product_id || "") === options.productId) || null;
    }

    if (!matchedProduct) {
      throw new Error(
        [
          `当前站点 ${options.region} 的商品管理列表中未找到 productId=${options.productId}。`,
          "这通常说明你填入了其他站点或其他店铺的商品 ID。",
          "商品卡明细页虽然可能还能打开，但脚本已阻止继续导出，以免抓到错商品。",
        ].join("\n")
      );
    }

    contextInfo.validatedProductName = String(matchedProduct?.product_name || "");
    contextInfo.validatedProductStatus = String(
      matchedProduct?.product_status_view?.product_display_status
      || matchedProduct?.product_status
      || ""
    );
    contextInfo.validatedProductSameRegions = getSameProductRegions(matchedProduct);

    runtimeHooks.info(
      `[VERIFY] 商品归属已确认: ${options.productId}${contextInfo.validatedProductName ? ` / ${contextInfo.validatedProductName}` : ""}`
    );
  } finally {
    await validationPage.close().catch(() => {});
  }
}

function calculateRelativeChange(currentValue, previousValue) {
  const current = Number(currentValue);
  const previous = Number(previousValue);
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) {
    return "";
  }
  return (current - previous) / previous;
}

function formatChangePercentage(value) {
  if (value === "" || value === null || value === undefined) {
    return "";
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return String(value);
  }
  const percentage = (numeric * 100).toFixed(2);
  return `${numeric > 0 ? "+" : ""}${percentage}%`;
}

function getComparisonStatsPair(performanceStatsJson) {
  const segments = Array.isArray(performanceStatsJson?.data?.segments) ? performanceStatsJson.data.segments : [];
  const comparisonSegment = segments.find((segment) => Array.isArray(segment?.timed_stats) && segment.timed_stats.length >= 2) || null;
  if (!comparisonSegment) {
    return {
      current: null,
      previous: null,
      currentTimeContext: null,
      timezoneOffset: DEFAULT_TIMEZONE_OFFSET,
    };
  }
  const timedStats = Array.isArray(comparisonSegment.timed_stats) ? comparisonSegment.timed_stats : [];
  return {
    previous: timedStats[0] || null,
    current: timedStats[timedStats.length - 1] || null,
    currentTimeContext: comparisonSegment.time_selector || comparisonSegment.time_descriptor || null,
    timezoneOffset: resolveSegmentTimezoneOffset(comparisonSegment, DEFAULT_TIMEZONE_OFFSET),
  };
}

function flattenPerformanceRows(performanceStatsJson, options, contextInfo) {
  const { previous, current, currentTimeContext, timezoneOffset } = getComparisonStatsPair(performanceStatsJson);
  const currentStats = current?.stats || {};
  const previousStats = previous?.stats || {};
  const currentStartDate = formatDateFromTimestamp(current?.start_timestamp, timezoneOffset);
  const currentEndDateExclusive = formatDateFromTimestamp(current?.end_timestamp, timezoneOffset);
  const previousStartDate = formatDateFromTimestamp(previous?.start_timestamp, timezoneOffset);
  const previousEndDateExclusive = formatDateFromTimestamp(previous?.end_timestamp, timezoneOffset);
  const baseRow = {
    snapshot_at: nowIso(),
    region: options.region,
    product_id: options.productId,
    product_name: contextInfo.validatedProductName || "",
    selected_start_date: options.startDate || currentStartDate,
    selected_end_date: options.endDate || formatInclusiveEndDateFromTimestamp(current?.end_timestamp, timezoneOffset),
    current_start_date: currentStartDate,
    current_end_date: formatInclusiveEndDateFromTimestamp(current?.end_timestamp, timezoneOffset),
    current_end_date_exclusive: currentEndDateExclusive,
    previous_start_date: previousStartDate,
    previous_end_date: formatInclusiveEndDateFromTimestamp(previous?.end_timestamp, timezoneOffset),
    previous_end_date_exclusive: previousEndDateExclusive,
    time_selector_period: currentTimeContext?.period ?? "",
    time_selector_granularity: currentTimeContext?.granularity ?? "",
    timezone_offset: timezoneOffset,
    view_users_cnt_current: currentStats.view_users_cnt ?? "",
    click_users_cnt_current: currentStats.click_users_cnt ?? "",
    add_to_cart_users_cnt_current: currentStats.add_to_cart_users_cnt ?? "",
    buyers_cnt_current: currentStats.buyers_cnt ?? "",
    view_users_cnt_previous: previousStats.view_users_cnt ?? "",
    click_users_cnt_previous: previousStats.click_users_cnt ?? "",
    add_to_cart_users_cnt_previous: previousStats.add_to_cart_users_cnt ?? "",
    buyers_cnt_previous: previousStats.buyers_cnt ?? "",
    view_cnt_current: currentStats.view_cnt ?? "",
    click_cnt_current: currentStats.click_cnt ?? "",
    add_to_cart_cnt_current: currentStats.add_to_cart_cnt ?? "",
    sku_order_cnt_current: currentStats.sku_order_cnt ?? "",
    view_cnt_previous: previousStats.view_cnt ?? "",
    click_cnt_previous: previousStats.click_cnt ?? "",
    add_to_cart_cnt_previous: previousStats.add_to_cart_cnt ?? "",
    sku_order_cnt_previous: previousStats.sku_order_cnt ?? "",
  };

  const metrics = [
    "view_to_click_user_rate",
    "click_to_cart_user_rate",
    "cart_to_order_user_rate",
    "view_to_order_user_rate",
    "view_to_click_rate",
    "click_to_cart_rate",
    "cart_to_order_rate",
    "view_to_order_rate",
  ];

  for (const metricKey of metrics) {
    baseRow[`${metricKey}_current`] = currentStats[metricKey] ?? "";
    baseRow[`${metricKey}_current_pct`] = formatRatePercentage(currentStats[metricKey]);
    baseRow[`${metricKey}_previous`] = previousStats[metricKey] ?? "";
    baseRow[`${metricKey}_previous_pct`] = formatRatePercentage(previousStats[metricKey]);
    const changeValue = calculateRelativeChange(currentStats[metricKey], previousStats[metricKey]);
    baseRow[`${metricKey}_change`] = changeValue;
    baseRow[`${metricKey}_change_pct`] = formatChangePercentage(changeValue);
  }

  for (const metricKey of [
    "view_users_cnt",
    "click_users_cnt",
    "add_to_cart_users_cnt",
    "buyers_cnt",
    "view_cnt",
    "click_cnt",
    "add_to_cart_cnt",
    "sku_order_cnt",
  ]) {
    const changeValue = calculateRelativeChange(currentStats[metricKey], previousStats[metricKey]);
    baseRow[`${metricKey}_change`] = changeValue;
    baseRow[`${metricKey}_change_pct`] = formatChangePercentage(changeValue);
  }

  return [baseRow];
}

function flattenDailyPerformanceRows(dailyPerformanceJson, options, contextInfo) {
  const segments = Array.isArray(dailyPerformanceJson?.data?.segments) ? dailyPerformanceJson.data.segments : [];
  const firstSegment = segments[0] || {};
  const timedStats = Array.isArray(firstSegment?.timed_stats) ? firstSegment.timed_stats : [];
  const timezoneOffset = resolveSegmentTimezoneOffset(firstSegment, resolveTimezoneOffset(contextInfo));
  const selectedStartDate = options.startDate || formatDateFromTimestamp(timedStats[0]?.start_timestamp, timezoneOffset);
  const selectedEndDate = options.endDate || formatInclusiveEndDateFromTimestamp(timedStats[timedStats.length - 1]?.end_timestamp, timezoneOffset);

  return timedStats
    .map((item) => ({
      item,
      metricDate: formatDateFromTimestamp(item?.start_timestamp, timezoneOffset),
    }))
    .filter(({ metricDate }) => !options.hasCustomDateRange || (metricDate >= options.startDate && metricDate <= options.endDate))
    .map(({ item, metricDate }, index) => {
    const stats = item?.stats || {};
    return {
      snapshot_at: nowIso(),
      region: options.region,
      product_id: options.productId,
      product_name: contextInfo.validatedProductName || "",
      selected_start_date: selectedStartDate,
      selected_end_date: selectedEndDate,
      metric_index: index + 1,
      metric_date: metricDate,
      start_date: metricDate,
      end_date: formatInclusiveEndDateFromTimestamp(item?.end_timestamp, timezoneOffset),
      end_date_exclusive: formatDateFromTimestamp(item?.end_timestamp, timezoneOffset),
      timezone_offset: timezoneOffset,
      view_users_cnt: stats.view_users_cnt ?? "",
      click_users_cnt: stats.click_users_cnt ?? "",
      add_to_cart_users_cnt: stats.add_to_cart_users_cnt ?? "",
      buyers_cnt: stats.buyers_cnt ?? "",
      view_cnt: stats.view_cnt ?? "",
      click_cnt: stats.click_cnt ?? "",
      add_to_cart_cnt: stats.add_to_cart_cnt ?? "",
      sku_order_cnt: stats.sku_order_cnt ?? "",
      view_to_click_user_rate: stats.view_to_click_user_rate ?? "",
      view_to_click_user_rate_pct: formatRatePercentage(stats.view_to_click_user_rate),
      click_to_cart_user_rate: stats.click_to_cart_user_rate ?? "",
      click_to_cart_user_rate_pct: formatRatePercentage(stats.click_to_cart_user_rate),
      cart_to_order_user_rate: stats.cart_to_order_user_rate ?? "",
      cart_to_order_user_rate_pct: formatRatePercentage(stats.cart_to_order_user_rate),
      view_to_order_user_rate: stats.view_to_order_user_rate ?? "",
      view_to_order_user_rate_pct: formatRatePercentage(stats.view_to_order_user_rate),
      view_to_click_rate: stats.view_to_click_rate ?? "",
      view_to_click_rate_pct: formatRatePercentage(stats.view_to_click_rate),
      click_to_cart_rate: stats.click_to_cart_rate ?? "",
      click_to_cart_rate_pct: formatRatePercentage(stats.click_to_cart_rate),
      cart_to_order_rate: stats.cart_to_order_rate ?? "",
      cart_to_order_rate_pct: formatRatePercentage(stats.cart_to_order_rate),
      view_to_order_rate: stats.view_to_order_rate ?? "",
      view_to_order_rate_pct: formatRatePercentage(stats.view_to_order_rate),
    };
  });
}

function flattenDailyPerformanceSeriesRows(dailyPerformanceSeries, options, contextInfo) {
  const deduped = new Map();

  for (const entry of dailyPerformanceSeries?.windows || []) {
    const rows = flattenDailyPerformanceRows(entry.json, options, contextInfo);
    for (const row of rows) {
      if (!deduped.has(row.metric_date)) {
        deduped.set(row.metric_date, row);
      }
    }
  }

  return Array.from(deduped.values()).sort((left, right) => String(left.metric_date).localeCompare(String(right.metric_date)));
}

function buildSummaryRowsFromDailyRows(dailyRows, options, contextInfo) {
  if (!dailyRows.length) {
    return [];
  }

  const totals = {
    view_users_cnt: 0,
    click_users_cnt: 0,
    add_to_cart_users_cnt: 0,
    buyers_cnt: 0,
    view_cnt: 0,
    click_cnt: 0,
    add_to_cart_cnt: 0,
    sku_order_cnt: 0,
  };

  for (const row of dailyRows) {
    for (const key of Object.keys(totals)) {
      totals[key] += Number(row[key] || 0);
    }
  }

  const safeRate = (numerator, denominator) => {
    const num = Number(numerator || 0);
    const den = Number(denominator || 0);
    return den > 0 ? num / den : "";
  };

  const currentStats = {
    ...totals,
    view_to_click_user_rate: safeRate(totals.click_users_cnt, totals.view_users_cnt),
    click_to_cart_user_rate: safeRate(totals.add_to_cart_users_cnt, totals.click_users_cnt),
    cart_to_order_user_rate: safeRate(totals.buyers_cnt, totals.add_to_cart_users_cnt),
    view_to_order_user_rate: safeRate(totals.buyers_cnt, totals.view_users_cnt),
    view_to_click_rate: safeRate(totals.click_cnt, totals.view_cnt),
    click_to_cart_rate: safeRate(totals.add_to_cart_cnt, totals.click_cnt),
    cart_to_order_rate: safeRate(totals.sku_order_cnt, totals.add_to_cart_cnt),
    view_to_order_rate: safeRate(totals.sku_order_cnt, totals.view_cnt),
  };

  const metrics = [
    "view_to_click_user_rate",
    "click_to_cart_user_rate",
    "cart_to_order_user_rate",
    "view_to_order_user_rate",
    "view_to_click_rate",
    "click_to_cart_rate",
    "cart_to_order_rate",
    "view_to_order_rate",
  ];

  const row = {
    snapshot_at: nowIso(),
    region: options.region,
    product_id: options.productId,
    product_name: contextInfo.validatedProductName || "",
    selected_start_date: options.startDate || dailyRows[0].start_date,
    selected_end_date: options.endDate || dailyRows[dailyRows.length - 1].end_date,
    current_start_date: options.startDate || dailyRows[0].start_date,
    current_end_date: options.endDate || dailyRows[dailyRows.length - 1].end_date,
    current_end_date_exclusive: options.apiEndDateExclusive || dailyRows[dailyRows.length - 1].end_date_exclusive,
    previous_start_date: "",
    previous_end_date: "",
    previous_end_date_exclusive: "",
    time_selector_period: "",
    time_selector_granularity: "1D",
    timezone_offset: Number(dailyRows[0].timezone_offset || DEFAULT_TIMEZONE_OFFSET),
  };

  for (const key of Object.keys(totals)) {
    row[`${key}_current`] = currentStats[key];
    row[`${key}_previous`] = "";
    row[`${key}_change`] = "";
    row[`${key}_change_pct`] = "";
  }

  for (const metricKey of metrics) {
    row[`${metricKey}_current`] = currentStats[metricKey];
    row[`${metricKey}_current_pct`] = formatRatePercentage(currentStats[metricKey]);
    row[`${metricKey}_previous`] = "";
    row[`${metricKey}_previous_pct`] = "";
    row[`${metricKey}_change`] = "";
    row[`${metricKey}_change_pct`] = "";
  }

  return [row];
}

function buildPerformanceRowsFromDailyRows(dailyRows, options, contextInfo) {
  return (dailyRows || []).map((dailyRow) => {
    const row = {
      snapshot_at: dailyRow.snapshot_at || nowIso(),
      region: options.region,
      product_id: options.productId,
      product_name: contextInfo.validatedProductName || dailyRow.product_name || "",
      selected_start_date: dailyRow.metric_date || dailyRow.start_date || "",
      selected_end_date: dailyRow.metric_date || dailyRow.end_date || "",
      current_start_date: dailyRow.start_date || "",
      current_end_date: dailyRow.end_date || "",
      current_end_date_exclusive: dailyRow.end_date_exclusive || "",
      previous_start_date: "",
      previous_end_date: "",
      previous_end_date_exclusive: "",
      time_selector_period: "",
      time_selector_granularity: "1D",
      timezone_offset: Number(dailyRow.timezone_offset || DEFAULT_TIMEZONE_OFFSET),
      view_users_cnt_current: dailyRow.view_users_cnt ?? "",
      click_users_cnt_current: dailyRow.click_users_cnt ?? "",
      add_to_cart_users_cnt_current: dailyRow.add_to_cart_users_cnt ?? "",
      buyers_cnt_current: dailyRow.buyers_cnt ?? "",
      view_users_cnt_previous: "",
      click_users_cnt_previous: "",
      add_to_cart_users_cnt_previous: "",
      buyers_cnt_previous: "",
      view_cnt_current: dailyRow.view_cnt ?? "",
      click_cnt_current: dailyRow.click_cnt ?? "",
      add_to_cart_cnt_current: dailyRow.add_to_cart_cnt ?? "",
      sku_order_cnt_current: dailyRow.sku_order_cnt ?? "",
      view_cnt_previous: "",
      click_cnt_previous: "",
      add_to_cart_cnt_previous: "",
      sku_order_cnt_previous: "",
    };

    for (const metricKey of [
      "view_to_click_user_rate",
      "click_to_cart_user_rate",
      "cart_to_order_user_rate",
      "view_to_order_user_rate",
      "view_to_click_rate",
      "click_to_cart_rate",
      "cart_to_order_rate",
      "view_to_order_rate",
    ]) {
      row[`${metricKey}_current`] = dailyRow[metricKey] ?? "";
      row[`${metricKey}_current_pct`] = dailyRow[`${metricKey}_pct`] ?? formatRatePercentage(dailyRow[metricKey]);
      row[`${metricKey}_previous`] = "";
      row[`${metricKey}_previous_pct`] = "";
      row[`${metricKey}_change`] = "";
      row[`${metricKey}_change_pct`] = "";
    }

    for (const metricKey of [
      "view_users_cnt",
      "click_users_cnt",
      "add_to_cart_users_cnt",
      "buyers_cnt",
      "view_cnt",
      "click_cnt",
      "add_to_cart_cnt",
      "sku_order_cnt",
    ]) {
      row[`${metricKey}_change`] = "";
      row[`${metricKey}_change_pct`] = "";
    }

    return row;
  });
}

function resolveTrafficSourceName(sourceCode) {
  const numericCode = Number(sourceCode);
  return TRAFFIC_SOURCE_LABELS[numericCode] || `traffic_source_${numericCode}`;
}

function buildTrafficSourceMetricFields(node = {}) {
  return {
    view_cnt: node?.view_cnt ?? "",
    click_cnt: node?.click_cnt ?? "",
    add_to_cart_cnt: node?.add_to_cart_cnt ?? "",
    sku_order_cnt: node?.sku_order_cnt ?? "",
    view_users_cnt: node?.view_users_cnt ?? "",
    click_users_cnt: node?.click_users_cnt ?? "",
    add_to_cart_users_cnt: node?.add_to_cart_users_cnt ?? "",
    buyers_cnt: node?.buyers_cnt ?? "",
    view_to_order_user_rate: node?.view_to_order_user_rate ?? "",
    view_to_order_user_rate_pct: formatRatePercentage(node?.view_to_order_user_rate),
    view_to_click_user_rate: node?.view_to_click_user_rate ?? "",
    view_to_click_user_rate_pct: formatRatePercentage(node?.view_to_click_user_rate),
    click_to_cart_user_rate: node?.click_to_cart_user_rate ?? "",
    click_to_cart_user_rate_pct: formatRatePercentage(node?.click_to_cart_user_rate),
    cart_to_order_user_rate: node?.cart_to_order_user_rate ?? "",
    cart_to_order_user_rate_pct: formatRatePercentage(node?.cart_to_order_user_rate),
    click_to_order_user_rate: node?.click_to_order_user_rate ?? "",
    click_to_order_user_rate_pct: formatRatePercentage(node?.click_to_order_user_rate),
    revenue_amount_formatted: node?.revenue?.amount_formatted ?? "",
    revenue_amount_delimited: node?.revenue?.amount_delimited ?? "",
    revenue_amount: node?.revenue?.amount ?? "",
    revenue_currency_code: node?.revenue?.currency_code ?? "",
    revenue_currency_symbol: node?.revenue?.currency_symbol ?? "",
  };
}

function flattenTrafficSourceNodes(nodes = [], baseRow = {}) {
  const rows = [];
  let index = 0;
  const totalViewCount = nodes.reduce((sum, node) => sum + Number(node?.view_cnt || 0), 0);

  for (const node of nodes) {
    index += 1;
    const sourceCode = node?.traffic_source ?? "";
    const sourceName = resolveTrafficSourceName(sourceCode);
    const viewShare = totalViewCount > 0 ? Number(node?.view_cnt || 0) / totalViewCount : "";
    rows.push({
      ...baseRow,
      source_index: index,
      source_level: 1,
      parent_source_code: "",
      parent_source_name: "",
      source_code: sourceCode,
      source_name: sourceName,
      source_path: sourceName,
      view_cnt_share: viewShare,
      view_cnt_share_pct: formatRatePercentage(viewShare),
      ...buildTrafficSourceMetricFields(node),
      child_source_count: Array.isArray(node?.child_nodes) ? node.child_nodes.length : 0,
    });

    const childNodes = Array.isArray(node?.child_nodes) ? node.child_nodes : [];
    for (const childNode of childNodes) {
      index += 1;
      const childCode = childNode?.traffic_source ?? "";
      const childName = resolveTrafficSourceName(childCode);
      const childViewShare = totalViewCount > 0 ? Number(childNode?.view_cnt || 0) / totalViewCount : "";
      rows.push({
        ...baseRow,
        source_index: index,
        source_level: 2,
        parent_source_code: sourceCode,
        parent_source_name: sourceName,
        source_code: childCode,
        source_name: childName,
        source_path: `${sourceName} > ${childName}`,
        view_cnt_share: childViewShare,
        view_cnt_share_pct: formatRatePercentage(childViewShare),
        ...buildTrafficSourceMetricFields(childNode),
        child_source_count: 0,
      });
    }
  }

  return rows;
}

function flattenTrafficSourceRows(trafficSourcesJson, performanceStatsJson, options, contextInfo) {
  const segments = Array.isArray(trafficSourcesJson?.data?.segments) ? trafficSourcesJson.data.segments : [];
  const firstSegment = segments[0] || {};
  const timedStats = Array.isArray(firstSegment?.timed_stats) ? firstSegment.timed_stats : [];
  const currentTimedStats = timedStats[0] || {};
  const statsNodes = Array.isArray(currentTimedStats?.stats_nodes) ? currentTimedStats.stats_nodes : [];
  const timezoneOffset = resolveSegmentTimezoneOffset(firstSegment, resolveTimezoneOffset(contextInfo));
  const startDate = formatDateFromTimestamp(currentTimedStats?.start_timestamp, timezoneOffset);
  const endDateExclusive = formatDateFromTimestamp(currentTimedStats?.end_timestamp, timezoneOffset);
  const endDate = formatInclusiveEndDateFromTimestamp(currentTimedStats?.end_timestamp, timezoneOffset);
  const selectedStartDate = options.startDate || startDate;
  const selectedEndDate = options.endDate || endDate;
  const metricDate = options.isSingleDayRange
    ? (options.startDate || options.endDate || startDate)
    : "";
  return flattenTrafficSourceNodes(statsNodes, {
    snapshot_at: nowIso(),
    region: options.region,
    product_id: options.productId,
    product_name: contextInfo.validatedProductName || "",
    selected_start_date: selectedStartDate,
    selected_end_date: selectedEndDate,
    metric_date: metricDate,
    window_start_date: startDate,
    window_end_date: endDate,
    start_date: startDate,
    end_date: endDate,
    end_date_exclusive: endDateExclusive,
    timezone_offset: timezoneOffset,
  });
}

function flattenTrafficSourceSeriesRows(trafficSourceSeries, options, contextInfo) {
  const rows = [];

  for (const entry of trafficSourceSeries || []) {
    const segments = Array.isArray(entry?.json?.data?.segments) ? entry.json.data.segments : [];
    const firstSegment = segments[0] || {};
    const timedStats = Array.isArray(firstSegment?.timed_stats) ? firstSegment.timed_stats : [];
    const currentTimedStats = timedStats[0] || {};
    const statsNodes = Array.isArray(currentTimedStats?.stats_nodes) ? currentTimedStats.stats_nodes : [];
    const timezoneOffset = resolveSegmentTimezoneOffset(firstSegment, resolveTimezoneOffset(contextInfo));
    rows.push(
      ...flattenTrafficSourceNodes(statsNodes, {
        snapshot_at: nowIso(),
        region: options.region,
        product_id: options.productId,
        product_name: contextInfo.validatedProductName || "",
        selected_start_date: options.startDate || entry.metricDate,
        selected_end_date: options.endDate || entry.metricDate,
        metric_date: entry.metricDate,
        window_start_date: entry.windowStartDate,
        window_end_date: entry.windowEndDate,
        start_date: formatDateFromTimestamp(currentTimedStats?.start_timestamp, timezoneOffset),
        end_date: formatInclusiveEndDateFromTimestamp(currentTimedStats?.end_timestamp, timezoneOffset),
        end_date_exclusive: formatDateFromTimestamp(currentTimedStats?.end_timestamp, timezoneOffset),
        timezone_offset: timezoneOffset,
      })
    );
  }

  return rows;
}

function flattenMoney(prefix, money = {}) {
  if (!money || typeof money !== "object") {
    return {};
  }
  const flattened = {};
  for (const [key, value] of Object.entries(money)) {
    flattened[`${prefix}_${sanitizeMetricKey(key)}`] = value ?? "";
  }
  return flattened;
}

function formatRatePercentage(value) {
  if (value === undefined || value === null || value === "") {
    return "";
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return String(value);
  }
  return `${(numeric * 100).toFixed(2)}%`;
}

function flattenMetricPair(prefix, value, { treatAsRate = false } = {}) {
  const output = {
    [prefix]: value ?? "",
  };
  if (treatAsRate) {
    output[`${prefix}_pct`] = formatRatePercentage(value);
  }
  return output;
}

function collectMaximumMetricFields(metricList = []) {
  const row = {};
  for (const metric of metricList || []) {
    const key = sanitizeMetricKey(metric?.key || "");
    if (!key) {
      continue;
    }
    row[`maximum_${key}`] = metric?.value ?? "";
  }
  return row;
}

function getPrimarySuggestionEntry(suggestionJson) {
  const segments = Array.isArray(suggestionJson?.data?.segments) ? suggestionJson.data.segments : [];
  for (const segment of segments) {
    const timedList = Array.isArray(segment?.timed_list) ? segment.timed_list : [];
    for (const timedItem of timedList) {
      const products = Array.isArray(timedItem?.list) ? timedItem.list : [];
      if (products[0]) {
        return products[0];
      }
    }
  }
  return null;
}

function flattenAvailabilityRows(availableDateJson, options, contextInfo) {
  const map = availableDateJson?.data?.module_name_to_available_date_map || {};
  const moduleInfo = map[MODULE_NAME] || {};
  return [
    {
      snapshot_at: nowIso(),
      region: options.region,
      product_id: options.productId,
      module_name: MODULE_NAME,
      available_date: moduleInfo.available_date || "",
      hit_cache: moduleInfo.hit_cache ?? "",
      timezone_offset: availableDateJson?.data?.timezone_offset ?? "",
      feature: availableDateJson?.data?.feature ?? "",
      oec_seller_id: contextInfo.oecSellerId || "",
    },
  ];
}

function flattenSuggestionRows(suggestionJson, options) {
  const rows = [];
  const segments = Array.isArray(suggestionJson?.data?.segments) ? suggestionJson.data.segments : [];

  for (const segment of segments) {
    const timedList = Array.isArray(segment?.timed_list) ? segment.timed_list : [];
    for (const timedItem of timedList) {
      const products = Array.isArray(timedItem?.list) ? timedItem.list : [];
      for (const product of products) {
        const row = {
          snapshot_at: nowIso(),
          region: options.region,
          product_id: product?.product_id || options.productId,
          product_name: product?.product_name || "",
          shop_id: segment?.filter?.shop_id || "",
          time_start_date: formatDateFromTimestamp(timedItem?.start_timestamp),
          time_end_date: formatDateFromTimestamp(timedItem?.end_timestamp),
          time_selector_period: segment?.time_selector?.period ?? "",
          time_selector_granularity: segment?.time_selector?.granularity ?? "",
          view_users_cnt: product?.view_users_cnt ?? "",
          is_favorited: product?.is_favorited ?? "",
          image_thumb_url: product?.product_image?.thumb_url_list?.[0] || "",
        };
        Object.assign(row, flattenMoney("revenue", product?.revenue));
        rows.push(row);
      }
    }
  }

  return rows;
}

function buildOverviewRows(trafficJson, options, suggestionJson, availableDateJson) {
  const segment = Array.isArray(trafficJson?.data?.segments) ? trafficJson.data.segments[0] : null;
  const stats = Array.isArray(segment?.stats) ? segment.stats : [];
  const previous = stats[0] || {};
  const current = stats[stats.length - 1] || {};
  const suggestion = getPrimarySuggestionEntry(suggestionJson);
  const availableDate = availableDateJson?.data?.module_name_to_available_date_map?.[MODULE_NAME]?.available_date || "";

  const row = {
    snapshot_at: nowIso(),
    region: options.region,
    product_id: options.productId,
    product_name: suggestion?.product_name || "",
    available_date: availableDate,
    current_start_date: formatDateFromTimestamp(current?.time_info?.start_timestamp),
    current_end_date: formatDateFromTimestamp(current?.time_info?.end_timestamp),
    previous_start_date: formatDateFromTimestamp(previous?.time_info?.start_timestamp),
    previous_end_date: formatDateFromTimestamp(previous?.time_info?.end_timestamp),
  };

  Object.assign(row, flattenMoney("current_revenue", current?.revenue));
  Object.assign(row, flattenMoney("previous_revenue", previous?.revenue));
  Object.assign(row, flattenMetricPair("current_revenue_percentile", current?.revenue_percentile, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("previous_revenue_percentile", previous?.revenue_percentile, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("current_view_users_cnt", current?.view_users_cnt));
  Object.assign(row, flattenMetricPair("previous_view_users_cnt", previous?.view_users_cnt));
  Object.assign(row, flattenMetricPair("current_view_users_cnt_percentile", current?.view_users_cnt_percentile, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("previous_view_users_cnt_percentile", previous?.view_users_cnt_percentile, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("current_view_to_click_user_rate", current?.view_to_click_user_rate, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("previous_view_to_click_user_rate", previous?.view_to_click_user_rate, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("current_view_to_order_user_rate", current?.view_to_order_user_rate, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("previous_view_to_order_user_rate", previous?.view_to_order_user_rate, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("current_view_to_click_user_rate_percentile", current?.view_to_click_user_rate_percentile, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("previous_view_to_click_user_rate_percentile", previous?.view_to_click_user_rate_percentile, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("current_view_to_order_user_rate_percentile", current?.view_to_order_user_rate_percentile, { treatAsRate: true }));
  Object.assign(row, flattenMetricPair("previous_view_to_order_user_rate_percentile", previous?.view_to_order_user_rate_percentile, { treatAsRate: true }));

  return [row];
}

function flattenDiagnosisRows(diagnosisJson, options, suggestionJson) {
  const rows = [];
  const segments = Array.isArray(diagnosisJson?.data?.segments) ? diagnosisJson.data.segments : [];
  const suggestion = getPrimarySuggestionEntry(suggestionJson);

  for (const segment of segments) {
    const diagnosisList = Array.isArray(segment?.product_card_diagnosis_list?.list)
      ? segment.product_card_diagnosis_list.list
      : [];

    for (const diagnosisItem of diagnosisList) {
      const moduleList = Array.isArray(diagnosisItem?.module_list) ? diagnosisItem.module_list : [];
      const baseRow = {
        snapshot_at: nowIso(),
        region: options.region,
        product_id: diagnosisItem?.meta?.id || options.productId,
        product_name: suggestion?.product_name || "",
        diagnosis_start_date: formatDateFromTimestamp(segment?.product_card_diagnosis_list?.time_info?.start_timestamp),
        diagnosis_end_date: formatDateFromTimestamp(segment?.product_card_diagnosis_list?.time_info?.end_timestamp),
        has_diagnosis: diagnosisItem?.has_diagnosis ?? "",
        is_shop_traffic_restricted: segment?.is_shop_traffic_restricted ?? "",
      };

      for (let moduleIndex = 0; moduleIndex < moduleList.length; moduleIndex += 1) {
        const moduleItem = moduleList[moduleIndex];
        const moduleMetrics = collectMaximumMetricFields(moduleItem?.maximum_uplift_metrics || []);
        const subModules = Array.isArray(moduleItem?.sub_module_list) && moduleItem.sub_module_list.length > 0
          ? moduleItem.sub_module_list
          : [{ name: "", action_list: moduleItem?.action_list || [] }];

        for (let subIndex = 0; subIndex < subModules.length; subIndex += 1) {
          const subModule = subModules[subIndex];
          const actions = Array.isArray(subModule?.action_list) && subModule.action_list.length > 0
            ? subModule.action_list
            : [null];

          for (let actionIndex = 0; actionIndex < actions.length; actionIndex += 1) {
            const action = actions[actionIndex];
            const row = {
              ...baseRow,
              module_index: moduleIndex + 1,
              module_name: moduleItem?.name || "",
              module_title_key: moduleItem?.name_starling_key || "",
              module_tag: moduleItem?.tag || "",
              module_tag_key: moduleItem?.tag_starling_key || "",
              module_text: moduleItem?.module_text || "",
              module_text_plain: stripRichTextTags(moduleItem?.module_text || ""),
              module_simplified_text: moduleItem?.module_simplified_text || "",
              module_simplified_text_plain: stripRichTextTags(moduleItem?.module_simplified_text || ""),
              sub_module_index: subIndex + 1,
              sub_module_name: subModule?.name || "",
              sub_module_title_key: subModule?.name_starling_key || "",
              action_index: action ? actionIndex + 1 : "",
              action_name: action?.name || "",
              action_title_key: action?.name_starling_key || "",
              action_detail_text: action?.detailed_text || "",
              action_detail_text_plain: stripRichTextTags(action?.detailed_text || ""),
            };

            for (const metric of action?.uplift_metrics || []) {
              const key = sanitizeMetricKey(metric?.key || "");
              if (!key) {
                continue;
              }
              row[`uplift_${key}`] = metric?.value ?? "";
            }

            Object.assign(row, moduleMetrics);
            rows.push(row);
          }
        }
      }
    }
  }

  return rows;
}

function buildColumnOrder(preferredColumns, rows) {
  const ordered = [];
  const seen = new Set();

  for (const column of preferredColumns || []) {
    if (!column || seen.has(column)) {
      continue;
    }
    seen.add(column);
    ordered.push(column);
  }

  for (const row of rows || []) {
    for (const column of Object.keys(row || {})) {
      if (seen.has(column)) {
        continue;
      }
      seen.add(column);
      ordered.push(column);
    }
  }

  return ordered;
}

function rowsToCsv(rows, preferredColumns = []) {
  const columns = buildColumnOrder(preferredColumns, rows);
  const lines = [columns.map(escapeCsv).join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => escapeCsv(row[column] ?? "")).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function writeJson(filePath, value) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function writeCsv(filePath, rows, preferredColumns = []) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, rowsToCsv(rows, preferredColumns), "utf8");
}

function buildDataTypeDateDir(options, dataType, dataDateLabel = options.dataDateLabel) {
  return path.join(
    options.outputDir,
    sanitizePathSegment(dataType, "unknown-type"),
    sanitizePathSegment(dataDateLabel, options.snapshotDate || "unknown-date")
  );
}

function buildDataTypeFilePath(options, dataType, extension, dataDateLabel = options.dataDateLabel) {
  const dirPath = buildDataTypeDateDir(options, dataType, dataDateLabel);
  const baseName = `${sanitizePathSegment(dataDateLabel, options.snapshotDate || "unknown-date")}_${sanitizePathSegment(options.productId, "unknown-product")}_${sanitizePathSegment(dataType, "unknown-type")}`;
  return path.join(dirPath, `${baseName}${extension}`);
}

function buildDataTypeRootDir(options, dataType) {
  return path.join(options.outputDir, sanitizePathSegment(dataType, "unknown-type"));
}

function groupRowsByDateLabel(rows, dateField) {
  const grouped = new Map();
  for (const row of rows || []) {
    const dateLabel = sanitizePathSegment(String(row?.[dateField] || "").trim(), "");
    if (!dateLabel) {
      continue;
    }
    if (!grouped.has(dateLabel)) {
      grouped.set(dateLabel, []);
    }
    grouped.get(dateLabel).push(row);
  }
  return grouped;
}

function writePerDateRowFiles(options, dataType, rows, dateField, preferredColumns = []) {
  const grouped = groupRowsByDateLabel(rows, dateField);
  const csvPaths = [];
  const jsonPaths = [];

  for (const [dateLabel, dateRows] of grouped.entries()) {
    const csvPath = buildDataTypeFilePath(options, dataType, ".csv", dateLabel);
    const jsonPath = buildDataTypeFilePath(options, dataType, ".json", dateLabel);
    writeCsv(csvPath, dateRows, preferredColumns);
    writeJson(jsonPath, {
      generated_at: nowIso(),
      data_type: dataType,
      data_date: dateLabel,
      row_count: dateRows.length,
      rows: dateRows,
    });
    csvPaths.push(csvPath);
    jsonPaths.push(jsonPath);
  }

  return {
    dirPath: buildDataTypeRootDir(options, dataType),
    csvPaths,
    jsonPaths,
  };
}

function buildOutputPaths(options) {
  return {
    outputDir: options.outputDir,
    performanceMetricsDirPath: buildDataTypeDateDir(options, "performance_metrics"),
    performanceMetricsJsonPath: buildDataTypeFilePath(options, "performance_metrics", ".json"),
    performanceMetricsCsvPath: buildDataTypeFilePath(options, "performance_metrics", ".csv"),
    dailyPerformanceMetricsDirPath: buildDataTypeDateDir(options, "daily_performance_metrics"),
    dailyPerformanceMetricsJsonPath: buildDataTypeFilePath(options, "daily_performance_metrics", ".json"),
    dailyPerformanceMetricsCsvPath: buildDataTypeFilePath(options, "daily_performance_metrics", ".csv"),
    trafficSourcesDirPath: buildDataTypeDateDir(options, "traffic_sources"),
    trafficSourcesJsonPath: buildDataTypeFilePath(options, "traffic_sources", ".json"),
    trafficSourcesCsvPath: buildDataTypeFilePath(options, "traffic_sources", ".csv"),
    productCardListExportDirPath: buildDataTypeDateDir(options, "product_card_list_export"),
    productCardListExportInfoPath: buildDataTypeFilePath(options, "product_card_list_export", ".json"),
    productCardListExportXlsxPath: buildDataTypeFilePath(options, "product_card_list_export", ".xlsx"),
    rawDirPath: buildDataTypeDateDir(options, "raw"),
    rawJsonPath: buildDataTypeFilePath(options, "raw", ".json"),
    manifestDirPath: buildDataTypeDateDir(options, "manifest"),
    manifestPath: buildDataTypeFilePath(options, "manifest", ".json"),
  };
}

function flattenProductCardListRows(listJson, options, requestedMetricDate = "") {
  const segments = Array.isArray(listJson?.data?.segments) ? listJson.data.segments : [];
  const segment = segments[0] || {};
  const timedList = Array.isArray(segment?.timed_list) ? segment.timed_list : [];
  const currentTimedList = timedList[0] || {};
  const timezoneOffset = resolveNumericTimezoneOffset(
    segment?.time_descriptor?.timezone_offset,
    DEFAULT_TIMEZONE_OFFSET
  );
  const startDate = formatDateFromTimestamp(currentTimedList?.start_timestamp, timezoneOffset);
  const endDateExclusive = formatDateFromTimestamp(currentTimedList?.end_timestamp, timezoneOffset);
  const endDate = formatInclusiveEndDateFromTimestamp(currentTimedList?.end_timestamp, timezoneOffset);
  const items = Array.isArray(currentTimedList?.list) ? currentTimedList.list : [];

  return items.map((item) => ({
    snapshot_at: nowIso(),
    region: options.region,
    metric_date: requestedMetricDate || "",
    window_start_date: startDate,
    window_end_date: endDate,
    start_date: startDate,
    end_date: endDate,
    end_date_exclusive: endDateExclusive,
    timezone_offset: timezoneOffset,
    product_id: String(item?.product_id || ""),
    product_name: String(item?.product_name || ""),
    product_image_thumb_url: item?.product_image?.thumb_url_list?.[0] || "",
    view_users_cnt: item?.view_users_cnt ?? "",
    view_cnt: item?.view_cnt ?? "",
    click_users_cnt: item?.click_users_cnt ?? "",
    click_cnt: item?.click_cnt ?? "",
    add_to_cart_users_cnt: item?.add_to_cart_users_cnt ?? "",
    add_to_cart_cnt: item?.add_to_cart_cnt ?? "",
    buyers_cnt: item?.buyers_cnt ?? "",
    sku_order_cnt: item?.sku_order_cnt ?? "",
    revenue_amount_formatted: item?.revenue?.amount_formatted ?? "",
    revenue_amount_delimited: item?.revenue?.amount_delimited ?? "",
    revenue_amount: item?.revenue?.amount ?? "",
    revenue_currency_code: item?.revenue?.currency_code ?? "",
    revenue_currency_symbol: item?.revenue?.currency_symbol ?? "",
    view_to_order_user_rate: item?.view_to_order_user_rate ?? "",
    view_to_order_user_rate_pct: formatRatePercentage(item?.view_to_order_user_rate),
    view_to_click_user_rate: item?.view_to_click_user_rate ?? "",
    view_to_click_user_rate_pct: formatRatePercentage(item?.view_to_click_user_rate),
    click_to_cart_user_rate: item?.click_to_cart_user_rate ?? "",
    click_to_cart_user_rate_pct: formatRatePercentage(item?.click_to_cart_user_rate),
    cart_to_order_user_rate: item?.cart_to_order_user_rate ?? "",
    cart_to_order_user_rate_pct: formatRatePercentage(item?.cart_to_order_user_rate),
    click_to_order_user_rate: item?.click_to_order_user_rate ?? "",
    click_to_order_user_rate_pct: formatRatePercentage(item?.click_to_order_user_rate),
  }));
}

async function downloadProductCardListExport(api, listContext, detailContext, options, outputPaths, overrides = {}) {
  const targetPath = overrides.targetPath || outputPaths.productCardListExportXlsxPath;
  const infoPath = overrides.infoPath || outputPaths.productCardListExportInfoPath;
  const requestedMetricDate = overrides.requestedMetricDate || "";
  const filteredCsvPath = targetPath.replace(/\.xlsx$/i, ".csv");
  const filteredDataJsonPath = targetPath.replace(/\.xlsx$/i, ".data.json");
  const timeDescriptorOverride = overrides.timeDescriptorOverride || null;
  const listPayload = buildProductCardListPayload(listContext, options, {
    exportMode: true,
    timeDescriptorOverride,
  });
  const listUrl = buildProductCardListEndpointUrl(listContext.listTemplate?.url, PRODUCT_CARD_LIST_PATH);
  const listJson = await apiPostJson(api, listUrl, listPayload, options, PRODUCT_CARD_LIST_PATH);
  const filteredRows = flattenProductCardListRows(listJson, options, requestedMetricDate)
    .filter((row) => String(row.product_id) === String(options.productId));
  const filteredColumns = [
    "snapshot_at",
    "region",
    "metric_date",
    "window_start_date",
    "window_end_date",
    "start_date",
    "end_date",
    "end_date_exclusive",
    "timezone_offset",
    "product_id",
    "product_name",
    "product_image_thumb_url",
    "view_users_cnt",
    "view_cnt",
    "click_users_cnt",
    "click_cnt",
    "add_to_cart_users_cnt",
    "add_to_cart_cnt",
    "buyers_cnt",
    "sku_order_cnt",
    "revenue_amount_formatted",
    "revenue_amount",
    "view_to_order_user_rate_pct",
    "view_to_click_user_rate_pct",
    "click_to_cart_user_rate_pct",
    "cart_to_order_user_rate_pct",
    "click_to_order_user_rate_pct",
  ];
  writeCsv(filteredCsvPath, filteredRows, filteredColumns);
  writeJson(filteredDataJsonPath, {
    generated_at: nowIso(),
    data_date: requestedMetricDate || "",
    product_id: options.productId,
    row_count: filteredRows.length,
    rows: filteredRows,
    list_request: {
      url: buildUnsignedUrl(listUrl).toString(),
      body: listPayload,
    },
  });

  const exportPayload = buildProductCardListPayload(listContext, options, {
    exportMode: true,
    timeDescriptorOverride,
  });
  const exportUrl = buildProductCardListEndpointUrl(listContext.listTemplate?.url, PRODUCT_CARD_LIST_EXPORT_PATH);
  const exportJson = await apiPostJson(api, exportUrl, exportPayload, options, PRODUCT_CARD_LIST_EXPORT_PATH);
  const fileId = exportJson?.data?.file || "";
  if (!fileId) {
    throw new Error("商品卡列表导出接口未返回 file id。");
  }

  const downloadUrl = buildExportFileDownloadUrl(detailContext.oecSellerId || listContext.oecSellerId, fileId);
  const { headers, binary } = await downloadExportFileWithRetry(api, downloadUrl, options, PRODUCT_CARD_EXPORT_FILE_PATH);
  ensureDir(path.dirname(targetPath));
  fs.writeFileSync(targetPath, binary);

  const info = {
    generated_at: nowIso(),
    data_date: requestedMetricDate || "",
    metric_date: requestedMetricDate || "",
    file_id: fileId,
    download_url: downloadUrl,
    downloaded_path: targetPath,
    original_filename: parseContentDispositionFilename(headers["content-disposition"]) || "",
    content_type: headers["content-type"] || "",
    content_length: Number(headers["content-length"] || binary.length || 0),
    filtered_csv_path: filteredCsvPath,
    filtered_data_json_path: filteredDataJsonPath,
    filtered_row_count: filteredRows.length,
    requested_start_date: exportPayload?.request?.params?.[0]?.time_descriptor?.start || options.startDate || "",
    requested_end_date: shiftDateString(
      exportPayload?.request?.params?.[0]?.time_descriptor?.end || options.apiEndDateExclusive || "",
      -1
    ),
    requested_end_date_exclusive: exportPayload?.request?.params?.[0]?.time_descriptor?.end || options.apiEndDateExclusive || "",
    time_descriptor: exportPayload?.request?.params?.[0]?.time_descriptor || {},
    export_request: {
      url: buildUnsignedUrl(exportUrl).toString(),
      body: exportPayload,
    },
  };
  writeJson(infoPath, info);
  return info;
}

function buildSupportedDailyWindows(options) {
  const selectedDates = options.selectedDates || [];
  const windows = [];
  const seen = new Set();
  let index = 0;

  while (index < selectedDates.length) {
    const remaining = selectedDates.length - index;
    let startDate = "";
    let endDateExclusive = "";

    if (remaining >= 7) {
      startDate = selectedDates[index];
      endDateExclusive = shiftDateString(selectedDates[index + 6], 1);
      index += 7;
    } else {
      endDateExclusive = options.apiEndDateExclusive;
      startDate = shiftDateString(endDateExclusive, -7);
      index = selectedDates.length;
    }

    const key = `${startDate}|${endDateExclusive}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    windows.push({
      startDate,
      endDateExclusive,
      endDateInclusive: shiftDateString(endDateExclusive, -1),
    });
  }

  return windows;
}

function buildSupportedWindowOptions(baseOptions, startDate, endDateExclusive) {
  const endDate = shiftDateString(endDateExclusive, -1);
  return {
    ...baseOptions,
    startDate,
    endDate,
    apiEndDateExclusive: endDateExclusive,
    hasCustomDateRange: true,
    selectedDaysCount: calculateInclusiveDaySpan(startDate, endDate),
    selectedDates: listDateStringsInclusive(startDate, endDate),
    isSingleDayRange: startDate === endDate,
  };
}

function buildRollingTrafficSourceDescriptor(metricDate, contextInfo) {
  const metricEndExclusive = shiftDateString(metricDate, 1);
  return {
    start: shiftDateString(metricEndExclusive, -7),
    end: metricEndExclusive,
    timezone_offset: resolveTimezoneOffset(contextInfo),
    scenario: 4,
    granularity: "7D",
    with_previous_period: false,
  };
}

async function fetchTrafficSourceSeries(api, contextInfo, options, runtimeHooks) {
  const metricDates = options.selectedDates || [];
  const series = [];

  for (let index = 0; index < metricDates.length; index += 1) {
    const metricDate = metricDates[index];
    runtimeHooks.setProgress({
      currentLabel: `抓取流量来源（${metricDate}，${index + 1}/${metricDates.length}）`,
    });
    const descriptor = buildRollingTrafficSourceDescriptor(metricDate, contextInfo);
    const json = await fetchSingleReport(
      api,
      contextInfo,
      CARD_ENDPOINTS.trafficSources,
      buildTrafficSourcesPayload(contextInfo, options, descriptor),
      options
    );
    series.push({
      metricDate,
      windowStartDate: descriptor.start,
      windowEndDate: shiftDateString(descriptor.end, -1),
      json,
    });
  }

  return series;
}

async function fetchDailyPerformanceSeries(api, contextInfo, options, runtimeHooks) {
  const windows = buildSupportedDailyWindows(options);
  const items = [];

  for (let index = 0; index < windows.length; index += 1) {
    const window = windows[index];
    const windowOptions = buildSupportedWindowOptions(options, window.startDate, window.endDateExclusive);
    runtimeHooks.setProgress({
      currentLabel: `抓取每日关键指标（窗口 ${index + 1}/${windows.length}）`,
    });
    const json = await fetchSingleReport(
      api,
      contextInfo,
      CARD_ENDPOINTS.performanceStats,
      buildDailyPerformancePayload(contextInfo, windowOptions),
      windowOptions
    );
    items.push({
      request_start_date: window.startDate,
      request_end_date: window.endDateInclusive,
      request_end_date_exclusive: window.endDateExclusive,
      json,
    });
  }

  return {
    generated_at: nowIso(),
    mode: "supported_7d_windows",
    selected_start_date: options.startDate || "",
    selected_end_date: options.endDate || "",
    windows: items,
  };
}

async function downloadProductCardListExportSeries(api, listContext, detailContext, options, outputPaths, runtimeHooks) {
  const metricDates = options.selectedDates || [];
  const rootDir = buildDataTypeRootDir(options, "product_card_list_export");
  ensureDir(rootDir);
  const items = [];

  for (let index = 0; index < metricDates.length; index += 1) {
    const metricDate = metricDates[index];
    const descriptor = buildProductCardListRollingDescriptor(metricDate, listContext);
    const targetPath = buildDataTypeFilePath(options, "product_card_list_export", ".xlsx", metricDate);
    const infoPath = buildDataTypeFilePath(options, "product_card_list_export", ".json", metricDate);
    runtimeHooks.setProgress({
      currentLabel: `下载商品卡列表导出（${metricDate}，${index + 1}/${metricDates.length}）`,
    });
    const info = await downloadProductCardListExport(
      api,
      listContext,
      detailContext,
      options,
      outputPaths,
      {
        targetPath,
        infoPath,
        timeDescriptorOverride: descriptor,
        requestedMetricDate: metricDate,
      }
    );
    items.push({
      metric_date: metricDate,
      request_start_date: descriptor.start,
      request_end_date: shiftDateString(descriptor.end, -1),
      request_end_date_exclusive: descriptor.end,
      ...info,
    });
  }

  const result = {
    generated_at: nowIso(),
    mode: "per_selected_date_rolling_7d",
    selected_start_date: options.startDate || "",
    selected_end_date: options.endDate || "",
    export_dir: rootDir,
    days: items,
  };
  return result;
}

async function exportProductCardReports(context, page, options, contextInfo, runtimeHooks) {
  const api = context.request;
  const outputPaths = buildOutputPaths(options);
  ensureDir(outputPaths.outputDir);

  runtimeHooks.setPhase("exporting", { outputDir: outputPaths.outputDir });

  let pageSelectedSeries = null;
  const shouldFetchSummaryDirectly = !options.hasCustomDateRange;
  let performanceSummaryJson = null;
  if (shouldFetchSummaryDirectly) {
    runtimeHooks.setProgress({ currentLabel: "抓取表现关键指标汇总" });
    performanceSummaryJson = await fetchSingleReport(
      api,
      contextInfo,
      CARD_ENDPOINTS.performanceStats,
      buildPerformanceSummaryPayload(contextInfo, options),
      options
    );
  }

  let dailyPerformanceJson = null;
  if (options.dailyExport || options.hasCustomDateRange) {
    if (options.hasCustomDateRange) {
      const detailCapturePage = await context.newPage();
      try {
        pageSelectedSeries = await capturePerformancePageSeries(detailCapturePage, options, runtimeHooks);
        dailyPerformanceJson = pageSelectedSeries;
      } finally {
        await detailCapturePage.close().catch(() => {});
      }
    } else {
      runtimeHooks.setProgress({ currentLabel: "抓取每日关键指标" });
      dailyPerformanceJson = await fetchSingleReport(
        api,
        contextInfo,
        CARD_ENDPOINTS.performanceStats,
        buildDailyPerformancePayload(contextInfo, options),
        options
      );
    }
  }

  let trafficSourcesJson = null;
  let trafficSourceSeries = [];
  if (!options.hasCustomDateRange) {
    runtimeHooks.setProgress({ currentLabel: "抓取流量来源" });
    trafficSourcesJson = await fetchSingleReport(
      api,
      contextInfo,
      CARD_ENDPOINTS.trafficSources,
      buildTrafficSourcesPayload(contextInfo, options),
      options
    );
  }

  runtimeHooks.setProgress({ currentLabel: "解析商品卡列表页上下文" });
  const listPage = await context.newPage();
  let listContext;
  try {
    listContext = await resolveProductCardListContext(listPage, options, runtimeHooks);
  } finally {
    await listPage.close().catch(() => {});
  }

  let productCardListExportInfo;
  if (options.hasCustomDateRange) {
    productCardListExportInfo = await downloadProductCardListExportSeries(
      api,
      listContext,
      contextInfo,
      options,
      outputPaths,
      runtimeHooks
    );
  } else {
    runtimeHooks.setProgress({ currentLabel: "下载商品卡列表导出文件" });
    productCardListExportInfo = await downloadProductCardListExport(api, listContext, contextInfo, options, outputPaths);
  }

  const pageDrivenPerformanceRows = [];
  const pageDrivenDailyRows = [];
  const pageDrivenTrafficRows = [];
  if (pageSelectedSeries?.days?.length) {
    for (const dayEntry of pageSelectedSeries.days) {
      const dayOptions = buildSingleDateOptions(options, dayEntry.metricDate);
      pageDrivenPerformanceRows.push(...flattenPerformanceRows(dayEntry.performanceStatsJson, dayOptions, contextInfo));
      pageDrivenDailyRows.push(...flattenDailyPerformanceRows(dayEntry.performanceStatsJson, dayOptions, contextInfo));
      pageDrivenTrafficRows.push(...flattenTrafficSourceRows(dayEntry.trafficSourcesJson, dayEntry.performanceStatsJson, dayOptions, contextInfo));
    }
  }

  const dailyPerformanceRows = pageDrivenDailyRows.length > 0
    ? pageDrivenDailyRows
    : (
      dailyPerformanceJson
        ? (
          options.hasCustomDateRange
            ? flattenDailyPerformanceSeriesRows(dailyPerformanceJson, options, contextInfo)
            : flattenDailyPerformanceRows(dailyPerformanceJson, options, contextInfo)
        )
        : []
    );
  const performanceRows = pageDrivenPerformanceRows.length > 0
    ? pageDrivenPerformanceRows
    : (
      performanceSummaryJson
        ? flattenPerformanceRows(performanceSummaryJson, options, contextInfo)
        : (
          options.hasCustomDateRange
            ? buildPerformanceRowsFromDailyRows(dailyPerformanceRows, options, contextInfo)
            : buildSummaryRowsFromDailyRows(dailyPerformanceRows, options, contextInfo)
        )
    );
  const trafficSourceRows = pageDrivenTrafficRows.length > 0
    ? pageDrivenTrafficRows
    : (
      trafficSourceSeries.length > 0
        ? flattenTrafficSourceSeriesRows(trafficSourceSeries, options, contextInfo)
        : flattenTrafficSourceRows(trafficSourcesJson, performanceSummaryJson, options, contextInfo)
    );

  const performanceColumns = [
    "snapshot_at",
    "region",
    "product_id",
    "product_name",
    "selected_start_date",
    "selected_end_date",
    "previous_start_date",
    "previous_end_date",
    "previous_end_date_exclusive",
    "current_start_date",
    "current_end_date",
    "current_end_date_exclusive",
    "timezone_offset",
    "view_users_cnt_current",
    "view_users_cnt_previous",
    "view_users_cnt_change_pct",
    "click_users_cnt_current",
    "click_users_cnt_previous",
    "click_users_cnt_change_pct",
    "add_to_cart_users_cnt_current",
    "add_to_cart_users_cnt_previous",
    "add_to_cart_users_cnt_change_pct",
    "buyers_cnt_current",
    "buyers_cnt_previous",
    "buyers_cnt_change_pct",
    "view_to_click_user_rate_current_pct",
    "view_to_click_user_rate_previous_pct",
    "view_to_click_user_rate_change_pct",
    "click_to_cart_user_rate_current_pct",
    "click_to_cart_user_rate_previous_pct",
    "click_to_cart_user_rate_change_pct",
    "cart_to_order_user_rate_current_pct",
    "cart_to_order_user_rate_previous_pct",
    "cart_to_order_user_rate_change_pct",
    "view_to_order_user_rate_current_pct",
    "view_to_order_user_rate_previous_pct",
    "view_to_order_user_rate_change_pct",
    "view_cnt_current",
    "view_cnt_previous",
    "view_cnt_change_pct",
    "click_cnt_current",
    "click_cnt_previous",
    "click_cnt_change_pct",
    "add_to_cart_cnt_current",
    "add_to_cart_cnt_previous",
    "add_to_cart_cnt_change_pct",
    "sku_order_cnt_current",
    "sku_order_cnt_previous",
    "sku_order_cnt_change_pct",
    "view_to_click_rate_current_pct",
    "view_to_click_rate_previous_pct",
    "view_to_click_rate_change_pct",
    "click_to_cart_rate_current_pct",
    "click_to_cart_rate_previous_pct",
    "click_to_cart_rate_change_pct",
    "cart_to_order_rate_current_pct",
    "cart_to_order_rate_previous_pct",
    "cart_to_order_rate_change_pct",
    "view_to_order_rate_current_pct",
    "view_to_order_rate_previous_pct",
    "view_to_order_rate_change_pct",
  ];
  let performanceMetricsCsvPath = outputPaths.performanceMetricsCsvPath;
  let performanceMetricsJsonPath = outputPaths.performanceMetricsJsonPath;
  if (options.hasCustomDateRange) {
    const written = writePerDateRowFiles(options, "performance_metrics", performanceRows, "selected_start_date", performanceColumns);
    performanceMetricsCsvPath = written.dirPath;
    performanceMetricsJsonPath = written.dirPath;
  } else {
    writeJson(outputPaths.performanceMetricsJsonPath, performanceSummaryJson || {
      generated_at: nowIso(),
      mode: "summary_derived_from_daily_rows",
      selected_start_date: options.startDate || "",
      selected_end_date: options.endDate || "",
      rows: performanceRows,
    });
    writeCsv(outputPaths.performanceMetricsCsvPath, performanceRows, performanceColumns);
  }

  let dailyPerformanceMetricsCsvPath = outputPaths.dailyPerformanceMetricsCsvPath;
  let dailyPerformanceMetricsJsonPath = outputPaths.dailyPerformanceMetricsJsonPath;
  if (dailyPerformanceJson) {
    const dailyColumns = [
      "snapshot_at",
      "region",
      "product_id",
      "product_name",
      "selected_start_date",
      "selected_end_date",
      "metric_index",
      "metric_date",
      "start_date",
      "end_date",
      "end_date_exclusive",
      "timezone_offset",
      "view_users_cnt",
      "click_users_cnt",
      "add_to_cart_users_cnt",
      "buyers_cnt",
      "view_cnt",
      "click_cnt",
      "add_to_cart_cnt",
      "sku_order_cnt",
      "view_to_click_user_rate_pct",
      "click_to_cart_user_rate_pct",
      "cart_to_order_user_rate_pct",
      "view_to_order_user_rate_pct",
      "view_to_click_rate_pct",
      "click_to_cart_rate_pct",
      "cart_to_order_rate_pct",
      "view_to_order_rate_pct",
    ];
    if (options.hasCustomDateRange) {
      const written = writePerDateRowFiles(options, "daily_performance_metrics", dailyPerformanceRows, "metric_date", dailyColumns);
      dailyPerformanceMetricsCsvPath = written.dirPath;
      dailyPerformanceMetricsJsonPath = written.dirPath;
    } else {
      writeJson(outputPaths.dailyPerformanceMetricsJsonPath, dailyPerformanceJson);
      writeCsv(outputPaths.dailyPerformanceMetricsCsvPath, dailyPerformanceRows, dailyColumns);
    }
  }

  const trafficColumns = [
    "snapshot_at",
    "region",
    "product_id",
    "product_name",
    "selected_start_date",
    "selected_end_date",
    "metric_date",
    "window_start_date",
    "window_end_date",
    "start_date",
    "end_date",
    "end_date_exclusive",
    "timezone_offset",
    "source_index",
    "source_level",
    "parent_source_code",
    "parent_source_name",
    "source_code",
    "source_name",
    "source_path",
    "view_cnt_share_pct",
    "view_cnt",
    "click_cnt",
    "add_to_cart_cnt",
    "sku_order_cnt",
    "view_users_cnt",
    "click_users_cnt",
    "add_to_cart_users_cnt",
    "buyers_cnt",
    "view_to_order_user_rate_pct",
    "view_to_click_user_rate_pct",
    "click_to_cart_user_rate_pct",
    "cart_to_order_user_rate_pct",
    "click_to_order_user_rate_pct",
    "revenue_amount_formatted",
  ];
  let trafficSourcesCsvPath = outputPaths.trafficSourcesCsvPath;
  let trafficSourcesJsonPath = outputPaths.trafficSourcesJsonPath;
  if (options.hasCustomDateRange) {
    const written = writePerDateRowFiles(options, "traffic_sources", trafficSourceRows, "metric_date", trafficColumns);
    trafficSourcesCsvPath = written.dirPath;
    trafficSourcesJsonPath = written.dirPath;
  } else {
    writeJson(outputPaths.trafficSourcesJsonPath, trafficSourceSeries.length > 0
      ? {
        generated_at: nowIso(),
        mode: "per_selected_date_rolling_7d",
        selected_start_date: options.startDate || "",
        selected_end_date: options.endDate || "",
        series: trafficSourceSeries,
      }
      : trafficSourcesJson
    );
    writeCsv(outputPaths.trafficSourcesCsvPath, trafficSourceRows, trafficColumns);
  }

  if (options.includeRaw) {
    writeJson(outputPaths.rawJsonPath, {
      generated_at: nowIso(),
      options: {
        presetName: options.presetName,
        merchantAccountHint: options.merchantAccountHint,
        shopLabel: options.shopLabel,
        region: options.region,
        productId: options.productId,
        startDate: options.startDate,
        endDate: options.endDate,
        apiEndDateExclusive: options.apiEndDateExclusive,
        dailyExport: options.dailyExport,
        profileKey: options.profileKey,
      },
      context: {
        capturedAt: contextInfo.capturedAt,
        oecSellerId: contextInfo.oecSellerId,
        activeSellerId: contextInfo.activeSellerId,
        activeSellerRegion: contextInfo.activeSellerRegion,
        capturedSellerRegion: contextInfo.capturedSellerRegion,
        detailEndpointTemplates: Object.fromEntries(
          Object.entries(contextInfo.endpointTemplates || {}).map(([key, value]) => [
            key,
            {
              url: buildUnsignedUrl(value.url).toString(),
              body: value.body,
            },
          ])
        ),
        listEndpointTemplate: listContext?.listTemplate
          ? {
            url: buildUnsignedUrl(listContext.listTemplate.url).toString(),
            body: listContext.listTemplate.body,
          }
          : null,
      },
      responses: {
        performanceSummary: performanceSummaryJson,
        dailyPerformance: dailyPerformanceJson,
        trafficSources: trafficSourceSeries.length > 0 ? trafficSourceSeries : trafficSourcesJson,
        pageSelectedSeries,
        productCardListExport: productCardListExportInfo,
      },
    });
  }

  const comparisonPair = performanceSummaryJson
    ? getComparisonStatsPair(performanceSummaryJson)
    : { previous: null, current: null, timezoneOffset: DEFAULT_TIMEZONE_OFFSET };
  const performanceRow = performanceRows[0] || {};
  const productCardListExportPath = productCardListExportInfo?.mode === "per_selected_date_rolling_7d"
    ? buildDataTypeRootDir(options, "product_card_list_export")
    : productCardListExportInfo?.mode === "supported_7d_windows"
    ? (
      productCardListExportInfo.windows?.length === 1
        ? productCardListExportInfo.windows[0].downloaded_path
        : buildDataTypeRootDir(options, "product_card_list_export")
    )
    : outputPaths.productCardListExportXlsxPath;
  const manifest = {
    generatedAt: nowIso(),
    mode: "product_card_export",
    targetUrl: options.targetUrl,
    productCardListUrl: buildProductCardListUrl(options.region),
    outputDir: outputPaths.outputDir,
    region: options.region,
    productId: options.productId,
    productName: contextInfo.validatedProductName || "",
    presetName: options.presetName,
    merchantAccountHint: options.merchantAccountHint,
    shopLabel: options.shopLabel,
    profileKey: options.profileKey,
    profileDir: options.profileDir,
    oecSellerId: contextInfo.oecSellerId,
    selectedDateRange: {
      startDate: options.startDate || "",
      endDate: options.endDate || "",
      apiEndDateExclusive: options.apiEndDateExclusive || "",
      hasCustomDateRange: options.hasCustomDateRange,
      selectedDaysCount: options.selectedDaysCount,
      dailyExport: options.dailyExport,
    },
    performanceWindow: {
      previousStartDate: performanceRow.previous_start_date || formatDateFromTimestamp(comparisonPair.previous?.start_timestamp, comparisonPair.timezoneOffset),
      previousEndDate: performanceRow.previous_end_date || formatInclusiveEndDateFromTimestamp(comparisonPair.previous?.end_timestamp, comparisonPair.timezoneOffset),
      previousEndDateExclusive: performanceRow.previous_end_date_exclusive || formatDateFromTimestamp(comparisonPair.previous?.end_timestamp, comparisonPair.timezoneOffset),
      currentStartDate: performanceRow.current_start_date || formatDateFromTimestamp(comparisonPair.current?.start_timestamp, comparisonPair.timezoneOffset),
      currentEndDate: performanceRow.current_end_date || formatInclusiveEndDateFromTimestamp(comparisonPair.current?.end_timestamp, comparisonPair.timezoneOffset),
      currentEndDateExclusive: performanceRow.current_end_date_exclusive || formatDateFromTimestamp(comparisonPair.current?.end_timestamp, comparisonPair.timezoneOffset),
      timezoneOffset: performanceRow.timezone_offset || comparisonPair.timezoneOffset,
    },
    listExportWindow: productCardListExportInfo.mode === "per_selected_date_rolling_7d"
      ? (productCardListExportInfo.days || []).map((item) => ({
        metric_date: item.metric_date,
        request_start_date: item.request_start_date,
        request_end_date: item.request_end_date,
        time_descriptor: item.time_descriptor || {},
        downloaded_path: item.downloaded_path || "",
        filtered_csv_path: item.filtered_csv_path || "",
      }))
      : productCardListExportInfo.mode === "supported_7d_windows"
      ? (productCardListExportInfo.windows || []).map((item) => ({
        request_start_date: item.request_start_date,
        request_end_date: item.request_end_date,
        time_descriptor: item.time_descriptor || {},
        downloaded_path: item.downloaded_path || "",
        filtered_csv_path: item.filtered_csv_path || "",
      }))
      : (productCardListExportInfo.time_descriptor || {}),
    files: {
      performanceMetricsJsonPath,
      performanceMetricsCsvPath,
      dailyPerformanceMetricsJsonPath: dailyPerformanceJson ? dailyPerformanceMetricsJsonPath : "",
      dailyPerformanceMetricsCsvPath: dailyPerformanceJson ? dailyPerformanceMetricsCsvPath : "",
      trafficSourcesJsonPath,
      trafficSourcesCsvPath,
      productCardListExportInfoPath: productCardListExportInfo?.mode === "per_selected_date_rolling_7d"
        ? buildDataTypeRootDir(options, "product_card_list_export")
        : outputPaths.productCardListExportInfoPath,
      productCardListExportXlsxPath: productCardListExportPath,
      productCardListExportFilteredCsvPath: buildDataTypeRootDir(options, "product_card_list_export"),
      rawJsonPath: options.includeRaw ? outputPaths.rawJsonPath : "",
    },
    counts: {
      performanceMetricsCount: performanceRows.length,
      dailyPerformanceMetricsCount: dailyPerformanceRows.length,
      trafficSourcesCount: trafficSourceRows.length,
    },
    listExport: productCardListExportInfo,
  };
  writeJson(outputPaths.manifestPath, manifest);

  return {
    ...outputPaths,
    performanceMetricsCount: performanceRows.length,
    dailyPerformanceMetricsCount: dailyPerformanceRows.length,
    trafficSourcesCount: trafficSourceRows.length,
    performanceMetricsJsonPath,
    performanceMetricsCsvPath,
    dailyPerformanceMetricsJsonPath: dailyPerformanceJson ? dailyPerformanceMetricsJsonPath : "",
    dailyPerformanceMetricsCsvPath: dailyPerformanceJson ? dailyPerformanceMetricsCsvPath : "",
    trafficSourcesJsonPath,
    trafficSourcesCsvPath,
    productCardListExportPath,
    productCardListExportFilename: productCardListExportInfo?.original_filename
      || productCardListExportInfo?.days?.[0]?.original_filename
      || productCardListExportInfo?.windows?.[0]?.original_filename
      || path.basename(productCardListExportPath),
  };
}

async function runManualExport(rawOptions, hooks = {}) {
  const options = normalizeOptions(rawOptions);
  const runtimeHooks = createHooks(hooks);
  ensureDir(options.outputBase);
  ensureDir(options.outputDir);
  ensureDir(options.profileDir);

  runtimeHooks.info(`数据输出目录: ${options.outputDir}`);
  runtimeHooks.info(`浏览器资料目录: ${options.profileDir}`);
  runtimeHooks.info(`目标商品卡明细页: ${options.targetUrl}`);
  runtimeHooks.info(
    options.hasCustomDateRange
      ? `自定义时间范围: ${options.startDate} ~ ${options.endDate}`
      : "时间范围: 跟随页面当前默认时间窗"
  );
  runtimeHooks.info(`每日关键指标导出: ${options.dailyExport ? "开启" : "关闭"}`);
  if (options.hasCustomDateRange) {
    runtimeHooks.info(
      options.isSingleDayRange
        ? "日期模式: 单日抓取"
        : `日期模式: 区间逐日抓取，共 ${options.selectedDaysCount} 天`
    );
    runtimeHooks.info("导出方式: 从开始日期到结束日期逐天落盘；接口内部按平台支持的窗口请求。");
  }

  let context;
  try {
    runtimeHooks.setPhase("launching_browser");
    context = await chromium.launchPersistentContext(options.profileDir, {
      headless: options.headless,
      viewport: { width: 1600, height: 1000 },
    });

    const page = context.pages()[0] || await context.newPage();
    const contextInfo = await resolveProductCardContext(page, options, runtimeHooks);
    await validateSellerAlignment(context, options, contextInfo, runtimeHooks);
    await validateProductOwnership(context, options, contextInfo, runtimeHooks);
    runtimeHooks.info(`已解析 oec_seller_id=${contextInfo.oecSellerId || "unknown"}`);

    const result = await exportProductCardReports(context, page, options, contextInfo, runtimeHooks);
    runtimeHooks.setPhase("completed", result);
    runtimeHooks.info("");
    runtimeHooks.info("抓取完成:");
    runtimeHooks.info(`- productId: ${options.productId}`);
    runtimeHooks.info(`- region: ${options.region}`);
    runtimeHooks.info(`- performanceMetricsCsv: ${result.performanceMetricsCsvPath}`);
    if (result.dailyPerformanceMetricsCsvPath) {
      runtimeHooks.info(`- dailyPerformanceMetricsCsv: ${result.dailyPerformanceMetricsCsvPath}`);
    }
    runtimeHooks.info(`- trafficSourcesCsv: ${result.trafficSourcesCsvPath}`);
    runtimeHooks.info(`- productCardListExport: ${result.productCardListExportPath}`);
    runtimeHooks.info(`- manifest: ${result.manifestPath}`);
    return { options, contextInfo, ...result };
  } catch (error) {
    runtimeHooks.setPhase("failed", { error: String(error) });
    throw error;
  } finally {
    if (context) {
      await context.close();
    }
  }
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    printHelp();
    return;
  }

  const rl = readline.createInterface({ input: stdin, output: stdout });
  const cliHooks = {
    async awaitUserConfirmation(message) {
      console.log("");
      console.log(message);
      await rl.question("按 Enter 继续...");
    },
  };

  try {
    await runManualExport(args, cliHooks);
  } finally {
    rl.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error);
    process.exitCode = 1;
  });
}

module.exports = {
  runManualExport,
  normalizeOptions,
};
