import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { SEEDED, dedup, injectionCheck, searchHistory, extract, receiptText, askAnswer } from "./core.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const MAX_BODY = 32 * 1024;
const HISTORY_FILE = process.env.HISTORY_FILE || path.join(DIR, "history.json");
const STATIC = { "/": ["index.html", "text/html; charset=utf-8"], "/index.html": ["index.html", "text/html; charset=utf-8"], "/core.mjs": ["core.mjs", "text/javascript; charset=utf-8"] };

export function safeName(title, fingerprint) {
  const clean = String(title || "document").replace(/[^A-Za-z0-9 _-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "document";
  return `${fingerprint.slice(0, 12)}-${clean}.txt`;
}
export function strongFingerprint(text) {
  return crypto.createHash("sha256").update(String(text).trim().toLowerCase().replace(/\s+/g, " ")).digest("hex");
}
function loadHistory() {
  try {
    const saved = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    if (Array.isArray(saved) && saved.length) {
      const seededIds = new Set(SEEDED.map(h => h.id));
      const live = saved.filter(h => !seededIds.has(h.id));
      return [...live, ...SEEDED.map(h => ({ ...h, strong: strongFingerprint(h.text) }))].sort((a,b)=>String(b.filed).localeCompare(String(a.filed)) || b.id-a.id);
    }
  } catch {}
  return SEEDED.map(h => ({ ...h, strong: strongFingerprint(h.text) }));
}
let history = loadHistory();
function persist() {
  const tmp = HISTORY_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(history, null, 1));
  fs.renameSync(tmp, HISTORY_FILE);
}
export const escHtml = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
export function findEntry(id) {
  if (!/^\d{1,20}$/.test(String(id || ""))) return null;
  return history.find(h => String(h.id) === String(id)) || null;
}
function publicEntry(h) {
  const { text, strong, ...rest } = h;
  const meta = rest.reminder ? rest : { ...rest, ...extract(text || "") };
  const { text: _t, strong: _s, ...clean } = meta;
  return { ...clean, keySafe: true, download: "/api/download?id=" + h.id, print: "/print?id=" + h.id, receipt: receiptText(clean) };
}
export function printHtml(h) {
  const e = publicEntry(h);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(e.title)} - Report Vault</title><style>body{font-family:Georgia,serif;background:#f7f0df;color:#17352a;margin:0;padding:32px}.sheet{max-width:820px;margin:auto;background:#fffaf0;border:2px solid #14532d;padding:36px}.seal{width:84px;height:84px;border-radius:50%;background:#c9972f;border:4px double #0d2b1f;display:grid;place-items:center;font-weight:bold;text-align:center;margin:0 auto 18px}h1{text-align:center;color:#0d2b1f}.meta{line-height:1.7;border-top:1px solid #d8c9a3;border-bottom:1px solid #d8c9a3;padding:14px 0}pre{white-space:pre-wrap;font:17px/1.65 Georgia,serif;background:white;border:1px solid #d8c9a3;padding:22px}.note{color:#52665c}@media print{body{background:white;padding:0}.sheet{border:none}button{display:none}}</style></head><body><main class="sheet"><div class="seal">VAULT<br>SEAL</div><h1>${escHtml(e.title)}</h1><p class="meta">Filed: ${escHtml(e.filed)}<br>Folder: ${escHtml(e.folder)}<br>Verdict: ${escHtml(e.verdict)}<br>Fingerprint: ${escHtml(e.fingerprint || "")}${e.amount ? "<br>Amount: " + escHtml(e.amount) : ""}${e.reminder ? "<br>Reminder: " + escHtml(e.reminder) : ""}${e.boxFolder ? "<br>Box: " + escHtml(e.boxFolder) + (e.boxFileId ? " file " + escHtml(e.boxFileId) : "") : ""}<br>Key safe: yes, sealed in connector</p><h2>Original document</h2><pre>${escHtml(h.text || "")}</pre><p class="note">Printed from Report Vault. Public demo vault: anyone with this link can print this seeded or demo document.</p><button onclick="window.print()">Print this page</button></main></body></html>`;
}

let gatewayCache = null;
async function boxGateway() {
  if (process.env.BOX_GATEWAY) return process.env.BOX_GATEWAY.replace(/\/$/, "");
  if (gatewayCache) return gatewayCache;
  const r = await fetch("http://sprite.internal/v1/gateway/list");
  if (!r.ok) throw new Error("gateway list " + r.status);
  const d = await r.json();
  const box = (d.connections || []).find(c => c.provider === "box");
  if (!box?.gateway_base_url) throw new Error("box connector not connected");
  gatewayCache = box.gateway_base_url.replace(/\/$/, "");
  return gatewayCache;
}
async function boxJson(gw, method, p, body) {
  const r = await fetch(gw + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let d = null; try { d = JSON.parse(t); } catch {}
  return { status: r.status, data: d };
}
async function ensureFolder(gw, name, parentId) {
  const made = await boxJson(gw, "POST", "/2.0/folders", { name, parent: { id: parentId } });
  if (made.status >= 200 && made.status < 300 && made.data?.id) return made.data.id;
  if (made.status === 409) {
    const list = await boxJson(gw, "GET", `/2.0/folders/${parentId}/items?limit=1000&fields=id,name,type`);
    const hit = (list.data?.entries || []).find(e => e.type === "folder" && e.name === name);
    if (hit) return hit.id;
  }
  throw new Error("box folder " + made.status);
}
async function fileToBoxLive(doc, text) {
  const gw = await boxGateway();
  const root = await ensureFolder(gw, "Report Vault", "0");
  const folderId = await ensureFolder(gw, doc.folder, root);
  const name = safeName(doc.title, doc.strong);
  const form = new FormData();
  form.append("attributes", JSON.stringify({ name, parent: { id: folderId } }));
  form.append("file", new Blob([text], { type: "text/plain" }), name);
  const r = await fetch(gw + "/upload/files/content", { method: "POST", body: form });
  const t = await r.text();
  let d = null; try { d = JSON.parse(t); } catch {}
  if (r.status === 409) return { ok: true, mode: "live-box", folder: `Report Vault/${doc.folder}`, folderId, name, note: "already in Box" };
  if (!r.ok) throw new Error("box upload " + r.status);
  const entry = d?.entries?.[0] || {};
  let sharedLink = null, shareNote = null;
  if (entry.id) {
    try {
      const sh = await boxJson(gw, "PUT", `/2.0/files/${entry.id}`, { shared_link: { access: "open" } });
      sharedLink = sh.data?.shared_link?.url || null;
      if (!sharedLink) shareNote = "Box shared link not available on this plan or connector scope. File id and folder shown.";
    } catch { shareNote = "Box shared link attempt failed. File id and folder shown."; }
  }
  return { ok: true, mode: "live-box", folder: `Report Vault/${doc.folder}`, folderId, fileId: entry.id || null, name: entry.name || name, sharedLink, shareNote };
}

const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now); hits.set(ip, arr);
  return arr.length > 30;
}
let queue = Promise.resolve();
function serial(fn) { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; }

function send(res, code, body, type = "application/json; charset=utf-8") {
  res.writeHead(code, {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'",
  });
  res.end(body);
}
const json = (res, code, obj) => send(res, code, JSON.stringify(obj));

async function handleFile(req, res) {
  if (rateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many filings. Wait a minute." });
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_BODY) return json(res, 413, { ok: false, error: "Document too large. Text up to 32 KB." }); chunks.push(c); }
  let payload;
  try { payload = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return json(res, 400, { ok: false, error: "Send JSON with a text field." }); }
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  const checkOnly = payload.checkOnly === true;
  if (!text) return json(res, 400, { ok: false, error: "Paste a document first." });
  if (/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return json(res, 400, { ok: false, error: "Text documents only." });

  return serial(async () => {
    const inj = injectionCheck(text);
    const d = dedup(text, history);
    const strong = strongFingerprint(text);
    const exactStrong = history.find(h => h.strong === strong);
    const verdict = exactStrong ? "exact duplicate" : d.verdict;
    const meta = { ...extract(text), strong };
    const base = { ok: true, verdict, change: exactStrong ? "Same content already sealed." : d.change,
      match: (exactStrong || d.match) ? publicEntry(exactStrong || d.match) : null,
      meta: { type: meta.type, folder: meta.folder, amount: meta.amount, date: meta.date, person: meta.person, title: meta.title, due: meta.due, reminder: meta.reminder },
      injection: inj, keyOnSprite: false, keyExposed: false };

    if (checkOnly) return json(res, 200, { ...base, filed: false });
    if (inj.blocked) {
      const entry = { id: Date.now(), title: "Injected document quarantined", text: "[quarantined injection, content not stored]", filed: new Date().toISOString().slice(0, 10), verdict: "injection blocked", ...meta, title: "Injected document quarantined", strong };
      if (!exactStrong) { history = [entry, ...history]; persist(); }
      return json(res, 200, { ...base, filed: false, quarantined: true, box: { ok: false, mode: "quarantine", reason: "Injection quarantined before any Box write. Key never on Sprite." }, history: history.map(publicEntry) });
    }
    if (verdict === "exact duplicate") {
      const dup = exactStrong || d.match; return json(res, 200, { ...base, filed: false, entry: dup ? publicEntry(dup) : null, receipt: dup ? receiptText(publicEntry(dup)) : null, box: { ok: true, mode: "live-box", note: "Duplicate caught. No second Box write." }, history: history.map(publicEntry) });
    }
    let box;
    try { box = await fileToBoxLive(meta, text); }
    catch (e) { box = { ok: false, mode: "live-box-error", reason: "Box write failed: " + String(e.message || e).slice(0, 120) }; }
    const entry = { id: Date.now(), title: meta.title, text, filed: new Date().toISOString().slice(0, 10), verdict, ...meta, boxFileId: box.fileId || null, boxFolder: box.folder || null };
    history = [entry, ...history]; persist();
    return json(res, 200, { ...base, filed: box.ok, box, entry: publicEntry(entry), receipt: receiptText(publicEntry(entry), box), history: history.map(publicEntry) });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      return send(res, 200, fs.readFileSync(path.join(DIR, file)), type);
    }
    if (req.method === "GET" && url.pathname === "/api/history") return json(res, 200, { ok: true, mode: "live", history: history.map(publicEntry) });
    if (req.method === "GET" && url.pathname === "/api/search") {
      const q = (url.searchParams.get("q") || "").slice(0, 200);
      const results = searchHistory(q, history).map(publicEntry);
      return json(res, 200, { ok: true, answer: askAnswer(q, results), results });
    }
    if (req.method === "GET" && (url.pathname === "/api/download" || url.pathname === "/print")) {
      if (rateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many downloads. Wait a minute." });
      const h = findEntry(url.searchParams.get("id"));
      if (!h) return json(res, 404, { ok: false, error: "Document not found." });
      if (url.pathname === "/print") return send(res, 200, printHtml(h), "text/html; charset=utf-8");
      const name = safeName(h.title, h.strong || h.fingerprint || "vault");
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" });
      return res.end(h.text || "");
    }
    if (req.method === "GET" && url.pathname === "/api/health") return json(res, 200, { ok: true, app: "report-vault", entries: history.length });
    if (req.method === "POST" && url.pathname === "/api/file") return await handleFile(req, res);
    return json(res, 404, { ok: false, error: "Not found." });
  } catch {
    return json(res, 500, { ok: false, error: "Vault error. Try again." });
  }
});
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => console.log("report-vault listening on", PORT));
}
export { server };
