#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { chromium } = require("playwright");
const { runManualExport } = require("./manual_tiktok_shop_product_card_export");

const HOST = "127.0.0.1";
const PORT = 3212;
const UI_DIR = path.join(process.cwd(), "ui", "manual-tiktok-product-card");
const DATA_DIR = path.join(process.cwd(), "data");
const PRESETS_PATH = path.join(DATA_DIR, "tiktok-product-card-presets.json");
const LOCAL_PROFILE_ROOT = path.join(process.cwd(), ".playwright-profile", "tiktok-shop");
const LOGIN_URL = "https://seller.tiktokshopglobalselling.com/account/login";
const SELLER_HOME_URL = "https://seller.tiktokshopglobalselling.com/homepage";

const siteOptions = [
  { value: "PH", label: "PH / Philippines" },
  { value: "TH", label: "TH / Thailand" },
  { value: "VN", label: "VN / Vietnam" },
  { value: "MY", label: "MY / Malaysia" },
  { value: "SG", label: "SG / Singapore" },
];

const baseDefaults = {
  presetId: "",
  presetName: "",
  merchantAccountHint: "",
  region: "PH",
  shopLabel: "",
  productId: "",
  startDate: "",
  endDate: "",
  dailyExport: true,
  headless: false,
  rememberPreset: true,
};

const state = {
  status: "idle",
  phase: "idle",
  logs: [],
  prompt: null,
  progress: null,
  result: null,
  error: null,
  activeOptions: null,
  startedAt: null,
  finishedAt: null,
  runId: 0,
};

let activeRunPromise = null;
let pendingConfirmation = null;

function sanitizeSlug(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readPresetFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    appendLog("warn", `读取预设失败，已忽略损坏文件: ${String(error)}`);
    return [];
  }
}

function readPresets() {
  ensureDataDir();
  const localPresets = readPresetFile(PRESETS_PATH);
  if (localPresets !== null) {
    return localPresets;
  }
  return [];
}

function writePresets(presets) {
  ensureDataDir();
  fs.writeFileSync(PRESETS_PATH, `${JSON.stringify(presets, null, 2)}\n`, "utf8");
}

function sanitizePreset(preset) {
  return {
    id: preset.id,
    presetName: preset.presetName,
    profileKey: preset.profileKey,
    merchantAccountHint: preset.merchantAccountHint,
    shopLabel: preset.shopLabel,
    lastLoginAt: preset.lastLoginAt,
    lastUsedAt: preset.lastUsedAt,
  };
}

function formatLocalDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function buildDefaults(presets = readPresets().map(sanitizePreset)) {
  const firstPreset = presets[0] || null;
  return {
    ...baseDefaults,
    presetId: firstPreset?.id || "",
    presetName: firstPreset?.presetName || "",
    merchantAccountHint: firstPreset?.merchantAccountHint || "",
    shopLabel: firstPreset?.shopLabel || "",
  };
}

function buildPresetId(input) {
  return String(input || "")
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

function findPresetById(presetId) {
  return readPresets().find((item) => item.id === presetId) || null;
}

function resolveProfileDir(profileKey, { preferExisting = true } = {}) {
  const localProfile = path.join(LOCAL_PROFILE_ROOT, profileKey);
  if (preferExisting && fs.existsSync(localProfile)) {
    return localProfile;
  }
  return localProfile;
}

function buildPresetRecord(rawPreset = {}, currentPreset = null) {
  const presetName = String(rawPreset.presetName || currentPreset?.presetName || "").trim();
  if (!presetName) {
    throw new Error("请填写店铺名称。");
  }

  const merchantAccountHint = String(
    rawPreset.merchantAccountHint || currentPreset?.merchantAccountHint || presetName
  ).trim();
  const shopLabel = String(rawPreset.shopLabel || currentPreset?.shopLabel || "").trim();
  const profileKey = sanitizeSlug(
    rawPreset.profileKey
      ? String(rawPreset.profileKey)
      : (currentPreset?.profileKey || `${presetName}_${merchantAccountHint}_${shopLabel || "default"}`)
  ) || "default";

  return {
    ...(currentPreset || {}),
    id: buildPresetId(presetName),
    presetName,
    merchantAccountHint,
    shopLabel,
    profileKey,
  };
}

function moveProfileDirIfNeeded(previousProfileKey, nextProfileKey) {
  if (!previousProfileKey || previousProfileKey === nextProfileKey) {
    return;
  }

  const previousDir = resolveProfileDir(previousProfileKey);
  const nextDir = path.join(path.dirname(previousDir), nextProfileKey);
  if (!fs.existsSync(previousDir)) {
    return;
  }
  if (fs.existsSync(nextDir)) {
    throw new Error(`目标店铺环境已存在：${nextProfileKey}`);
  }

  fs.mkdirSync(path.dirname(nextDir), { recursive: true });
  fs.renameSync(previousDir, nextDir);
}

function savePreset(rawPreset = {}) {
  const presetId = rawPreset.presetId ? String(rawPreset.presetId) : "";
  const presets = readPresets();
  const currentIndex = presetId ? presets.findIndex((item) => item.id === presetId) : -1;
  const currentPreset = currentIndex >= 0 ? presets[currentIndex] : null;

  if (presetId && !currentPreset) {
    throw new Error("未找到要修改的店铺。");
  }

  const nextPreset = buildPresetRecord(rawPreset, currentPreset);
  if (presets.some((item) => item.id === nextPreset.id && item.id !== presetId)) {
    throw new Error(`店铺名称已存在：${nextPreset.presetName}`);
  }
  if (presets.some((item) => item.profileKey === nextPreset.profileKey && item.id !== presetId)) {
    throw new Error(`店铺环境标识已被占用：${nextPreset.profileKey}`);
  }

  moveProfileDirIfNeeded(currentPreset?.profileKey, nextPreset.profileKey);

  if (currentIndex >= 0) {
    presets.splice(currentIndex, 1, nextPreset);
  } else {
    presets.unshift(nextPreset);
  }

  writePresets(presets);
  return nextPreset;
}

function deletePreset(presetId) {
  const normalizedId = String(presetId || "");
  if (!normalizedId) {
    throw new Error("缺少店铺 ID。");
  }

  const presets = readPresets();
  const index = presets.findIndex((item) => item.id === normalizedId);
  if (index < 0) {
    throw new Error("未找到要删除的店铺。");
  }

  const [removed] = presets.splice(index, 1);
  writePresets(presets);
  return removed;
}

function mergePresetOptions(rawOptions = {}) {
  const selectedPreset = rawOptions.presetId ? findPresetById(rawOptions.presetId) : null;
  const mergedOptions = {
    ...baseDefaults,
    ...rawOptions,
  };

  if (selectedPreset) {
    for (const key of ["presetName", "profileKey", "merchantAccountHint", "shopLabel"]) {
      if ((rawOptions[key] === undefined || rawOptions[key] === "") && selectedPreset[key]) {
        mergedOptions[key] = selectedPreset[key];
      }
    }
  }

  delete mergedOptions.id;
  delete mergedOptions.lastUsedAt;
  delete mergedOptions.lastLoginAt;
  delete mergedOptions.presetId;
  return mergedOptions;
}

function resolveStoreProfile(rawOptions = {}) {
  const mergedOptions = mergePresetOptions(rawOptions);
  const presetName = String(mergedOptions.presetName || "").trim();
  const merchantAccountHint = String(mergedOptions.merchantAccountHint || presetName || "目标账号").trim();
  const shopLabel = String(mergedOptions.shopLabel || "").trim();
  const region = String(mergedOptions.region || baseDefaults.region || "PH").trim().toUpperCase();

  if (!presetName) {
    throw new Error("请先填写店铺分类名称，再创建登录环境。");
  }

  const profileKey = sanitizeSlug(
    mergedOptions.profileKey
      ? String(mergedOptions.profileKey)
      : (presetName || `${merchantAccountHint}_${region}_${shopLabel || "default"}`)
  ) || "default";

  return {
    ...mergedOptions,
    presetId: buildPresetId(presetName),
    presetName,
    merchantAccountHint,
    shopLabel,
    region,
    profileKey,
    profileDir: resolveProfileDir(profileKey),
  };
}

function nowIso() {
  return new Date().toISOString();
}

function appendLog(level, message) {
  const entry = {
    timestamp: nowIso(),
    level,
    message: String(message),
  };
  state.logs.push(entry);
  if (state.logs.length > 600) {
    state.logs.splice(0, state.logs.length - 600);
  }
  const prefix = `[${entry.timestamp}] [${level.toUpperCase()}]`;
  if (level === "error") {
    console.error(prefix, entry.message);
    return;
  }
  if (level === "warn") {
    console.warn(prefix, entry.message);
    return;
  }
  console.log(prefix, entry.message);
}

function resetState() {
  state.status = "idle";
  state.phase = "idle";
  state.logs = [];
  state.prompt = null;
  state.progress = null;
  state.result = null;
  state.error = null;
  state.activeOptions = null;
  state.startedAt = null;
  state.finishedAt = null;
}

function snapshotState() {
  const presets = readPresets().map(sanitizePreset);
  return {
    defaults: buildDefaults(presets),
    siteOptions,
    presets,
    status: state.status,
    phase: state.phase,
    logs: state.logs,
    prompt: state.prompt,
    progress: state.progress,
    result: state.result,
    error: state.error,
    activeOptions: state.activeOptions,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    runId: state.runId,
    isRunning: Boolean(activeRunPromise),
  };
}

function setPhase(phase, extra = {}) {
  state.phase = phase;
  if (phase === "waiting_for_login") {
    state.status = "waiting";
  } else if (["exporting", "launching_browser", "resolving_context", "launching_login", "verifying_login"].includes(phase)) {
    state.status = "running";
  } else if (phase === "completed") {
    state.status = "completed";
  } else if (phase === "failed") {
    state.status = "failed";
  }
  if (extra.progress) {
    state.progress = extra.progress;
  }
}

async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const bodyText = Buffer.concat(chunks).toString("utf8");
  return bodyText ? JSON.parse(bodyText) : {};
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function sendText(res, statusCode, payload, contentType) {
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function contentTypeFor(filePath) {
  if (filePath.endsWith(".html")) {
    return "text/html; charset=utf-8";
  }
  if (filePath.endsWith(".css")) {
    return "text/css; charset=utf-8";
  }
  if (filePath.endsWith(".js")) {
    return "application/javascript; charset=utf-8";
  }
  return "text/plain; charset=utf-8";
}

function serveStatic(res, pathname) {
  const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const absolutePath = path.join(UI_DIR, relativePath);
  if (!absolutePath.startsWith(UI_DIR)) {
    sendText(res, 403, "Forbidden", "text/plain; charset=utf-8");
    return;
  }
  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
    sendText(res, 404, "Not found", "text/plain; charset=utf-8");
    return;
  }
  sendText(res, 200, fs.readFileSync(absolutePath), contentTypeFor(absolutePath));
}

function beginTask(activeOptions, phase, message) {
  resetState();
  state.status = "running";
  state.phase = phase;
  state.runId += 1;
  state.startedAt = nowIso();
  state.activeOptions = activeOptions;
  appendLog("info", message);
}

function waitForUiConfirmation(message, details = {}) {
  state.status = "waiting";
  state.prompt = {
    id: state.runId,
    message,
    details,
  };
  appendLog("info", "界面等待人工确认。");
  return new Promise((resolve) => {
    pendingConfirmation = { resolve, runId: state.runId };
  });
}

function startRun(rawOptions) {
  if (activeRunPromise) {
    throw new Error("已有任务在运行");
  }

  const mergedOptions = mergePresetOptions(rawOptions);
  beginTask(mergedOptions, "starting", "已接收商品卡表现抓取任务，准备启动浏览器。");

  const hooks = {
    log(level, message) {
      appendLog(level, message);
    },
    setPhase(phase, extra) {
      setPhase(phase, extra);
    },
    setProgress(progress) {
      state.progress = progress;
    },
    awaitUserConfirmation(message, details = {}) {
      return waitForUiConfirmation(message, details);
    },
  };

  activeRunPromise = runManualExport(state.activeOptions, hooks)
    .then((result) => {
      state.status = "completed";
      state.phase = "completed";
      state.result = {
        mode: "product_card_export",
        ...result,
      };
      state.finishedAt = nowIso();
      state.prompt = null;
      state.progress = null;
      if (mergedOptions.rememberPreset !== false) {
        const presetName = String(mergedOptions.presetName || result.options.presetName || result.options.merchantAccountHint || "default-account");
        writePresets(
          (() => {
            const presets = readPresets();
            const id = buildPresetId(presetName);
            const next = {
              id,
              presetName,
              profileKey: result.options.profileKey,
              merchantAccountHint: result.options.merchantAccountHint,
              shopLabel: result.options.shopLabel,
              lastUsedAt: nowIso(),
              lastLoginAt: findPresetById(id)?.lastLoginAt || undefined,
            };
            const index = presets.findIndex((item) => item.id === id);
            if (index >= 0) {
              presets.splice(index, 1, { ...presets[index], ...next });
            } else {
              presets.unshift(next);
            }
            return presets;
          })()
        );
      }
      appendLog("info", "商品卡表现任务已完成。");
    })
    .catch((error) => {
      state.status = "failed";
      state.phase = "failed";
      state.error = String(error instanceof Error ? error.stack || error.message : error);
      state.finishedAt = nowIso();
      state.prompt = null;
      appendLog("error", state.error);
    })
    .finally(() => {
      activeRunPromise = null;
      pendingConfirmation = null;
    });
}

function startLoginProfile(rawOptions) {
  if (activeRunPromise) {
    throw new Error("已有任务在运行");
  }

  const profile = resolveStoreProfile(rawOptions);
  fs.mkdirSync(profile.profileDir, { recursive: true });

  beginTask(profile, "launching_login", `准备为店铺「${profile.presetName}」创建或更新登录环境。`);
  appendLog("info", `登录档案目录: ${profile.profileDir}`);

  activeRunPromise = (async () => {
    let context;
    try {
      context = await chromium.launchPersistentContext(profile.profileDir, {
        headless: false,
        viewport: { width: 1440, height: 960 },
      });

      const page = context.pages()[0] || await context.newPage();
      appendLog("info", "浏览器已打开，请在官方登录页填写账号、密码和验证码。");
      await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});

      await waitForUiConfirmation(
        [
          `店铺分类：${profile.presetName}`,
          `登录账号备注：${profile.merchantAccountHint}`,
          "请在弹出的浏览器里完成以下动作：",
          "1. 在 TikTok 官方登录页填写账号和密码并完成验证",
          "2. 登录成功后，如账号下有多个店铺，切到这次要保存的店铺后台",
          "3. 确认店铺后台已正常打开后，再回到这里点击确认",
        ].join("\n"),
        {
          type: "store_login_setup",
          title: "登录店铺",
          confirmLabel: "登录已完成，保存环境",
        }
      );

      state.status = "running";
      state.phase = "verifying_login";
      appendLog("info", "正在校验登录结果并保存环境。");

      if (page.url().includes("/account/login")) {
        await page.goto(SELLER_HOME_URL, { waitUntil: "domcontentloaded" }).catch(() => {});
        await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
      }

      if (page.url().includes("/account/login")) {
        throw new Error("当前浏览器仍停留在登录页，登录状态还没有保存成功。");
      }

      const loginTime = nowIso();
      const presets = readPresets();
      const next = {
        id: profile.presetId,
        presetName: profile.presetName,
        profileKey: profile.profileKey,
        merchantAccountHint: profile.merchantAccountHint,
        shopLabel: profile.shopLabel,
        lastLoginAt: loginTime,
        lastUsedAt: loginTime,
      };
      const index = presets.findIndex((item) => item.id === profile.presetId);
      if (index >= 0) {
        presets.splice(index, 1, { ...presets[index], ...next });
      } else {
        presets.unshift(next);
      }
      writePresets(presets);

      state.status = "completed";
      state.phase = "completed";
      state.result = {
        mode: "login_profile",
        presetName: profile.presetName,
        merchantAccountHint: profile.merchantAccountHint,
        shopLabel: profile.shopLabel,
        profileDir: profile.profileDir,
        sellerUrl: page.url(),
      };
      state.finishedAt = loginTime;
      state.prompt = null;
      appendLog("info", `店铺「${profile.presetName}」的登录环境已保存。`);
    } catch (error) {
      state.status = "failed";
      state.phase = "failed";
      state.error = String(error instanceof Error ? error.stack || error.message : error);
      state.finishedAt = nowIso();
      state.prompt = null;
      appendLog("error", state.error);
    } finally {
      if (context) {
        await context.close();
      }
      activeRunPromise = null;
      pendingConfirmation = null;
    }
  })();
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  try {
    if (req.method === "GET" && requestUrl.pathname === "/api/state") {
      sendJson(res, 200, snapshotState());
      return;
    }

    if (req.method === "GET" && requestUrl.pathname === "/favicon.ico") {
      sendText(res, 204, "", "image/x-icon");
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/start") {
      const body = await readRequestBody(req);
      if (activeRunPromise) {
        sendJson(res, 409, { error: "已有任务在运行" });
        return;
      }
      try {
        startRun(body || {});
      } catch (error) {
        sendJson(res, 400, { error: String(error instanceof Error ? error.message : error) });
        return;
      }
      sendJson(res, 200, snapshotState());
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/login/start") {
      const body = await readRequestBody(req);
      if (activeRunPromise) {
        sendJson(res, 409, { error: "已有任务在运行" });
        return;
      }
      try {
        startLoginProfile(body || {});
      } catch (error) {
        sendJson(res, 400, { error: String(error instanceof Error ? error.message : error) });
        return;
      }
      sendJson(res, 200, snapshotState());
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/confirm") {
      if (!pendingConfirmation || !state.prompt) {
        sendJson(res, 400, { error: "当前没有等待确认的步骤" });
        return;
      }
      const current = pendingConfirmation;
      pendingConfirmation = null;
      state.prompt = null;
      state.status = "running";
      appendLog("info", "收到人工确认，继续执行。");
      current.resolve();
      sendJson(res, 200, snapshotState());
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/reset") {
      if (activeRunPromise) {
        sendJson(res, 409, { error: "任务运行中，不能重置" });
        return;
      }
      resetState();
      sendJson(res, 200, snapshotState());
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/preset/save") {
      const body = await readRequestBody(req);
      try {
        const preset = savePreset(body || {});
        sendJson(res, 200, { preset: sanitizePreset(preset), state: snapshotState() });
      } catch (error) {
        sendJson(res, 400, { error: String(error instanceof Error ? error.message : error) });
      }
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/preset/delete") {
      const body = await readRequestBody(req);
      try {
        const preset = deletePreset(body?.presetId);
        sendJson(res, 200, { preset: sanitizePreset(preset), state: snapshotState() });
      } catch (error) {
        sendJson(res, 400, { error: String(error instanceof Error ? error.message : error) });
      }
      return;
    }

    if (req.method === "GET") {
      serveStatic(res, requestUrl.pathname);
      return;
    }

    sendText(res, 404, "Not found", "text/plain; charset=utf-8");
  } catch (error) {
    sendJson(res, 500, { error: String(error instanceof Error ? error.stack || error.message : error) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`TikTok product card UI server running at http://${HOST}:${PORT}`);
});
