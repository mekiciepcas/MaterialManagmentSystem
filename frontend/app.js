const views = document.querySelectorAll('.view');
const navButtons = document.querySelectorAll('.nav button');

const STORAGE = {
  apiBase: 'mms_api_base',
  token: 'mms_auth_token',
  user: 'mms_auth_user',
};

function getDefaultApiBase() {
  const { protocol, hostname, origin } = window.location;
  const isLocalhost = !hostname || hostname === 'localhost' || hostname === '127.0.0.1';

  // HTTPS altında en güvenlisi aynı origin'den /api kullanmaktır.
  if (protocol === 'https:') {
    return `${origin}/api`;
  }

  if (isLocalhost) {
    return 'http://localhost:4000/api';
  }
  return `http://${hostname}:4000/api`;
}

function loadApiBase() {
  const stored = (localStorage.getItem(STORAGE.apiBase) || '').trim();
  if (stored) {
    const normalized = stored.replace(/\/+$/, '');
    // HTTPS sayfada HTTP API çağrısı mixed-content ile engellenir.
    if (window.location.protocol === 'https:' && normalized.startsWith('http://')) {
      const fallback = getDefaultApiBase();
      localStorage.setItem(STORAGE.apiBase, fallback);
      return fallback;
    }
    return normalized;
  }
  return getDefaultApiBase();
}

let apiBase = loadApiBase();
let authToken = localStorage.getItem(STORAGE.token) || null;
let authUser = (() => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE.user) || 'null');
  } catch (err) {
    return null;
  }
})();

let currentStream = null;
let barcodeDetector = null;
let scanLoopTimer = null;
let html5QrScanner = null;
let catalogQrScanner = null;
let activeScannerEngine = null;
let lastDetectedCode = null;
let lastDetectedAt = 0;
let pendingScanPayload = null;
let revisionModalContext = null;
let revisionQrScanner = null;
let deviceQrScanner = null;

let partsCache = [];
let selectedProjectId = null;
let selectedDeviceId = null;
let projectIdForDeviceModal = null;
let editProjectId = null;
let editDeviceId = null;
let scanProjectId = null;
let scanDevice = null;
let deviceModelsCache = [];
let scanProjectsCache = [];
let scanDevicesCache = [];
const projectDevicesCache = new Map();
const expandedProjectIds = new Set();

const MM_TO_PX = 12;
// Avery L6009: 45.7 x 21.2 mm, 4 sütun x 12 satır, A4 (210 x 297 mm)
// Geometri, kullanıcı tarafından paylaşılan ölçü PDF’ine göre kalibre edilmiştir.
const FIXED_L6009 = {
  page: {
    width: 210,
    height: 297,
    left: 9,
    top: 20,
    right: 9,
  },
  label: {
    width: 45.7,
    height: 21.2,
    cols: 4,
    rows: 12,
    // 4 sütun için yaklaşık eşit boşluk: (210 - left - right - 4*45.7) / 3 ≈ 3.07mm
    colGap: 3.07,
    // 12 satır için sayfa yüksekliğine oturacak şekilde ortalama aralık: ≈ 2.06mm
    rowGap: 2.06,
  },
  blocks: {
    // Etiket içinde metin bloğu (sol taraf)
    text: { x: 1.5, y: 1.5, width: 28, height: 18 },
    // Etiket içinde QR bloğu (sağ taraf)
    qr: { x: 31.5, y: 2.5, width: 13, height: 13 },
  },
};

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function mmToPx(mm) {
  return mm * MM_TO_PX;
}

function pxToMm(px) {
  return px / MM_TO_PX;
}

function showView(viewId) {
  views.forEach((v) => v.classList.remove('active'));
  const el = document.getElementById(`view-${viewId}`);
  if (el) el.classList.add('active');
  navButtons.forEach((btn) => btn.classList.toggle('active', btn.getAttribute('data-view') === viewId));
  if (viewId !== 'scan' && isScannerRunning()) {
    stopCamera();
    const startBtn = document.getElementById('start-scan');
    const stopBtn = document.getElementById('stop-scan');
    if (startBtn && stopBtn) {
      startBtn.disabled = !hasScanContext();
      stopBtn.disabled = true;
    }
  }
}

function setApiStatus(text, ok = false) {
  const badge = document.getElementById('api-status-badge');
  if (!badge) return;
  badge.textContent = text;
  badge.style.color = ok ? '#22c55e' : '#fca5a5';
}

function formatMoney(value) {
  return new Intl.NumberFormat('tr-TR', {
    style: 'currency',
    currency: 'TRY',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value || 0));
}

function formatPercent(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '-';
  return `%${Number(value).toFixed(2)}`;
}

function riskBadge(riskLevel) {
  const risk = riskLevel || 'UNSPECIFIED';
  return `<span class="risk-badge risk-${risk.toLowerCase()}">${risk}</span>`;
}

function toNumber(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function getUiRiskLevelByMargin(profitMargin) {
  const margin = toNumber(profitMargin, Number.NaN);
  if (Number.isNaN(margin)) return 'UNSPECIFIED';
  if (margin < 40) return 'RED';
  if (margin <= 60) return 'BLUE';
  return 'GREEN';
}

function riskBadgeByMargin(profitMargin) {
  const uiRisk = getUiRiskLevelByMargin(profitMargin);
  return `<span class="risk-badge risk-${uiRisk.toLowerCase()}">${uiRisk}</span>`;
}

function debounce(fn, waitMs = 300) {
  let timer = null;
  return (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), waitMs);
  };
}

function setupBrandLogos() {
  const logos = [document.getElementById('header-logo'), document.getElementById('login-logo')].filter(Boolean);
  const candidates = ['/EPC_logo1.png', './EPC_logo1.png', 'EPC_logo1.png', '../EPC_logo1.png'];
  logos.forEach((logoEl) => {
    let index = 0;
    logoEl.src = candidates[index];
    logoEl.addEventListener('error', () => {
      index += 1;
      if (index < candidates.length) logoEl.src = candidates[index];
      else logoEl.style.display = 'none';
    });
  });
}

function getRevisionNote() {
  return document.getElementById('revision-note-input')?.value?.trim() || '';
}

function getDepoMode() {
  const radio = document.querySelector('input[name="depo-scan-mode"]:checked');
  const val = radio?.value || 'REVIZESIZ';
  return String(val).trim().toUpperCase();
}

function isDepoRevizesizMode() {
  return authUser?.role === 'DEPO' && getDepoMode() === 'REVIZESIZ';
}

function clearRevisionNote() {
  const noteEl = document.getElementById('revision-note-input');
  if (noteEl) noteEl.value = '';
}

let operationNoteResolve = null;

function showOperationNoteModal(title = 'Revizyon Notu', message = 'Bu işlem için revizyon notu zorunludur.') {
  if (typeof isDepoRevizesizMode === 'function' && isDepoRevizesizMode()) {
    return Promise.resolve(null);
  }
  const titleEl = document.getElementById('operation-note-modal-title');
  const msgEl = document.getElementById('operation-note-modal-message');
  const inputEl = document.getElementById('operation-note-input');
  const reasonEl = document.getElementById('operation-reason-input');
  const modal = document.getElementById('operation-note-modal');
  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  if (inputEl) inputEl.value = '';
  if (reasonEl) reasonEl.value = '';
  if (modal) modal.classList.remove('hidden');
  if (inputEl) inputEl.focus();
  return new Promise((resolve) => {
    operationNoteResolve = resolve;
  });
}

function getOperationNoteWithReason() {
  const reasonEl = document.getElementById('operation-reason-input');
  const noteEl = document.getElementById('operation-note-input');
  const reason = reasonEl?.value?.trim() || '';
  const note = noteEl?.value?.trim() || '';
  if (!reason && !note) return null;
  return JSON.stringify({ reason: reason || null, note: note || null });
}

function closeOperationNoteModal(result) {
  document.getElementById('operation-note-modal')?.classList.add('hidden');
  if (operationNoteResolve) {
    operationNoteResolve(result);
    operationNoteResolve = null;
  }
}

function openRevisionModal(context) {
  revisionModalContext = context;
  const infoEl = document.getElementById('revision-modal-info');
  const oldQrInput = document.getElementById('revision-modal-old-qr');
  const newQrInput = document.getElementById('revision-modal-new-qr');
  const noteEl = document.getElementById('revision-note-input');
  if (infoEl) {
    infoEl.textContent = `${context.partCode || '-'} - ${context.partName || '-'} | Mevcut adet: ${
      context.quantity ?? '-'
    }`;
  }
  if (oldQrInput) oldQrInput.value = context.qrCodeId || '';
  if (newQrInput) newQrInput.value = '';
  if (noteEl) noteEl.value = '';
  document.getElementById('revision-modal')?.classList.remove('hidden');
}

function closeRevisionModal() {
  document.getElementById('revision-modal')?.classList.add('hidden');
  revisionModalContext = null;
}

function requireRole(...roles) {
  return Boolean(authUser?.role && roles.includes(authUser.role));
}

function updateRoleBasedUI() {
  const isArgeOrAdmin = requireRole('ARGE', 'ADMIN');
  const openProjectModalBtn = document.getElementById('open-project-modal-btn');
  const projectModalSaveBtn = document.getElementById('project-modal-save-btn');
  const projectDeviceModalSaveBtn = document.getElementById('project-device-modal-save-btn');
  const dashboardBtn = document.querySelector('.nav button[data-view="dashboard"]');
  const depoModeWrap = document.getElementById('depo-mode-wrap');
  if (openProjectModalBtn) openProjectModalBtn.disabled = !isArgeOrAdmin;
  if (projectModalSaveBtn) projectModalSaveBtn.disabled = !isArgeOrAdmin;
  if (projectDeviceModalSaveBtn) projectDeviceModalSaveBtn.disabled = !isArgeOrAdmin;
  if (dashboardBtn && !requireRole('ADMIN')) dashboardBtn.title = 'Dashboard sadece ADMIN rolüne açıktır.';
  if (dashboardBtn && requireRole('ADMIN')) dashboardBtn.title = '';
  if (depoModeWrap) depoModeWrap.classList.toggle('hidden', authUser?.role !== 'DEPO');
  updateExcelImportWrapVisibility();
  applyDashboardVisibilityByRole();
}

function updateExcelImportWrapVisibility() {
  const wrap = document.getElementById('excel-import-wrap');
  if (!wrap) return;
  const show = authUser?.role === 'DEPO' && getDepoMode() === 'REVIZESIZ';
  wrap.classList.toggle('hidden', !show);
}

function applyDashboardVisibilityByRole() {
  const dashboardView = document.getElementById('view-dashboard');
  const lockOverlay = document.getElementById('dashboard-lock-overlay');
  if (!dashboardView || !lockOverlay) return;
  const isAdmin = requireRole('ADMIN');
  dashboardView.classList.toggle('dashboard-locked', !isAdmin);
  lockOverlay.classList.toggle('hidden', isAdmin);
}

function getSignedQuantity(row) {
  const qty = Number(row.quantity || 0);
  return row.operationType === 'UNMOUNT' ? -qty : row.operationType === 'MOUNT' ? qty : 0;
}

function formatOperationType(op) {
  const code = String(op || '').toUpperCase();
  if (code === 'MOUNT') return 'Montaj';
  if (code === 'UNMOUNT') return 'Sökme';
  if (code === 'REWORK') return 'Revizyon';
  return op || '-';
}

function aggregateDevicePartRows(rows) {
  const map = new Map();
  (rows || []).forEach((row) => {
    const key = row.partId || row.qrCodeId || row.partCode;
    if (!map.has(key)) {
      map.set(key, {
        partId: row.partId,
        partCode: row.partCode,
        partStockCode: row.partStockCode,
        partName: row.partName,
        qrCodeId: row.qrCodeId,
        quantity: 0,
        lineCost: 0,
        operationType: row.operationType,
        usedBy: row.usedBy || '-',
        usedAt: row.usedAt,
        eventCount: 0,
        hasNonMount: false,
        hasRevision: false,
      });
    }
    const item = map.get(key);
    item.eventCount += 1;
    if (row.operationType && row.operationType !== 'MOUNT') {
      item.hasNonMount = true;
    }
    if (row.isRevision === true) {
      item.hasRevision = true;
    }
    item.quantity += getSignedQuantity(row);
    item.lineCost += Number(row.lineCost || 0);
    const itemTime = item.usedAt ? new Date(item.usedAt).getTime() : 0;
    const rowTime = row.usedAt ? new Date(row.usedAt).getTime() : 0;
    if (rowTime >= itemTime) {
      item.operationType = row.operationType;
      item.usedBy = row.usedBy || '-';
      item.usedAt = row.usedAt;
    }
  });

  return [...map.values()]
    .map((item) => {
      const { eventCount, hasNonMount, hasRevision, ...rest } = item;
      const displayStatus =
        hasRevision === true
          ? 'REVIZE'
          : 'REVIZESIZ';
      return { ...rest, displayStatus };
    })
    .filter((x) => Number(x.quantity) > 0)
    .sort((a, b) => (a.partCode || '').localeCompare(b.partCode || '', 'tr'));
}

function aggregateProjectDevicesByModel(rows) {
  const map = new Map();
  (rows || []).forEach((row) => {
    const key = row.deviceModelId || `${row.deviceModelCode || ''}:${row.deviceModelName || ''}`;
    if (!map.has(key)) {
      map.set(key, {
        deviceModelId: row.deviceModelId || null,
        deviceModelCode: row.deviceModelCode || '-',
        deviceModelName: row.deviceModelName || '-',
        quantity: 0,
        devices: [],
        firstDevice: row,
      });
    }
    const item = map.get(key);
    item.quantity += 1;
    item.devices.push(row);
  });
  return [...map.values()].sort((a, b) => (a.deviceModelCode || '').localeCompare(b.deviceModelCode || '', 'tr'));
}

function getActionPermissions() {
  const role = authUser?.role;
  if (role === 'ARGE') {
    // ARGE: tarama ekranında sadece görüntüleme
    return {
      canIncrement: false,
      canDecrement: false,
      canRemove: false,
      canReplace: false,
      canRework: false,
    };
  }
  // DEPO, URETIM, TEST, ADMIN ve diğerleri: tüm işlemler serbest; detaylı kısıtlar backend tarafından uygulanır.
  return {
    canIncrement: true,
    canDecrement: true,
    canRemove: true,
    canReplace: true,
    canRework: true,
  };
}

async function apiRequest(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;

  try {
    const response = await fetch(`${apiBase}${path}`, { ...options, headers });
    const data = await response.json().catch(() => null);

    if (response.status === 401) {
      logout(false);
      throw new Error('Oturum süresi doldu. Lütfen tekrar giriş yapın.');
    }

    if (!response.ok) {
      const message = data?.error?.message || `İstek başarısız (${response.status})`;
      const err = new Error(message);
      err.code = data?.error?.code;
      err.data = data;
      throw err;
    }
    return data;
  } catch (err) {
    if (err.name === 'TypeError') throw new Error(`API erişilemiyor. URL: ${apiBase}`);
    throw err;
  }
}

async function checkHealth() {
  try {
    await fetch(`${apiBase}/health`);
    setApiStatus('API: bağlı', true);
    return true;
  } catch (err) {
    setApiStatus(`API: bağlantı yok (${err.message})`, false);
    return false;
  }
}

async function login() {
  const username = document.getElementById('login-username').value.trim();
  const password = document.getElementById('login-password').value;
  const errEl = document.getElementById('login-error');
  errEl.textContent = '';

  if (!username || !password) {
    errEl.textContent = 'Kullanıcı adı ve şifre zorunludur.';
    return;
  }

  try {
    const response = await fetch(`${apiBase}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(data?.error?.message || 'Giriş başarısız.');
    }

    authToken = data.token;
    authUser = data.user;
    localStorage.setItem(STORAGE.token, authToken);
    localStorage.setItem(STORAGE.user, JSON.stringify(authUser));
    await bootstrapApp();
  } catch (err) {
    errEl.textContent = err.message;
  }
}

function logout(showMessage = true) {
  authToken = null;
  authUser = null;
  localStorage.removeItem(STORAGE.token);
  localStorage.removeItem(STORAGE.user);
  document.getElementById('auth-screen').classList.remove('hidden');
  document.getElementById('app-root').classList.add('hidden');
  document.getElementById('session-box').classList.add('hidden');
  if (showMessage) alert('Çıkış yapıldı.');
}

function applySessionUI() {
  const authScreen = document.getElementById('auth-screen');
  const appRoot = document.getElementById('app-root');
  const sessionBox = document.getElementById('session-box');
  const sessionUser = document.getElementById('session-user');

  if (!authToken || !authUser) {
    authScreen.classList.remove('hidden');
    appRoot.classList.add('hidden');
    sessionBox.classList.add('hidden');
    return;
  }

  authScreen.classList.add('hidden');
  appRoot.classList.remove('hidden');
  sessionBox.classList.remove('hidden');
  sessionUser.textContent = `${authUser.fullName} (${authUser.role})`;
  updateRoleBasedUI();
  applyDashboardVisibilityByRole();
}

function setupYearSelector() {
  const yearSelect = document.getElementById('dashboard-year-select');
  yearSelect.innerHTML = '';
  const nowYear = new Date().getFullYear();
  for (let y = nowYear; y >= nowYear - 7; y -= 1) {
    const opt = document.createElement('option');
    opt.value = String(y);
    opt.textContent = String(y);
    yearSelect.appendChild(opt);
  }
  yearSelect.value = String(nowYear);
}

async function loadDashboardFinanceTable() {
  const search = document.getElementById('dashboard-search').value.trim();
  const selectedUiRisk = document.getElementById('dashboard-risk-filter').value;
  const bodyEl = document.getElementById('dashboard-finance-body');
  bodyEl.innerHTML = '';

  const params = new URLSearchParams({ pageSize: '200' });
  const data = await apiRequest(`/projects?${params.toString()}`);
  const normalizedSearch = search.toLowerCase();
  const filteredItems = (data.items || []).filter((item) => {
    const text = `${item.code || ''} ${item.name || ''}`.toLowerCase();
    const matchesSearch = !normalizedSearch || text.includes(normalizedSearch);
    const uiRisk = getUiRiskLevelByMargin(item.profitMargin);
    const matchesRisk = !selectedUiRisk || uiRisk === selectedUiRisk;
    return matchesSearch && matchesRisk;
  });

  const totals = (data.items || []).reduce(
    (acc, item) => {
      acc.totalCost += toNumber(item.totalCost);
      acc.totalSales += toNumber(item.salesPrice);
      acc.totalProfit += toNumber(item.profit);
      return acc;
    },
    { totalCost: 0, totalSales: 0, totalProfit: 0 },
  );

  filteredItems.forEach((item) => {

    const tr = document.createElement('tr');
    const isNegative = toNumber(item.profit) < 0;
    tr.innerHTML = `
      <td>${item.code || '-'}</td>
      <td>${item.name || '-'}</td>
      <td>${riskBadgeByMargin(item.profitMargin)}</td>
      <td>${formatMoney(item.totalCost)}</td>
      <td>${formatMoney(item.salesPrice)}</td>
      <td class="${isNegative ? 'money-negative' : ''}">${formatMoney(item.profit)}</td>
      <td>${formatPercent(item.profitMargin)}</td>
    `;
    bodyEl.appendChild(tr);
  });

  document.getElementById('kpi-total-cost').textContent = formatMoney(totals.totalCost);
  document.getElementById('kpi-total-sales').textContent = formatMoney(totals.totalSales);
  document.getElementById('kpi-total-profit').textContent = formatMoney(totals.totalProfit);
  document.getElementById('kpi-profit-margin').textContent =
    totals.totalSales > 0 ? formatPercent((totals.totalProfit / totals.totalSales) * 100) : '%0.00';
}

async function loadYearlySummary() {
  const year = Number(document.getElementById('dashboard-year-select').value);
  const chartCanvas = document.getElementById('dashboard-yearly-chart');
  const cssWidth = Math.max(720, Math.floor(chartCanvas.clientWidth || 1040));
  const cssHeight = Math.max(260, Math.min(340, Math.floor(cssWidth * 0.34)));
  const dpr = Math.max(window.devicePixelRatio || 1, 1);
  chartCanvas.style.height = `${cssHeight}px`;
  chartCanvas.width = Math.floor(cssWidth * dpr);
  chartCanvas.height = Math.floor(cssHeight * dpr);
  const ctx = chartCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  const data = await apiRequest(`/projects/summary/yearly?year=${year}`);
  const items = (data.items || []).slice(0, 20);
  if (!items.length) {
    ctx.fillStyle = '#64748b';
    ctx.font = '15px Inter, sans-serif';
    ctx.fillText('Secili yil icin karlilik verisi bulunamadi.', 18, 36);
    return;
  }

  const profits = items.map((x) => toNumber(x.profit));
  const maxProfit = Math.max(...profits);
  const minProfit = Math.min(...profits);
  const domainTop = Math.max(0, maxProfit) * 1.12 || 1;
  const domainBottom = Math.min(0, minProfit) * 1.12;
  const yRange = domainTop - domainBottom || 1;

  const padLeft = 60;
  const padRight = 18;
  const padTop = 34;
  const padBottom = 76;
  const graphW = cssWidth - padLeft - padRight;
  const graphH = cssHeight - padTop - padBottom;
  const step = graphW / items.length;
  const barW = Math.min(34, Math.max(10, step * 0.58));
  const zeroY = padTop + ((domainTop - 0) / yRange) * graphH;

  const toY = (value) => padTop + ((domainTop - value) / yRange) * graphH;

  // Horizontal grid + y labels
  const ticks = 5;
  ctx.font = '11px Inter, sans-serif';
  for (let i = 0; i <= ticks; i += 1) {
    const value = domainBottom + ((domainTop - domainBottom) * i) / ticks;
    const y = toY(value);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(padLeft + graphW, y);
    ctx.stroke();
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'right';
    ctx.fillText(formatMoney(value), padLeft - 8, y + 4);
  }

  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padLeft, padTop);
  ctx.lineTo(padLeft, padTop + graphH);
  ctx.lineTo(padLeft + graphW, padTop + graphH);
  ctx.stroke();

  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padLeft, toY(0));
  ctx.lineTo(padLeft + graphW, zeroY);
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 16px Inter, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`${year} Yillik Karlilik Grafigi`, padLeft, 20);

  items.forEach((item, idx) => {
    const value = toNumber(item.profit);
    const x = padLeft + idx * step + (step - barW) / 2;
    const y = toY(value);
    const y0 = toY(0);
    const height = Math.abs(y0 - y);
    const top = value >= 0 ? y : y0;
    ctx.fillStyle = value >= 0 ? '#059669' : '#dc2626';
    ctx.fillRect(x, top, barW, Math.max(2, height));

    if (items.length <= 12) {
      ctx.fillStyle = '#334155';
      ctx.font = '10px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        formatMoney(value),
        x + barW / 2,
        value >= 0 ? top - 6 : top + Math.max(16, height + 12),
      );
    }

    const label = String(item.projectCode || item.projectName || '-').slice(0, 8);
    ctx.save();
    ctx.translate(x + barW / 2, padTop + graphH + 18);
    if (items.length > 10) ctx.rotate(-Math.PI / 5);
    ctx.fillStyle = '#475569';
    ctx.font = '10px Inter, sans-serif';
    ctx.textAlign = items.length > 10 ? 'right' : 'center';
    ctx.fillText(label, 0, 0);
    ctx.restore();
  });
}

async function renderProjectDevicesForRow(project, detailsTr) {
  const devicesData = await apiRequest(`/projects/${project.id}/devices`);
  projectDevicesCache.set(Number(project.id), devicesData.items || []);
  const container = detailsTr.querySelector('.project-accordion');
  container.innerHTML = '';
  if (!(devicesData.items || []).length) {
    const empty = document.createElement('div');
    empty.className = 'project-tree-empty';
    empty.textContent = 'Bu projede ürün/cihaz yok.';
    container.appendChild(empty);
    return;
  }
  const header = document.createElement('div');
  header.className = 'project-tree-header';
  header.innerHTML = `
    <span>Model Kodu</span>
    <span>Model Açıklaması</span>
    <span>Adet</span>
    <span class="actions-col-placeholder" aria-hidden="true"></span>
  `;
  container.appendChild(header);
  const tree = document.createElement('div');
  tree.className = 'project-tree';
  const deviceGroups = aggregateProjectDevicesByModel(devicesData.items || []);
  deviceGroups.forEach((group) => {
    const d = group.firstDevice;
    const row = document.createElement('div');
    row.className = 'project-tree-row';
    row.innerHTML = `
      <button class="project-tree-main">
        <span class="device-col code">${group.deviceModelCode || '-'}</span>
        <span class="device-col name">${group.deviceModelName || '-'}</span>
        <span class="device-col qty">${group.quantity}</span>
      </button>
      <div class="project-tree-item-actions">
        <button class="mini-btn device-qr-download-btn" title="Cihaz QR kodlarını indir">QR İndir</button>
        <button class="mini-btn device-edit-btn" ${requireRole('ARGE', 'ADMIN') ? '' : 'disabled'}>Düzenle</button>
        <button class="mini-btn danger device-delete-btn" ${requireRole('ARGE', 'ADMIN') ? '' : 'disabled'}>Sil</button>
      </div>
    `;
    row.querySelector('.project-tree-main').addEventListener('click', async (e) => {
      e.stopPropagation();
      await selectDevice(project.id, d);
    });
    row.querySelector('.device-qr-download-btn')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const devicesWithQr = (group.devices || []).filter((dev) => dev.qrCodeId);
      if (!devicesWithQr.length) return alert('Bu ürün grubunda QR kodu olan cihaz bulunamadı.');
      await downloadDeviceQr(devicesWithQr[0], project.code || project.name || `P${project.id}`, 1);
    });
    row.querySelector('.device-edit-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openProjectDeviceModal(project.id, project.code || project.name || `#${project.id}`, d);
    });
    row.querySelector('.device-delete-btn')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm('Bu ürünü silmek istediğinize emin misiniz?')) return;
      await apiRequest(`/devices/${d.id}`, { method: 'DELETE' });
      if (selectedDeviceId === Number(d.id)) selectedDeviceId = null;
      await Promise.all([loadProjects(), loadScanProjects(project.id), loadDashboardFinanceTable(), loadYearlySummary()]);
    });
    tree.appendChild(row);
  });
  container.appendChild(tree);
}

async function loadProjects() {
  const riskFilter = document.getElementById('project-risk-filter').value;
  const tableBody = document.getElementById('project-table-body');
  tableBody.innerHTML = '';

  const params = new URLSearchParams({ pageSize: '200' });
  const data = await apiRequest(`/projects?${params.toString()}`);
  const items = (data.items || []).filter((project) => {
    const uiRisk = getUiRiskLevelByMargin(project.profitMargin);
    return !riskFilter || uiRisk === riskFilter;
  });

  for (const project of items) {
    const tr = document.createElement('tr');
    tr.className = 'project-row';
    tr.dataset.projectId = project.id;
    const docChecked = project.isDocumentedByArge ? 'checked' : '';
    const docDisabled = requireRole('ARGE', 'ADMIN') ? '' : 'disabled';
    const missingCostHint = project.hasMissingCost
      ? ' <span class="cost-missing-icon" title="Bu proje maliyeti eksik parça içeriyor">!</span>'
      : '';
    tr.innerHTML = `
      <td>${project.code || '-'}${missingCostHint}</td>
      <td>${project.name || '-'}</td>
      <td>${riskBadgeByMargin(project.profitMargin)}</td>
      <td class="project-doc-cell">
        <label class="completion-checkbox" title="Proje revizyonları dökümanlara işlenmiştir">
          <input type="checkbox" class="project-doc-cb row-action" data-id="${project.id}" ${docChecked} ${docDisabled} />
          <span>OK</span>
        </label>
      </td>
      <td class="project-row-actions">
        <button class="mini-btn success row-action project-add-btn" data-id="${project.id}" ${requireRole('ARGE', 'ADMIN') ? '' : 'disabled'}>Ürün Ekle</button>
        <button class="mini-btn row-action project-edit-btn" data-id="${project.id}" ${requireRole('ARGE', 'ADMIN') ? '' : 'disabled'}>Düzenle</button>
        <button class="mini-btn danger row-action project-delete-btn" data-id="${project.id}" ${requireRole('ARGE', 'ADMIN') ? '' : 'disabled'}>Sil</button>
      </td>
    `;
    tr.addEventListener('click', async (e) => {
      if (e.target.closest('.row-action')) return;
      selectedProjectId = Number(project.id);
      scanProjectId = Number(project.id);
      if (expandedProjectIds.has(project.id)) {
        expandedProjectIds.delete(project.id);
      } else {
        expandedProjectIds.clear();
        expandedProjectIds.add(project.id);
      }
      const isExpanded = expandedProjectIds.has(project.id);
      detailsTr.classList.toggle('hidden', !isExpanded);
      if (isExpanded) {
        await renderProjectDevicesForRow(project, detailsTr);
      }
      await loadScanProjects(scanProjectId);
    });
    tableBody.appendChild(tr);

    const addBtn = tr.querySelector('.project-add-btn');
    addBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      openProjectDeviceModal(project.id, project.code || project.name || `#${project.id}`);
    });
    const editBtn = tr.querySelector('.project-edit-btn');
    editBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      openProjectModal(project);
    });
    const deleteBtn = tr.querySelector('.project-delete-btn');
    deleteBtn?.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm(`"${project.code || project.name || `#${project.id}`}" projesini silmek istediğinize emin misiniz?`)) return;
      await apiRequest(`/projects/${project.id}`, { method: 'DELETE' });
      expandedProjectIds.delete(project.id);
      if (selectedProjectId === Number(project.id)) selectedProjectId = null;
      await Promise.all([loadProjects(), loadScanProjects(), loadDashboardFinanceTable(), loadYearlySummary()]);
    });
    const docCb = tr.querySelector('.project-doc-cb');
    docCb?.addEventListener('change', async (e) => {
      e.stopPropagation();
      if (!requireRole('ARGE', 'ADMIN')) return;
      try {
        await apiRequest(`/projects/${project.id}/document`, {
          method: 'PATCH',
          body: JSON.stringify({ isDocumentedByArge: docCb.checked }),
        });
        project.isDocumentedByArge = docCb.checked;
      } catch (err) {
        alert(err.message || 'Döküman durumu güncellenemedi.');
        docCb.checked = !!project.isDocumentedByArge;
      }
    });
    const detailsTr = document.createElement('tr');
    detailsTr.className = expandedProjectIds.has(project.id) ? 'project-details-row' : 'project-details-row hidden';
    detailsTr.innerHTML = `<td colspan="5"><div class="project-accordion" id="project-accordion-${project.id}">Yükleniyor...</div></td>`;
    tableBody.appendChild(detailsTr);

    if (expandedProjectIds.has(project.id)) {
      await renderProjectDevicesForRow(project, detailsTr);
    }
  }
}

async function loadDevicePartsToPanel(projectId, deviceId) {
  const panel = document.getElementById('project-device-parts-panel');
  const tbody = document.getElementById('project-device-parts-tbody');
  tbody.innerHTML = '';
  panel.textContent = 'Yükleniyor...';
  const data = await apiRequest(`/projects/${projectId}/devices/${deviceId}/parts`);
  panel.innerHTML = `Cihaz Toplam Maliyet: <strong>${formatMoney(data.deviceTotalCost)}</strong> | Proje Toplam Maliyet: <strong>${formatMoney(
    data.projectTotalCost,
  )}</strong>`;
  const aggregated = aggregateDevicePartRows(data.items || []);
  if (!aggregated.length) {
    tbody.innerHTML = '<tr><td colspan="7">Bu cihazda henüz parça kaydı yok.</td></tr>';
    return;
  }
  aggregated.forEach((p) => {
    const tr = document.createElement('tr');
    const operationCell =
      p.displayStatus === 'REVIZE'
        ? '<span class="status-chip status-revize">Revizeli</span>'
        : 'İlk oluşturma';
    tr.innerHTML = `
      <td>${p.partCode || '-'}</td>
      <td>${p.partName || '-'}</td>
      <td>${Number(p.quantity || 0)}</td>
      <td>${operationCell}</td>
      <td>${formatMoney(p.lineCost)}</td>
      <td>${p.usedBy || '-'}</td>
      <td>${p.usedAt ? new Date(p.usedAt).toLocaleString('tr-TR') : '-'}</td>
    `;
    tbody.appendChild(tr);
  });
}

async function selectDevice(projectId, device, options = {}) {
  const { syncScan = true } = options;
  selectedProjectId = Number(projectId);
  selectedDeviceId = Number(device.id);
  await loadDevicePartsToPanel(projectId, selectedDeviceId);
  if (syncScan) {
    scanProjectId = Number(projectId);
    await loadScanProjects(scanProjectId);
    const scanDeviceSelect = document.getElementById('scan-device-select');
    scanDeviceSelect.value = String(device.id);
    bindScanDeviceFromSelect();
    await Promise.all([loadScanDevicePartsPersisted(), loadScanRevisionNotes()]);
  }
}

async function loadDeviceModels() {
  const modelSelect = document.getElementById('device-model-select');
  if (!modelSelect) {
    const data = await apiRequest('/device-models');
    deviceModelsCache = data.items || [];
    return;
  }
  modelSelect.innerHTML = '';
  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = 'Model seçin (veya yeni model girin)';
  modelSelect.appendChild(defaultOpt);
  const data = await apiRequest('/device-models');
  deviceModelsCache = data.items || [];
  (deviceModelsCache || []).forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = `${m.code} | ${m.name}`;
    modelSelect.appendChild(opt);
  });
}

function openProjectModal(project = null) {
  editProjectId = project ? Number(project.id) : null;
  document.getElementById('project-modal-title').textContent = editProjectId ? 'Projeyi Düzenle' : 'Yeni Proje Oluştur';
  document.getElementById('project-modal-save-btn').textContent = editProjectId ? 'Kaydet' : 'Proje Oluştur';
  document.getElementById('project-modal-no').value = project?.code || '';
  document.getElementById('project-modal-customer-name').value = project?.name || '';
  document.getElementById('project-modal-invoice-price').value = project?.salesPrice ?? '';
  document.getElementById('project-modal').classList.remove('hidden');
}

function closeProjectModal() {
  editProjectId = null;
  document.getElementById('project-modal').classList.add('hidden');
}

async function createProjectFromModal() {
  if (!requireRole('ARGE', 'ADMIN')) return alert('Bu işlem için yetkiniz yok.');
  const code = document.getElementById('project-modal-no').value.trim();
  const name = document.getElementById('project-modal-customer-name').value.trim();
  const salesPriceRaw = document.getElementById('project-modal-invoice-price').value.trim();
  if (!name) return alert('Müşteri adı zorunludur.');
  if (!salesPriceRaw || Number.isNaN(Number(salesPriceRaw))) return alert('Fatura fiyatı zorunludur.');

  if (editProjectId) {
    const updated = await apiRequest(`/projects/${editProjectId}`, {
      method: 'PATCH',
      body: JSON.stringify({ code: code || null, name, salesPrice: Number(salesPriceRaw) }),
    });
    closeProjectModal();
    selectedProjectId = Number(updated.id);
    await Promise.all([loadProjects(), loadScanProjects(updated.id), loadDashboardFinanceTable(), loadYearlySummary()]);
    return;
  }

  const created = await apiRequest('/projects', {
    method: 'POST',
    body: JSON.stringify({ code: code || null, name, salesPrice: Number(salesPriceRaw) }),
  });
  closeProjectModal();
  selectedProjectId = Number(created.id);
  await Promise.all([loadProjects(), loadScanProjects(created.id), loadDashboardFinanceTable(), loadYearlySummary()]);
}

function openProjectDeviceModal(projectId, projectDisplay, device = null) {
  projectIdForDeviceModal = Number(projectId);
  editDeviceId = device ? Number(device.id) : null;
  document.getElementById('project-device-modal-title').textContent = editDeviceId ? 'Ürünü Düzenle' : 'Projeye Ürün Ekle';
  document.getElementById('project-device-modal-save-btn').textContent = editDeviceId ? 'Kaydet' : 'Ürünleri Ekle';
  document.getElementById('project-device-modal-context').textContent = `Proje: ${projectDisplay}`;
  document.getElementById('project-device-modal-model-code').value = device?.deviceModelCode || '';
  document.getElementById('project-device-modal-model-name').value = device?.deviceModelName || '';
  document.getElementById('project-device-modal-quantity').value = editDeviceId ? '1' : '';
  document.getElementById('project-device-modal-quantity').disabled = Boolean(editDeviceId);
  document.getElementById('project-device-modal').classList.remove('hidden');
}

function closeProjectDeviceModal() {
  projectIdForDeviceModal = null;
  editDeviceId = null;
  document.getElementById('project-device-modal-quantity').disabled = false;
  document.getElementById('project-device-modal').classList.add('hidden');
}

async function getOrCreateDeviceModelIdFromModal() {
  const code = document.getElementById('project-device-modal-model-code').value.trim();
  const name = document.getElementById('project-device-modal-model-name').value.trim();
  if (!code || !name) throw new Error('Model kodu ve model açıklaması zorunludur.');
  const existing = deviceModelsCache.find((x) => x.code.toLowerCase() === code.toLowerCase());
  if (existing) return existing.id;
  const created = await apiRequest('/device-models', { method: 'POST', body: JSON.stringify({ code, name }) });
  await loadDeviceModels();
  return created.id;
}

async function createDevicesForProjectModal() {
  if (!requireRole('ARGE', 'ADMIN')) return alert('Bu işlem için yetkiniz yok.');
  if (!projectIdForDeviceModal) return alert('Önce proje seçmelisiniz.');
  const targetProjectId = Number(projectIdForDeviceModal);
  const modelId = await getOrCreateDeviceModelIdFromModal();
  if (editDeviceId) {
    await apiRequest(`/devices/${editDeviceId}`, {
      method: 'PATCH',
      body: JSON.stringify({ deviceModelId: modelId }),
    });
    closeProjectDeviceModal();
    expandedProjectIds.add(targetProjectId);
    await Promise.all([loadProjects(), loadScanProjects(targetProjectId)]);
    return;
  }

  const quantityRaw = document.getElementById('project-device-modal-quantity').value.trim();
  const quantity = Number(quantityRaw);
  if (!Number.isInteger(quantity) || quantity <= 0) return alert('Ürün adedi 1 veya daha büyük tam sayı olmalıdır.');
  for (let i = 0; i < quantity; i += 1) {
    await apiRequest('/devices', {
      method: 'POST',
      body: JSON.stringify({ projectId: targetProjectId, deviceModelId: modelId, serialNo: null }),
    });
  }
  document.getElementById('project-device-modal-model-code').value = '';
  document.getElementById('project-device-modal-model-name').value = '';
  document.getElementById('project-device-modal-quantity').value = '';
  closeProjectDeviceModal();
  expandedProjectIds.add(targetProjectId);
  await Promise.all([loadProjects(), loadScanProjects(targetProjectId)]);
}

async function loadScanProjects(preferredProjectId = null) {
  const data = await apiRequest('/projects?pageSize=200');
  scanProjectsCache = data.items || [];
  renderScanProjectCombobox(preferredProjectId);
}

function closeScanProjectDropdown() {
  const dropdownContainer = document.getElementById('scan-project-dropdown');
  const input = document.getElementById('scan-project-combobox');
  if (dropdownContainer) dropdownContainer.classList.add('hidden');
  if (input) input.setAttribute('aria-expanded', 'false');
}

function renderScanProjectCombobox(preferredProjectId = null, skipAutofill = false) {
  const input = document.getElementById('scan-project-combobox');
  const dropdownContainer = document.getElementById('scan-project-dropdown');
  if (!input || !dropdownContainer) return;

  const q = input.value.trim().toLowerCase();
  const items = (scanProjectsCache || []).filter((p) => {
    const text = `${p.code || ''} ${p.name || ''}`.toLowerCase();
    return !q || text.includes(q);
  });

  dropdownContainer.innerHTML = '';
  if (!items.length) {
    dropdownContainer.classList.add('hidden');
    input.setAttribute('aria-expanded', 'false');
  } else {
    const list = document.createElement('div');
    list.className = 'scan-dropdown-list';
    items.forEach((p, idx) => {
      const row = document.createElement('div');
      row.className = 'scan-dropdown-item';
      row.id = `scan-project-option-${p.id}`;
      row.setAttribute('role', 'option');
      row.textContent = `${p.code || '-'} | ${p.name}`;
      row.dataset.id = p.id;
      row.addEventListener('click', async () => {
        const projectId = Number(p.id);
        // Aynı projeye tekrar tıklanırsa bağlamı temizle
        if (scanProjectId === projectId) {
          scanProjectId = null;
          selectedProjectId = null;
          input.value = '';
          dropdownContainer.classList.add('hidden');
          input.setAttribute('aria-expanded', 'false');
          const deviceSelect = document.getElementById('scan-device-select');
          if (deviceSelect) deviceSelect.innerHTML = '';
          scanDevicesCache = [];
          scanDevice = null;
          await Promise.all([loadScanDevicePartsPersisted(), loadScanRevisionNotes()]);
          updateScanActionState();
          return;
        }

        scanProjectId = projectId;
        selectedProjectId = scanProjectId;
        input.value = `${p.code || '-'} | ${p.name}`;
        dropdownContainer.classList.add('hidden');
        input.setAttribute('aria-expanded', 'false');
        await loadScanDevices();
        await Promise.all([loadScanDevicePartsPersisted(), loadScanRevisionNotes()]);
        updateScanActionState();
      });
      if (Number(p.id) === Number(scanProjectId)) {
        row.classList.add('selected');
      }
      list.appendChild(row);
    });
    dropdownContainer.appendChild(list);
    dropdownContainer.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
  }

  const nextProjectId = Number(preferredProjectId || scanProjectId || selectedProjectId) || null;
  if (!skipAutofill && nextProjectId) {
    scanProjectId = nextProjectId;
    const selected = (scanProjectsCache || []).find((p) => Number(p.id) === nextProjectId);
    if (selected) input.value = `${selected.code || '-'} | ${selected.name}`;
  }

  if (!scanProjectId) {
    const deviceSelect = document.getElementById('scan-device-select');
    if (deviceSelect) {
      deviceSelect.innerHTML = '';
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Önce proje seçin';
      opt.disabled = true;
      deviceSelect.appendChild(opt);
    }
    scanDevicesCache = [];
    scanDevice = null;
    updateScanActionState();
    return;
  }

  loadScanDevices();
}

async function loadScanDevices(preferredDeviceId = null) {
  const deviceSelect = document.getElementById('scan-device-select');
  if (!deviceSelect) return;
  deviceSelect.innerHTML = '';
  scanDevice = null;
  if (!scanProjectId) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Önce proje seçin';
    opt.disabled = true;
    deviceSelect.appendChild(opt);
    updateScanActionState();
    return;
  }
  const data = await apiRequest(`/projects/${scanProjectId}/devices`);
  scanDevicesCache = data.items || [];
  if (!(scanDevicesCache || []).length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Bu projede cihaz yok';
    opt.disabled = true;
    deviceSelect.appendChild(opt);
  } else {
    const groups = aggregateProjectDevicesByModel(scanDevicesCache);
    const preferredId = Number(preferredDeviceId || selectedDeviceId);
    const preferredDevice = preferredId ? scanDevicesCache.find((d) => Number(d.id) === preferredId) : null;
    groups.forEach((g) => {
      const d = g.firstDevice;
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent =
        g.quantity > 1
          ? `${d.deviceModelCode || '-'} | ${d.deviceModelName || '-'} (${g.quantity} adet)`
          : `${d.deviceModelCode || '-'} | ${d.deviceModelName || '-'} | ${d.serialNo || 'SN yok'}`;
      opt.dataset.projectId = d.projectId;
      opt.dataset.qrCodeId = d.qrCodeId || '';
      opt.dataset.deviceModelId = d.deviceModelId;
      deviceSelect.appendChild(opt);
    });
    if (preferredDevice && !groups.some((g) => Number(g.firstDevice.id) === Number(preferredDevice.id))) {
      const opt = document.createElement('option');
      opt.value = preferredDevice.id;
      opt.textContent = `${preferredDevice.deviceModelCode || '-'} | ${preferredDevice.deviceModelName || '-'} | ${preferredDevice.serialNo || 'SN yok'} (aktif)`;
      opt.dataset.projectId = preferredDevice.projectId;
      opt.dataset.qrCodeId = preferredDevice.qrCodeId || '';
      opt.dataset.deviceModelId = preferredDevice.deviceModelId;
      deviceSelect.appendChild(opt);
    }
    const targetId = preferredId
      ? (scanDevicesCache.find((d) => Number(d.id) === preferredId) || groups[0]?.firstDevice)?.id
      : groups[0]?.firstDevice?.id;
    if (targetId) deviceSelect.value = String(targetId);
  }
  bindScanDeviceFromSelect();
  updateScanActionState();
}

function bindScanDeviceFromSelect() {
  const deviceSelect = document.getElementById('scan-device-select');
  const option = deviceSelect.options[deviceSelect.selectedIndex];
  if (!option) {
    scanDevice = null;
    document.getElementById('scan-device-info').textContent = 'Seçili ürün/cihaz yok.';
    updateScanActionState();
    return;
  }
  scanDevice = {
    id: Number(option.value),
    projectId: Number(option.dataset.projectId),
    qrCodeId: option.dataset.qrCodeId || null,
    deviceModelId: Number(option.dataset.deviceModelId),
  };
  document.getElementById('scan-device-info').textContent = `Proje ID: ${scanDevice.projectId} | Ürün/Cihaz ID: ${scanDevice.id}`;
  updateScanActionState();
}

async function loadScanDevicePartsPersisted() {
  const tbody = document.getElementById('scan-device-parts-tbody');
  const deviceTotalEl = document.getElementById('scan-device-total-cost');
  const projectTotalEl = document.getElementById('scan-project-total-cost');
  tbody.innerHTML = '';
  deviceTotalEl.textContent = formatMoney(0);
  projectTotalEl.textContent = formatMoney(0);
  if (!scanProjectId || !scanDevice?.id) {
    tbody.innerHTML = '<tr><td colspan="7">Önce proje ve ürün/cihaz seçin.</td></tr>';
    return;
  }
  const data = await apiRequest(`/projects/${scanProjectId}/devices/${scanDevice.id}/parts`);
  deviceTotalEl.textContent = formatMoney(data.deviceTotalCost);
  projectTotalEl.textContent = formatMoney(data.projectTotalCost);
  const aggregated = aggregateDevicePartRows(data.items || []);
  if (!aggregated.length) {
    tbody.innerHTML = '<tr><td colspan="7">Bu ürün altında henüz parça kaydı yok.</td></tr>';
    return;
  }
  const perms = getActionPermissions();
  aggregated.forEach((p) => {
    const statusLabel = p.displayStatus === 'REVIZESIZ' ? 'Revizesiz' : 'Revize';
    const statusClass = p.displayStatus === 'REVIZESIZ' ? 'status-chip status-revizesiz' : 'status-chip status-revize';
    const isCostMissing = Number(p.lineCost || 0) === 0 && Number(p.quantity || 0) > 0;
    const tr = document.createElement('tr');
    if (isCostMissing) tr.classList.add('cost-missing');
    const costCell = isCostMissing
      ? `${formatMoney(p.lineCost)} <span class="cost-missing-icon" title="Maliyeti eksik/belirsiz parça">!</span>`
      : formatMoney(p.lineCost);
    const displayCode = p.partStockCode || p.partCode || '-';
    tr.innerHTML = `
      <td title="Stok: ${displayCode} | QR: ${p.qrCodeId || '-'}">${displayCode}</td>
      <td>${p.partName || '-'}</td>
      <td>${Number(p.quantity || 0)}</td>
      <td><span class="${statusClass}" title="${formatOperationType(p.operationType)}">${statusLabel}</span></td>
      <td>${costCell}</td>
      <td>${p.usedBy || '-'}</td>
      <td>
        <div class="row-actions">
          <button class="mini-btn qty-plus-btn" data-qr="${p.qrCodeId}">Adet +</button>
          <button class="mini-btn qty-minus-btn" data-qr="${p.qrCodeId}" data-qty="${p.quantity}" ${perms.canDecrement ? '' : 'disabled'}>Adet -</button>
          <button class="mini-btn danger unmount-btn" data-qr="${p.qrCodeId}" data-qty="${p.quantity}" ${perms.canRemove ? '' : 'disabled'}>Kaldır</button>
          <button class="mini-btn rework-btn" data-qr="${p.qrCodeId}" data-code="${displayCode}" data-name="${p.partName || ''}" data-qty="${p.quantity}" ${perms.canRework ? '' : 'disabled'}>Revize</button>
          <button class="mini-btn qr-print-btn" data-part-id="${p.partId}" data-qr="${p.qrCodeId}" data-code="${(displayCode || '').replace(/"/g, '&quot;')}" data-name="${(p.partName || '').replace(/"/g, '&quot;')}">QR Yazdır</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll('.unmount-btn').forEach((btn) =>
    btn.addEventListener('click', async () => {
      let note = null;
      if (!isDepoRevizesizMode()) {
        note = await showOperationNoteModal('Revizyon Notu', 'Parça kaldırma işlemi için revizyon notu zorunludur.');
        if (!note) return;
      }
      await performPartOperation(btn.dataset.qr, 'UNMOUNT', Number(btn.dataset.qty) || 1, note);
    }),
  );
  tbody.querySelectorAll('.rework-btn').forEach((btn) =>
    btn.addEventListener('click', () =>
      openRevisionModal({
        qrCodeId: btn.dataset.qr,
        partCode: btn.dataset.code,
        partName: btn.dataset.name,
        quantity: Number(btn.dataset.qty) || 1,
      }),
    ),
  );
  tbody.querySelectorAll('.qty-plus-btn').forEach((btn) =>
    btn.addEventListener('click', async () => {
      let note = null;
      if (!isDepoRevizesizMode()) {
        note = await showOperationNoteModal('Revizyon Notu', 'Adet artışı için revizyon notu zorunludur.');
        if (!note) return;
      }
      await performPartOperation(btn.dataset.qr, 'MOUNT', 1, note);
    }),
  );
  tbody.querySelectorAll('.qty-minus-btn').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const currentQty = Number(btn.dataset.qty) || 0;
      if (currentQty <= 0) return alert('Adet zaten 0.');
      let note = null;
      if (!isDepoRevizesizMode()) {
        note = await showOperationNoteModal('Revizyon Notu', 'Adet azaltma işlemi için revizyon notu zorunludur.');
        if (!note) return;
      }
      await performPartOperation(btn.dataset.qr, 'UNMOUNT', 1, note);
    }),
  );
  tbody.querySelectorAll('.qr-print-btn').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const partId = Number(btn.dataset.partId);
      const qrCodeId = btn.dataset.qr;
      const partCode = btn.dataset.code || '';
      const partName = btn.dataset.name || '';
      let part = partsCache.find((x) => Number(x.id) === partId);
      if (!part) {
        part = { id: partId, code: partCode, stockCode: partCode, name: partName, qrCodeId };
      }
      if (!qrCodeId) {
        alert('Parça veya QR bilgisi bulunamadı. Yazdırma prosedürü tanımlandığında aktif olacaktır.');
        return;
      }
      const partForPrint = { ...part, qrCodeId };
      const qty = Math.max(1, Number(prompt(`${partCode || part.code} için yazdırılacak etiket adedi`, '1')) || 1);
      await printPartLabels(partForPrint, qty);
    }),
  );
}

async function loadScanRevisionNotes() {
  const tbody = document.getElementById('scan-revision-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  if (!scanDevice?.id) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td colspan="5">Seçili cihaz yok.</td>';
    tbody.appendChild(tr);
    return;
  }
  try {
    const data = await apiRequest(`/scan/production/revisions?deviceId=${scanDevice.id}`);
    if (!(data.items || []).length) {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td colspan="5">Revizyon notu yok.</td>';
      tbody.appendChild(tr);
      return;
    }
    (data.items || []).forEach((item) => {
      const tr = document.createElement('tr');
      const when = new Date(item.createdAt).toLocaleString('tr-TR');
      const partLabel = `${item.partCode || '-'} - ${item.partName || '-'}`;
      const operationDisplay = item.operationReason
        ? String(item.operationReason).trim()
        : formatOperationType(item.operationType);
      tr.innerHTML = `
        <td>${item.createdByUsername || '-'}</td>
        <td>${when}</td>
        <td>${operationDisplay || '-'}</td>
        <td>${partLabel}</td>
        <td>${item.note || '-'}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="5">${err.message}</td>`;
    tbody.appendChild(tr);
  }
}

function ensureScanContext() {
  if (!scanProjectId || !scanDevice?.id) throw new Error('Tarama için önce proje ve ürün/cihaz seçmelisiniz.');
}

function hasScanContext() {
  return Boolean(scanProjectId && scanDevice?.id);
}

function isScannerRunning() {
  return Boolean(
    (activeScannerEngine === 'barcode' && currentStream) ||
      (activeScannerEngine === 'html5' && html5QrScanner),
  );
}

function setScanStatusText(message, isError = false) {
  const el = document.getElementById('scan-status-text');
  el.textContent = message;
  el.style.color = isError ? '#b91c1c' : '#111827';
}

let qrReadToastTimer = null;

function showQrReadToast() {
  const toast = document.getElementById('qr-read-toast');
  if (!toast) return;
  if (qrReadToastTimer) clearTimeout(qrReadToastTimer);
  toast.classList.remove('hidden');
  qrReadToastTimer = setTimeout(() => {
    toast.classList.add('hidden');
    qrReadToastTimer = null;
  }, 2200);
}

function getReadableErrorMessage(err) {
  if (!err) return 'Bilinmeyen hata';
  if (typeof err === 'string') return err;
  return err.message || err.name || 'Bilinmeyen hata';
}

function parseExcelNumber(val) {
  if (val == null || val === '') return NaN;
  const str = String(val).trim().replace(',', '.');
  return parseFloat(str);
}

function parseExcelToParts(file) {
  if (typeof XLSX === 'undefined') {
    throw new Error('Excel kütüphanesi yüklenemedi. Sayfayı yenileyin.');
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: '' });
        const map = new Map();
        for (let i = 2; i < rows.length; i += 1) {
          const row = rows[i];
          if (!row || !Array.isArray(row)) continue;
          const code = String(row[2] ?? '').trim();
          const name = String(row[3] ?? '').trim();
          const qtyRaw = row[4];
          const unitPriceRaw = row[6];
          if (!code) continue;
          const qty = parseExcelNumber(qtyRaw);
          const unitPrice = parseExcelNumber(unitPriceRaw);
          if (map.has(code)) {
            const existing = map.get(code);
            existing.quantity += Number.isNaN(qty) ? 0 : qty;
          } else {
            map.set(code, {
              code,
              name,
              quantity: Number.isNaN(qty) ? 0 : qty,
              unitPrice: Number.isNaN(unitPrice) ? 0 : unitPrice,
            });
          }
        }
        resolve([...map.values()].filter((x) => x.quantity > 0));
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error('Dosya okunamadı.'));
    reader.readAsArrayBuffer(file);
  });
}

function openCatalogAddWindow(code, name, cost) {
  const params = new URLSearchParams();
  params.set('view', 'catalog');
  if (code) params.set('addCode', code);
  if (name) params.set('addName', name);
  if (cost != null && cost !== '') params.set('addCost', String(cost));
  const url = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
  window.open(url, '_blank', 'width=600,height=500');
}

async function addMissingPartToCatalogAndBom(row, btnEl) {
  ensureScanContext();
  const code = String(row.code || '').trim();
  const name = String(row.name || '').trim();
  const cost = row.unitPrice != null && Number(row.unitPrice) > 0 ? Number(row.unitPrice) : null;
  const quantity = Math.max(1, Number(row.quantity) || 1);
  if (!name) {
    alert('Parça adı zorunludur.');
    return;
  }
  try {
    const part = await apiRequest('/parts', {
      method: 'POST',
      body: JSON.stringify({
        stockCode: code || null,
        name,
        openingQuantity: 1,
        defaultCost: cost,
        unit: 'PCS',
      }),
    });
    const ensure = await apiRequest(`/parts/${part.id}/qr/ensure`, { method: 'POST' });
    await submitPartScan(ensure.qrCodeId, 'MOUNT', quantity);
    await fetchParts();
    if (btnEl) {
      const tr = btnEl.closest('tr');
      if (tr) {
        tr.innerHTML = `<td colspan="5">Eklendi</td>`;
        tr.classList.add('excel-row-added');
      }
    }
    await loadScanDevicePartsPersisted();
  } catch (err) {
    alert(`Kataloga eklenemedi: ${getReadableErrorMessage(err)}`);
  }
}

async function handleExcelImport(file) {
  if (!file) return;
  if (!hasScanContext()) {
    alert('Excel yüklemek için önce proje ve ürün/cihaz seçin.');
    return;
  }
  ensureScanContext();
  try {
    const excelRows = await parseExcelToParts(file);
    if (!excelRows.length) {
      alert('Excel dosyasında geçerli satır bulunamadı. C, D, E, G sütunları ve 3. satırdan itibaren kontrol edin.');
      return;
    }
    const [catalogRes, bomRes] = await Promise.all([
      apiRequest('/parts'),
      apiRequest(`/projects/${scanProjectId}/devices/${scanDevice.id}/parts`),
    ]);
    const parts = catalogRes.items || [];
    const bomItems = bomRes.items || [];
    const bomAgg = aggregateDevicePartRows(bomItems);
    const bomMap = new Map();
    bomAgg.forEach((p) => bomMap.set(p.partId, Number(p.quantity || 0)));

    const codeNorm = (c) => String(c || '').trim().toLowerCase();
    const findPartByCode = (code) =>
      parts.find(
        (p) =>
          codeNorm(p.stockCode) === codeNorm(code) || codeNorm(p.code) === codeNorm(code),
      );

    const missing = [];
    const toMount = [];
    for (const row of excelRows) {
      const part = findPartByCode(row.code);
      if (!part) {
        missing.push(row);
      } else {
        const excelQty = Number(row.quantity) || 0;
        const bomQty = bomMap.get(part.id) || 0;
        const deltaQty = Math.max(0, excelQty - bomQty);
        const excelPrice = Number(row.unitPrice) || 0;
        const priceDiff = excelPrice > 0 && Math.abs(Number(part.defaultCost || 0) - excelPrice) > 0.0001;
        toMount.push({ part, row, priceDiff, deltaQty, bomQty });
      }
    }

    const excelCodes = new Set(excelRows.map((r) => codeNorm(r.code)));
    const bomOnly = bomAgg.filter((p) => {
      const part = parts.find((x) => Number(x.id) === Number(p.partId));
      const partCodesToCheck = [
        p.partStockCode,
        p.partCode,
        part?.stockCode,
        part?.code,
      ].filter(Boolean).map(codeNorm);
      return !partCodesToCheck.some((pc) => excelCodes.has(pc));
    });

    showExcelImportConfirmModal({
      excelRows,
      missing,
      toMount,
      bomOnly,
    });
  } catch (err) {
    alert(`Excel yükleme hatası: ${getReadableErrorMessage(err)}`);
  }
}

function showExcelImportConfirmModal({ excelRows, missing, toMount, bomOnly }) {
  const modal = document.getElementById('excel-import-confirm-modal');
  if (!modal) return;

  const bomOnlyWrap = document.getElementById('excel-confirm-bom-only-wrap');
  const bomOnlyTbody = document.getElementById('excel-confirm-bom-only-tbody');
  const toMountWrap = document.getElementById('excel-confirm-to-mount-wrap');
  const toMountTbody = document.getElementById('excel-confirm-to-mount-tbody');
  const priceWrap = document.getElementById('excel-confirm-price-wrap');
  const priceTbody = document.getElementById('excel-confirm-price-tbody');
  const missingWrap = document.getElementById('excel-confirm-missing-wrap');
  const missingTbody = document.getElementById('excel-confirm-missing-tbody');

  if (bomOnly.length > 0) {
    bomOnlyWrap.classList.remove('hidden');
    bomOnlyTbody.innerHTML = '';
    bomOnly.forEach((p) => {
      const tr = document.createElement('tr');
      const displayCode = p.partStockCode || p.partCode || '-';
      tr.innerHTML = `
        <td>${displayCode}</td>
        <td>${p.partName || '-'}</td>
        <td>${Number(p.quantity || 0)}</td>
      `;
      bomOnlyTbody.appendChild(tr);
    });
  } else {
    bomOnlyWrap.classList.add('hidden');
  }

  const toMountItems = toMount.filter((x) => x.deltaQty > 0);
  if (toMountItems.length > 0) {
    toMountWrap.classList.remove('hidden');
    toMountTbody.innerHTML = '';
    toMountItems.forEach(({ part, row, deltaQty, bomQty }) => {
      const excelQty = Number(row.quantity || 0);
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${part.stockCode || part.code || '-'}</td>
        <td>${part.name || '-'}</td>
        <td>${bomQty}</td>
        <td>${excelQty}</td>
        <td>${deltaQty}</td>
      `;
      toMountTbody.appendChild(tr);
    });
  } else {
    toMountWrap.classList.add('hidden');
  }

  const priceUpdates = toMount.filter((x) => x.priceDiff && x.row.unitPrice != null && Number(x.row.unitPrice) > 0);
  if (priceUpdates.length > 0) {
    priceWrap.classList.remove('hidden');
    priceTbody.innerHTML = '';
    priceUpdates.forEach(({ part, row }) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${part.stockCode || part.code || '-'}</td>
        <td>${part.name || '-'}</td>
        <td>${formatMoney(part.defaultCost)}</td>
        <td>${formatMoney(row.unitPrice)}</td>
      `;
      priceTbody.appendChild(tr);
    });
  } else {
    priceWrap.classList.add('hidden');
  }

  if (missing.length > 0) {
    missingWrap.classList.remove('hidden');
    missingTbody.innerHTML = '';
    missing.forEach((row) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${row.code || '-'}</td>
        <td>${row.name || '-'}</td>
        <td>${row.quantity}</td>
        <td>${formatMoney(row.unitPrice)}</td>
      `;
      missingTbody.appendChild(tr);
    });
  } else {
    missingWrap.classList.add('hidden');
  }

  const applyBtn = document.getElementById('excel-confirm-apply-btn');
  const cancelBtn = document.getElementById('excel-confirm-cancel-btn');

  const onApply = async () => {
    applyBtn.disabled = true;
    try {
      const { mountedCount, failed } = await executeExcelImport(toMount);
      modal.classList.add('hidden');
      await fetchParts();
      showExcelImportResultModal(excelRows.length, missing, mountedCount, failed);
    } catch (err) {
      alert(`Excel uygulama hatası: ${getReadableErrorMessage(err)}`);
    } finally {
      applyBtn.disabled = false;
    }
  };

  const onCancel = () => {
    modal.classList.add('hidden');
    document.getElementById('excel-file-input').value = '';
  };

  applyBtn.onclick = onApply;
  cancelBtn.onclick = onCancel;

  modal.classList.remove('hidden');
}

async function executeExcelImport(toMount) {
  const failed = [];
  let mountedCount = 0;
  for (const { part, row, priceDiff, deltaQty } of toMount) {
    if (deltaQty <= 0) continue;
    try {
      if (priceDiff && row.unitPrice != null && Number(row.unitPrice) > 0) {
        try {
          await apiRequest(`/parts/${part.id}/cost`, {
            method: 'POST',
            body: JSON.stringify({ unitCost: row.unitPrice, currency: 'TRY', note: 'Excel import' }),
          });
        } catch (err) {
          console.warn('Maliyet güncellenemedi:', part.code, err);
        }
      }
      let qrCode = part.qrCodeId || part.manufacturerQr;
      if (!qrCode) {
        const ensure = await apiRequest(`/parts/${part.id}/qr/ensure`, { method: 'POST' });
        qrCode = ensure.qrCodeId;
      }
      await submitPartScan(qrCode, 'MOUNT', deltaQty);
      mountedCount += 1;
    } catch (err) {
      failed.push({ row, part, error: getReadableErrorMessage(err) });
    }
  }
  return { mountedCount, failed };
}

function showExcelImportResultModal(total, missing, mountedCount, failed = []) {
  const modal = document.getElementById('excel-import-modal');
  const summary = document.getElementById('excel-import-summary');
  const missingWrap = document.getElementById('excel-import-missing-wrap');
  const missingTbody = document.getElementById('excel-import-missing-tbody');
  const failedWrap = document.getElementById('excel-import-failed-wrap');
  const failedTbody = document.getElementById('excel-import-failed-tbody');
  if (!modal || !summary) return;
  let summaryText = `Toplam ${total} satır işlendi. ${mountedCount} parça montajlandı.`;
  if (failed.length) summaryText += ` ${failed.length} parça montajlanamadı.`;
  summary.textContent = summaryText;
  if (missing.length) {
    missingWrap.classList.remove('hidden');
    missingTbody.innerHTML = '';
    const addAllBtn = document.getElementById('excel-add-all-btn');
    if (addAllBtn) {
      addAllBtn.disabled = false;
      addAllBtn.onclick = async () => {
        addAllBtn.disabled = true;
        const buttons = missingTbody.querySelectorAll('.excel-add-to-catalog-btn:not([disabled])');
        for (const btn of buttons) {
          const row = {
            code: btn.dataset.code || '',
            name: btn.dataset.name || '',
            unitPrice: btn.dataset.cost ? parseFloat(String(btn.dataset.cost).replace(',', '.')) : null,
            quantity: Number(btn.dataset.quantity) || 1,
          };
          await addMissingPartToCatalogAndBom(row, btn);
        }
        addAllBtn.disabled = false;
      };
    }
    missing.forEach((row) => {
      const tr = document.createElement('tr');
      const code = String(row.code || '').replace(/"/g, '&quot;');
      const name = String(row.name || '').replace(/"/g, '&quot;');
      const cost = String(row.unitPrice ?? '');
      const qty = String(row.quantity ?? '1');
      tr.innerHTML = `
        <td>${row.code || '-'}</td>
        <td>${row.name || '-'}</td>
        <td>${row.quantity}</td>
        <td>${formatMoney(row.unitPrice)}</td>
        <td><button class="mini-btn success excel-add-to-catalog-btn" data-code="${code}" data-name="${name}" data-cost="${cost}" data-quantity="${qty}">Kataloga Ekle</button></td>
      `;
      missingTbody.appendChild(tr);
    });
    missingTbody.querySelectorAll('.excel-add-to-catalog-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const row = {
          code: btn.dataset.code || '',
          name: btn.dataset.name || '',
          unitPrice: btn.dataset.cost ? parseFloat(btn.dataset.cost.replace(',', '.')) : null,
          quantity: Number(btn.dataset.quantity) || 1,
        };
        await addMissingPartToCatalogAndBom(row, btn);
      });
    });
  } else {
    missingWrap.classList.add('hidden');
  }
  if (failedWrap && failedTbody) {
    if (failed.length) {
      failedWrap.classList.remove('hidden');
      failedTbody.innerHTML = '';
      failed.forEach(({ row, error }) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td>${row.code || '-'}</td>
          <td>${row.name || '-'}</td>
          <td>${row.quantity}</td>
          <td>${String(error || '').replace(/</g, '&lt;')}</td>
        `;
        failedTbody.appendChild(tr);
      });
    } else {
      failedWrap.classList.add('hidden');
    }
  }
  modal.classList.remove('hidden');
}

function closeExcelImportModal() {
  document.getElementById('excel-import-modal')?.classList.add('hidden');
  document.getElementById('excel-file-input').value = '';
}

function updateScanActionState() {
  const startBtn = document.getElementById('start-scan');
  startBtn.disabled = !hasScanContext();
  if (!hasScanContext()) setScanStatusText('Önce proje ve ürün/cihaz seçin.');
  else if (!isScannerRunning()) setScanStatusText('Hazır. QR Okut ile kamerayı başlatabilirsiniz.');
}

async function submitPartScan(partQrCode, operationType, quantity, noteOverride) {
  ensureScanContext();
  const note = noteOverride !== undefined ? (noteOverride || '') : getRevisionNote();
  await apiRequest('/scan/production/part', {
    method: 'POST',
    body: JSON.stringify({
      projectId: scanProjectId,
      deviceId: scanDevice.id,
      partQrCode,
      operationType,
      quantity,
      revisionNote: note || null,
      depoScanMode: getDepoMode(),
    }),
  });
  clearRevisionNote();
  await Promise.all([
    loadScanDevicePartsPersisted(),
    loadScanRevisionNotes(),
    loadDashboardFinanceTable(),
    loadProjects(),
    loadYearlySummary(),
  ]);
  if (selectedProjectId && selectedDeviceId) await loadDevicePartsToPanel(selectedProjectId, selectedDeviceId);
}

async function performPartOperation(partQrCode, operationType, quantity, noteOverride) {
  if (operationType === 'REWORK') {
    const note = noteOverride !== undefined ? noteOverride : getRevisionNote();
    if (!note) {
      const actor = authUser?.fullName || authUser?.username || 'current user';
      alert(`Revize işlemi için not zorunlu. Kullanıcı: ${actor}`);
      return false;
    }
  }
  try {
    await submitPartScan(partQrCode, operationType, quantity, noteOverride);
    return true;
  } catch (err) {
    if (err.code === 'QR_NOT_FOUND') {
      pendingScanPayload = { projectId: scanProjectId, deviceId: scanDevice?.id, partQrCode, operationType, quantity };
      openQrModal(partQrCode);
      return false;
    }
    alert(err.message);
    return false;
  }
}

async function processDetectedPartQr(partQrCode) {
  try {
    const data = await apiRequest(`/projects/${scanProjectId}/devices/${scanDevice.id}/parts`);
    const items = data.items || [];
    const partExists = items.some(
      (p) => (String(p.qrCodeId || '') === String(partQrCode)) || (String(p.manufacturerQr || '') === String(partQrCode)),
    );
    if (partExists) {
      let note = null;
      if (!isDepoRevizesizMode()) {
        note = await showOperationNoteModal(
          'Revizyon Notu',
          'Bu parça zaten cihazda mevcut. Adet artışı için revizyon notu giriniz.',
        );
        if (!note) return;
      }
      await performPartOperation(partQrCode, 'MOUNT', 1, note);
    } else {
      const depoMode = getDepoMode();
      if (authUser?.role === 'DEPO' && depoMode === 'REVIZELI') {
        const note = await showOperationNoteModal(
          'Revizyon Notu',
          'Revizeli modda yeni parça eklemek için revizyon notu zorunludur.',
        );
        if (!note) return;
        await performPartOperation(partQrCode, 'MOUNT', 1, note);
      } else {
        await performPartOperation(partQrCode, 'MOUNT', 1);
      }
    }
  } catch (err) {
    if (err.code === 'QR_NOT_FOUND') {
      pendingScanPayload = { projectId: scanProjectId, deviceId: scanDevice?.id, partQrCode, operationType: 'MOUNT', quantity: 1 };
      openQrModal(partQrCode);
      return;
    }
    throw err;
  }
}

async function startCamera() {
  try {
    const video = document.getElementById('camera');
    const qrReader = document.getElementById('qr-reader');
    lastDetectedCode = null;
    lastDetectedAt = 0;
    const isLocalhost = ['localhost', '127.0.0.1'].includes(window.location.hostname);

    if (!window.isSecureContext && !isLocalhost) {
      const msg =
        'Mobil tarayıcıda kamera için HTTPS gerekir. Uygulamayı https:// adresinden açın veya localhost kullanın.';
      setScanStatusText(msg, true);
      alert(msg);
      return;
    }

    const canUseMediaDevices = Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

    if ('BarcodeDetector' in window && canUseMediaDevices) {
      video.classList.remove('hidden');
      qrReader.classList.add('hidden');
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
      video.srcObject = stream;
      currentStream = stream;
      activeScannerEngine = 'barcode';
      setScanStatusText('Kamera açık. QR okutuluyor...');
      barcodeDetector = new window.BarcodeDetector({ formats: ['qr_code'] });
      scanLoopTimer = setInterval(async () => {
        if (!barcodeDetector || video.readyState < 2) return;
        const barcodes = await barcodeDetector.detect(video);
        if (!barcodes.length || !barcodes[0].rawValue) return;
        const rawValue = barcodes[0].rawValue;
        const now = Date.now();
        if (rawValue === lastDetectedCode && now - lastDetectedAt < 2000) {
          setScanStatusText('Bu QR az önce okundu, tekrar sayılmadı.');
          return;
        }
        lastDetectedCode = rawValue;
        lastDetectedAt = now;
        await processDetectedPartQr(rawValue);
        showQrReadToast();
        setScanStatusText(`QR okundu: ${rawValue}`);
      }, 800);
      return;
    }

    if (typeof Html5Qrcode !== 'undefined') {
      if (!canUseMediaDevices) {
        throw new Error('Bu cihaz/tarayıcıda kamera API desteği bulunamadı.');
      }
      video.classList.add('hidden');
      qrReader.classList.remove('hidden');
      setScanStatusText('Fallback scanner aktif. QR okutuluyor...');
      html5QrScanner = new Html5Qrcode('qr-reader');
      activeScannerEngine = 'html5';
      await html5QrScanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        async (decodedText) => {
          const now = Date.now();
          if (decodedText === lastDetectedCode && now - lastDetectedAt < 2000) {
            setScanStatusText('Bu QR az önce okundu, tekrar sayılmadı.');
            return;
          }
          lastDetectedCode = decodedText;
          lastDetectedAt = now;
          await processDetectedPartQr(decodedText);
          showQrReadToast();
          setScanStatusText(`QR okundu: ${decodedText}`);
        },
      );
      return;
    }

    setScanStatusText('Bu tarayıcıda QR tarama desteklenmiyor.', true);
  } catch (err) {
    const msg = getReadableErrorMessage(err);
    setScanStatusText(`Kamera açılamadı: ${msg}`, true);
    alert(`Kamera başlatılamadı: ${msg}`);
  }
}

async function stopCamera() {
  if (scanLoopTimer) {
    clearInterval(scanLoopTimer);
    scanLoopTimer = null;
  }
  if (html5QrScanner) {
    try {
      await html5QrScanner.stop();
      await html5QrScanner.clear();
    } catch (err) {
      // no-op
    }
    html5QrScanner = null;
  }
  if (currentStream) {
    currentStream.getTracks().forEach((t) => t.stop());
    currentStream = null;
  }
  const video = document.getElementById('camera');
  const qrReader = document.getElementById('qr-reader');
  video.srcObject = null;
  video.classList.remove('hidden');
  qrReader.classList.add('hidden');
  qrReader.innerHTML = '';
  activeScannerEngine = null;
  barcodeDetector = null;
  updateScanActionState();
}

async function startCatalogQrScanner() {
  const wrap = document.getElementById('catalog-qr-reader-wrap');
  const targetInput = document.getElementById('part-manufacturer-qr');
  if (!wrap || !targetInput) return;
  if (catalogQrScanner) return;
  wrap.classList.remove('hidden');
  try {
    catalogQrScanner = new Html5Qrcode('catalog-qr-reader');
    try {
      await catalogQrScanner.start(
        { facingMode: { exact: 'environment' } },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        async (decodedText) => {
          targetInput.value = decodedText;
          await stopCatalogQrScanner();
        },
      );
    } catch (primaryErr) {
      await catalogQrScanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        async (decodedText) => {
          targetInput.value = decodedText;
          await stopCatalogQrScanner();
        },
      );
    }
  } catch (err) {
    await stopCatalogQrScanner();
    alert(`Üretici QR okunamadı: ${getReadableErrorMessage(err)}`);
  }
}

async function stopCatalogQrScanner() {
  const wrap = document.getElementById('catalog-qr-reader-wrap');
  if (catalogQrScanner) {
    try {
      await catalogQrScanner.stop();
      await catalogQrScanner.clear();
    } catch (err) {
      // no-op
    }
    catalogQrScanner = null;
  }
  if (wrap) wrap.classList.add('hidden');
}

async function startRevisionQrScanner() {
  const wrap = document.getElementById('revision-qr-reader-wrap');
  const targetInput = document.getElementById('revision-modal-new-qr');
  if (!wrap || !targetInput) return;
  if (revisionQrScanner) return;
  wrap.classList.remove('hidden');
  try {
    revisionQrScanner = new Html5Qrcode('revision-qr-reader');
    await revisionQrScanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 240, height: 240 } },
      async (decodedText) => {
        targetInput.value = decodedText;
        await stopRevisionQrScanner();
      },
    );
  } catch (err) {
    await stopRevisionQrScanner();
    alert(`Revizyon için QR okunamadı: ${getReadableErrorMessage(err)}`);
  }
}

async function stopRevisionQrScanner() {
  const wrap = document.getElementById('revision-qr-reader-wrap');
  if (revisionQrScanner) {
    try {
      await revisionQrScanner.stop();
      await revisionQrScanner.clear();
    } catch (err) {
      // no-op
    }
    revisionQrScanner = null;
  }
  if (wrap) wrap.classList.add('hidden');
}

async function startDeviceQrScanner() {
  const wrap = document.getElementById('device-qr-reader-wrap');
  if (!wrap) return;
  if (deviceQrScanner) return;
  document.getElementById('device-qr-scan-modal')?.classList.remove('hidden');
  wrap.classList.remove('hidden');
  try {
    deviceQrScanner = new Html5Qrcode('device-qr-reader');
    await deviceQrScanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 240, height: 240 } },
      async (decodedText) => {
        await stopDeviceQrScanner();
        try {
          const data = await apiRequest('/scan/production/start', {
            method: 'POST',
            body: JSON.stringify({ deviceQrCode: decodedText }),
          });
          scanProjectId = data.device.projectId;
          selectedProjectId = scanProjectId;
          await loadScanProjects(scanProjectId);
          await loadScanDevices(data.device.id);
          const deviceSelect = document.getElementById('scan-device-select');
          if (deviceSelect) deviceSelect.value = String(data.device.id);
          bindScanDeviceFromSelect();
          document.getElementById('scan-project-combobox').value =
            (scanProjectsCache.find((p) => Number(p.id) === scanProjectId)?.code || '-') + ' | ' +
            (scanProjectsCache.find((p) => Number(p.id) === scanProjectId)?.name || '');
          await Promise.all([loadScanDevicePartsPersisted(), loadScanRevisionNotes()]);
          updateScanActionState();
          showQrReadToast();
          setScanStatusText(`Cihaz seçildi: ${data.device.qrCodeId}`);
        } catch (err) {
          alert(err.message || 'Cihaz QR kodu tanınamadı.');
        }
      },
    );
  } catch (err) {
    await stopDeviceQrScanner();
    alert(`Cihaz QR okunamadı: ${getReadableErrorMessage(err)}`);
  }
}

async function stopDeviceQrScanner() {
  const wrap = document.getElementById('device-qr-reader-wrap');
  if (deviceQrScanner) {
    try {
      await deviceQrScanner.stop();
      await deviceQrScanner.clear();
    } catch (err) {
      // no-op
    }
    deviceQrScanner = null;
  }
  document.getElementById('device-qr-scan-modal')?.classList.add('hidden');
  if (wrap) wrap.classList.add('hidden');
}

function drawPartCostChart(items) {
  const canvas = document.getElementById('part-cost-chart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);
  if (!items.length) {
    ctx.fillStyle = '#64748b';
    ctx.font = '14px Inter, sans-serif';
    ctx.fillText('Seçili parça için maliyet geçmişi bulunamadı.', 20, 30);
    return;
  }

  const normalized = items
    .map((x) => ({
      unitCost: Number(x.unitCost || 0),
      effectiveFrom: new Date(x.effectiveFrom || x.createdAt || Date.now()),
    }))
    .sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime());
  const costs = normalized.map((x) => x.unitCost);
  const max = Math.max(...costs);
  const min = Math.min(...costs);
  const padLeft = 56;
  const padTop = 26;
  const padBottom = 44;
  const padRight = 14;
  const w = width - padLeft - padRight;
  const h = height - padTop - padBottom;
  const range = Math.max(max - min, 1);

  // grid lines
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i += 1) {
    const y = padTop + (h * i) / 4;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(padLeft + w, y);
    ctx.stroke();
    const v = max - (range * i) / 4;
    ctx.fillStyle = '#64748b';
    ctx.font = '11px Inter, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(formatMoney(v), padLeft - 8, y + 3);
  }

  // axes
  ctx.strokeStyle = '#94a3b8';
  ctx.beginPath();
  ctx.moveTo(padLeft, padTop);
  ctx.lineTo(padLeft, padTop + h);
  ctx.lineTo(padLeft + w, padTop + h);
  ctx.stroke();

  // line
  ctx.strokeStyle = '#2563eb';
  ctx.lineWidth = 2;
  ctx.beginPath();
  normalized.forEach((item, idx) => {
    const x = padLeft + (idx / Math.max(normalized.length - 1, 1)) * w;
    const y = padTop + h - ((item.unitCost - min) / range) * h;
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // points + x labels
  normalized.forEach((item, idx) => {
    const x = padLeft + (idx / Math.max(normalized.length - 1, 1)) * w;
    const y = padTop + h - ((item.unitCost - min) / range) * h;
    ctx.fillStyle = '#1d4ed8';
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#475569';
    ctx.font = '10px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(item.effectiveFrom.toLocaleDateString('tr-TR'), x, padTop + h + 16);
  });
}

async function showPartCostAnalysis(partId) {
  const note = document.getElementById('part-analysis-note');
  const meta = document.getElementById('part-analysis-meta');
  try {
    const data = await apiRequest(`/parts/${partId}/cost/history`);
    note.textContent = `${data.part.code || 'Kod yok'} - ${data.part.name} maliyet geçmişi`;
    meta.textContent = `Güncel maliyet: ${formatMoney(data.part.defaultCost)} | Toplam kayıt: ${(data.items || []).length}`;
    drawPartCostChart(data.items || []);
    const chartEl = document.getElementById('part-cost-chart');
    if (chartEl) chartEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    note.textContent = err.message;
    meta.textContent = '';
    drawPartCostChart([]);
    const chartEl = document.getElementById('part-cost-chart');
    if (chartEl) chartEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function bindPartsTableActions() {
  document.querySelectorAll('.print-btn').forEach((btn) =>
    btn.addEventListener('click', () => {
      const part = partsCache.find((x) => Number(x.id) === Number(btn.dataset.id));
      if (!part || !part.qrCodeId) return alert('Parça/QR bilgisi bulunamadı.');
      const qty = Math.max(1, Number(prompt(`${part.code} için etiket adedi`, '1')) || 1);
      printPartLabels(part, qty);
    }),
  );

  document.querySelectorAll('.update-cost-btn').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const part = partsCache.find((x) => Number(x.id) === Number(btn.dataset.id));
      const nextCostRaw = prompt(`${part.code} için yeni birim maliyet`, String(part.defaultCost || 0));
      if (nextCostRaw === null) return;
      const unitCost = Number(nextCostRaw);
      if (Number.isNaN(unitCost)) return alert('Geçerli bir maliyet girin.');
      await apiRequest(`/parts/${part.id}/cost`, { method: 'POST', body: JSON.stringify({ unitCost, currency: 'TRY' }) });
      await Promise.all([fetchParts(), loadDashboardFinanceTable(), loadProjects(), loadYearlySummary(), loadScanDevicePartsPersisted()]);
      if (selectedProjectId && selectedDeviceId) await loadDevicePartsToPanel(selectedProjectId, selectedDeviceId);
      await showPartCostAnalysis(part.id);
    }),
  );

  document.querySelectorAll('.analysis-btn').forEach((btn) =>
    btn.addEventListener('click', async () => showPartCostAnalysis(Number(btn.dataset.id))),
  );

  document.querySelectorAll('.download-label-btn').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const part = partsCache.find((x) => Number(x.id) === Number(btn.dataset.id));
      if (!part || !part.qrCodeId) return alert('Parça/QR bilgisi bulunamadı.');
      const qty = Math.max(1, Number(prompt(`${part.code} için indirilecek etiket adedi`, '1')) || 1);
      await downloadPartLabelsJpeg(part, qty);
    }),
  );

  document.querySelectorAll('.delete-part-btn').forEach((btn) =>
    btn.addEventListener('click', async () => {
      if (!confirm('Parçayı kaldırmak istediğinizden emin misiniz?')) return;
      const partId = Number(btn.dataset.id);
      if (!Number.isInteger(partId) || partId <= 0) {
        alert('Geçersiz parça kimliği.');
        return;
      }
      try {
        await apiRequest(`/parts/${partId}`, { method: 'DELETE' });
        await fetchParts();
      } catch (err) {
        const msg =
          err.code === 'NOT_FOUND'
            ? 'Parça bulunamadı veya zaten silinmiş olabilir.'
            : err.code === 'PART_IN_USE'
              ? err.message
              : err.message || 'Parça silinemedi.';
        alert(msg);
      }
    }),
  );
}

function renderPartsTable(items) {
  const tbody = document.getElementById('parts-tbody');
  tbody.innerHTML = '';
  if (!(items || []).length) {
    tbody.innerHTML = '<tr><td colspan="8">Aramanıza uygun parça bulunamadı.</td></tr>';
    return;
  }

  (items || []).forEach((part) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${part.stockCode || '-'}</td>
      <td>${part.name || '-'}</td>
      <td>${part.manufacturer || '-'}</td>
      <td>${part.openingQuantity ?? '-'}</td>
      <td>${part.qrCodeId || '-'}</td>
      <td>${part.manufacturerQr || '-'}</td>
      <td>${formatMoney(part.defaultCost)}</td>
      <td>
        <div class="parts-action-grid">
          <button class="print-btn" data-id="${part.id}">Etiket Yazdır</button>
          <button class="mini-btn download-label-btn" data-id="${part.id}">Etiketi İndir (JPEG)</button>
          <button class="mini-btn update-cost-btn" data-id="${part.id}">Maliyet Güncelle</button>
          <button class="mini-btn analysis-btn" data-id="${part.id}">Analiz</button>
          <button class="mini-btn danger delete-part-btn" data-id="${part.id}" title="Parçayı kaldır">×</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
  bindPartsTableActions();
}

function applyPartsFilter() {
  const raw = document.getElementById('parts-search-input')?.value || '';
  const q = raw.trim().toLowerCase();
  if (!q) {
    renderPartsTable(partsCache);
    return;
  }
  const filtered = (partsCache || []).filter((part) => {
    const name = String(part.name || '').toLowerCase();
    const stockCode = String(part.stockCode || '').toLowerCase();
    const qr = String(part.qrCodeId || '').toLowerCase();
    return name.includes(q) || stockCode.includes(q) || qr.includes(q);
  });
  renderPartsTable(filtered);
}

async function fetchParts() {
  const data = await apiRequest('/parts');
  partsCache = data.items || [];
  applyPartsFilter();
}

function applyFixedL6009Grid(gridEl) {
  if (!gridEl) return;
  gridEl.style.setProperty('--tpl-label-width', `${FIXED_L6009.label.width}mm`);
  gridEl.style.setProperty('--tpl-label-height', `${FIXED_L6009.label.height}mm`);
  gridEl.style.setProperty('--tpl-cols', String(FIXED_L6009.label.cols));
  gridEl.style.setProperty('--tpl-rows', String(FIXED_L6009.label.rows || 12));
  gridEl.style.setProperty('--tpl-left-offset', `${FIXED_L6009.page.left}mm`);
  gridEl.style.setProperty('--tpl-top-offset', `${FIXED_L6009.page.top}mm`);
  gridEl.style.setProperty('--tpl-col-gap', `${FIXED_L6009.label.colGap}mm`);
  gridEl.style.setProperty('--tpl-row-gap', `${FIXED_L6009.label.rowGap}mm`);
  gridEl.style.setProperty('--tpl-qr-size', `${FIXED_L6009.blocks.qr.width}mm`);
}

async function printPartLabels(part, qty) {
  const printArea = document.getElementById('print-area');
  printArea.innerHTML = '<div class="print-grid l6009-sheet" id="print-grid"></div>';
  const grid = document.getElementById('print-grid');
  applyFixedL6009Grid(grid);
  const maxPerSheet = FIXED_L6009.label.cols * (FIXED_L6009.label.rows || 12);
  const totalLabels = Math.min(qty, maxPerSheet);
  const cols = FIXED_L6009.label.cols;
  const labelWidth = FIXED_L6009.label.width;
  const labelHeight = FIXED_L6009.label.height;
  const colGap = FIXED_L6009.label.colGap;
  const rowGap = FIXED_L6009.label.rowGap;
  const leftOffset = FIXED_L6009.page.left;
  const topOffset = FIXED_L6009.page.top;
  const text = FIXED_L6009.blocks.text;
  const qr = FIXED_L6009.blocks.qr;
  for (let i = 0; i < totalLabels; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const card = document.createElement('div');
    card.className = 'label-card';
    card.style.left = `${leftOffset + col * (labelWidth + colGap)}mm`;
    card.style.top = `${topOffset + row * (labelHeight + rowGap)}mm`;
    card.innerHTML = `
      <div class="label-text-col">
        <div class="label-line label-name" title="${part.stockCode || part.code || ''}">Stok kodu: ${
      part.stockCode || part.code || '-'
    }</div>
        <div class="label-line">Ad: ${part.name || '-'}</div>
        <div class="label-line">QR ID: ${part.qrCodeId || '-'}</div>
      </div>
      <div class="label-qr-wrap">
        <canvas width="160" height="160"></canvas>
      </div>
    `;
    const textEl = card.querySelector('.label-text-col');
    const qrWrap = card.querySelector('.label-qr-wrap');
    textEl.style.position = 'absolute';
    textEl.style.left = `${text.x}mm`;
    textEl.style.top = `${text.y}mm`;
    textEl.style.width = `${text.width}mm`;
    textEl.style.height = `${text.height}mm`;
    qrWrap.style.position = 'absolute';
    qrWrap.style.left = `${qr.x}mm`;
    qrWrap.style.top = `${qr.y}mm`;
    qrWrap.style.width = `${qr.width}mm`;
    qrWrap.style.height = `${qr.height}mm`;
    qrWrap.style.display = 'flex';
    qrWrap.style.alignItems = 'center';
    qrWrap.style.justifyContent = 'center';
    grid.appendChild(card);
    // eslint-disable-next-line no-undef
    await QRCode.toCanvas(card.querySelector('canvas'), part.qrCodeId, { width: 160, margin: 0 });
  }
  window.print();
}

function sanitizeFilename(name) {
  return String(name || 'label')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .slice(0, 64);
}

async function makeQrCanvas(value, sizePx) {
  const qrCanvas = document.createElement('canvas');
  // eslint-disable-next-line no-undef
  await QRCode.toCanvas(qrCanvas, value, { width: sizePx, margin: 0 });
  return qrCanvas;
}

function wrapTextLines(ctx, text, maxWidth, fontSize) {
  ctx.font = `${fontSize}px Arial`;
  const words = String(text || '').split(/\s+/);
  const lines = [];
  let current = '';
  words.forEach((word) => {
    const test = current ? `${current} ${word}` : word;
    const metrics = ctx.measureText(test);
    if (metrics.width > maxWidth && current) {
      lines.push(current);
      if (ctx.measureText(word).width > maxWidth) {
        let w = word;
        while (w) {
          let i = 1;
          while (i <= w.length && ctx.measureText(w.slice(0, i)).width <= maxWidth) i += 1;
          lines.push(w.slice(0, i - 1));
          w = w.slice(i - 1);
        }
        current = '';
      } else {
        current = word;
      }
    } else {
      current = test;
    }
  });
  if (current) lines.push(current);
  return lines;
}

async function downloadDeviceQr(device, projectLabel, index) {
  const qrCodeId = device.qrCodeId;
  if (!qrCodeId) return;
  const widthPx = 500;
  const heightPx = 320;
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, widthPx, heightPx);
  const qrSize = 180;
  const qrX = widthPx - 40 - qrSize;
  const qrY = 20;
  const textMaxWidth = qrX - 40;
  const qrCanvas = await makeQrCanvas(qrCodeId, qrSize);
  ctx.drawImage(qrCanvas, qrX, qrY, qrSize, qrSize);
  ctx.fillStyle = '#111827';
  ctx.font = 'bold 24px Arial';
  ctx.textBaseline = 'top';
  ctx.fillText(`Proje: ${projectLabel}`, 20, 20);
  const modelText = `Model: ${device.deviceModelCode || '-'} | ${device.deviceModelName || '-'}`;
  const modelLines = wrapTextLines(ctx, modelText, textMaxWidth, 18);
  let textY = 50;
  ctx.font = '18px Arial';
  modelLines.forEach((line) => {
    ctx.fillText(line, 20, textY);
    textY += 22;
  });
  ctx.fillText(`QR ID: ${qrCodeId}`, 20, textY);
  const link = document.createElement('a');
  link.download = `cihaz-${projectLabel}-${device.deviceModelCode || 'model'}-${index}.jpeg`;
  link.href = canvas.toDataURL('image/jpeg', 0.92);
  link.click();
}

async function downloadPartLabelsJpeg(part, qty) {
  // JPEG çıktısı tek bir etiket görseli üretir; qty parametresi şu an sadece imza için tutuluyor.
  const widthPx = 900; // 45x20mm oranına yakın geniş bir çalışma alanı
  const heightPx = 400;

  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');

  // arka planı tamamen beyaz yap
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, widthPx, heightPx);

  const paddingX = 40;
  const paddingY = 30;

  // metin alanı (solda, daha büyük fontlarla)
  const textX = paddingX;
  let textY = paddingY;
  const lineGap = 40;

  ctx.fillStyle = '#111827';
  ctx.textBaseline = 'top';

  // QR alanı (sağda, köşeden biraz içeride)
  const qrSize = 220;
  const qrInnerMarginX = 30;
  const qrInnerMarginY = 10;
  const qrX = widthPx - paddingX - qrInnerMarginX - qrSize;
  const qrY = (heightPx - qrSize) / 2 - qrInnerMarginY;

  // metin için kullanılabilir genişlik
  const textMaxWidth = qrX - 20 - textX;

  // Stok kodu satırı (genelde kısa, tek satır)
  ctx.font = 'bold 38px Arial';
  const stockText = `Stok kodu: ${part.stockCode || '-'}`;
  ctx.fillText(stockText, textX, textY);
  textY += lineGap;

  // Ad satırı: uzun ise alt satıra kır
  ctx.font = '30px Arial';
  const nameFull = `Ad: ${part.name || '-'}`;
  let nameLines = [nameFull];
  if (ctx.measureText(nameFull).width > textMaxWidth) {
    const words = nameFull.split(' ');
    nameLines = [];
    let current = '';
    words.forEach((word) => {
      const testLine = current ? `${current} ${word}` : word;
      if (ctx.measureText(testLine).width > textMaxWidth && current) {
        nameLines.push(current);
        current = word;
      } else {
        current = testLine;
      }
    });
    if (current) nameLines.push(current);
  }
  nameLines.forEach((line, idx) => {
    ctx.fillText(line, textX, textY + idx * lineGap);
  });
  textY += lineGap * nameLines.length;

  // QR ID satırı
  ctx.fillText(`QR ID: ${part.qrCodeId || '-'}`, textX, textY);

  // QR çizimi
  const qrCanvas = await makeQrCanvas(part.qrCodeId, qrSize);
  ctx.drawImage(qrCanvas, qrX, qrY, qrSize, qrSize);

  const link = document.createElement('a');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  link.download = `${sanitizeFilename(part.code || part.name)}-${stamp}.jpeg`;
  link.href = canvas.toDataURL('image/jpeg', 0.92);
  link.click();
}

function openQrModal(scannedCode) {
  document.getElementById('qr-modal-context').textContent = `Taranan kod sistemde bulunamadı: ${scannedCode}`;
  document.getElementById('qr-modal').classList.remove('hidden');
}

function closeQrModal() {
  document.getElementById('qr-modal').classList.add('hidden');
  document.getElementById('qr-modal-results').innerHTML = '';
}

async function resolveMissingQrWithPart(partId) {
  if (!pendingScanPayload) return;
  const ensure = await apiRequest(`/parts/${partId}/qr/ensure`, { method: 'POST' });
  await submitPartScan(ensure.qrCodeId, pendingScanPayload.operationType, pendingScanPayload.quantity);
  pendingScanPayload = null;
  closeQrModal();
  await fetchParts();
}

function applyCatalogPrefillFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const view = params.get('view');
  const addCode = params.get('addCode');
  const addName = params.get('addName');
  const addCost = params.get('addCost');
  if (view === 'catalog') showView('catalog');
  if (addCode) {
    const el = document.getElementById('part-stock-code');
    if (el) el.value = addCode;
  }
  if (addName) {
    const el = document.getElementById('part-name');
    if (el) el.value = addName;
  }
  if (addCost !== null && addCost !== '') {
    const el = document.getElementById('part-cost');
    if (el) el.value = addCost;
  }
}

async function bootstrapApp() {
  applySessionUI();
  showView('dashboard');
  setupYearSelector();
  const ok = await checkHealth();
  if (!ok) return;
  await Promise.all([loadDashboardFinanceTable(), loadYearlySummary(), loadProjects(), fetchParts(), loadScanProjects(), loadDeviceModels()]);
  await Promise.all([loadScanDevicePartsPersisted(), loadScanRevisionNotes()]);
  updateScanActionState();
  applyCatalogPrefillFromUrl();
}

navButtons.forEach((btn) => btn.addEventListener('click', () => showView(btn.getAttribute('data-view'))));

const apiBaseInput = document.getElementById('api-base-input');
const saveApiBaseBtn = document.getElementById('save-api-base');
if (apiBaseInput) apiBaseInput.value = apiBase;
if (saveApiBaseBtn && apiBaseInput) {
  saveApiBaseBtn.addEventListener('click', async () => {
    const value = apiBaseInput.value.trim();
    if (!value) return;
    apiBase = value.replace(/\/+$/, '');
    localStorage.setItem(STORAGE.apiBase, apiBase);
    if (authToken) await bootstrapApp();
  });
}

document.getElementById('login-btn').addEventListener('click', login);
document.getElementById('logout-btn').addEventListener('click', () => logout(true));
document.getElementById('project-risk-filter').addEventListener('change', loadProjects);
document.getElementById('refresh-parts').addEventListener('click', fetchParts);
document.getElementById('parts-search-input').addEventListener('input', applyPartsFilter);
document.getElementById('dashboard-load-yearly').addEventListener('click', loadYearlySummary);
document.getElementById('dashboard-year-select').addEventListener('change', loadYearlySummary);
const dashboardSearchEl = document.getElementById('dashboard-search');
const dashboardRiskEl = document.getElementById('dashboard-risk-filter');
const debouncedDashboardFilter = debounce(() => {
  loadDashboardFinanceTable().catch((err) => console.error(err));
}, 250);
if (dashboardSearchEl) dashboardSearchEl.addEventListener('input', debouncedDashboardFilter);
if (dashboardRiskEl) dashboardRiskEl.addEventListener('change', loadDashboardFinanceTable);
document.getElementById('open-project-modal-btn').addEventListener('click', openProjectModal);
document.getElementById('project-modal-close-btn').addEventListener('click', closeProjectModal);
document.getElementById('project-modal-save-btn').addEventListener('click', createProjectFromModal);
document.getElementById('project-device-modal-close-btn').addEventListener('click', closeProjectDeviceModal);
document.getElementById('project-device-modal-save-btn').addEventListener('click', createDevicesForProjectModal);
document.getElementById('scan-manufacturer-qr-btn').addEventListener('click', startCatalogQrScanner);
document.getElementById('stop-manufacturer-qr-btn').addEventListener('click', stopCatalogQrScanner);

document.querySelectorAll('input[name="depo-scan-mode"]').forEach((radio) => {
  radio.addEventListener('change', updateExcelImportWrapVisibility);
});

const excelFileInput = document.getElementById('excel-file-input');
const excelImportBtn = document.getElementById('excel-import-btn');
if (excelImportBtn && excelFileInput) {
  excelImportBtn.addEventListener('click', () => excelFileInput.click());
  excelFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await handleExcelImport(file);
    e.target.value = '';
  });
}
document.getElementById('excel-import-modal-close-btn')?.addEventListener('click', closeExcelImportModal);

document.getElementById('create-part').addEventListener('click', async () => {
  const stockCode = document.getElementById('part-stock-code').value.trim();
  const name = document.getElementById('part-name').value.trim();
  const openingQuantityRaw = document.getElementById('part-quantity').value.trim();
  const manufacturer = document.getElementById('part-manufacturer').value.trim();
  const manufacturerQr = document.getElementById('part-manufacturer-qr').value.trim();
  const costRaw = document.getElementById('part-cost').value.trim();
  const openingQuantity = openingQuantityRaw ? Number(openingQuantityRaw) : null;
  const defaultCost = costRaw ? Number(costRaw) : null;
  if (!name) return alert('Materyal adı zorunludur.');
  if (openingQuantity !== null && Number.isNaN(openingQuantity)) return alert('Adet sayısal olmalıdır.');
  if (defaultCost !== null && Number.isNaN(defaultCost)) return alert('Fiyat sayısal olmalıdır.');
  try {
    const data = await apiRequest('/parts', {
      method: 'POST',
      body: JSON.stringify({
        stockCode: stockCode || null,
        name,
        openingQuantity,
        manufacturer: manufacturer || null,
        manufacturerQr: manufacturerQr || null,
        defaultCost,
        unit: 'PCS',
      }),
    });
    alert(`Parça kaydedildi. QR: ${data.qrCodeId}`);
    document.getElementById('part-stock-code').value = '';
    document.getElementById('part-name').value = '';
    document.getElementById('part-quantity').value = '';
    document.getElementById('part-manufacturer').value = '';
    document.getElementById('part-manufacturer-qr').value = '';
    document.getElementById('part-cost').value = '';
    await fetchParts();
  } catch (err) {
    if (err.code === 'DUPLICATE_MANUFACTURER_QR') {
      const d = err.data?.error?.details;
      if (d) {
        return alert(
          `QR çakışması:\nBu üretici QR kodu şu parçaya ait:\n${d.code || 'Kod yok'} - ${d.name}\n(Parça ID: ${d.partId})`,
        );
      }
      return alert('QR çakışması: Bu üretici QR kodu başka bir parçaya kayıtlı.');
    }
    alert(err.message || 'Parça kaydedilemedi.');
  }
});

document.getElementById('start-scan').addEventListener('click', async () => {
  try {
    if (authUser?.role === 'ARGE') {
      alert('ARGE rolü QR ile parça ekleyemez. Bu işlem sadece DEPO, URETIM ve TEST tarafından yapılabilir.');
      return;
    }
    ensureScanContext();
    await startCamera();
    document.getElementById('start-scan').disabled = true;
    document.getElementById('stop-scan').disabled = false;
  } catch (err) {
    setScanStatusText(err.message, true);
    alert(err.message);
  }
});

document.getElementById('stop-scan').addEventListener('click', async () => {
  await stopCamera();
  document.getElementById('start-scan').disabled = false;
  document.getElementById('stop-scan').disabled = true;
});

document.getElementById('refresh-scan-context').addEventListener('click', loadScanProjects);
document.getElementById('scan-device-qr-btn')?.addEventListener('click', () => startDeviceQrScanner());
document.getElementById('device-qr-scan-stop-btn')?.addEventListener('click', () => stopDeviceQrScanner());
document.getElementById('scan-device-select').addEventListener('change', async () => {
  bindScanDeviceFromSelect();
  selectedDeviceId = scanDevice?.id || null;
  if (scanProjectId && selectedDeviceId) await loadDevicePartsToPanel(scanProjectId, selectedDeviceId);
  await Promise.all([loadScanDevicePartsPersisted(), loadScanRevisionNotes()]);
});
document.getElementById('load-scan-device-parts').addEventListener('click', async () => {
  await Promise.all([loadScanDevicePartsPersisted(), loadScanRevisionNotes()]);
});

document.getElementById('scan-project-combobox')?.addEventListener(
  'input',
  debounce(() => renderScanProjectCombobox(null, true), 200),
);
document.getElementById('scan-project-combobox')?.addEventListener('focus', () => renderScanProjectCombobox());
document.getElementById('scan-project-combobox')?.addEventListener('keydown', (e) => {
  const dropdown = document.getElementById('scan-project-dropdown');
  if (!dropdown?.classList.contains('hidden')) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeScanProjectDropdown();
    }
  }
});
document.addEventListener('click', (e) => {
  const wrapper = document.querySelector('.scan-project-combobox');
  const dropdown = document.getElementById('scan-project-dropdown');
  if (wrapper && dropdown && !dropdown.classList.contains('hidden') && !wrapper.contains(e.target)) {
    closeScanProjectDropdown();
  }
});
document.getElementById('operation-note-ok-btn')?.addEventListener('click', () => {
  const noteOnly = document.getElementById('operation-note-input')?.value?.trim() || '';
  const reasonOnly = document.getElementById('operation-reason-input')?.value?.trim() || '';
  if (!noteOnly && !reasonOnly && !isDepoRevizesizMode()) {
    alert('İşlem sebebi veya revizyon notu zorunludur.');
    return;
  }
  const fullNote = getOperationNoteWithReason();
  closeOperationNoteModal(fullNote || null);
});
document.getElementById('operation-note-cancel-btn')?.addEventListener('click', () => closeOperationNoteModal(null));
document.getElementById('revision-modal-scan-btn')?.addEventListener('click', startRevisionQrScanner);
document.getElementById('revision-modal-stop-scan-btn')?.addEventListener('click', stopRevisionQrScanner);
document.getElementById('revision-modal-cancel-btn')?.addEventListener('click', async () => {
  await stopRevisionQrScanner();
  closeRevisionModal();
});
document.getElementById('revision-modal-confirm-btn')?.addEventListener('click', async () => {
  if (!revisionModalContext) return;
  const oldQr = revisionModalContext.qrCodeId;
  const newQrInput = document.getElementById('revision-modal-new-qr');
  const providedQr = newQrInput?.value.trim() || '';
  const targetQr = providedQr || oldQr;
  const note = getRevisionNote();
  if (!note) {
    const actor = authUser?.fullName || authUser?.username || 'current user';
    alert(`Revize işlemi için not zorunludur. Kullanıcı: ${actor}`);
    return;
  }
  try {
    if (targetQr === oldQr) {
      const ok = await performPartOperation(oldQr, 'REWORK', 1);
      if (!ok) return;
    } else {
      const removed = await performPartOperation(oldQr, 'UNMOUNT', 1);
      if (!removed) return;
      await performPartOperation(targetQr, 'MOUNT', 1);
    }
    await stopRevisionQrScanner();
    closeRevisionModal();
  } catch (err) {
    alert(err.message || 'Revizyon uygulanamadı.');
  }
});

document.getElementById('qr-modal-search-btn').addEventListener('click', async () => {
  const q = document.getElementById('qr-modal-search-input').value.trim();
  if (!q) return;
  const resultsEl = document.getElementById('qr-modal-results');
  resultsEl.innerHTML = '';
  const data = await apiRequest(`/parts/search?q=${encodeURIComponent(q)}`);
  (data.items || []).forEach((p) => {
    const row = document.createElement('div');
    row.className = 'inline-controls';
    row.innerHTML = `<span>${p.code || 'Kod yok'} - ${p.name} (${p.qrCodeId || p.manufacturerQr || 'QR yok'})</span><button class="mini-btn success pick-part-btn" data-id="${p.id}">Seç</button>`;
    resultsEl.appendChild(row);
  });
  document
    .querySelectorAll('.pick-part-btn')
    .forEach((btn) => btn.addEventListener('click', async () => resolveMissingQrWithPart(Number(btn.dataset.id))));
});

document.getElementById('qr-modal-create-btn').addEventListener('click', async () => {
  const code = document.getElementById('qr-modal-new-code').value.trim();
  const name = document.getElementById('qr-modal-new-name').value.trim();
  if (!name) return alert('Parça adı zorunludur.');
  const part = await apiRequest('/parts', { method: 'POST', body: JSON.stringify({ code: code || null, name, unit: 'PCS' }) });
  await resolveMissingQrWithPart(part.id);
});

document.getElementById('qr-modal-close-btn').addEventListener('click', closeQrModal);

(async function init() {
  setupBrandLogos();
  applySessionUI();
  if (authToken && authUser) {
    await bootstrapApp();
  }
})();
