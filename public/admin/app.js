"use strict";

const $ = id => document.getElementById(id);
const paths = {
  chart: '<path d="m4 17 5-5 4 3 7-10M15 5h5v5"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  layers: '<path d="m12 3 10 5-10 5L2 8l10-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  play: '<path d="m8 5 11 7-11 7V5Z"/>',
  refresh: '<path d="M20 10a8 8 0 1 0-2 8M20 4v6h-6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  arrow: '<path d="M7 17 17 7M7 7h10v10"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  settings: '<path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1m-8.6 8.6-2.1 2.1"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  moon: '<path d="M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  logout: '<path d="M10 4H5v16h5m4-12 4 4-4 4m-5-4h12"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  key: '<circle cx="8" cy="9" r="4"/><path d="m11 12 9 9m-4-4 3-3m-6 0 3-3"/>',
};
const icon = name => '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[name] || paths.info) + '</svg>';
document.querySelectorAll("[data-icon]").forEach(el => { el.outerHTML = icon(el.dataset.icon); });
const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const number = n => new Intl.NumberFormat("zh-CN").format(Number(n) || 0);
const duration = ms => ms >= 1000 ? (ms / 1000).toFixed(2) + " s" : number(ms) + " ms";
const time = (value, date = false) => !value ? "尚未使用" : new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", ...(date ? { month: "2-digit", day: "2-digit" } : {}),
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
}).format(new Date(value));
const empty = (title, note = "", symbol = "list") => '<div class="empty"><div class="empty-icon">' + icon(symbol) + '</div><strong>' + esc(title) + '</strong>' + (note ? '<p>' + esc(note) + '</p>' : '') + '</div>';
const labels = {
  overview: ["运行概览", "你的搜索服务，一目了然。"],
  accounts: ["账号池", "安全地了解每个账号的调度状态。"],
  requests: ["请求记录", "每一次检索，都有迹可循。"],
  playground: ["Playground", "从一个问题，到一段实时讨论。"],
  keys: ["调用密钥", "给每个客户端一把独立密钥，权限与后台分离。"],
  settings: ["连接与配置", "把实时搜索带进你的 AI 工作流。"],
};
const outcomes = { success: ["有结果", "success"], empty: ["空结果", "warning"], error: ["失败", "error"], cancelled: ["已取消", "warning"] };
const outcomeBadge = outcome => { const [label, cls] = outcomes[outcome] || ["未知", ""]; return '<span class="badge ' + cls + '">' + label + '</span>'; };
const state = { connected: false, epoch: 0, loading: false, view: "overview", range: "7d", overview: null,
  accounts: null, requests: null, keys: [], keyVersion: 0, accountPage: 0, requestPage: 0, accountVersion: 0, requestVersion: 0,
  controller: null, result: null, resultMode: "cards", refreshTimer: null };

let toastTimer;
function toast(message, error = false) {
  $("toast").textContent = message;
  $("toast").className = "snackbar show" + (error ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").className = "snackbar"; }, 3500);
}
function disconnect() {
  state.connected = false;
  state.epoch++;
  state.controller?.abort();
  state.overview = state.accounts = state.requests = state.result = null;
  state.keys = [];
  for (const id of ["new-key-dialog", "key-action-dialog", "confirm-dialog"]) if ($(id).open) $(id).close();
  $("new-key-value").value = "";
  stopRefresh();
  $("app").classList.add("hidden");
  $("gate").classList.remove("hidden");
  $("connection").classList.add("hidden");
  $("logout").classList.add("hidden");
  $("token").value = "";
  $("query").value = "";
  $("handles").value = "";
  $("token").type = "password";
  $("show-token").setAttribute("aria-pressed", "false");
  $("show-token").setAttribute("aria-label", "显示管理密码");
  $("result-json").textContent = "";
  $("result-cards").replaceChildren();
  $("copy-result").disabled = true;
  for (const id of ["stats", "account-rows", "request-rows", "key-rows", "recent-calls", "chart", "config-grid", "security-list"]) $(id).replaceChildren();
  $("auto-refresh").checked = false;
  $("token").focus();
}

async function api(path, options = {}) {
  const response = await fetch("/admin/api" + path, {
    ...options, credentials: "same-origin", cache: "no-store",
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers },
  });
  const data = await response.json().catch(() => ({ error: "服务响应格式异常" }));
  if (!response.ok) {
    if (response.status === 401 && path !== "/login" && state.connected) disconnect();
    throw new Error(data.error || "请求失败：HTTP " + response.status);
  }
  return data;
}

function connected(data) {
  state.connected = true;
  state.epoch++;
  state.overview = data;
  $("gate").classList.add("hidden");
  $("app").classList.remove("hidden");
  $("connection").className = "badge success";
  $("logout").classList.remove("hidden");
  $("token").value = "";
  $("token").type = "password";
  $("show-token").setAttribute("aria-pressed", "false");
  $("show-token").setAttribute("aria-label", "显示管理密码");
  $("login-error").classList.add("hidden");
  renderOverview();
  renderSettings();
  stamp();
  const view = location.hash.slice(1);
  void navigate(Object.hasOwn(labels, view) ? view : "overview");
}

$("login-form").addEventListener("submit", async event => {
  event.preventDefault();
  $("connect").disabled = true;
  $("login-error").classList.add("hidden");
  try {
    await api("/login", { method: "POST", body: JSON.stringify({ password: $("token").value }) });
    $("token").value = "";
    connected(await api("/overview?range=" + state.range));
    toast("已安全连接控制台");
  } catch (error) {
    $("login-error").textContent = error.message;
    $("login-error").classList.remove("hidden");
  } finally { $("connect").disabled = false; }
});
$("show-token").addEventListener("click", () => {
  const show = $("token").type === "password";
  $("token").type = show ? "text" : "password";
  $("show-token").setAttribute("aria-pressed", String(show));
  $("show-token").setAttribute("aria-label", show ? "隐藏管理密码" : "显示管理密码");
});
$("logout").addEventListener("click", async () => {
  try { await api("/logout", { method: "POST" }); disconnect(); toast("已退出，会话已清除"); }
  catch (error) { toast(error.message, true); }
});

// Only theme preference is persisted; credentials and search results never are.
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $("theme").innerHTML = icon(theme === "dark" ? "sun" : "moon");
  $("theme").setAttribute("aria-label", theme === "dark" ? "切换到浅色主题" : "切换到深色主题");
}
let preferred;
try { preferred = localStorage.getItem("xsearch-theme"); } catch { /* Storage may be disabled. */ }
applyTheme(preferred === "dark" || preferred === "light" ? preferred : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
$("theme").addEventListener("click", () => {
  const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(theme);
  try { localStorage.setItem("xsearch-theme", theme); } catch { /* Optional preference. */ }
});

async function navigate(view, focus = false) {
  if (!state.connected || !Object.hasOwn(labels, view)) return;
  state.view = view;
  for (const [key, [title, description]] of Object.entries(labels)) {
    const active = key === view;
    $("view-" + key).classList.toggle("hidden", !active);
    $("tab-" + key).setAttribute("aria-selected", String(active));
    $("tab-" + key).tabIndex = active ? 0 : -1;
    if (active) { $("page-title").textContent = title; $("page-description").textContent = description; }
  }
  history.replaceState(null, "", "#" + view);
  if (focus) $("tab-" + view).focus();
  try {
    if (view === "accounts") await loadAccounts();
    if (view === "requests") await loadRequests();
    if (view === "keys") await loadKeys();
  } catch (error) { toast(error.message, true); }
}
document.querySelectorAll("[data-view]").forEach(button => button.addEventListener("click", () => { void navigate(button.dataset.view); }));
document.querySelectorAll("[data-go]").forEach(button => button.addEventListener("click", () => { void navigate(button.dataset.go, true); }));
document.querySelector(".nav-tabs").addEventListener("keydown", event => {
  const views = Object.keys(labels);
  const index = views.indexOf(state.view);
  let next;
  if (event.key === "ArrowRight") next = (index + 1) % views.length;
  if (event.key === "ArrowLeft") next = (index + views.length - 1) % views.length;
  if (event.key === "Home") next = 0;
  if (event.key === "End") next = views.length - 1;
  if (next !== undefined) { event.preventDefault(); void navigate(views[next], true); }
});
window.addEventListener("hashchange", () => { if (Object.hasOwn(labels, location.hash.slice(1))) void navigate(location.hash.slice(1)); });

function stamp() { $("refresh-time").textContent = "更新于 " + time(Date.now()); }
async function refresh() {
  if (!state.connected || state.loading) return;
  const epoch = state.epoch;
  const range = state.range;
  state.loading = true;
  $("refresh").disabled = true;
  $("refresh").querySelector("svg")?.classList.add("loading-icon");
  try {
    const data = await api("/overview?range=" + range);
    if (state.epoch !== epoch || !state.connected || state.range !== range) return;
    state.overview = data;
    renderOverview(); renderSettings(); stamp();
    if (state.view === "accounts") await loadAccounts();
    if (state.view === "requests") await loadRequests();
    if (state.view === "keys") await loadKeys();
    $("connection").className = "badge success";
    $("connection").innerHTML = '<span class="dot"></span>已连接';
  } catch (error) {
    toast(error.message, true);
    if (state.connected) { $("connection").className = "badge warning"; $("connection").innerHTML = '<span class="dot"></span>连接异常'; }
  } finally {
    state.loading = false;
    $("refresh").disabled = false;
    $("refresh").querySelector("svg")?.classList.remove("loading-icon");
  }
}
$("refresh").addEventListener("click", () => { void refresh(); });
function stopRefresh() { clearTimeout(state.refreshTimer); state.refreshTimer = null; }
function scheduleRefresh() {
  stopRefresh();
  if (!state.connected || !$("auto-refresh").checked) return;
  state.refreshTimer = setTimeout(async () => {
    if (!document.hidden) await refresh();
    scheduleRefresh();
  }, 15000);
}
$("auto-refresh").addEventListener("change", scheduleRefresh);
document.querySelectorAll("[data-range]").forEach(button => button.addEventListener("click", async () => {
  if (state.loading) return;
  state.range = button.dataset.range;
  document.querySelectorAll("[data-range]").forEach(el => el.setAttribute("aria-pressed", String(el === button)));
  await refresh();
}));

function renderOverview() {
  const data = state.overview;
  if (!data) return;
  const today = data.analytics.today;
  const pool = data.stats;
  const total = today.total;
  const cards = [
    ["今日检索调用", number(total), "累计 " + number(data.analytics.total) + " 次业务调用", "chart"],
    ["今日有结果率", total ? (today.success / total * 100).toFixed(1) + "%" : "—", "有结果 " + number(today.success) + " · 空结果 " + number(today.empty) + " · 失败 " + number(today.errors), "check"],
    ["平均响应耗时", total ? duration(today.duration_ms / total) : "—", "缓存命中 " + number(today.cached) + " · 上游尝试 " + number(today.attempts), "clock"],
    ["当前可用账号", pool ? number(pool.available) : "—", pool ? "总计 " + number(pool.total) + " · 冷却 " + number(pool.cooling) + " · 使用中 " + number(pool.busy) : "账号池读取异常", "layers"],
  ];
  $("stats").innerHTML = cards.map(([label, value, foot, symbol], i) => '<div class="stat card' + (i === 0 ? ' featured' : '') + '"><div class="stat-top">' + label + '<span class="stat-icon">' + icon(symbol) + '</span></div><div class="n">' + esc(value) + '</div><div class="foot">' + esc(foot) + '</div></div>').join("");
  $("workspace-model").textContent = "CLOUDFLARE WORKERS · " + data.config.model.toUpperCase();
  $("version").textContent = data.server.version;
  const warnings = [];
  if (data.pool_error) warnings.push(data.pool_error);
  else if (!pool.available) warnings.push("当前没有可用账号，请等待租约或冷却结束，并检查账号池状态。");
  if (data.config.url_token) warnings.push("URL 令牌兼容模式已启用，建议改用 Bearer Header，避免访问地址泄露令牌。");
  $("warning").textContent = warnings.join(" ");
  $("warning").className = "banner" + (data.pool_error ? " error" : "") + (warnings.length ? "" : " hidden");
  renderRing(pool);
  renderChart(data.analytics);
  $("recent-calls").innerHTML = data.recent.length ? data.recent.map(row => '<div class="call"><span class="call-icon">' + icon(row.outcome === "success" ? "check" : row.outcome === "error" ? "info" : "search") + '</span><div class="call-main"><strong>' + esc(row.tool) + '</strong><small>' + time(row.timestamp, true) + ' · ' + (row.source === "ADMIN" ? "Playground" : "MCP 客户端") + '</small></div><div class="call-side">' + outcomeBadge(row.outcome) + '<small>' + duration(row.duration_ms) + ' · ' + number(row.count) + ' 条</small></div></div>').join("") : empty("还没有检索记录", "去 Playground 运行一次查询，或连接 MCP 客户端。");
}

function renderRing(pool) {
  const p = pool || { total: 0, available: 0, busy: 0, cooling: 0 };
  const circumference = 2 * Math.PI * 68;
  let offset = 0;
  const rings = [["available", p.available], ["busy", p.busy], ["cooling", p.cooling]].map(([name, count]) => {
    const length = p.total ? circumference * count / p.total : 0;
    const path = '<circle class="ring-' + name + '" cx="84" cy="84" r="68" fill="none" stroke-width="13" stroke-dasharray="' + length + ' ' + (circumference - length) + '" stroke-dashoffset="' + -offset + '"/>';
    offset += length;
    return path;
  }).join("");
  $("pool-ring").innerHTML = '<svg viewBox="0 0 168 168" role="img" aria-label="可用 ' + p.available + '，使用中 ' + p.busy + '，冷却 ' + p.cooling + '"><circle class="ring-base" cx="84" cy="84" r="68" fill="none" stroke-width="13"/>' + rings + '</svg><div class="ring-label"><strong>' + (pool ? number(p.available) : "—") + '</strong><span>可用 / ' + number(p.total) + ' 个账号</span></div>';
  $("pool-lines").innerHTML = [["正常可用", p.available, "purple"], ["正在使用", p.busy, "green"], ["失败冷却", p.cooling, "amber"]].map(([label, count, color]) => '<div class="pool-line"><i class="dot ' + color + '"></i>' + label + '<strong>' + number(count) + '</strong></div>').join("");
}

function renderChart(analytics) {
  const { points, totals, range } = analytics;
  $("trend-totals").innerHTML = [["本期调用", number(totals.total)], ["返回推文", number(totals.posts)], ["缓存命中", totals.total ? (totals.cached / totals.total * 100).toFixed(1) + "%" : "—"]].map(([label, value]) => '<div><strong>' + esc(value) + '</strong><span>' + label + '</span></div>').join("");
  // Match the SVG coordinate space to the actual card width so mobile labels
  // remain readable instead of shrinking a 720px desktop chart to 300px.
  const w = Math.max(240, Math.round($("chart").getBoundingClientRect().width) || 720);
  const h = w < 420 ? 190 : 214, left = 30, right = 20, top = 12, bottom = 28;
  const max = Math.max(4, ...points.map(p => p.total));
  const tick = Math.max(1, Math.ceil(max / 4));
  const x = i => left + i * (w - left - right) / Math.max(1, points.length - 1);
  const y = n => h - bottom - n / (tick * 4) * (h - top - bottom);
  let svg = '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="本期 ' + totals.total + ' 次调用">';
  for (let i = 0; i <= 4; i++) svg += '<line class="grid-line" x1="' + left + '" y1="' + y(i * tick) + '" x2="' + (w - right) + '" y2="' + y(i * tick) + '"/><text x="' + (left - 8) + '" y="' + (y(i * tick) + 4) + '" text-anchor="end">' + number(i * tick) + '</text>';
  points.forEach((p, i) => {
    if (i % Math.ceil(points.length / (w < 420 ? 3 : 6)) === 0 || i === points.length - 1) {
      const date = new Date(p.timestamp + 8 * 3600000);
      const label = range === "24h" ? String(date.getUTCHours()).padStart(2, "0") + ":00" : (date.getUTCMonth() + 1) + "/" + date.getUTCDate();
      const anchor = i === 0 ? "start" : i === points.length - 1 ? "end" : "middle";
      svg += '<text x="' + x(i) + '" y="' + (h - 6) + '" text-anchor="' + anchor + '">' + label + '</text>';
    }
  });
  const path = key => points.map((p, i) => (i ? "L" : "M") + x(i) + "," + y(p[key])).join(" ");
  if (totals.total) {
    svg += '<path class="area" d="' + path("total") + ' L' + x(points.length - 1) + ',' + y(0) + ' L' + x(0) + ',' + y(0) + ' Z"/>';
    for (const key of ["total", "success", "errors"]) svg += '<path class="series-' + key + '" fill="none" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round" d="' + path(key) + '"/>';
    points.forEach((p, i) => { svg += '<circle class="series-total" cx="' + x(i) + '" cy="' + y(p.total) + '" r="3" fill="var(--low)"><title>' + time(p.timestamp, true) + '：总调用 ' + p.total + '，有结果 ' + p.success + '，失败 / 取消 ' + p.errors + '，空结果 ' + p.empty + '</title></circle>'; });
  }
  $("chart").innerHTML = svg + '</svg>' + (!totals.total ? '<div class="chart-empty">还没有调用数据<span>真实检索后，趋势会从这里开始。</span></div>' : "");
}
const chartObserver = new ResizeObserver(() => { if (state.overview && state.view === "overview") renderChart(state.overview.analytics); });
chartObserver.observe($("chart"));

async function loadAccounts() {
  const version = ++state.accountVersion;
  const epoch = state.epoch;
  const params = new URLSearchParams({ page: String(state.accountPage), status: $("account-status").value, search: $("account-search").value.trim().toLowerCase() });
  const data = await api("/accounts?" + params);
  if (version !== state.accountVersion || epoch !== state.epoch || !state.connected) return;
  state.accounts = data;
  state.accountPage = data.page;
  $("account-count").textContent = number(data.total) + " 个账号";
  $("account-rows").innerHTML = data.accounts.length ? data.accounts.map(row => {
    const [label, cls] = row.status === "available" ? ["正常可用", "success"] : row.status === "busy" ? ["使用中", "busy"] : ["冷却中", "warning"];
    return '<tr><td class="mono" title="' + esc(row.id) + '">' + esc(row.id.slice(0, 10) + "…" + row.id.slice(-6)) + '</td><td><span class="badge ' + cls + '"><i class="dot"></i>' + label + '</span></td><td>' + number(row.failures) + '</td><td>' + time(row.last_used, true) + '</td><td>' + (row.cooldown_until || row.lease_until ? time(row.cooldown_until || row.lease_until, true) : "—") + '</td><td class="action-col"><button class="btn-text" data-reset="' + esc(row.id) + '"' + (row.status === "busy" || (!row.failures && row.status !== "cooling") ? " disabled" : "") + '>解除冷却</button></td></tr>';
  }).join("") : '<tr><td colspan="6">' + empty("没有匹配的账号", "试试更换筛选条件，或检查 R2 账号池。", "layers") + '</td></tr>';
  pagination("account", data);
}

async function loadRequests() {
  const version = ++state.requestVersion;
  const epoch = state.epoch;
  const params = new URLSearchParams({ page: String(state.requestPage), source: $("request-source").value, tool: $("request-tool").value, outcome: $("request-outcome").value });
  const data = await api("/requests?" + params);
  if (version !== state.requestVersion || epoch !== state.epoch || !state.connected) return;
  state.requests = data;
  state.requestPage = data.page;
  $("request-rows").innerHTML = data.requests.length ? data.requests.map(row => '<tr><td>' + time(row.timestamp, true) + '</td><td><span class="mono">' + esc(row.tool) + '</span>' + (row.code ? '<small class="cell-sub">' + esc(row.code) + '</small>' : '') + '</td><td><span class="badge ' + (row.source === "MCP" ? "purple" : "") + '">' + (row.source === "ADMIN" ? "Playground" : "MCP") + '</span></td><td>' + outcomeBadge(row.outcome) + '</td><td>' + duration(row.duration_ms) + '</td><td>' + number(row.attempts) + '</td><td>' + number(row.count) + '</td><td>' + (row.cached ? '<span class="badge success">命中</span>' : '<span class="muted">—</span>') + '</td></tr>').join("") : '<tr><td colspan="8">' + empty("暂无请求记录", "这里只记录业务调用，不包含管理接口和协议握手。") + '</td></tr>';
  pagination("request", data);
}

function pagination(prefix, data) {
  $(prefix + "-page-info").textContent = data.total ? "共 " + number(data.total) + " 条 · 第 " + (data.page + 1) + " / " + Math.ceil(data.total / data.page_size) + " 页" : "共 0 条";
  $(prefix + "-prev").disabled = data.page === 0;
  $(prefix + "-next").disabled = (data.page + 1) * data.page_size >= data.total;
}
for (const prefix of ["account", "request"]) for (const direction of ["prev", "next"]) $(prefix + "-" + direction).addEventListener("click", async () => {
  const key = prefix + "Page";
  state[key] = Math.max(0, state[key] + (direction === "next" ? 1 : -1));
  try { await (prefix === "account" ? loadAccounts() : loadRequests()); }
  catch (error) { toast(error.message, true); }
});
$("account-status").addEventListener("change", () => { state.accountPage = 0; void loadAccounts().catch(error => toast(error.message, true)); });
let searchDebounce;
$("account-search").addEventListener("input", () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => { state.accountPage = 0; void loadAccounts().catch(error => toast(error.message, true)); }, 250);
});
for (const id of ["request-source", "request-tool", "request-outcome"]) $(id).addEventListener("change", () => { state.requestPage = 0; void loadRequests().catch(error => toast(error.message, true)); });

$("account-rows").addEventListener("click", async event => {
  const button = event.target.closest("[data-reset]");
  if (!button || button.disabled) return;
  const dialog = $("confirm-dialog");
  dialog.returnValue = "cancel";
  dialog.showModal();
  const confirmed = await new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true }));
  if (!confirmed || !state.connected) return;
  button.disabled = true;
  try {
    await api("/accounts/reset-cooldown", { method: "POST", body: JSON.stringify({ id: button.dataset.reset }) });
    toast("已解除账号冷却");
    await loadAccounts(); await refresh();
  } catch (error) { toast(error.message, true); button.disabled = false; }
});

function updateTool() {
  const tool = $("tool").value;
  $("handles-field").classList.toggle("hidden", tool !== "x_search");
  $("strict-field").classList.toggle("hidden", tool !== "x_search");
  $("days-field").classList.toggle("hidden", tool === "x_thread");
  $("query-label").textContent = tool === "x_search" ? "搜索内容" : tool === "x_user" ? "账号名称" : "推文链接 / Status ID";
  $("query").placeholder = tool === "x_search" ? "例如：Cloudflare Workers 的最新进展" : tool === "x_user" ? "例如：@Cloudflare" : "https://x.com/…/status/…";
  $("query").value = "";
}
$("tool").addEventListener("change", updateTool);
$("search-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (state.controller) return;
  const tool = $("tool").value;
  const query = $("query").value.trim();
  const args = { limit: Number($("limit").value) };
  if (tool !== "x_thread") args.days = Number($("days").value);
  if (tool === "x_search") { args.query = query; args.handles = $("handles").value.split(/[,，\s]+/).filter(Boolean); args.strict = $("strict").checked; }
  else if (tool === "x_user") args.handle = query;
  else args.url = query;
  const epoch = state.epoch;
  const controller = new AbortController();
  state.controller = controller;
  state.result = null;
  $("run").disabled = true;
  $("cancel").classList.remove("hidden");
  $("copy-result").disabled = true;
  $("result-json").textContent = "正在检索…";
  $("result-cards").innerHTML = '<div class="empty result-empty"><div class="busy-spinner"></div><strong>正在检索实时讨论</strong><p>等待上游返回结构化推文，可随时取消。</p></div>';
  $("result-meta").replaceChildren();
  $("result-warnings").classList.add("hidden");
  const start = performance.now();
  try {
    const result = await api("/playground", { method: "POST", signal: controller.signal, body: JSON.stringify({ tool, arguments: args }) });
    if (epoch !== state.epoch || !state.connected) return;
    state.result = result;
    $("result-json").textContent = JSON.stringify(result, null, 2);
    $("copy-result").disabled = false;
    $("result-meta").innerHTML = '<span class="badge purple">' + number(result.count) + ' 条推文</span><span class="badge">' + duration(performance.now() - start) + '</span><span class="badge">上游尝试 ' + number(result.attempts) + '</span>' + (result.cached ? '<span class="badge success">缓存命中</span>' : '') + (result.source ? '<span class="badge">来源 ' + esc(result.source) + '</span>' : '');
    $("result-warnings").textContent = (result.warnings || []).join("\n");
    $("result-warnings").classList.toggle("hidden", !result.warnings?.length);
    $("result-cards").innerHTML = result.posts.length ? result.posts.map(renderPost).join("") : empty("没有匹配的原始推文", "查看上方提示，或尝试调整关键词、日期与严格匹配。", "search");
  } catch (error) {
    if (epoch !== state.epoch || !state.connected) return;
    const cancelled = controller.signal.aborted;
    $("result-cards").innerHTML = empty(cancelled ? "已取消本次检索" : "检索未完成", cancelled ? "你可以修改参数后重新运行。" : error.message, cancelled ? "clock" : "info");
    $("result-json").textContent = JSON.stringify({ error: cancelled ? "请求已取消" : error.message }, null, 2);
    if (!cancelled) toast(error.message, true);
  } finally {
    if (state.controller === controller) state.controller = null;
    $("run").disabled = false;
    $("cancel").classList.add("hidden");
    if (epoch === state.epoch && state.connected) void refresh();
  }
});
$("cancel").addEventListener("click", () => state.controller?.abort());
$("search-form").addEventListener("keydown", event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); if (!state.controller) $("search-form").requestSubmit(); } });
for (const button of document.querySelectorAll("[data-result]")) button.addEventListener("click", () => {
  state.resultMode = button.dataset.result;
  $("result-cards").classList.toggle("hidden", state.resultMode !== "cards");
  $("result-json").classList.toggle("hidden", state.resultMode !== "json");
  document.querySelectorAll("[data-result]").forEach(el => el.setAttribute("aria-pressed", String(el === button)));
});

function renderPost(post) {
  // Always construct known X links. Never use untrusted upstream URLs in href.
  const valid = /^[A-Za-z0-9_]{1,15}$/.test(post.handle) && /^\d{10,25}$/.test(post.id);
  const link = valid ? 'https://x.com/' + post.handle + '/status/' + post.id : '';
  return '<article class="post"><div class="post-head"><span class="avatar">' + esc((post.author || post.handle || "X").slice(0, 1).toUpperCase()) + '</span><div class="post-author"><strong>' + esc(post.author) + '</strong><span>@' + esc(post.handle) + '</span></div><time>' + (post.created_at ? time(post.created_at, true) : "未知时间") + '</time></div><p class="post-text">' + esc(post.text || "（该推文没有文字正文）") + '</p><div class="post-foot">' + (post.likes !== undefined ? '<span>喜欢 ' + number(post.likes) + '</span>' : '') + (post.views !== undefined ? '<span>浏览 ' + number(post.views) + '</span>' : '') + (post.replies !== undefined ? '<span>回复 ' + number(post.replies) + '</span>' : '') + (link ? '<a href="' + esc(link) + '" target="_blank" rel="noopener noreferrer">查看原文' + icon("arrow") + '</a>' : '') + '</div></article>';
}

function renderSettings() {
  const { config: cfg, server } = state.overview;
  $("endpoint").value = server.endpoint;
  $("client-config").textContent = JSON.stringify({ mcpServers: { xsearch: { type: "http", url: server.endpoint, headers: { Authorization: "Bearer <CALL_KEY>" } } } }, null, 2);
  $("security-list").innerHTML = [
    ["shield", "管理密码与会话", "独立密码 · HttpOnly · SameSite=Strict · 8 小时", "权限已分离", "success"],
    ["lock", "账号池存储", "私有 R2 · AES-256-GCM · " + cfg.pool_object, cfg.secrets_configured ? "密钥已配置" : "缺少密钥", cfg.secrets_configured ? "success" : "error"],
    ["layers", "账号调度", "SQLite Durable Object · 独占租约", "持久化", "purple"],
    ["info", "URL 令牌模式", "建议仅使用 Authorization: Bearer", cfg.url_token ? "兼容已开启" : "已关闭", cfg.url_token ? "warning" : "success"],
  ].map(([symbol, title, note, value, cls]) => '<div class="settings-item">' + icon(symbol) + '<div>' + title + '<small>' + esc(note) + '</small></div><span class="badge ' + cls + '">' + value + '</span></div>').join("");
  const items = [
    ["模型模式", cfg.model, "XSEARCH_MODEL"], ["请求总预算", cfg.timeout_seconds + " s", "XSEARCH_TIMEOUT"],
    ["单账号预算", cfg.attempt_seconds + " s", "XSEARCH_ATTEMPT_TIMEOUT"], ["最大尝试账号数", cfg.max_attempts, "XSEARCH_MAX_ATTEMPTS"],
    ["并发对冲", cfg.hedge + " 路", "XSEARCH_HEDGE"], ["结果早退空闲", cfg.idle_seconds + " s", "XSEARCH_EARLY_EXIT_IDLE"],
    ["缓存有效期", cfg.cache_ttl ? cfg.cache_ttl + " s" : "已禁用", "XSEARCH_CACHE_TTL"], ["失败冷却", cfg.cooldown_base_seconds + "–" + cfg.cooldown_max_seconds + " s", "XSEARCH_COOLDOWN_BASE / MAX"],
    ["第三方镜像", cfg.mirrors ? "已启用" : "已禁用", "XSEARCH_ENABLE_MIRRORS"], ["浏览器 Origin", cfg.origins.join(", ") || "仅同源 / 原生客户端", "XSEARCH_ALLOWED_ORIGINS"],
    ["认证方式", "独立调用密钥", "后台创建 · SHA-256 哈希存储"], ["服务版本", server.version, "无状态 Streamable HTTP"],
  ];
  $("config-grid").innerHTML = items.map(([label, value, key]) => '<div class="config-item"><span>' + label + '</span><strong>' + esc(value) + '</strong><code>' + esc(key) + '</code></div>').join("");
}

async function copy(value) {
  try { await navigator.clipboard.writeText(value); toast("已复制到剪贴板"); }
  catch { toast("无法访问剪贴板，请选中文本后手动复制", true); }
}
async function loadKeys() {
  const version = ++state.keyVersion;
  const epoch = state.epoch;
  const data = await api("/keys");
  if (!state.connected || epoch !== state.epoch || version !== state.keyVersion) return;
  state.keys = data.keys;
  $("key-count").textContent = data.keys.length + " 把 · " + data.keys.filter(key => key.enabled).length + " 把启用";
  $("key-rows").innerHTML = data.keys.length ? data.keys.map(key => '<tr><td class="key-name">' + esc(key.name) + '</td><td class="mono">' + esc(key.hint) + '</td><td><span class="badge ' + (key.enabled ? 'success' : 'warning') + '">' + (key.enabled ? '已启用' : '已停用') + '</span></td><td>' + time(key.created_at, true) + '</td><td>' + time(key.last_used, true) + '</td><td>' + number(key.requests) + '</td><td class="action-col"><button class="btn-text" data-key-action="rename" data-key-id="' + esc(key.id) + '">备注</button><button class="btn-text" data-key-action="toggle" data-key-id="' + esc(key.id) + '">' + (key.enabled ? '停用' : '启用') + '</button><button class="btn-text danger" data-key-action="delete" data-key-id="' + esc(key.id) + '">删除</button></td></tr>').join('') : '<tr><td colspan="7">' + empty("还没有调用密钥", "创建第一把密钥，即可连接 MCP 客户端。", "key") + '</td></tr>';
}
$("key-form").addEventListener("submit", async event => {
  event.preventDefault();
  const epoch = state.epoch;
  $("create-key").disabled = true;
  try {
    const result = await api("/keys", { method: "POST", body: JSON.stringify({ name: $("key-name").value.trim() }) });
    if (!state.connected || epoch !== state.epoch) return;
    $("key-name").value = "";
    $("new-key-value").value = result.token;
    $("new-key-dialog").showModal();
    await loadKeys();
  } catch (error) { toast(error.message, true); }
  finally { $("create-key").disabled = false; }
});
$("new-key-dialog").addEventListener("close", () => { $("new-key-value").value = ""; });
$("copy-new-key").addEventListener("click", () => { void copy($("new-key-value").value); });
$("key-action-form").addEventListener("submit", event => {
  if (event.submitter?.value === "confirm" && !$("key-edit-field").classList.contains("hidden") && !$("key-edit-name").value.trim()) {
    event.preventDefault(); $("key-edit-name").focus(); toast("请填写名称 / 备注", true);
  }
});
$("key-rows").addEventListener("click", async event => {
  const button = event.target.closest("[data-key-action]");
  if (!button) return;
  const key = state.keys.find(item => item.id === button.dataset.keyId);
  if (!key) return;
  const action = button.dataset.keyAction;
  const rename = action === "rename";
  const deleting = action === "delete";
  $("key-action-title").textContent = rename ? "编辑名称 / 备注" : deleting ? "删除这把调用密钥？" : key.enabled ? "停用这把调用密钥？" : "重新启用调用密钥？";
  $("key-action-message").textContent = deleting ? "删除后客户端将无法继续认证，且不能恢复。请先确认不再使用这把密钥。" : rename ? "备注仅用于识别客户端，不会改变密钥本身。" : key.enabled ? "停用后新的请求立即被拒绝；你可以随时重新启用。" : "启用后，持有这把密钥的客户端可以再次调用 MCP。";
  $("key-edit-field").classList.toggle("hidden", !rename);
  $("key-edit-name").value = key.name;
  $("key-action-confirm").textContent = deleting ? "确认删除" : rename ? "保存备注" : key.enabled ? "确认停用" : "确认启用";
  const dialog = $("key-action-dialog");
  const epoch = state.epoch;
  dialog.returnValue = "cancel";
  dialog.showModal();
  const confirmed = await new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true }));
  if (!confirmed || !state.connected || epoch !== state.epoch) return;
  const body = { id: key.id, ...(rename ? { name: $("key-edit-name").value.trim() } : deleting ? {} : { enabled: !key.enabled }) };
  try {
    await api("/keys", { method: deleting ? "DELETE" : "PATCH", body: JSON.stringify(body) });
    toast(deleting ? "已删除调用密钥" : rename ? "已保存备注" : key.enabled ? "已停用调用密钥" : "已启用调用密钥");
    await loadKeys();
  } catch (error) { toast(error.message, true); }
});
$("copy-endpoint").addEventListener("click", () => { void copy($("endpoint").value); });
$("copy-config").addEventListener("click", () => { void copy($("client-config").textContent); });
$("copy-result").addEventListener("click", () => { if (state.result) void copy(JSON.stringify(state.result, null, 2)); });

// Restore a server-verified session; do not store or reconstruct the original access token.
void api("/overview?range=" + state.range).then(connected).catch(() => { $("token").focus(); });
