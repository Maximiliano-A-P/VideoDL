const SERVER = "http://127.0.0.1:8000";
const $ = (id) => document.getElementById(id);

let token = "";
let tab = null;
let online = false; // el servidor responde y el token es válido
let sending = false;
let currentItems = [];

async function api(path, body) {
  const res = await fetch(SERVER + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-Token": token },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = data.detail;
    const err = new Error(typeof d === "string" ? d : (d && d.message) || "Ocurrió un error.");
    err.status = res.status;
    throw err;
  }
  return data;
}

function showError(msg) { $("error").textContent = msg || ""; }

function isHttp(url) { return /^https?:\/\//i.test(url || ""); }

/* ---- Conexión con el servidor ---- */
function setState(state) {
  online = state === "ok";
  const status = $("status");
  status.classList.toggle("ok", online);
  status.textContent = online ? "Conectado" : state === "auth" ? "Sin vincular" : "Sin conexión";
  $("setup").hidden = online;
  $("tokenRow").hidden = state !== "auth";
  $("setupMsg").textContent = state === "auth"
    ? "Falta vincular la extensión. Abrí VideoDL (se vincula sola) o pegá el token que aparece en la consola del servidor."
    : "VideoDL no está abierto. Ejecutá server.py y volvé a abrir esto.";
  refreshButtons();
}

async function checkConnection() {
  try {
    await fetch(SERVER + "/health");
  } catch (_) {
    setState("offline");
    return;
  }
  try {
    await api("/config");
    setState("ok");
  } catch (e) {
    setState(e.status === 401 ? "auth" : "offline");
  }
}

function refreshButtons() {
  const canSend = online && !sending;
  $("page").disabled = !canSend || !isHttp(tab && tab.url);
  document.querySelectorAll("#items button").forEach((b) => { b.disabled = !canSend; });
}

/* ---- Lista de videos detectados ---- */
function fmtSize(b) {
  if (!b) return "";
  const mb = b / 1048576;
  return mb >= 1024 ? (mb / 1024).toFixed(2) + " GB" : (mb >= 10 ? Math.round(mb) : mb.toFixed(1)) + " MB";
}

function fileName(url) {
  try {
    const u = new URL(url);
    const last = u.pathname.split("/").filter(Boolean).pop();
    return decodeURIComponent(last || u.hostname);
  } catch (_) {
    return url;
  }
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch (_) { return ""; }
}

const KIND_LABEL = { hls: "HLS", dash: "DASH", file: "Archivo" };

function render(items) {
  currentItems = items || [];
  $("items").replaceChildren(...currentItems.map((it) => {
    const li = document.createElement("li");
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = KIND_LABEL[it.kind] || it.kind;
    const info = document.createElement("div");
    info.className = "info";
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = fileName(it.url);
    name.title = it.url;
    const sub = document.createElement("div");
    sub.className = "sub";
    sub.textContent = [hostOf(it.url), fmtSize(it.size)].filter(Boolean).join(" · ");
    info.append(name, sub);
    const btn = document.createElement("button");
    btn.textContent = "Enviar";
    btn.addEventListener("click", () => send(it.url, it.referer, it.origin, tab && tab.title));
    li.append(badge, info, btn);
    return li;
  }));
  $("empty").hidden = currentItems.length > 0;
  refreshButtons();
}

/* ---- Envío a VideoDL ---- */
async function collectCookies(urls) {
  const seen = new Map();
  for (const url of urls) {
    if (!isHttp(url)) continue;
    try {
      for (const c of await chrome.cookies.getAll({ url })) {
        seen.set(`${c.domain}|${c.path}|${c.name}`, {
          domain: c.domain, path: c.path, secure: c.secure,
          expires: c.expirationDate || null, name: c.name, value: c.value,
        });
      }
    } catch (_) { /* sin permiso para esa URL */ }
  }
  return [...seen.values()];
}

async function openUI(hash) {
  const target = SERVER + "/" + (hash || "");
  const tabs = await chrome.tabs.query({ url: [SERVER + "/*", "http://localhost:8000/*"] });
  if (tabs.length) {
    await chrome.tabs.update(tabs[0].id, { url: target, active: true });
    await chrome.windows.update(tabs[0].windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: target });
  }
}

async function send(url, referer, origin, title) {
  if (sending || !online) return;
  sending = true;
  refreshButtons();
  showError("");
  try {
    const cookies = await collectCookies([url, tab && tab.url]);
    const headers = {};
    if (referer) headers.Referer = referer;
    if (origin) headers.Origin = origin;
    const { id } = await api("/handoff", {
      url,
      headers: Object.keys(headers).length ? headers : null,
      cookies,
      title: title || null,
    });
    await openUI("#h=" + id);
    window.close();
  } catch (e) {
    showError(e.message);
  } finally {
    sending = false;
    refreshButtons();
  }
}

/* ---- Inicio ---- */
async function init() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  token = (await chrome.storage.local.get("token")).token || "";

  const key = "tab:" + (tab ? tab.id : -1);
  render((await chrome.storage.session.get(key))[key]);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes[key]) render(changes[key].newValue);
  });

  $("page").addEventListener("click", () => send(tab.url, null, null, null));
  $("openUI").addEventListener("click", async () => { await openUI(""); window.close(); });
  $("saveToken").addEventListener("click", async () => {
    const t = $("tokenInput").value.trim();
    if (!t) return;
    token = t;
    await chrome.storage.local.set({ token });
    await checkConnection();
  });

  await checkConnection();
}

init();
