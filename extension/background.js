// Detecta manifiestos (HLS/DASH) y archivos de video/audio que carga cada pestaña.
// Todo el estado vive en chrome.storage.session (el service worker puede dormirse en cualquier momento)
// y las escrituras pasan por una cola para que dos eventos simultáneos no se pisen.

const MAX_PER_TAB = 20;
const MIN_FILE_BYTES = 150 * 1024; // ignora archivos chicos (fragmentos, anuncios mínimos)
const TYPES = ["media", "xmlhttprequest", "other"];
const SKIP_HOST = /(^|\.)googlevideo\.com$/i; // YouTube: se descarga con "Descargar esta página"
const FILE_RE = /\.(mp4|webm|m4v|mov|mkv|mp3|m4a|aac|ogg|opus|flac|wav)$/i;
const SEGMENT_RE = /\.(ts|m4s|cmfv|cmfa)$/i;
const PAIR_ORIGINS = ["http://127.0.0.1:8000/", "http://localhost:8000/"];

chrome.action.setBadgeBackgroundColor({ color: "#0f6b62" });

let queue = Promise.resolve();
function enqueue(fn) {
  queue = queue.then(fn).catch((e) => console.error("VideoDL:", e));
  return queue;
}

const tabKey = (tabId) => `tab:${tabId}`;

function originOf(url) {
  try { return new URL(url).origin; } catch (_) { return ""; }
}

function header(d, name) {
  const h = (d.responseHeaders || []).find((x) => x.name.toLowerCase() === name);
  return h ? h.value : "";
}

function classify(d) {
  let u;
  try { u = new URL(d.url); } catch (_) { return null; }
  if (!/^https?:$/.test(u.protocol) || SKIP_HOST.test(u.hostname)) return null;

  const path = u.pathname;
  const ctype = header(d, "content-type").split(";")[0].trim().toLowerCase();
  let kind = null;
  if (/\.m3u8$/i.test(path) || /mpegurl/.test(ctype)) kind = "hls";
  else if (/\.mpd$/i.test(path) || /dash\+xml/.test(ctype)) kind = "dash";
  else if (SEGMENT_RE.test(path) || /mp2t|iso\.segment/.test(ctype)) return null;
  else if (/^(video|audio)\//.test(ctype) || FILE_RE.test(path)) kind = "file";
  if (!kind) return null;
  if (kind === "file" && /^(text|image)\//.test(ctype)) return null;

  let size = null;
  const range = header(d, "content-range").match(/\/(\d+)$/);
  if (range) size = Number(range[1]);
  else {
    const len = parseInt(header(d, "content-length"), 10);
    if (!Number.isNaN(len)) size = len;
  }
  if (kind === "file" && size !== null && size < MIN_FILE_BYTES) return null;

  return { kind, ctype, size, key: u.origin + u.pathname };
}

async function setBadge(tabId, n) {
  try { await chrome.action.setBadgeText({ tabId, text: n ? String(n) : "" }); } catch (_) { /* pestaña cerrada */ }
}

async function addItem(d, det) {
  let tabUrl = "";
  try { tabUrl = (await chrome.tabs.get(d.tabId)).url || ""; } catch (_) { return; } // pestaña cerrada

  // Referer/Origin que el navegador habría mandado (el iframe del reproductor puede ser de otro sitio)
  const origin = d.initiator && d.initiator !== "null" ? d.initiator : originOf(tabUrl);
  const referer = origin && originOf(tabUrl) === origin && tabUrl ? tabUrl : origin ? origin + "/" : "";

  const key = tabKey(d.tabId);
  const stored = await chrome.storage.session.get(key);
  const list = stored[key] || [];
  const i = list.findIndex((x) => x.key === det.key);
  if (i >= 0) list.splice(i, 1); // se reemplaza por la versión más nueva (los links temporales cambian)
  list.unshift({ ...det, url: d.url, origin, referer, time: Date.now() });
  if (list.length > MAX_PER_TAB) list.length = MAX_PER_TAB;
  await chrome.storage.session.set({ [key]: list });
  await setBadge(d.tabId, list.length);
}

async function clearTab(tabId) {
  await chrome.storage.session.remove(tabKey(tabId));
  await setBadge(tabId, 0);
}

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    if (d.tabId < 0 || (d.statusCode !== 200 && d.statusCode !== 206)) return;
    const det = classify(d);
    if (det) enqueue(() => addItem(d, det));
  },
  { urls: ["<all_urls>"], types: TYPES },
  ["responseHeaders"]
);

// Navegación completa o recarga: la lista de esa pestaña empieza de cero
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") enqueue(() => clearTab(tabId));
});
chrome.tabs.onRemoved.addListener((tabId) => {
  enqueue(() => chrome.storage.session.remove(tabKey(tabId)));
});

// Vinculación automática: la página local de VideoDL le pasa su token
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== "pair" || typeof msg.token !== "string" || !msg.token) return;
  const fromLocalPage = sender.url && PAIR_ORIGINS.some((o) => sender.url.startsWith(o));
  if (fromLocalPage) enqueue(() => chrome.storage.local.set({ token: msg.token }));
});
