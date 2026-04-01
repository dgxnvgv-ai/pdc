const stateUrl = "/api/state";
const startUrl = "/api/start";
const loginStartUrl = "/api/login/start";
const savePresetUrl = "/api/preset/save";
const deletePresetUrl = "/api/preset/delete";
const confirmUrl = "/api/confirm";
const resetUrl = "/api/reset";

const form = document.getElementById("exportForm");
const presetIdInput = document.getElementById("presetId");
const regionSelect = document.getElementById("region");
const startButton = document.getElementById("startButton");
const resetButton = document.getElementById("resetButton");
const confirmButton = document.getElementById("confirmButton");
const createStoreButton = document.getElementById("createStoreButton");
const createAndLoginButton = document.getElementById("createAndLoginButton");
const storeGrid = document.getElementById("storeGrid");
const selectedStoreName = document.getElementById("selectedStoreName");
const selectedStoreMeta = document.getElementById("selectedStoreMeta");
const statusBadge = document.getElementById("statusBadge");
const statusText = document.getElementById("statusText");
const phaseText = document.getElementById("phaseText");
const progressText = document.getElementById("progressText");
const promptCard = document.getElementById("promptCard");
const promptTitle = document.getElementById("promptTitle");
const promptMessage = document.getElementById("promptMessage");
const resultCard = document.getElementById("resultCard");
const resultTitle = document.getElementById("resultTitle");
const logOutput = document.getElementById("logOutput");

const resultRows = [
  {
    row: document.getElementById("resultRow1"),
    label: document.getElementById("resultLabel1"),
    value: document.getElementById("resultValue1"),
  },
  {
    row: document.getElementById("resultRow2"),
    label: document.getElementById("resultLabel2"),
    value: document.getElementById("resultValue2"),
  },
  {
    row: document.getElementById("resultRow3"),
    label: document.getElementById("resultLabel3"),
    value: document.getElementById("resultValue3"),
  },
  {
    row: document.getElementById("resultRow4"),
    label: document.getElementById("resultLabel4"),
    value: document.getElementById("resultValue4"),
  },
];

const newStoreInputs = {
  presetName: document.getElementById("newPresetName"),
  merchantAccountHint: document.getElementById("newMerchantAccountHint"),
  shopLabel: document.getElementById("newShopLabel"),
  profileKey: document.getElementById("newProfileKey"),
};

let initialized = false;
let selectedPresetId = "";
let currentPresets = [];
let lastPresetsSignature = "";
let storeDrafts = new Map();

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTime(value) {
  if (!value) {
    return "未记录";
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return String(value);
  }
  return parsed.toLocaleString("zh-CN", { hour12: false });
}

function buildPresetsSignature(presets) {
  return JSON.stringify(
    (presets || []).map((preset) => ({
      id: preset.id,
      presetName: preset.presetName,
      merchantAccountHint: preset.merchantAccountHint,
      shopLabel: preset.shopLabel,
      profileKey: preset.profileKey,
      lastLoginAt: preset.lastLoginAt,
      lastUsedAt: preset.lastUsedAt,
    }))
  );
}

function clonePresetDraft(preset) {
  return {
    presetName: preset.presetName || "",
    merchantAccountHint: preset.merchantAccountHint || "",
    shopLabel: preset.shopLabel || "",
    profileKey: preset.profileKey || "",
  };
}

function getNewStoreDraft() {
  return {
    presetName: newStoreInputs.presetName.value.trim(),
    merchantAccountHint: newStoreInputs.merchantAccountHint.value.trim(),
    shopLabel: newStoreInputs.shopLabel.value.trim(),
    profileKey: newStoreInputs.profileKey.value.trim(),
  };
}

function clearNewStoreDraft() {
  Object.values(newStoreInputs).forEach((input) => {
    input.value = "";
  });
}

function renderSiteOptions(options) {
  const selected = regionSelect.value;
  regionSelect.innerHTML = "";
  for (const option of options) {
    const element = document.createElement("option");
    element.value = option.value;
    element.textContent = option.label;
    regionSelect.appendChild(element);
  }
  if (selected) {
    regionSelect.value = selected;
  }
}

function setFormValues(defaults) {
  Object.entries(defaults).forEach(([key, value]) => {
    const input = form.elements.namedItem(key);
    if (!input) {
      return;
    }
    if (input instanceof HTMLInputElement && input.type === "checkbox") {
      input.checked = Boolean(value);
      return;
    }
    input.value = value;
  });
}

function collectPayload() {
  const formData = new FormData(form);
  const payload = Object.fromEntries(formData.entries());
  payload.headless = false;
  payload.rememberPreset = true;
  payload.dailyExport = true;

  if (!payload.presetId) {
    throw new Error("请先在上方店铺卡片里选择一个店铺。");
  }

  return payload;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
    },
    ...options,
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  return data;
}

function renderLogs(logs) {
  logOutput.textContent = logs.map((entry) => `[${entry.timestamp}] [${entry.level.toUpperCase()}] ${entry.message}`).join("\n");
  logOutput.scrollTop = logOutput.scrollHeight;
}

function renderResult(result) {
  if (!result) {
    resultCard.classList.add("hidden");
    for (const item of resultRows) {
      item.row.classList.add("hidden");
      item.label.textContent = "";
      item.value.textContent = "";
    }
    return;
  }

  resultCard.classList.remove("hidden");

  let title = "输出结果";
  let rows = [
    { label: "Manifest", value: result.manifestPath || "" },
    { label: "输出目录", value: result.outputDir || "" },
    { label: "关键指标 CSV", value: result.performanceMetricsCsvPath || "" },
  ];

  if (result.mode === "login_profile") {
    title = "登录环境";
    rows = [
      { label: "店铺名称", value: result.presetName || "" },
      { label: "登录档案目录", value: result.profileDir || "" },
      { label: "登录完成页", value: result.sellerUrl || "" },
    ];
  }

  if (result.mode === "product_card_export") {
    title = "商品卡表现输出";
    rows = [
      { label: "关键指标输出", value: result.performanceMetricsCsvPath || "" },
      { label: "逐日关键指标输出", value: result.dailyPerformanceMetricsCsvPath || "" },
      { label: "流量来源输出", value: result.trafficSourcesCsvPath || "" },
      { label: "列表导出输出", value: result.productCardListExportPath || "" },
    ];
  }

  resultTitle.textContent = title;
  for (let index = 0; index < resultRows.length; index += 1) {
    const item = resultRows[index];
    const row = rows[index];
    if (!row || !row.value) {
      item.row.classList.add("hidden");
      item.label.textContent = "";
      item.value.textContent = "";
      continue;
    }
    item.row.classList.remove("hidden");
    item.label.textContent = row.label;
    item.value.textContent = row.value;
  }
}

function syncStoreDrafts(presets) {
  const next = new Map();
  for (const preset of presets) {
    next.set(preset.id, clonePresetDraft(preset));
  }
  storeDrafts = next;
}

function renderSelectedStore(presets) {
  const selectedStore = (presets || []).find((preset) => preset.id === selectedPresetId) || null;
  presetIdInput.value = selectedStore?.id || "";

  if (!selectedStore) {
    selectedStoreName.textContent = "未选择店铺";
    selectedStoreMeta.textContent = "请先在上方店铺卡片里选择一个店铺用于抓取。";
    return;
  }

  selectedStoreName.textContent = selectedStore.presetName;
  selectedStoreMeta.textContent = [
    `登录备注：${selectedStore.merchantAccountHint || "未填写"}`,
    `店铺显示名：${selectedStore.shopLabel || "未填写"}`,
    `环境标识：${selectedStore.profileKey || "未填写"}`,
  ].join(" · ");
}

function applyStoreSelection(presetId, presets = []) {
  const exists = presets.some((preset) => preset.id === presetId);
  if (exists) {
    selectedPresetId = presetId;
  } else if (!selectedPresetId || !presets.some((preset) => preset.id === selectedPresetId)) {
    selectedPresetId = presets[0]?.id || "";
  }

  renderSelectedStore(presets);

  storeGrid.querySelectorAll(".store-card").forEach((card) => {
    const isSelected = card.dataset.presetId === selectedPresetId;
    card.classList.toggle("selected", isSelected);
    const badge = card.querySelector(".store-status");
    if (badge) {
      badge.textContent = isSelected ? "当前抓取店铺" : "已保存";
      badge.classList.toggle("active", isSelected);
    }
  });
}

function renderStoreCards(presets) {
  if (!presets.length) {
    storeGrid.innerHTML = '<div class="store-card"><p class="section-copy">还没有店铺。先在下方新增一个店铺，再登录保存环境。</p></div>';
    return;
  }

  storeGrid.innerHTML = presets
    .map((preset) => {
      const draft = storeDrafts.get(preset.id) || clonePresetDraft(preset);
      const isSelected = preset.id === selectedPresetId;
      return `
        <article class="store-card${isSelected ? " selected" : ""}" data-preset-id="${escapeHtml(preset.id)}">
          <div class="store-card-head">
            <div>
              <h3>${escapeHtml(preset.presetName)}</h3>
              <p>${escapeHtml(preset.merchantAccountHint || "未填写登录备注")}</p>
            </div>
            <div class="store-status${isSelected ? " active" : ""}">${isSelected ? "当前抓取店铺" : "已保存"}</div>
          </div>

          <div class="grid two">
            <label>
              <span>店铺名称</span>
              <input data-field="presetName" type="text" value="${escapeHtml(draft.presetName)}" />
            </label>
            <label>
              <span>登录备注</span>
              <input data-field="merchantAccountHint" type="text" value="${escapeHtml(draft.merchantAccountHint)}" />
            </label>
          </div>

          <div class="grid two">
            <label>
              <span>店铺显示名</span>
              <input data-field="shopLabel" type="text" value="${escapeHtml(draft.shopLabel)}" />
            </label>
            <label>
              <span>环境标识</span>
              <input data-field="profileKey" type="text" value="${escapeHtml(draft.profileKey)}" />
            </label>
          </div>

          <div class="store-meta">
            <div class="store-meta-item">
              <span>环境标识</span>
              <code>${escapeHtml(preset.profileKey || "未填写")}</code>
            </div>
            <div class="store-meta-item">
              <span>最近登录</span>
              <strong>${escapeHtml(formatTime(preset.lastLoginAt))}</strong>
            </div>
            <div class="store-meta-item">
              <span>最近使用</span>
              <strong>${escapeHtml(formatTime(preset.lastUsedAt))}</strong>
            </div>
            <div class="store-meta-item">
              <span>店铺 ID</span>
              <code>${escapeHtml(preset.id)}</code>
            </div>
          </div>

          <div class="store-card-actions">
            <button class="ghost" data-store-action="select" type="button">用于抓取</button>
            <button class="ghost" data-store-action="save" type="button">保存修改</button>
            <button class="primary" data-store-action="login" type="button">重新登录环境</button>
            <button class="danger" data-store-action="delete" type="button">删除店铺</button>
          </div>
        </article>
      `;
    })
    .join("");
}

function applyBusyState(isBusy) {
  startButton.disabled = isBusy;
  createStoreButton.disabled = isBusy;
  createAndLoginButton.disabled = isBusy;
  resetButton.disabled = isBusy;

  Array.from(form.elements).forEach((element) => {
    if (element instanceof HTMLButtonElement) {
      return;
    }
    element.disabled = isBusy;
  });

  Object.values(newStoreInputs).forEach((input) => {
    input.disabled = isBusy;
  });

  storeGrid.querySelectorAll("input, button").forEach((element) => {
    element.disabled = isBusy;
  });

  confirmButton.disabled = promptCard.classList.contains("hidden");
}

function renderState(state) {
  const presets = state.presets || [];
  currentPresets = presets;

  if (state.siteOptions) {
    renderSiteOptions(state.siteOptions);
  }

  if (!initialized && state.defaults) {
    setFormValues(state.defaults);
    selectedPresetId = state.defaults.presetId || presets[0]?.id || "";
    initialized = true;
  }

  const nextPresetsSignature = buildPresetsSignature(presets);
  if (nextPresetsSignature !== lastPresetsSignature) {
    syncStoreDrafts(presets);
    lastPresetsSignature = nextPresetsSignature;
    renderStoreCards(presets);
  }

  applyStoreSelection(selectedPresetId, presets);

  statusText.textContent = state.status || "idle";
  phaseText.textContent = state.phase || "idle";
  statusBadge.textContent = state.status === "running"
    ? "运行中"
    : state.status === "waiting"
      ? "等待确认"
      : state.status === "completed"
        ? "已完成"
        : state.status === "failed"
          ? "失败"
          : "空闲";
  statusBadge.dataset.state = state.status || "idle";

  if (state.progress?.currentLabel) {
    progressText.textContent = state.progress.currentLabel;
  } else {
    progressText.textContent = "-";
  }

  if (state.prompt?.message) {
    promptCard.classList.remove("hidden");
    promptTitle.textContent = state.prompt.details?.title || "需要人工确认";
    promptMessage.textContent = state.prompt.message;
  } else {
    promptCard.classList.add("hidden");
    promptTitle.textContent = "需要人工确认";
    promptMessage.textContent = "";
  }
  confirmButton.textContent = state.prompt?.details?.confirmLabel || "我已完成，继续";

  renderResult(state.result);
  renderLogs(state.logs || []);
  applyBusyState(Boolean(state.isRunning));
}

async function refreshState() {
  try {
    const state = await fetchJson(stateUrl, { method: "GET", headers: {} });
    renderState(state);
    return state;
  } catch (error) {
    logOutput.textContent = String(error);
    return null;
  }
}

async function saveStore(payload) {
  const data = await fetchJson(savePresetUrl, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (data.preset?.id) {
    selectedPresetId = data.preset.id;
  }
  if (data.state) {
    renderState(data.state);
  } else {
    await refreshState();
  }
  return data.preset;
}

async function startStoreLogin(payload) {
  const data = await fetchJson(loginStartUrl, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  renderState(data);
}

async function handleCreateStore(shouldLogin) {
  const draft = getNewStoreDraft();
  const savedPreset = await saveStore(draft);
  clearNewStoreDraft();
  if (shouldLogin && savedPreset) {
    await startStoreLogin({
      presetId: savedPreset.id,
      presetName: savedPreset.presetName,
      merchantAccountHint: savedPreset.merchantAccountHint,
      shopLabel: savedPreset.shopLabel,
      profileKey: savedPreset.profileKey,
      region: regionSelect.value || "PH",
    });
  }
}

async function handleSaveStore(presetId) {
  const draft = storeDrafts.get(presetId);
  if (!draft) {
    return;
  }
  await saveStore({
    presetId,
    ...draft,
  });
}

async function handleStoreLogin(presetId) {
  const draft = storeDrafts.get(presetId);
  if (!draft) {
    return;
  }
  const savedPreset = await saveStore({
    presetId,
    ...draft,
  });
  await startStoreLogin({
    presetId: savedPreset.id,
    presetName: savedPreset.presetName,
    merchantAccountHint: savedPreset.merchantAccountHint,
    shopLabel: savedPreset.shopLabel,
    profileKey: savedPreset.profileKey,
    region: regionSelect.value || "PH",
  });
}

async function handleDeleteStore(presetId) {
  const preset = (storeDrafts.has(presetId) && { presetName: storeDrafts.get(presetId).presetName }) || null;
  const confirmed = window.confirm(`确认删除店铺「${preset?.presetName || presetId}」吗？这只会删除店铺配置，不会自动删除浏览器环境目录。`);
  if (!confirmed) {
    return;
  }

  const data = await fetchJson(deletePresetUrl, {
    method: "POST",
    body: JSON.stringify({ presetId }),
  });

  if (selectedPresetId === presetId) {
    const presets = data.state?.presets || [];
    selectedPresetId = presets[0]?.id || "";
  }

  if (data.state) {
    renderState(data.state);
  } else {
    await refreshState();
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await fetchJson(startUrl, {
      method: "POST",
      body: JSON.stringify(collectPayload()),
    });
    await refreshState();
  } catch (error) {
    alert(String(error));
  }
});

createStoreButton.addEventListener("click", async () => {
  try {
    await handleCreateStore(false);
  } catch (error) {
    alert(String(error));
  }
});

createAndLoginButton.addEventListener("click", async () => {
  try {
    await handleCreateStore(true);
  } catch (error) {
    alert(String(error));
  }
});

storeGrid.addEventListener("input", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) {
    return;
  }
  const card = target.closest(".store-card");
  const field = target.dataset.field;
  if (!card || !field) {
    return;
  }
  const presetId = card.dataset.presetId;
  const draft = storeDrafts.get(presetId);
  if (!draft) {
    return;
  }
  draft[field] = target.value;
});

storeGrid.addEventListener("click", async (event) => {
  if (!(event.target instanceof Element)) {
    return;
  }
  const target = event.target.closest("button[data-store-action]");
  if (!(target instanceof HTMLButtonElement)) {
    return;
  }

  const card = target.closest(".store-card");
  if (!card) {
    return;
  }

  const presetId = card.dataset.presetId;
  const action = target.dataset.storeAction;

  try {
    if (action === "select") {
      applyStoreSelection(presetId, currentPresets);
      return;
    }
    if (action === "save") {
      await handleSaveStore(presetId);
      return;
    }
    if (action === "login") {
      await handleStoreLogin(presetId);
      return;
    }
    if (action === "delete") {
      await handleDeleteStore(presetId);
    }
  } catch (error) {
    alert(String(error));
  }
});

confirmButton.addEventListener("click", async () => {
  try {
    await fetchJson(confirmUrl, {
      method: "POST",
      body: JSON.stringify({ ok: true }),
    });
    await refreshState();
  } catch (error) {
    alert(String(error));
  }
});

resetButton.addEventListener("click", async () => {
  try {
    await fetchJson(resetUrl, {
      method: "POST",
      body: JSON.stringify({ ok: true }),
    });
    await refreshState();
  } catch (error) {
    alert(String(error));
  }
});

refreshState();
setInterval(refreshState, 1000);
