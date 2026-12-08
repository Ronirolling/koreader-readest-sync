var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/main.ts
var main_exports = {};
__export(main_exports, {
  default: () => ReadestPlugin
});
module.exports = __toCommonJS(main_exports);
var import_obsidian4 = require("obsidian");

// src/api.ts
var import_obsidian = require("obsidian");
var ORIGIN = "https://web.readest.com";
var SUPABASE = "https://readest.supabase.co";

// Obsidian's requestUrl works on both desktop and mobile. The old Node.js
// fallback was removed so the plugin can run on iOS. Transient failures are
// retried here instead, which keeps the same code safe on desktop and mobile.
var RETRY_DELAYS = [300, 900, 1800];
function isTransientNetworkError(error) {
  const message = String(error?.message ?? error ?? "");
  return /ERR_CONNECTION|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|aborted|network|failed to fetch/i.test(message);
}
function isRetryableStatus(status) {
  return status == null || status === 0 || status === 408 || status === 425 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}
function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function requestWithFallback(options) {
  let lastError = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt += 1) {
    try {
      const response = await (0, import_obsidian.requestUrl)({ ...options, throw: false });
      if (!response || isRetryableStatus(response.status)) {
        const statusLabel = response?.status == null ? "no response" : `HTTP ${response.status}`;
        throw new Error(`Network request failed (${statusLabel}).`);
      }
      return response;
    } catch (error) {
      if (!isTransientNetworkError(error) && !/^Network request failed \(/i.test(String(error?.message ?? error ?? ""))) throw error;
      lastError = error;
      if (attempt < RETRY_DELAYS.length) {
        await waitMs(RETRY_DELAYS[attempt]);
        continue;
      }
      throw lastError;
    }
  }
  throw lastError ?? new Error("Network request failed.");
}

var ReadestApi = class {
  constructor(session) {
    this.session = session;
  }
  refreshing = null;
  setSession(session) {
    this.session = session;
  }
  getSession() {
    return this.session;
  }
  async login(email, password) {
    const anonKey = await discoverAnonKey();
    const result = await authRequest(`${SUPABASE}/auth/v1/token?grant_type=password`, anonKey, {
      email,
      password
    });
    const session = toSession(result, anonKey);
    this.session = session;
    return session;
  }
  async refresh() {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }
  async doRefresh() {
    if (!this.session?.refreshToken) throw new Error("Please connect your Readest account again.");
    const result = await authRequest(
      `${SUPABASE}/auth/v1/token?grant_type=refresh_token`,
      this.session.anonKey,
      { refresh_token: this.session.refreshToken }
    );
    const session = toSession(result, this.session.anonKey);
    this.session = session;
    return session;
  }
  async pull(type, limit, since = 0) {
    await this.ensureSession();
    const limitParam = limit ? `&limit=${encodeURIComponent(limit)}` : "";
    const buildUrl = () => `${ORIGIN}/api/sync?since=${since}&type=${type}${limitParam}`;
    let response = await requestWithFallback({
      url: buildUrl(),
      method: "GET",
      headers: { Authorization: `Bearer ${this.session.accessToken}` }
    });
    if (response.status === 401 || response.status === 403) {
      await this.refresh();
      response = await requestWithFallback({
        url: buildUrl(),
        method: "GET",
        headers: { Authorization: `Bearer ${this.session.accessToken}` }
      });
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(readError(response.json, `Readest returned HTTP ${response.status}.`));
    }
    return response.json;
  }
  // Readest returns stat_pages oldest-first and `limit` only caps the number of
  // rows in one page. A single `since=0&limit=N` request therefore silently
  // drops every reading event newer than the first N rows. Walk the cursor in
  // bounded pages until a short page arrives, exactly like the official app.
  async pullAllStats() {
    const pageSize = 1000;
    let since = 0;
    let statBooks = [];
    const statPages = [];
    let batches = 0;
    for (let page = 0; page < 400; page += 1) {
      const response = await this.pull("stats", pageSize, since);
      batches += 1;
      if (page === 0) statBooks = Array.isArray(response?.statBooks) ? response.statBooks : [];
      const rows = Array.isArray(response?.statPages) ? response.statPages : [];
      statPages.push(...rows);
      if (rows.length < pageSize) break;
      let nextSince = 0;
      for (const row of rows) {
        const updated = Number(row?.updated_at_ms) || (row?.updated_at ? Date.parse(row.updated_at) : 0);
        if (updated > nextSince) nextSince = updated;
      }
      if (!nextSince || nextSince <= since) break;
      since = nextSince;
    }
    return { statBooks, statPages, batches };
  }
  async downloadCover(bookHash) {
    if (!/^[a-zA-Z0-9_-]+$/.test(bookHash)) return null;
    await this.ensureSession();
    const fileKey = `${this.session.userId}/Readest/Books/${bookHash}/cover.png`;
    let response = await requestWithFallback({
      url: `${ORIGIN}/api/storage/download?fileKey=${encodeURIComponent(fileKey)}`,
      headers: { Authorization: `Bearer ${this.session.accessToken}` }
    });
    if (response.status === 401 || response.status === 403) {
      await this.refresh();
      response = await requestWithFallback({
        url: `${ORIGIN}/api/storage/download?fileKey=${encodeURIComponent(fileKey)}`,
        headers: { Authorization: `Bearer ${this.session.accessToken}` }
      });
    }
    if (response.status === 404) return null;
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Readest cover request failed (${response.status}).`);
    }
    const downloadUrl = response.json.downloadUrl;
    if (typeof downloadUrl !== "string" || new URL(downloadUrl).protocol !== "https:") return null;
    const image = await requestWithFallback({ url: downloadUrl });
    if (image.status < 200 || image.status >= 300) return null;
    return image.arrayBuffer.byteLength <= 10 * 1024 * 1024 ? image.arrayBuffer : null;
  }
  async ensureSession() {
    if (!this.session) throw new Error("Connect your Readest account in plugin settings first.");
    if (this.session.expiresAt < Date.now() + 6e4) await this.refresh();
  }
};
async function authRequest(url, anonKey, body) {
  const response = await requestWithFallback({
    url,
    method: "POST",
    headers: { apikey: anonKey, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const result = response.json;
  if (response.status < 200 || response.status >= 300 || !result.access_token) {
    throw new Error(result.error_description ?? result.message ?? `Authentication failed (${response.status}).`);
  }
  return result;
}
function toSession(result, anonKey) {
  if (!result.access_token || !result.refresh_token || !result.user?.id) {
    throw new Error("Readest returned an incomplete session.");
  }
  return {
    accessToken: result.access_token,
    refreshToken: result.refresh_token,
    expiresAt: Date.now() + (result.expires_in ?? 3600) * 1e3,
    anonKey,
    userId: result.user.id
  };
}
async function discoverAnonKey() {
  const home = await requestWithFallback({ url: ORIGIN });
  if (home.status < 200 || home.status >= 300) throw new Error("Could not reach Readest.");
  const paths = [...home.text.matchAll(/src=["']([^"']+\.js[^"']*)["']/g)].map((match) => match[1]);
  for (const batch of chunk(paths, 8)) {
    const sources = await Promise.all(batch.map(async (path) => {
      try {
        return (await requestWithFallback({ url: new URL(path, ORIGIN).toString() })).text;
      } catch {
        return "";
      }
    }));
    for (const source of sources) {
      const direct = source.match(/eyJ[A-Za-z0-9_-]{80,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g) ?? [];
      const encoded = [...source.matchAll(/atob\(["']([A-Za-z0-9+/=]{100,})["']\)/g)].map((match) => decodeBase64(match[1]));
      for (const candidate of [...direct, ...encoded]) {
        if (jwtRole(candidate) === "anon") return candidate;
      }
    }
  }
  throw new Error("Readest changed its public authentication configuration. Please update the plugin.");
}
function decodeBase64(value) {
  try {
    return atob(value);
  } catch {
    return "";
  }
}
function jwtRole(jwt) {
  try {
    const payload = jwt.split(".")[1];
    if (!payload) return null;
    const decoded = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    if (!decoded || typeof decoded !== "object" || !("role" in decoded)) return null;
    return typeof decoded.role === "string" ? decoded.role : null;
  } catch {
    return null;
  }
}
function chunk(items, size) {
  const result = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}
function readError(value, fallback) {
  if (value && typeof value === "object") {
    const record = value;
    if (typeof record.error === "string") return record.error;
    if (typeof record.message === "string") return record.message;
  }
  return fallback;
}

// Crosspoint Sync uses KOSync-style headers: x-auth-user + the MD5 of the password.
var CrosspointApi = class {
  constructor(server, username, authKey) {
    this.setCredentials(server, username, authKey);
  }
  setCredentials(server, username, authKey) {
    this.server = String(server ?? "").trim().replace(/\/+$/, "");
    this.username = String(username ?? "").trim();
    this.authKey = String(authKey ?? "").trim();
  }
  isReady() {
    return Boolean(this.server && this.username && this.authKey);
  }
  async request(path, init = {}) {
    if (!this.isReady()) throw new Error("请先在插件设置中填写 Crosspoint 账号和密码。");
    const response = await requestWithFallback({
      url: `${this.server}${path}`,
      method: init.method ?? "GET",
      headers: {
        "x-auth-user": this.username,
        "x-auth-key": this.authKey,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(init.headers ?? {})
      },
      body: init.body
    });
    if (response.status === 401 || response.status === 403) {
      throw new Error("Crosspoint 认证失败，请检查账号和密码。");
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(readError(response.json, `Crosspoint 返回 HTTP ${response.status}。`));
    }
    return response.json ?? {};
  }
  async verify() {
    const result = await this.request("/users/auth");
    if (result?.authorized !== "OK") throw new Error("Crosspoint 账号验证失败。");
    return result;
  }
  async fetchBooks() {
    const items = [];
    let cursor = null;
    for (let page = 0; page < 50; page += 1) {
      const query = new URLSearchParams({ limit: "200" });
      if (cursor) query.set("cursor", cursor);
      const data = await this.request(`/api/v1/stats/books?${query.toString()}`);
      const batch = Array.isArray(data.items) ? data.items : [];
      items.push(...batch);
      cursor = typeof data.next === "string" ? data.next : null;
      if (!cursor || !batch.length) break;
    }
    return items;
  }
  async fetchGlobal() {
    return await this.request("/api/v1/stats/global");
  }
  async fetchClippings() {
    const data = await this.request("/api/v1/clippings");
    return Array.isArray(data?.items) ? data.items : [];
  }
  async fetchProgressBooks() {
    const items = [];
    let cursor = null;
    for (let page = 0; page < 50; page += 1) {
      const query = new URLSearchParams({ limit: "500", include_history: "1" });
      if (cursor) query.set("cursor", cursor);
      const data = await this.request(`/api/v1/progress?${query.toString()}`);
      const batch = Array.isArray(data?.items) ? data.items : [];
      items.push(...batch);
      cursor = typeof data?.next === "string" && data.next ? data.next : null;
      if (!cursor || !batch.length) break;
    }
    return items;
  }
  async requestText(path) {
    if (!this.isReady()) throw new Error("请先在插件设置中填写 Crosspoint 账号和密码。");
    const response = await requestWithFallback({
      url: `${this.server}${path}`,
      method: "GET",
      headers: {
        "x-auth-user": this.username,
        "x-auth-key": this.authKey,
        Accept: "text/plain, application/json"
      }
    });
    if (response.status === 401 || response.status === 403) {
      throw new Error("Crosspoint 认证失败，请检查账号和密码。");
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(readError(response.json, `Crosspoint 返回 HTTP ${response.status}。`));
    }
    return response.text ?? "";
  }
  async fetchSessions() {
    const tz = new Date().getTimezoneOffset();
    const text = await this.requestText(`/api/v1/stats/sessions/export?tz=${tz}`);
    return parseSessionExport(text);
  }
};
function parseSessionExport(text) {
  const sessions = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let item;
    try {
      item = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const seconds = Number(item.secs ?? item.seconds ?? item.duration) || 0;
    const rawStart = Number(item.start ?? item.started_at);
    if (!rawStart || !(seconds > 0)) continue;
    const start = rawStart < 1e11 ? rawStart * 1e3 : rawStart;
    sessions.push({
      doc: String(item.doc ?? item.document ?? ""),
      title: String(item.title ?? ""),
      start,
      seconds,
      tz: Number(item.tz ?? 0),
      from: Number(item.from ?? 0),
      to: Number(item.to ?? 0)
    });
  }
  return sessions.sort((a, b) => a.start - b.start);
}
function utf8Bytes(value) {
  const text = String(value);
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text);
  const bytes = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code < 128) {
      bytes.push(code);
    } else if (code < 2048) {
      bytes.push(192 | (code >> 6), 128 | (code & 63));
    } else if (code >= 55296 && code <= 56319 && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 56320 && next <= 57343) {
        code = 65536 + ((code - 55296) << 10) + (next - 56320);
        i += 1;
        bytes.push(240 | (code >> 18), 128 | ((code >> 12) & 63), 128 | ((code >> 6) & 63), 128 | (code & 63));
      } else {
        bytes.push(224 | (code >> 12), 128 | ((code >> 6) & 63), 128 | (code & 63));
      }
    } else {
      bytes.push(224 | (code >> 12), 128 | ((code >> 6) & 63), 128 | (code & 63));
    }
  }
  return new Uint8Array(bytes);
}
function md5Hex(value) {
  const bytes = utf8Bytes(value);
  const bitLength = bytes.length * 8;
  const paddedLength = (((bytes.length + 8) >> 6) + 1) * 64;
  const buffer = new Uint8Array(paddedLength);
  buffer.set(bytes);
  buffer[bytes.length] = 128;
  const view = new DataView(buffer.buffer);
  view.setUint32(paddedLength - 8, bitLength >>> 0, true);
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 4294967296), true);
  const shifts = [
    7, 12, 17, 22, 5, 9, 14, 20,
    4, 11, 16, 23, 6, 10, 15, 21
  ];
  const constants = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee,
    0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
    0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa,
    0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
    0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
    0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05,
    0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039,
    0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
    0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
  ];
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  for (let offset = 0; offset < paddedLength; offset += 64) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i += 1) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const word = view.getUint32(offset + g * 4, true);
      const sum = (a + f + constants[i] + word) >>> 0;
      const shift = shifts[Math.floor(i / 16) * 4 + (i % 4)];
      const rotated = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;
      const nextB = (b + rotated) >>> 0;
      a = d;
      d = c;
      c = b;
      b = nextB;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const digest = new Uint8Array(16);
  const digestView = new DataView(digest.buffer);
  digestView.setUint32(0, a0, true);
  digestView.setUint32(4, b0, true);
  digestView.setUint32(8, c0, true);
  digestView.setUint32(12, d0, true);
  let hex = "";
  for (let i = 0; i < digest.length; i += 1) hex += digest[i].toString(16).padStart(2, "0");
  return hex;
}

// src/library.ts
var import_obsidian2 = require("obsidian");

// src/cover.ts
function imageExtension(bytes) {
  const data = new Uint8Array(bytes);
  if (data.length >= 8 && data[0] === 137 && data[1] === 80 && data[2] === 78 && data[3] === 71 && data[4] === 13 && data[5] === 10 && data[6] === 26 && data[7] === 10) return "png";
  if (data.length >= 3 && data[0] === 255 && data[1] === 216 && data[2] === 255) return "jpg";
  if (data.length >= 12 && ascii(data, 0, 4) === "RIFF" && ascii(data, 8, 4) === "WEBP") return "webp";
  if (data.length >= 6 && (ascii(data, 0, 6) === "GIF87a" || ascii(data, 0, 6) === "GIF89a")) return "gif";
  return null;
}
function ascii(data, start, length) {
  return String.fromCharCode(...data.subarray(start, start + length));
}

// src/markdown.ts
var LEGACY_MARKERS = /<!--\s*\/?readest:(?:highlight(?:s)?)\b[^>]*-->/g;
var LEGACY_HELP = /<!--\s*Write freely here,[\s\S]*?preserves your prose\.\s*-->/g;
function annotationWebUrl(annotation) {
  if (annotation.source === "koreader") return "";
  const base = `https://web.readest.com/o/book/${encodeURIComponent(annotation.book_hash)}/annotation/${encodeURIComponent(annotation.id)}`;
  return annotation.cfi ? `${base}?cfi=${encodeURIComponent(annotation.cfi).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}` : base;
}
function formatAnnotationTime(value) {
  const time = Date.parse(value ?? "");
  if (!time) return "";
  const date = new Date(time);
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
var LEGACY_DEFAULT_HIGHLIGHT_TEMPLATE = `### 划线评论
> 📌 {{quote}} [{{location}}]({{url}}) ^{{id}}
{{#time}}    ⏱ {{time}}{{/time}}

{{#note}}💭 **Notes**
{{note}}{{/note}}`;
var OLD_DEFAULT_HIGHLIGHT_TEMPLATE = `### 划线评论
> 📌 {{coloredQuote}} [{{location}}]({{url}}) ^{{id}}
{{#time}}    ⏱ {{time}}{{/time}}

{{#note}}💭 **Notes**
{{note}}{{/note}}`;
var SECTIONLESS_DEFAULT_HIGHLIGHT_TEMPLATE = `### 划线评论
> 📌 {{colorMarker}}{{coloredQuote}} [{{location}}]({{url}}) ^{{id}}
{{#time}}    ⏱ {{time}}{{/time}}

{{#note}}💭 **Notes**
{{note}}{{/note}}`;
var DEFAULT_HIGHLIGHT_TEMPLATE = `{{#note}}### 划线评论{{/note}}
> 📌 {{colorMarker}}{{coloredQuote}} [{{location}}]({{url}}) ^{{id}}
{{#time}}    ⏱ {{time}}{{/time}}

{{#note}}💭 **Notes**
{{note}}{{/note}}`;
var READEST_HIGHLIGHT_COLORS = {
  red: "#f87171",
  yellow: "#facc15",
  green: "#4ade80",
  blue: "#60a5fa",
  violet: "#a78bfa",
  purple: "#a78bfa"
};
var READEST_SOFT_HIGHLIGHT_COLORS = {
  red: "#f2dfdf",
  yellow: "#f5ecd4",
  green: "#dff0e5",
  blue: "#e2ecf8",
  violet: "#eae5f5",
  purple: "#eae5f5"
};
function highlightColorHex(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-f]{3}$/.test(raw)) return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  return READEST_HIGHLIGHT_COLORS[normalizeColor(raw)] ?? "#facc15";
}
function softenHexColor(hex) {
  const matched = /^#([0-9a-f]{6})$/i.exec(hex);
  const value = matched?.[1] ?? "facc15";
  const r = parseInt(value.slice(0, 2), 16) / 255;
  const g = parseInt(value.slice(2, 4), 16) / 255;
  const b = parseInt(value.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  const softS = Math.min(s, 0.24);
  const softL = Math.max(l, 0.92);
  let sr = softL;
  let sg = softL;
  let sb = softL;
  if (softS > 0) {
    const hueToRgb = (p, q, t) => {
      let value = t;
      if (value < 0) value += 1;
      if (value > 1) value -= 1;
      if (value < 1 / 6) return p + (q - p) * 6 * value;
      if (value < 1 / 2) return q;
      if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
      return p;
    };
    const q = softL < 0.5 ? softL * (1 + softS) : softL + softS - softL * softS;
    const p = 2 * softL - q;
    sr = hueToRgb(p, q, h + 1 / 3);
    sg = hueToRgb(p, q, h);
    sb = hueToRgb(p, q, h - 1 / 3);
  }
  return `#${[sr, sg, sb].map((channel) => Math.round(channel * 255).toString(16).padStart(2, "0")).join("")}`;
}
function highlightSoftColorHex(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  return READEST_SOFT_HIGHLIGHT_COLORS[normalizeColor(raw)] ?? softenHexColor(highlightColorHex(raw));
}
function escapeHtmlText(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function renderColoredQuote(annotation) {
  const color = highlightSoftColorHex(annotation.color);
  return cleanText(annotation.text ?? "")
    .split("\n")
    .map((line) => `<mark class="readest-highlight-mark" style="--readest-highlight-color:${color}">${escapeHtmlText(line)}</mark>`)
    .join("\n> ");
}
function highlightColorMarker(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  const hex = highlightColorHex(raw);
  if (raw.startsWith("#")) {
    return `<span class="readest-hl-color readest-hl-custom" style="--readest-highlight-color:${hex}" aria-hidden="true"></span>`;
  }
  const name = READEST_HIGHLIGHT_COLORS[normalizeColor(raw)] ? normalizeColor(raw) : "yellow";
  return `<span class="readest-hl-color readest-hl-${name}" aria-hidden="true"></span>`;
}
function renderTemplateValue(template, values) {
  let result = String(template ?? DEFAULT_HIGHLIGHT_TEMPLATE);
  result = result.replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (match, key, body) => values[key] ? body : "");
  result = result.replace(/\{\{\^(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (match, key, body) => values[key] ? "" : body);
  result = result.replace(/\{\{(\w+)\}\}/g, (match, key) => values[key] ?? "");
  return result.replace(/\n{3,}/g, "\n\n").trim();
}
function renderHighlight(annotation, template = DEFAULT_HIGHLIGHT_TEMPLATE, options = {}) {
  const location = annotation.page != null ? `第 ${annotation.page} 页` : "划线";
  const quote = cleanText(annotation.text ?? "");
  const note = cleanText(annotation.note ?? "");
  const url = annotationWebUrl(annotation);
  const time = formatAnnotationTime(annotation.updated_at ?? annotation.created_at);
  const quoteLines = quote.split("\n");
  const firstLine = quoteLines.shift() ?? "";
  const restLines = quoteLines.map((line) => `\n> ${line}`).join("");
  const plainQuote = `${firstLine}${restLines}`;
  return renderTemplateValue(template, {
    quote: plainQuote,
    coloredQuote: options.useTextColor === false ? plainQuote : renderColoredQuote(annotation),
    colorMarker: highlightColorMarker(annotation.color),
    colorHex: highlightColorHex(annotation.color),
    softColorHex: highlightSoftColorHex(annotation.color),
    note,
    time,
    location,
    url,
    id: annotation.id ?? "",
    page: annotation.page ?? "",
    color: annotation.color ?? "",
    created_at: formatAnnotationTime(annotation.created_at),
    updated_at: formatAnnotationTime(annotation.updated_at)
  });
}
var BOOK_SECTION_HEADING_RE = /^(?:#\s+(?:高亮划线|读书笔记|本书评论)|#{1,6}\s+(?:Highlights|Notes))\s*$/gim;
function bookSectionKey(heading) {
  if (/高亮划线|Highlights/i.test(heading)) return "highlights";
  if (/读书笔记/.test(heading)) return "notes";
  if (/本书评论|Notes/i.test(heading)) return "comments";
  return "prelude";
}
function cleanBookSection(value) {
  return String(value ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/^\s+|\s+$/g, "").replace(/\n{3,}/g, "\n\n");
}
function splitBookSections(text) {
  const source = String(text ?? "");
  const sections = { prelude: "", highlights: "", notes: "", comments: "" };
  const headings = [...source.matchAll(BOOK_SECTION_HEADING_RE)];
  if (!headings.length) {
    sections.prelude = source;
    return sections;
  }
  sections.prelude = source.slice(0, headings[0].index);
  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    const key = bookSectionKey(heading[0]);
    const start = heading.index + heading[0].length;
    const end = headings[index + 1]?.index ?? source.length;
    sections[key] += source.slice(start, end);
  }
  return sections;
}
function rebuildBookSections(sections, highlightBlocks = [], noteBlocks = []) {
  const withBlocks = (content, blocks) => [cleanBookSection(content), ...blocks.map((block) => cleanBookSection(block))]
    .filter(Boolean)
    .join("\n\n");
  const parts = [];
  const prelude = cleanBookSection(sections.prelude);
  if (prelude) parts.push(prelude);
  parts.push(`# 高亮划线\n\n${withBlocks(sections.highlights, highlightBlocks)}`.trimEnd());
  parts.push(`# 读书笔记\n\n${withBlocks(sections.notes, noteBlocks)}`.trimEnd());
  parts.push(`# 本书评论\n\n${cleanBookSection(sections.comments)}`.trimEnd());
  return `${parts.join("\n\n")}\n`;
}
function initialBookBody(templateBody = "") {
  return rebuildBookSections(splitBookSections(cleanBookSection(templateBody)));
}
function prepareDocument(markdown) {
  const cleaned = String(markdown ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(LEGACY_MARKERS, "")
    .replace(LEGACY_HELP, "")
    .replace(/> \[!readest-highlight\b[^\n]*(?:\n>.*)*/g, "")
    .replace(/^#\s+Highlights\s*$/gim, "# 高亮划线\n\n# 读书笔记")
    .replace(/^##\s+Notes\s*$/gim, "# 本书评论")
    .replace(/\n{3,}/g, "\n\n");
  return rebuildBookSections(splitBookSections(cleaned));
}
function annotationBlockId(block) {
  const match = /web\.readest\.com\/o\/book\/[^/\s]+\/annotation\/([A-Za-z0-9_-]+)/.exec(block);
  return match?.[1] ?? null;
}
function buildManagedVariants(active, state, template, options) {
  const variants = /* @__PURE__ */ new Map();
  const add = (id, block) => {
    const value = cleanBookSection(block);
    if (id && value) variants.set(value, id);
  };
  for (const [id, entry] of Object.entries(state ?? {})) add(id, entry?.rendered);
  for (const annotation of active) {
    const id = annotation.id;
    for (const useTextColor of [true, false]) {
      const variantOptions = { ...options, useTextColor };
      add(id, renderHighlight(annotation, template, variantOptions));
      add(id, renderHighlight(annotation, SECTIONLESS_DEFAULT_HIGHLIGHT_TEMPLATE, variantOptions));
      add(id, renderHighlight(annotation, OLD_DEFAULT_HIGHLIGHT_TEMPLATE, variantOptions));
      add(id, renderHighlight(annotation, LEGACY_DEFAULT_HIGHLIGHT_TEMPLATE, variantOptions));
    }
  }
  return variants;
}
function stripManagedBlocks(text, variants, managedIds) {
  let result = String(text ?? "");
  const found = /* @__PURE__ */ new Set();
  const orderedVariants = [...variants.entries()].sort(([a], [b]) => b.length - a.length);
  for (const [block, id] of orderedVariants) {
    if (!result.includes(block)) continue;
    result = result.split(block).join("");
    found.add(id);
  }
  const lines = result.split("\n");
  const output = [];
  for (let index = 0; index < lines.length; ) {
    if (!/^#{2,6}\s+/.test(lines[index])) {
      output.push(lines[index]);
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < lines.length && !/^#{1,6}\s+/.test(lines[end])) end += 1;
    const block = lines.slice(index, end).join("\n");
    const id = annotationBlockId(block);
    if (id && managedIds.has(id)) {
      found.add(id);
      index = end;
      continue;
    }
    output.push(lines[index]);
    index += 1;
  }
  return { text: cleanBookSection(output.join("\n")), found };
}
function mergeHighlights(markdown, remote, previousState = {}, template = DEFAULT_HIGHLIGHT_TEMPLATE, options = {}) {
  const active = remote.filter((item) => !item.deleted_at && item.type === "annotation").sort(compareAnnotations);
  const activeIds = new Set(active.map((item) => item.id));
  const state = { ...previousState };
  const managedIds = new Set([...activeIds, ...Object.keys(state)]);
  const renderedById = /* @__PURE__ */ new Map();
  for (const annotation of active) renderedById.set(annotation.id, renderHighlight(annotation, template, options));
  const variants = buildManagedVariants(active, state, template, options);
  const sections = splitBookSections(prepareDocument(markdown));
  const found = /* @__PURE__ */ new Set();
  for (const key of ["prelude", "highlights", "notes", "comments"]) {
    const stripped = stripManagedBlocks(sections[key], variants, managedIds);
    sections[key] = stripped.text;
    for (const id of stripped.found) found.add(id);
  }
  const highlightBlocks = [];
  const noteBlocks = [];
  let added = 0;
  let updated = 0;
  for (const annotation of active) {
    const rendered = renderedById.get(annotation.id);
    const hasNote = Boolean(cleanText(annotation.note ?? ""));
    const section = hasNote ? "notes" : "highlights";
    (hasNote ? noteBlocks : highlightBlocks).push(rendered);
    const previous = state[annotation.id];
    if (!previous) {
      if (found.has(annotation.id)) updated += 1;
      else added += 1;
    } else if (previous.source !== fingerprint(annotation) || previous.rendered !== rendered || previous.section !== section) {
      updated += 1;
    }
    state[annotation.id] = stateEntry(annotation, rendered, section);
  }
  for (const id of Object.keys(state)) if (!activeIds.has(id)) delete state[id];
  return { text: normalizeDocumentEnd(rebuildBookSections(sections, highlightBlocks, noteBlocks)), state, added, updated };
}
function stateEntry(annotation, rendered, section = "highlights") {
  return { source: fingerprint(annotation), rendered, page: annotation.page ?? null, cfi: annotation.cfi ?? "", section };
}
function fingerprint(annotation) {
  return hash(`${annotation.updated_at}|${annotation.text ?? ""}|${annotation.note ?? ""}|${annotation.color ?? ""}|${annotation.page ?? ""}`);
}
function hash(value) {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return (result >>> 0).toString(36);
}
function compareAnnotations(a, b) {
  const pageA = a.page ?? Number.MAX_SAFE_INTEGER;
  const pageB = b.page ?? Number.MAX_SAFE_INTEGER;
  if (pageA !== pageB) return pageA - pageB;
  const cfi = (a.cfi ?? "").localeCompare(b.cfi ?? "", void 0, { numeric: true });
  return cfi || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
}
function quoteLines(value) {
  return value.split("\n").map((line) => `> ${line}`).join("\n");
}
function cleanText(value) {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
}
function normalizeColor(value) {
  const color = (value ?? "yellow").toLowerCase().replace(/[^a-z0-9-]/g, "");
  return color || "yellow";
}
function normalizeDocumentEnd(value) {
  return `${value.trimEnd()}
`;
}

// src/library.ts
var LibraryWriter = class {
  constructor(app, settings, highlightState, api) {
    this.app = app;
    this.settings = settings;
    this.highlightState = highlightState;
    this.api = api;
  }
  async write(books, annotations) {
    await ensureFolder(this.app.vault, this.settings.booksFolder);
    await ensureFolder(this.app.vault, this.settings.coversFolder);
    const onlySelected = this.settings.onlySelected === true;
    const selected = new Set(this.settings.selectedBooks ?? []);
    const activeBooks = books.filter((book) => !book.deleted_at && /^[a-zA-Z0-9_-]+$/.test(book.book_hash) && (!onlySelected || selected.has(book.book_hash)));
    const byBook = groupAnnotations(annotations.filter((item) => !item.deleted_at));
    const noteIndex = await this.indexBookNotes();
    const template = await this.readTemplate();
    let created = 0;
    let updated = 0;
    let newHighlights = 0;
    for (const book of activeBooks) {
      const coverPath = await this.ensureCover(book);
      let noteFile = noteIndex.get(book.book_hash) ?? null;
      if (noteFile) {
        const desired = this.bookNotePath(book);
        if (noteFile.path !== desired && !(this.app.vault.getAbstractFileByPath(desired) instanceof import_obsidian2.TFile)) {
          await ensureFolder(this.app.vault, parentPath(desired));
          try {
            await this.app.vault.rename(noteFile, desired);
            noteFile = this.app.vault.getAbstractFileByPath(desired) instanceof import_obsidian2.TFile ? this.app.vault.getAbstractFileByPath(desired) : noteFile;
            noteIndex.set(book.book_hash, noteFile);
          } catch {
          }
        }
      }
      const path = noteFile ? noteFile.path : this.bookNotePath(book);
      if (!noteFile) await ensureFolder(this.app.vault, parentPath(path));
      const before = noteFile ? await this.app.vault.read(noteFile) : null;
      const current = before !== null ? splitDocument(before) : template;
      const bookAnnotations = byBook.get(book.book_hash) ?? [];
      const stats = {
        reviewCount: bookAnnotations.length,
        noteCount: bookAnnotations.filter((item) => cleanText(item.note ?? "")).length
      };
      const frontmatter = renderFrontmatter(current.properties, book, coverPath, this.settings.coversFolder, stats);
      const currentBody = noteFile ? current.body : initialBookBody(current.body);
      const previousState = noteFile ? this.highlightState[book.book_hash] : {};
      let merged = mergeHighlights(currentBody, bookAnnotations, previousState, this.settings.highlightTemplate, { useTextColor: this.settings.highlightTextColor });
      const content = `${frontmatter}
${merged.text}`;
      if (noteFile) {
        if (before !== content) {
          let changed = false;
          await this.app.vault.process(noteFile, (latest) => {
            if (latest === before) {
              changed = true;
              return content;
            }
            const parts = splitDocument(latest);
            merged = mergeHighlights(parts.body, bookAnnotations, previousState, this.settings.highlightTemplate, { useTextColor: this.settings.highlightTextColor });
            const next = `${renderFrontmatter(parts.properties, book, coverPath, this.settings.coversFolder, stats)}
${merged.text}`;
            changed = latest !== next;
            return next;
          });
          if (changed) updated += 1;
        }
      } else {
        const file = await this.app.vault.create(path, content);
        noteIndex.set(book.book_hash, file);
        created += 1;
      }
      this.highlightState[book.book_hash] = merged.state;
      newHighlights += merged.added;
    }
    return { books: activeBooks.length, created, updated, newHighlights };
  }
  async readTemplate() {
    if (!this.settings.templatePath) return { properties: {}, body: "" };
    const file = this.app.vault.getAbstractFileByPath(this.settings.templatePath);
    if (!(file instanceof import_obsidian2.TFile)) return { properties: {}, body: "" };
    return splitDocument(await this.app.vault.read(file));
  }
  async indexBookNotes() {
    const result = /* @__PURE__ */ new Map();
    const booksFolder = `${(0, import_obsidian2.normalizePath)(this.settings.booksFolder)}/`;
    for (const file of this.app.vault.getMarkdownFiles()) {
      const cache = this.app.metadataCache.getFileCache(file);
      const frontmatter = cache?.frontmatter;
      let bookHash = frontmatter && typeof frontmatter === "object" && "readest_book_id" in frontmatter ? frontmatter.readest_book_id : void 0;
      if (!bookHash && (!cache || file.path.startsWith(booksFolder))) {
        bookHash = splitDocument(await this.app.vault.cachedRead(file)).properties.readest_book_id;
      }
      if (typeof bookHash === "string" && !result.has(bookHash)) result.set(bookHash, file);
    }
    return result;
  }
  bookNotePath(book) {
    const base = safeFilename(book.title || "Untitled book");
    let folder = (0, import_obsidian2.normalizePath)(`${this.settings.booksFolder}/${base}`);
    let path = (0, import_obsidian2.normalizePath)(`${folder}/${base}.md`);
    let suffix = 2;
    while (this.app.vault.getAbstractFileByPath(path)) {
      const occupant = this.app.vault.getAbstractFileByPath(path);
      const cache = this.app.metadataCache.getFileCache(occupant);
      if (cache?.frontmatter?.readest_book_id === book.book_hash) return path;
      folder = (0, import_obsidian2.normalizePath)(`${this.settings.booksFolder}/${base} ${suffix}`);
      path = (0, import_obsidian2.normalizePath)(`${folder}/${base}.md`);
      suffix += 1;
    }
    return path;
  }
  uniqueBookPath(book) {
    return this.bookNotePath(book);
  }
  async ensureCover(book) {
    const key = book.cover_hash && /^[a-zA-Z0-9_-]+$/.test(book.cover_hash) ? `${book.book_hash}-${book.cover_hash}` : book.book_hash;
    for (const extension of ["png", "jpg", "webp", "gif"]) {
      const path = (0, import_obsidian2.normalizePath)(`${this.settings.coversFolder}/${key}.${extension}`);
      if (this.app.vault.getAbstractFileByPath(path) instanceof import_obsidian2.TFile) return path;
    }
    if (book.cover_hash) {
      try {
        const bytes = await this.api.downloadCover(book.book_hash);
        const extension = bytes && imageExtension(bytes);
        if (bytes && extension) {
          const path = (0, import_obsidian2.normalizePath)(`${this.settings.coversFolder}/${key}.${extension}`);
          await this.app.vault.createBinary(path, bytes);
          return path;
        }
      } catch {
      }
    }
    const fallbackPath = (0, import_obsidian2.normalizePath)(`${this.settings.coversFolder}/${book.book_hash}.svg`);
    if (!(this.app.vault.getAbstractFileByPath(fallbackPath) instanceof import_obsidian2.TFile)) {
      await this.app.vault.create(fallbackPath, generatedCover(book));
    }
    return fallbackPath;
  }
};
function renderFrontmatter(templateProperties, book, coverPath, coversFolder, stats = {}) {
  const metadata = parseMetadata(book.metadata);
  const progress = readProgress(book.progress);
  const priorCover = templateProperties.cover;
  const cover = typeof priorCover === "string" && priorCover && !isManagedCover(priorCover, coversFolder, book.book_hash) ? priorCover : `[[${coverPath}]]`;
  const properties = {
    ...templateProperties,
    doc_type: "readest-highlights-reviews",
    bookId: book.book_hash,
    title: book.title || metadata.title || "Untitled book",
    reviewCount: stats.reviewCount ?? 0,
    noteCount: stats.noteCount ?? 0,
    author: book.author || metadata.author || "Unknown author",
    cover,
    format: book.format,
    progress: progress != null ? `${progress}%` : "",
    readingDate: book.updated_at ? book.updated_at.slice(0, 10) : "",
    readest_book_id: book.book_hash,
    readest_updated: book.updated_at,
    tags: mergeTags(templateProperties.tags)
  };
  return `---
${(0, import_obsidian2.stringifyYaml)(properties).trimEnd()}
---
`;
}
function isManagedCover(value, folder, bookHash) {
  const prefix = (0, import_obsidian2.normalizePath)(`${folder}/${bookHash}`);
  if (value === `[[${prefix}.svg]]`) return true;
  const cover = /^\[\[([^\]]+)\]\]$/.exec(value)?.[1];
  if (!cover?.startsWith(`${prefix}-`)) return false;
  return /^[a-zA-Z0-9_-]+\.(?:png|jpg|webp|gif)$/.test(cover.slice(prefix.length + 1));
}
function generatedCover(book) {
  const palette = [
    ["#182848", "#4b6cb7", "#dce8ff"],
    ["#3a1c32", "#a13d63", "#ffe1ec"],
    ["#17332c", "#287a60", "#dcfff2"],
    ["#382718", "#a76f35", "#fff0d7"],
    ["#251d3a", "#654ea3", "#eee7ff"]
  ];
  const colors = palette[parseInt(hash(book.book_hash), 36) % palette.length];
  const title = escapeXml(book.title || "Untitled");
  const author = escapeXml(book.author || "Unknown author");
  const titleLines = wrap(book.title || "Untitled", 22, 4).map(
    (line, i) => `<tspan x="44" dy="${i === 0 ? 0 : 42}">${escapeXml(line)}</tspan>`
  ).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900" viewBox="0 0 600 900" role="img" aria-label="${title} by ${author}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${colors[0]}"/><stop offset="1" stop-color="${colors[1]}"/></linearGradient><filter id="s"><feDropShadow dx="0" dy="10" stdDeviation="18" flood-opacity=".2"/></filter></defs>
  <rect width="600" height="900" rx="12" fill="url(#g)"/>
  <circle cx="510" cy="105" r="180" fill="#fff" opacity=".055"/><circle cx="80" cy="820" r="240" fill="#fff" opacity=".04"/>
  <path d="M44 104h92" stroke="${colors[2]}" stroke-width="5" opacity=".85"/>
  <text x="44" y="205" fill="${colors[2]}" font-family="Georgia,serif" font-size="38" font-weight="700" filter="url(#s)">${titleLines}</text>
  <text x="44" y="760" fill="${colors[2]}" opacity=".9" font-family="system-ui,sans-serif" font-size="22" letter-spacing="1.5">${author}</text>
  <text x="44" y="830" fill="${colors[2]}" opacity=".48" font-family="system-ui,sans-serif" font-size="14" letter-spacing="4">READEST</text>
</svg>
`;
}
function splitDocument(markdown) {
  const normalized = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized);
  if (!match) return { properties: {}, body: normalized };
  try {
    const parsed = (0, import_obsidian2.parseYaml)(match[1]);
    const properties = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    return { properties, body: normalized.slice(match[0].length) };
  } catch {
    return { properties: {}, body: normalized.slice(match[0].length) };
  }
}
function parseMetadata(value) {
  try {
    return JSON.parse(value ?? "{}");
  } catch {
    return {};
  }
}
function readProgress(value) {
  if (!Array.isArray(value) || !value.length) return 0;
  const candidate = value.find((item) => typeof item === "number");
  return typeof candidate === "number" ? Math.round(candidate * (candidate <= 1 ? 100 : 1)) : 0;
}
function mergeTags(value) {
  const tags = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[ ,]+/) : [];
  return [.../* @__PURE__ */ new Set([...tags.filter((tag) => typeof tag === "string" && tag.length > 0), "readest/book"])];
}
function safeFilename(value) {
  return value.replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 120) || "Untitled book";
}
function wrap(value, width, maxLines) {
  const words = value.trim().split(/\s+/);
  const lines = [];
  for (const word of words) {
    const last = lines.at(-1);
    if (!last || last.length + word.length + 1 > width) lines.push(word);
    else lines[lines.length - 1] = `${last} ${word}`;
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, width - 1)}\u2026`;
  }
  return lines;
}
function escapeXml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
async function ensureFolder(vault, path) {
  const normalized = (0, import_obsidian2.normalizePath)(path);
  if (!normalized || vault.getAbstractFileByPath(normalized)) return;
  const parent = parentPath(normalized);
  if (parent) await ensureFolder(vault, parent);
  await vault.createFolder(normalized);
}
function parentPath(path) {
  return (0, import_obsidian2.normalizePath)(path.split("/").slice(0, -1).join("/"));
}
function groupAnnotations(items) {
  const result = /* @__PURE__ */ new Map();
  for (const item of items) {
    const group = result.get(item.book_hash) ?? [];
    group.push(item);
    result.set(item.book_hash, group);
  }
  return result;
}

// --- Note sources: Readest / KOReader (Crosspoint clippings) / combined ---
function normalizeNoteSource(value) {
  return String(value ?? "").trim().toLowerCase() === "koreader" ? "koreader"
    : String(value ?? "").trim().toLowerCase() === "combined" ? "combined" : "readest";
}
function normalizeTitleForMatch(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}
function secondsToIso(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const ms = seconds < 1e11 ? seconds * 1e3 : seconds;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}
// Convert a Crosspoint clipping into the internal annotation shape used by the writer.
function clippingToAnnotation(clip, documentHash, source = "koreader") {
  const created = secondsToIso(clip.created_at);
  const updated = secondsToIso(clip.updated_at ?? clip.created_at);
  const page = Number.isFinite(Number(clip.start_page)) && Number(clip.start_page) > 0 ? Number(clip.start_page) : null;
  const cfiParts = [];
  if (clip.chapter) cfiParts.push(String(clip.chapter));
  if (clip.spine != null) cfiParts.push(`spine:${clip.spine}`);
  if (clip.start_offset != null) cfiParts.push(`offset:${clip.start_offset}`);
  return {
    id: `kr-${clip.id}`,
    type: "annotation",
    book_hash: documentHash,
    text: cleanText(clip.text ?? ""),
    note: cleanText(clip.note ?? ""),
    color: normalizeColor(clip.color ?? "yellow"),
    page,
    cfi: cfiParts.join("|"),
    created_at: created || updated || "1970-01-01T00:00:00.000Z",
    updated_at: updated || created || "1970-01-01T00:00:00.000Z",
    source
  };
}
// Build a library book object from a Crosspoint document + progress metadata.
function koreaderBook(document, meta) {
  const title = meta?.title || meta?.filename?.replace(/\.[^.]+$/, "") || "Untitled book";
  return {
    book_hash: document,
    title,
    author: meta?.author || meta?.authors || "Unknown author",
    updated_at: meta?.timestamp ? secondsToIso(meta.timestamp) : "",
    progress: null,
    format: "",
    metadata: "",
    source: "koreader"
  };
}
function dedupeAnnotations(primary, secondary) {
  const keyOf = (item) => normalizeTitleForMatch(item.text ?? "");
  const result = [...primary];
  const seen = new Map();
  for (const item of result) {
    const key = keyOf(item);
    if (key) seen.set(key, item);
  }
  let merged = 0;
  for (const item of secondary) {
    const key = keyOf(item);
    if (key && seen.has(key)) {
      const existing = seen.get(key);
      // Keep the more complete note when one side is empty.
      if (!cleanText(existing.note ?? "") && cleanText(item.note ?? "")) {
        existing.note = item.note;
      }
      merged += 1;
      continue;
    }
    result.push(item);
    if (key) seen.set(key, item);
  }
  return { annotations: result, merged };
}
// Map Crosspoint document hashes to Readest book hashes by normalized title.
function buildDocumentToBookHash(crosspointBooks, readestBooks) {
  const map = /* @__PURE__ */ new Map();
  const readestByTitle = /* @__PURE__ */ new Map();
  for (const book of readestBooks ?? []) {
    const key = normalizeTitleForMatch(book.title);
    if (key && book.book_hash && !readestByTitle.has(key)) readestByTitle.set(key, book.book_hash);
  }
  for (const book of crosspointBooks ?? []) {
    if (!book.document) continue;
    const key = normalizeTitleForMatch(book.title ?? book.filename?.replace(/\.[^.]+$/, ""));
    map.set(book.document, readestByTitle.get(key) ?? book.document);
  }
  return map;
}

// src/settings.ts
var import_obsidian3 = require("obsidian");
var ReadestSettingTab = class extends import_obsidian3.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.cleanups = [];
  }
  display() {
    const containerEl = this.containerEl;
    containerEl.empty();
    this.cleanups = [];
    containerEl.createEl("h2", { text: "Koreader + Readest Sync v1.0.7" });
    this.renderBookPicker(containerEl);
    containerEl.createEl("h2", { text: "General settings" });
    for (const group of this.getSettingDefinitions()) {
      containerEl.createEl("h3", { text: group.heading });
      for (const item of group.items) {
        const setting = new import_obsidian3.Setting(containerEl).setName(item.name).setDesc(item.desc);
        if (item.disabled?.()) setting.setDisabled(true);
        if (item.render) {
          const cleanup = item.render(setting);
          if (typeof cleanup === "function") this.cleanups.push(cleanup);
        } else if (item.action) {
          setting.addButton((button) => button.setButtonText("Sync now").setCta().onClick(async () => {
            await item.action();
          }));
        } else if (item.control) {
          this.renderControl(setting, item.control);
        }
      }
    }
  }
  hide() {
    for (const cleanup of this.cleanups ?? []) cleanup();
    this.cleanups = [];
    super.hide();
  }
  renderControl(setting, control) {
    const key = control.key;
    const value = this.plugin.settings[key];
    if (control.type === "toggle") {
      setting.addToggle((toggle) => toggle.setValue(Boolean(value)).onChange(async (v) => {
        await this.setControlValue(key, v);
      }));
      return;
    }
    setting.addText((text) => {
      text.setPlaceholder(control.placeholder ?? "");
      if (control.type === "number") {
        text.inputEl.type = "number";
        if (control.min != null) text.inputEl.min = String(control.min);
        if (control.max != null) text.inputEl.max = String(control.max);
        if (control.step != null) text.inputEl.step = String(control.step);
      }
      text.setValue(value == null ? "" : String(value));
      text.onChange(async (raw) => {
        const error = control.validate ? control.validate(raw) : void 0;
        text.inputEl.setCustomValidity(error ?? "");
        if (error) {
          text.inputEl.reportValidity();
          return;
        }
        await this.setControlValue(key, control.type === "number" ? Number(raw) : raw);
      });
    });
  }
  renderBookPicker(containerEl) {
    const plugin = this.plugin;
    const picker = containerEl.createDiv("readest-book-picker");
    picker.createEl("h3", { text: "Books to sync" });
    const selectedCount = (plugin.settings.selectedBooks ?? []).length;
    new import_obsidian3.Setting(picker)
      .setName("Only sync selected books")
      .setDesc("Turn this ON to sync only the books you pick. Currently " + selectedCount + " book(s) selected.")
      .addToggle((toggle) => toggle.setValue(Boolean(plugin.settings.onlySelected)).onChange(async (value) => {
        await this.setControlValue("onlySelected", value);
        this.display();
      }));
    new import_obsidian3.Setting(picker)
      .setName("Choose books")
      .setDesc("Search and pick from every book in your Readest web library.")
      .addButton((button) => button.setButtonText("选择书籍...").setCta().onClick(() => {
        plugin.openBookSelector(() => this.display());
      }));
    new import_obsidian3.Setting(picker)
      .setName("Clear selection")
      .setDesc("Remove all selected books.")
      .addButton((button) => button.setButtonText("Clear").onClick(async () => {
        plugin.settings.selectedBooks = [];
        await plugin.saveSettings();
        this.display();
      }));
  }
  renderCrosspoint(containerEl) {
    const plugin = this.plugin;
    const section = containerEl.createDiv("readest-book-picker");
    section.createEl("h2", { text: "Crosspoint 账户（可选）" });
    const statusEl = section.createEl("p", {
      cls: "setting-item-description readest-crosspoint-status",
      text: ""
    });
    const updateStatus = () => {
      const source = normalizeStatsSource(plugin.settings.statsSource);
      const active = plugin.isCrosspointConnected() && source !== "readest";
      statusEl.setText(plugin.isCrosspointConnected()
        ? source === "combined"
          ? "已连接 Crosspoint：当前统计页为合计模式，Crosspoint 与 Readest 数据会相加显示。"
          : active
            ? "已连接 Crosspoint：当前统计页从 Crosspoint 同步服务读取阅读数据。"
            : "已连接 Crosspoint：当前统计数据源为 Readest；切换到 Crosspoint 或合计模式后才会使用此账号。"
        : "未连接：请在下方填写 Crosspoint 服务器、账号和密码，然后点击「连接 / 测试」。");
    };
    updateStatus();
    new import_obsidian3.Setting(section)
      .setName("同步服务器")
      .setDesc("Crosspoint Sync 的地址，会自动跟随 HTTP → HTTPS 跳转。")
      .addText((text) => {
        text.setPlaceholder("https://sync.crosspointreader.com");
        text.setValue(plugin.settings.crosspointServer ?? "");
        text.onChange(async (raw) => {
          const value = raw.trim();
          if (value && !/^https?:\/\/\S+$/i.test(value)) {
            text.inputEl.setCustomValidity("请输入以 http:// 或 https:// 开头的地址。");
            text.inputEl.reportValidity();
            return;
          }
          text.inputEl.setCustomValidity("");
          plugin.settings.crosspointServer = value || "https://sync.crosspointreader.com";
          plugin.syncCrosspointApi();
          await plugin.saveSettings();
        });
      });
    new import_obsidian3.Setting(section)
      .setName("用户名")
      .setDesc("Crosspoint / KOReader 同步服务使用的账号名。")
      .addText((text) => {
        text.setPlaceholder("username");
        text.setValue(plugin.settings.crosspointUsername ?? "");
        text.onChange(async (raw) => {
          plugin.settings.crosspointUsername = raw.trim();
          plugin.syncCrosspointApi();
          await plugin.saveSettings();
          updateStatus();
        });
      });
    let passwordInput = null;
    const connection = new import_obsidian3.Setting(section)
      .setName("密码")
      .setDesc("只用于生成 KOSync 认证密钥，明文密码不会写入插件数据文件。留空并点击连接可复用已保存的密钥。");
    connection.addText((text) => {
      text.setPlaceholder(plugin.isCrosspointConnected() ? "已保存，留空表示不修改" : "Password");
      text.inputEl.type = "password";
      text.inputEl.autocomplete = "current-password";
      passwordInput = text.inputEl;
    });
    connection.addButton((button) => button.setButtonText("连接 / 测试").setCta().onClick(async () => {
      button.setDisabled(true);
      try {
        await plugin.connectCrosspoint(passwordInput?.value ?? "");
        new import_obsidian3.Notice("Crosspoint 账号已连接。");
        this.display();
      } catch (error) {
        new import_obsidian3.Notice(error instanceof Error ? error.message : "无法连接 Crosspoint。");
      } finally {
        button.setDisabled(false);
      }
    }));
    connection.addExtraButton((button) => button
      .setIcon("log-out")
      .setTooltip("断开 Crosspoint 账号")
      .setDisabled(!plugin.isCrosspointConnected())
      .onClick(async () => {
        await plugin.disconnectCrosspoint();
        new import_obsidian3.Notice("已断开 Crosspoint 账号。");
        this.display();
      }));
    return () => {
      if (passwordInput) passwordInput.value = "";
    };
  }
  getSettingDefinitions() {
    return [
      {
        type: "group",
        heading: "Account",
        items: [
          {
            name: "Readest email",
            desc: "The email address used to sign in to Readest.",
            aliases: ["account", "login", "username"],
            control: {
              type: "text",
              key: "email",
              placeholder: "you@example.com",
              validate: (value) => value.length === 0 || /^\S+@\S+\.\S+$/.test(value.trim()) ? void 0 : "Enter a valid email address."
            }
          },
          {
            name: this.plugin.isConnected() ? "Readest account connected" : "Connect Readest account",
            desc: this.plugin.isConnected() ? "The renewable session is protected by Obsidian SecretStorage. The plugin never stores your password." : "Enter your password to create a renewable session. Your password is used once and never saved.",
            aliases: ["password", "sign in", "disconnect", "session"],
            render: (setting) => this.renderConnection(setting)
          },
          {
            name: "Crosspoint 同步服务器",
            desc: "Crosspoint 同步服务地址，仅在统计数据源选择 Crosspoint 时使用。留空则使用 https://sync.crosspointreader.com；HTTP 地址会自动跳转 HTTPS。",
            aliases: ["crosspoint", "server", "url"],
            control: {
              type: "text",
              key: "crosspointServer",
              placeholder: "https://sync.crosspointreader.com",
              validate: (value) => !value.trim() || /^https?:\/\/\S+$/i.test(value.trim()) ? void 0 : "请输入以 http:// 或 https:// 开头的地址。"
            }
          },
          {
            name: "Crosspoint 用户名",
            desc: "Crosspoint / KOReader 同步服务使用的账号名，等价于 KOSync 的 x-auth-user。",
            aliases: ["crosspoint", "username", "account"],
            control: { type: "text", key: "crosspointUsername", placeholder: "username" }
          },
          {
            name: "Crosspoint 密码 / 连接",
            desc: "填写密码后点「连接 / 测试」。明文密码不会写入 data.json，只保存 MD5 认证密钥。",
            aliases: ["crosspoint", "password", "login"],
            render: (setting) => this.renderCrosspointConnection(setting)
          }
        ]
      },
      {
        type: "group",
        heading: "阅读统计数据源",
        items: [
          {
            name: "统计数据源",
            desc: "选择阅读统计页的数据来源：Crosspoint 同步服务、Readest 网页端同步的阅读会话，或两者数据相加的合计。合计模式会把两处的阅读时长与会话叠加显示；若只连接了其中一个，则只统计已连接的一方。切换后重新打开统计页或点「刷新」生效。",
            aliases: ["stats", "data source", "crosspoint", "readest", "combined", "sum", "statistics"],
            render: (setting) => this.renderStatsSource(setting)
          }
        ]
      },
      {
        type: "group",
        heading: "笔记数据源",
        items: [
          {
            name: "笔记划线来源",
            desc: "选择同步到书籍笔记的划线来源：Readest 网页端、KOReader（从 Crosspoint 同步服务器读取划线），或两者合并。合并模式按划线文字去重（忽略空白/标点/大小写），优先保留 Readest 版本，并在一方缺少批注时补全另一方的批注；KOReader 独有的书也会生成笔记。切换后下一次同步生效。",
            aliases: ["notes", "source", "koreader", "readest", "combined", "划线", "笔记来源"],
            render: (setting) => this.renderNoteSource(setting)
          }
        ]
      },
      {
        type: "group",
        heading: "Library",
        items: [
          { name: "Book notes folder", desc: "One editable Markdown note is created for each Readest book.", aliases: ["books", "notes", "location"], control: { type: "folder", key: "booksFolder", placeholder: "Readest/Books", validate: validateVaultPath } },
          { name: "Covers folder", desc: "Local cover images linked from book note properties.", aliases: ["images", "artwork"], control: { type: "folder", key: "coversFolder", placeholder: "Readest/Covers", validate: validateVaultPath } },
          { name: "Book note template", desc: "Optional Markdown template for new book notes. Its properties, tags, and body are preserved; Readest properties are added or refreshed.", aliases: ["template", "frontmatter", "properties", "tags"], control: { type: "file", key: "templatePath", placeholder: "Templates/Book.md", filter: (file) => file.extension === "md", validate: (value) => value.length === 0 ? void 0 : validateVaultPath(value) } }
        ]
      },
      {
        type: "group",
        heading: "Highlight template",
        items: [
          { name: "Colored text background", desc: "Use a soft Readest-derived Morandi color behind the quote text. The left bar keeps the exact Readest color either way.", aliases: ["color", "background", "morandi", "text"], control: { type: "toggle", key: "highlightTextColor", defaultValue: true } },
          {
            name: "Highlight rendering template",
            desc: "Customize how each highlight is rendered. {{colorMarker}} colors the left bar with the exact Readest color; {{coloredQuote}} colors the quote text with a soft Morandi version (plain text when the toggle is off); {{quote}} is always plain text. Also available: {{colorHex}}, {{softColorHex}}, {{note}}, {{time}}, {{location}}, {{url}}, {{id}}, {{page}}, {{color}}, {{created_at}}, {{updated_at}}. Use {{#note}}…{{/note}}, {{^note}}…{{/note}} and {{#time}}…{{/time}} for conditional blocks. Plain highlights are placed under 高亮划线; highlights with notes are placed under 读书笔记. Existing notes are rewritten on the next sync.",
            aliases: ["highlight", "template", "quote", "note", "rendering"],
            render: (setting) => this.renderHighlightTemplate(setting)
          }
        ]
      },
      {
        type: "group",
        heading: "Synchronization",
        items: [
          { name: "Sync on startup", desc: "Check for new books and highlights after Obsidian opens.", aliases: ["automatic import"], control: { type: "toggle", key: "syncOnStartup", defaultValue: true } },
          { name: "Polling interval", desc: "Minutes between checks while Obsidian is open. Set to 0 for manual sync only.", aliases: ["frequency", "automatic sync"], control: { type: "number", key: "pollMinutes", defaultValue: 15, min: 0, max: 1440, step: 1, validate: (value) => Number.isInteger(value) ? void 0 : "Use a whole number of minutes." } },
          { name: "Sync now", desc: "Import the latest library and highlights. Nothing is written back to Readest or KOReader.", aliases: ["import", "refresh"], disabled: () => {
            const src = normalizeNoteSource(this.plugin.settings.noteSource);
            if (src === "koreader") return !this.plugin.isCrosspointConnected();
            if (src === "combined") return !this.plugin.isConnected() && !this.plugin.isCrosspointConnected();
            return !this.plugin.isConnected();
          }, action: () => this.plugin.triggerSync(true) }
        ]
      }
    ];
  }
  async setControlValue(key, value) {
    const settingKey = key;
    if (!(settingKey in this.plugin.settings)) return;
    this.plugin.settings[settingKey] = typeof value === "string" ? value.trim() : value;
    if (settingKey === "statsSource") this.plugin.settings[settingKey] = normalizeStatsSource(value);
    if (settingKey === "crosspointServer" && !this.plugin.settings[settingKey]) {
      this.plugin.settings[settingKey] = "https://sync.crosspointreader.com";
    }
    await this.plugin.saveSettings();
    if (settingKey === "crosspointServer" || settingKey === "crosspointUsername") this.plugin.syncCrosspointApi();
    if (settingKey === "pollMinutes") this.plugin.resetPolling();
    if (settingKey === "highlightTextColor") this.plugin.triggerSync(true);
  }
  renderStatsSource(setting) {
    const plugin = this.plugin;
    setting.addDropdown((dropdown) => {
      dropdown.addOption("crosspoint", "Crosspoint").addOption("readest", "Readest").addOption("combined", "Readest + Crosspoint（合计）");
      dropdown.setValue(normalizeStatsSource(plugin.settings.statsSource));
      dropdown.onChange(async (value) => {
        const source = normalizeStatsSource(value);
        await this.setControlValue("statsSource", source);
        new import_obsidian3.Notice(source === "readest" ? "阅读统计数据源已切换为 Readest。" : source === "combined" ? "阅读统计已切换为 Readest + Crosspoint 合计。" : "阅读统计数据源已切换为 Crosspoint。");
        this.display();
      });
    });
  }
  renderNoteSource(setting) {
    const plugin = this.plugin;
    setting.addDropdown((dropdown) => {
      dropdown.addOption("readest", "Readest")
        .addOption("koreader", "KOReader")
        .addOption("combined", "Readest + KOReader（合并去重）");
      dropdown.setValue(normalizeNoteSource(plugin.settings.noteSource));
      dropdown.onChange(async (value) => {
        const source = normalizeNoteSource(value);
        await this.setControlValue("noteSource", source);
        if (source !== "readest" && !plugin.isCrosspointConnected()) {
          new import_obsidian3.Notice("请先在上方 Account 区域连接 Crosspoint 账号，KOReader 划线从该服务器读取。", 6e3);
        }
        new import_obsidian3.Notice(source === "koreader" ? "笔记划线来源已切换为 KOReader。" : source === "combined" ? "笔记划线来源已切换为 Readest + KOReader 合并。" : "笔记划线来源已切换为 Readest。");
        this.display();
      });
    });
  }
  renderHighlightTemplate(setting) {
    const plugin = this.plugin;
    setting.addTextArea((text) => {
      text.setPlaceholder(DEFAULT_HIGHLIGHT_TEMPLATE);
      text.setValue(plugin.settings.highlightTemplate ?? DEFAULT_HIGHLIGHT_TEMPLATE);
      text.inputEl.rows = 14;
      text.onChange(async (raw) => {
        plugin.settings.highlightTemplate = raw;
        await plugin.saveSettings();
      });
    });
    setting.addExtraButton((button) => button
      .setIcon("reset")
      .setTooltip("恢复默认渲染模板")
      .onClick(async () => {
        plugin.settings.highlightTemplate = DEFAULT_HIGHLIGHT_TEMPLATE;
        await plugin.saveSettings();
        this.display();
      }));
  }
  renderCrosspointConnection(setting) {
    const plugin = this.plugin;
    let passwordInput = null;
    const source = normalizeStatsSource(plugin.settings.statsSource);
    const statusText = plugin.isCrosspointConnected()
      ? source === "combined" ? "已连接 Crosspoint：合计模式，Crosspoint 与 Readest 数据会相加。" : source === "crosspoint" ? "已连接 Crosspoint：当前统计页从 Crosspoint 读取。" : "已连接 Crosspoint：当前统计数据源为 Readest，切换后才会使用此账号。"
      : "未连接 Crosspoint：填密码后点「连接 / 测试」。";
    setting.setDesc(`${statusText} 明文密码不会写入 data.json；留空连接可复用已保存密钥。`);
    setting.addText((text) => {
      text.setPlaceholder(plugin.isCrosspointConnected() ? "已保存，留空表示不修改" : "Password");
      text.inputEl.type = "password";
      text.inputEl.autocomplete = "current-password";
      passwordInput = text.inputEl;
    });
    setting.addButton((button) => button.setButtonText("连接 / 测试").setCta().onClick(async () => {
      button.setDisabled(true);
      try {
        await plugin.connectCrosspoint(passwordInput?.value ?? "");
        new import_obsidian3.Notice("Crosspoint 账号已连接。");
        this.display();
      } catch (error) {
        new import_obsidian3.Notice(error instanceof Error ? error.message : "无法连接 Crosspoint。");
      } finally {
        button.setDisabled(false);
      }
    }));
    setting.addExtraButton((button) => button
      .setIcon("log-out")
      .setTooltip("断开 Crosspoint 账号")
      .setDisabled(!plugin.isCrosspointConnected())
      .onClick(async () => {
        await plugin.disconnectCrosspoint();
        new import_obsidian3.Notice("已断开 Crosspoint 账号。");
        this.display();
      }));
    return () => {
      if (passwordInput) passwordInput.value = "";
    };
  }
  renderConnection(setting) {
    let password = "";
    let passwordInput = null;
    setting.addText((text) => {
      text.setPlaceholder("Password");
      text.inputEl.type = "password";
      text.inputEl.autocomplete = "current-password";
      passwordInput = text.inputEl;
      text.onChange((value) => {
        password = value;
      });
    });
    setting.addButton((button) => button.setButtonText(this.plugin.isConnected() ? "Reconnect" : "Connect").setCta().onClick(async () => {
      button.setDisabled(true);
      try {
        await this.plugin.connect(password);
        password = "";
        new import_obsidian3.Notice("Connected to Readest.");
        this.update();
      } catch (error) {
        new import_obsidian3.Notice(error instanceof Error ? error.message : "Could not connect to Readest.");
      } finally {
        button.setDisabled(false);
      }
    }));
    setting.addExtraButton((button) => button.setIcon("log-out").setTooltip("Disconnect Readest account").setDisabled(!this.plugin.isConnected()).onClick(async () => {
      await this.plugin.disconnect();
      new import_obsidian3.Notice("Disconnected from Readest.");
      this.update();
    }));
    return () => {
      if (passwordInput) passwordInput.value = "";
    };
  }
};
function validateVaultPath(value) {
  const path = value.trim();
  if (!path) return "Enter a vault-relative path.";
  if (path.startsWith("/") || path.includes("..") || /[\\:*?"<>|]/.test(path)) return "Use a safe path relative to the vault root.";
  return void 0;
}
function syncKnownBooks(settings, books) {
  const known = [];
  const seen = /* @__PURE__ */ new Set();
  const customDates = new Map((settings.knownBooks ?? []).map((book) => [book.book_hash, book.custom_read_date ?? null]));
  for (const book of books) {
    if (!book || book.deleted_at || typeof book.book_hash !== "string" || !/^[a-zA-Z0-9_-]+$/.test(book.book_hash) || seen.has(book.book_hash)) continue;
    seen.add(book.book_hash);
    known.push({
      book_hash: book.book_hash,
      title: book.title || "Untitled book",
      author: book.author || "Unknown author",
      cover_hash: book.cover_hash ?? book.coverHash ?? null,
      updated_at: book.updated_at ?? book.last_read_at ?? book.lastReadAt ?? book.read_at ?? null,
      progress: book.progress ?? null,
      custom_read_date: customDates.get(book.book_hash) ?? null
    });
  }
  settings.knownBooks = known;
  const selected = new Set(settings.selectedBooks ?? []);
  settings.selectedBooks = known.filter((book) => selected.has(book.book_hash)).map((book) => book.book_hash);
  return known;
}

// src/book-selector.ts
var BookSelectorModal = class extends import_obsidian3.Modal {
  constructor(app, plugin, onSave) {
    super(app);
    this.plugin = plugin;
    this.onSave = onSave;
    this.books = [];
    this.selected = new Set(plugin.settings.selectedBooks ?? []);
    this.keyword = "";
    this.filter = "all";
    this.sort = "recent";
    this.coverCache = /* @__PURE__ */ new Map();
  }
  coverFor(book) {
    const hash = book.book_hash;
    if (!this.coverCache.has(hash)) this.coverCache.set(hash, findCoverResource(this.app, this.plugin.settings.coversFolder, hash));
    return this.coverCache.get(hash);
  }
  async downloadMissingCovers() {
    try {
      const added = await this.plugin.ensureCovers(this.books);
      if (added > 0) {
        this.coverCache.clear();
        this.renderList();
      }
    } catch {
    }
  }
  enableSave() {
    this.saveBtn.disabled = false;
    this.saveBtn.textContent = "保存选择";
    this.saveBtn.onclick = () => {
      this.onSave([...this.selected], false);
      this.close();
    };
    if (this.syncBtn) {
      this.syncBtn.disabled = false;
      this.syncBtn.textContent = "保存并同步";
      this.syncBtn.onclick = () => {
        this.onSave([...this.selected], true);
        this.close();
      };
    }
  }
  async onOpen() {
    const { contentEl, modalEl } = this;
    contentEl.empty();
    modalEl.addClass("readest-selector-modal");
    modalEl.setCssStyles({ width: "92vw", maxWidth: "980px", height: "82vh", maxHeight: "82vh" });
    const header = contentEl.createDiv({ cls: "readest-selector-header" });
    header.createDiv({ cls: "readest-selector-title", text: "选择要同步的书籍" });
    this.countEl = header.createDiv({ cls: "readest-selector-count" });
    header.createEl("button", { text: "📊 阅读统计", cls: "readest-goto-stats" }).onclick = () => {
      this.close();
      this.plugin.openStatsModal(() => this.plugin.openBookSelector());
    };
    const toolbar = contentEl.createDiv({ cls: "readest-selector-toolbar" });
    const search = toolbar.createEl("input", { type: "search", cls: "readest-selector-search" });
    search.placeholder = "搜索书名或作者";
    search.addEventListener("input", () => {
      this.keyword = search.value.trim().toLowerCase();
      this.renderList();
    });
    const select = toolbar.createEl("select", { cls: "dropdown" });
    [["all", "全部书籍"], ["selected", "仅看已选"], ["unselected", "仅看未选"]].forEach(([value, label]) => {
      select.createEl("option", { value, text: label });
    });
    select.addEventListener("change", () => {
      this.filter = select.value;
      this.renderList();
    });
    const sortSelect = toolbar.createEl("select", { cls: "dropdown" });
    [["recent", "最近阅读优先"], ["alpha", "按首字母 A-Z"], ["title", "按书名"], ["author", "按作者"]].forEach(([value, label]) => {
      sortSelect.createEl("option", { value, text: label });
    });
    sortSelect.value = this.sort;
    sortSelect.addEventListener("change", () => {
      this.sort = sortSelect.value;
      this.renderList();
    });
    const actions = toolbar.createDiv({ cls: "readest-selector-actions" });
    actions.createEl("button", { text: "勾选当前结果" }).onclick = () => {
      this.getFiltered().forEach((book) => this.selected.add(book.book_hash));
      this.renderList();
    };
    actions.createEl("button", { text: "清空选择" }).onclick = () => {
      this.selected.clear();
      this.renderList();
    };
    const panels = contentEl.createDiv({ cls: "readest-selector-panels" });
    const listPanel = panels.createDiv({ cls: "readest-selector-list-panel" });
    listPanel.createEl("h3", { text: "书籍列表" });
    this.listEl = listPanel.createDiv({ cls: "readest-selector-grid" });
    const selectedPanel = panels.createDiv({ cls: "readest-selector-selected-panel" });
    selectedPanel.createEl("h3", { text: "已选择书籍" });
    this.selectedEl = selectedPanel.createDiv({ cls: "readest-selector-selected-list" });
    const footer = contentEl.createDiv({ cls: "readest-selector-footer" });
    footer.createEl("button", { text: "取消", cls: "mod-cancel" }).onclick = () => this.close();
    this.saveBtn = footer.createEl("button", { text: "加载中..." });
    this.saveBtn.disabled = true;
    this.syncBtn = footer.createEl("button", { text: "加载中...", cls: "mod-cta" });
    this.syncBtn.disabled = true;
    try {
      const response = await this.plugin.api.pull("books");
      syncKnownBooks(this.plugin.settings, response.books ?? []);
      await this.plugin.saveSettings();
      this.books = this.plugin.settings.knownBooks ?? [];
      this.enableSave();
      this.renderList();
      void this.downloadMissingCovers();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const notice = this.listEl.createDiv({ cls: "readest-selector-error" });
      notice.createEl("p", { text: `无法从 Readest 拉取完整书架：${message}` });
      notice.createEl("p", { cls: "setting-item-description", text: "当前显示的是本地缓存书籍。网络恢复后点“重试联网”即可加载网页端全部书籍。" });
      notice.createEl("button", { text: "重试联网" }).onclick = () => {
        this.listEl.empty();
        this.loadBooks();
      };
      this.books = this.plugin.settings.knownBooks ?? [];
      this.enableSave();
      this.renderList();
    }
  }
  async loadBooks() {
    this.saveBtn.disabled = true;
    this.saveBtn.textContent = "加载中...";
    this.syncBtn.disabled = true;
    this.syncBtn.textContent = "加载中...";
    try {
      const response = await this.plugin.api.pull("books");
      syncKnownBooks(this.plugin.settings, response.books ?? []);
      await this.plugin.saveSettings();
      this.books = this.plugin.settings.knownBooks ?? [];
      this.enableSave();
      this.renderList();
      void this.downloadMissingCovers();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.listEl.createEl("p", { text: `重试失败：${message}` });
      this.enableSave();
    }
  }
  getFiltered() {
    const books = this.books.filter((book) => {
      if (this.filter === "selected" && !this.selected.has(book.book_hash)) return false;
      if (this.filter === "unselected" && this.selected.has(book.book_hash)) return false;
      if (!this.keyword) return true;
      return `${book.title} ${book.author}`.toLowerCase().includes(this.keyword);
    });
    const titleCompare = (a, b) => (a.title || "").localeCompare(b.title || "", "zh-CN", { numeric: true });
    if (this.sort === "alpha") {
      const initial = (book) => {
        const title = (book.title || "").trim();
        if (!title) return "~";
        const first = title[0].toUpperCase();
        return /[A-Z]/.test(first) ? first : "#";
      };
      books.sort((a, b) => initial(a).localeCompare(initial(b), "en") || titleCompare(a, b));
    } else if (this.sort === "title") {
      books.sort(titleCompare);
    } else if (this.sort === "author") {
      books.sort((a, b) => (a.author || "").localeCompare(b.author || "", "zh-CN", { numeric: true }) || titleCompare(a, b));
    } else {
      books.sort((a, b) => {
        const timeA = Date.parse(this.getBookDate(a)) || 0;
        const timeB = Date.parse(this.getBookDate(b)) || 0;
        return timeB - timeA || titleCompare(a, b);
      });
    }
    return books;
  }
  getBookDate(book) {
    return book.custom_read_date || book.updated_at || "";
  }
  formatBookTime(value) {
    const time = Date.parse(value ?? "");
    if (!time) return "";
    const date = new Date(time);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }
  async setBookDate(book, value) {
    book.custom_read_date = value ? new Date(`${value}T00:00:00`).toISOString() : null;
    const stored = this.plugin.settings.knownBooks?.find((item) => item.book_hash === book.book_hash);
    if (stored) stored.custom_read_date = book.custom_read_date;
    await this.plugin.saveSettings();
    this.renderList();
  }
  renderList() {
    this.listEl.empty();
    this.selectedEl.empty();
    this.countEl.setText(`已选择 ${this.selected.size} 本 / 共 ${this.books.length} 本`);
    for (const book of this.getFiltered()) {
      const card = this.listEl.createDiv({ cls: "readest-selector-card" + (this.selected.has(book.book_hash) ? " is-selected" : "") });
      const label = card.createEl("label", { cls: "readest-selector-card-main" });
      const checkbox = label.createEl("input", { type: "checkbox", cls: "readest-selector-card-check" });
      checkbox.checked = this.selected.has(book.book_hash);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) this.selected.add(book.book_hash);
        else this.selected.delete(book.book_hash);
        this.renderList();
      });
      const cover = label.createDiv({ cls: "readest-selector-card-cover" });
      const coverUrl = this.coverFor(book);
      if (coverUrl) cover.createEl("img", { attr: { src: coverUrl, alt: book.title || "" } });
      else cover.createSpan({ cls: "readest-selector-card-cover-ph", text: (book.title || "?").slice(0, 1).toUpperCase() });
      const info = label.createDiv({ cls: "readest-selector-card-info" });
      info.createDiv({ cls: "readest-selector-card-title", text: book.title || "Untitled book" });
      info.createDiv({ cls: "readest-selector-card-author", text: book.author || "Unknown author" });
      const tags = info.createDiv({ cls: "readest-selector-card-tags" });
      const state = this.plugin.highlightState?.[book.book_hash];
      const highlightCount = state && typeof state === "object" ? Object.keys(state).length : 0;
      tags.createSpan({ cls: "readest-tag", text: "图书" });
      const progress = book.progress;
      const reading = Array.isArray(progress) ? progress[0] > 0 && progress[0] < progress[1] : typeof progress === "number" && progress > 0 && progress < 100;
      if (reading) tags.createSpan({ cls: "readest-tag", text: "在读" });
      if (highlightCount) info.createDiv({ cls: "readest-selector-card-time", text: `划线 ${highlightCount}` });
      const bookDate = this.getBookDate(book);
      if (bookDate) info.createDiv({ cls: "readest-selector-card-time", text: `最近阅读 ${bookDate}` });
      const dateRow = card.createDiv({ cls: "readest-selector-card-date" });
      dateRow.createSpan({ text: "阅读日期" });
      const dateInput = dateRow.createEl("input", {
        type: "date",
        cls: "readest-selector-date-input",
        value: this.formatBookTime(bookDate)
      });
      dateInput.setAttribute("aria-label", "设置阅读日期");
      dateInput.onchange = () => {
        void this.setBookDate(book, dateInput.value);
      };
      if (book.custom_read_date) {
        dateRow.createEl("button", { text: "恢复原日期" }).onclick = () => {
          void this.setBookDate(book, "");
        };
      } else if (!book.updated_at) {
        dateRow.createEl("button", { text: "设为今天" }).onclick = () => {
          void this.setBookDate(book, new Date().toISOString().slice(0, 10));
        };
      }
    }
    const chosen = this.books.filter((book) => this.selected.has(book.book_hash));
    if (!chosen.length) this.selectedEl.createEl("p", { cls: "readest-selector-empty", text: "尚未选择书籍" });
    for (const book of chosen) {
      const row = this.selectedEl.createDiv({ cls: "readest-selector-selected-row" });
      row.createSpan({ text: book.title || "Untitled book" });
      row.createEl("button", { text: "×" }).onclick = () => {
        this.selected.delete(book.book_hash);
        this.renderList();
      };
    }
  }
  onClose() {
    this.contentEl.empty();
  }
};

// src/stats.ts
function normalizeStatsTime(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return number > 1e12 ? number : number * 1000;
}
function statsDateKey(time) {
  const date = new Date(time);
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours) return `${hours}小时${minutes}分`;
  return `${minutes}分钟`;
}
function normalizeStatEvents(payload) {
  const events = payload?.statPages ?? payload?.pages ?? [];
  const seen = /* @__PURE__ */ new Set();
  return events
    .filter((event) => event && !event.deleted_at_ms && Number(event.duration) > 0)
    .map((event) => ({
      time: normalizeStatsTime(event.start_time),
      seconds: Number(event.duration) || 0,
      hash: event.book_hash,
      page: event.page,
      totalPages: event.total_pages
    }))
    .filter((event) => {
      if (!(event.time > 0)) return false;
      const key = `${event.hash ?? ""}|${event.page ?? ""}|${event.time}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
function normalizeStatsSource(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "readest") return "readest";
  if (normalized === "combined" || normalized === "both" || normalized === "sum") return "combined";
  return "crosspoint";
}
function mergeStatsDataSets(primary, secondary) {
  if (!primary) return secondary;
  if (!secondary) return primary;
  const events = [...(primary.events ?? []), ...(secondary.events ?? [])];
  const dailyTotals = /* @__PURE__ */ new Map(primary.dailyTotals ?? []);
  for (const [key, seconds] of secondary.dailyTotals ?? []) {
    dailyTotals.set(key, (dailyTotals.get(key) ?? 0) + seconds);
  }
  const statBookMap = /* @__PURE__ */ new Map();
  for (const book of [...(primary.statBooks ?? []), ...(secondary.statBooks ?? [])]) {
    const key = book?.book_hash;
    if (!key) continue;
    const existing = statBookMap.get(key);
    statBookMap.set(key, existing ? { ...existing, ...book } : { ...book });
  }
  const sessions = [...(primary.sessions ?? []), ...(secondary.sessions ?? [])].sort((a, b) => a.start - b.start);
  const sessionHashes = /* @__PURE__ */ new Map(primary.sessionHashes ?? []);
  for (const [key, value] of secondary.sessionHashes ?? []) {
    if (key && !sessionHashes.has(key)) sessionHashes.set(key, value);
  }
  const titles = /* @__PURE__ */ new Map(primary.titles ?? []);
  for (const [key, value] of secondary.titles ?? []) {
    if (key && value && !titles.has(key)) titles.set(key, value);
  }
  const cpSessions = primary.cpSessions != null && secondary.cpSessions != null
    ? Number(primary.cpSessions) + Number(secondary.cpSessions)
    : primary.cpSessions ?? secondary.cpSessions ?? null;
  return { events, statBooks: [...statBookMap.values()], dailyTotals, sessions, sessionHashes, titles, cpSessions };
}
function buildReadestStatsData(response, knownBooks) {
  const root = response && typeof response === "object" ? response : {};
  const payload = root.statPages || root.statBooks ? root : root.stats && typeof root.stats === "object" ? root.stats : root;
  const events = normalizeStatEvents(payload);
  const rawBooks = Array.isArray(payload.statBooks) ? payload.statBooks : [];
  const statBooks = rawBooks
    .filter((book) => book && !book.deleted_at && !book.deleted_at_ms)
    .map((book) => ({
      ...book,
      book_hash: book.book_hash ?? book.hash,
      title: book.title ?? book.book_title,
      authors: book.authors ?? (book.author ? [book.author] : [])
    }));
  const titles = /* @__PURE__ */ new Map();
  for (const book of knownBooks ?? []) {
    if (book.book_hash && book.title) titles.set(book.book_hash, book.title);
  }
  for (const book of statBooks) {
    if (book.book_hash && book.title && !titles.has(book.book_hash)) titles.set(book.book_hash, book.title);
  }
  const sessions = events.map((event) => ({
    doc: event.hash,
    title: titles.get(event.hash) ?? "",
    start: event.time,
    seconds: event.seconds,
    tz: 0,
    from: event.page ?? 0,
    to: event.totalPages ?? 0
  }));
  const sessionHashes = /* @__PURE__ */ new Map();
  for (const event of events) if (event.hash) sessionHashes.set(event.hash, event.hash);
  for (const book of statBooks) if (book.book_hash) sessionHashes.set(book.book_hash, book.book_hash);
  return { events, statBooks, dailyTotals: buildDailyMap(events), sessions, sessionHashes, titles };
}
function normalizeBookTitle(value) {
  return String(value ?? "").toLowerCase().trim().replace(/[\s\-_—·:：,，.。!！?？'"“”‘’()（）\[\]【】《》]/g, "");
}
function buildCrosspointStats(items, globalPayload, knownBooks) {
  const knownByTitle = /* @__PURE__ */ new Map();
  for (const book of knownBooks ?? []) {
    const key = normalizeBookTitle(book.title);
    if (key && !knownByTitle.has(key)) knownByTitle.set(key, book.book_hash);
  }
  const titles = /* @__PURE__ */ new Map();
  const books = /* @__PURE__ */ new Map();
  const dailyTotals = /* @__PURE__ */ new Map();
  const bookDailyTotals = /* @__PURE__ */ new Map();
  let sessions = 0;
  for (const device of globalPayload?.devices ?? []) {
    for (const day of device?.stats?.daily ?? []) {
      const seconds = Number(day.seconds) || 0;
      if (seconds > 0 && /^\d{4}-\d{2}-\d{2}$/.test(day.date ?? "")) {
        dailyTotals.set(day.date, (dailyTotals.get(day.date) ?? 0) + seconds);
      }
    }
  }
  for (const item of items ?? []) {
    const document = item?.document;
    if (!document) continue;
    const title = item.title || item.filename || document;
    let book = books.get(document);
    if (!book) {
      const normalizedTitle = normalizeBookTitle(title);
      let matchedHash = knownByTitle.get(normalizedTitle);
      if (!matchedHash && normalizedTitle.length >= 6) {
        for (const [key, value] of knownByTitle) {
          if (key.length >= 6 && (normalizedTitle.startsWith(key) || key.startsWith(normalizedTitle))) {
            matchedHash = value;
            break;
          }
        }
      }
      book = {
        document,
        hash: matchedHash ?? document,
        title,
        author: item.author ?? "",
        daily: /* @__PURE__ */ new Map(),
        last: Number(item.updated_at) ? Number(item.updated_at) * 1e3 : 0
      };
      titles.set(book.hash, title);
      if (book.hash !== document) titles.set(document, title);
      books.set(document, book);
    }
    sessions += Number(item.stats?.sessions) || 0;
    for (const day of item.stats?.daily ?? []) {
      const seconds = Number(day.seconds) || 0;
      if (!(seconds > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(day.date ?? "")) continue;
      book.daily.set(day.date, (book.daily.get(day.date) ?? 0) + seconds);
      const time = Date.parse(`${day.date}T12:00:00`);
      if (time) book.last = Math.max(book.last, time);
      bookDailyTotals.set(day.date, (bookDailyTotals.get(day.date) ?? 0) + seconds);
    }
  }
  for (const [date, seconds] of bookDailyTotals) {
    dailyTotals.set(date, Math.max(dailyTotals.get(date) ?? 0, seconds));
  }
  const events = [];
  const statBooks = [];
  for (const book of books.values()) {
    statBooks.push({ book_hash: book.hash, document: book.document, title: book.title, authors: book.author });
    for (const [date, seconds] of book.daily) {
      events.push({ time: Date.parse(`${date}T12:00:00`), seconds, hash: book.hash, page: null, totalPages: null });
    }
  }
  return { events, statBooks, dailyTotals, titles, sessions };
}
function aggregateReadestStats(events, days, knownBooks, statBooks, dailyTotals = null) {
  const cutoff = days ? Date.now() - days * 86400 * 1e3 : 0;
  const inRange = events.filter((event) => event.time >= cutoff);
  const dailyMap = /* @__PURE__ */ new Map();
  const bookMap = /* @__PURE__ */ new Map();
  for (const event of inRange) {
    const key = statsDateKey(event.time);
    dailyMap.set(key, (dailyMap.get(key) ?? 0) + event.seconds);
    let item = bookMap.get(event.hash);
    if (!item) {
      item = { hash: event.hash, seconds: 0, sessions: 0, last: 0 };
      bookMap.set(event.hash, item);
    }
    item.seconds += event.seconds;
    item.sessions += 1;
    item.last = Math.max(item.last, event.time);
  }
  if (dailyTotals) {
    for (const [key, seconds] of dailyTotals) {
      const time = Date.parse(`${key}T12:00:00`);
      if (time && (!cutoff || time >= cutoff)) dailyMap.set(key, seconds);
    }
  }
  const totalSeconds = [...dailyMap.values()].reduce((sum, value) => sum + value, 0);
  const knownMap = new Map((knownBooks ?? []).map((book) => [book.book_hash, book]));
  const statMeta = new Map((statBooks ?? []).filter((book) => !book.deleted_at_ms).map((book) => [book.book_hash, book]));
  const bookRows = [...bookMap.values()].map((item) => {
    const known = knownMap.get(item.hash);
    const remote = statMeta.get(item.hash);
    const authors = Array.isArray(remote?.authors) ? remote.authors.join(", ") : remote?.authors ?? "";
    const progress = known?.progress ?? null;
    return {
      hash: item.hash,
      title: known?.title || remote?.title || item.hash,
      author: known?.author || authors,
      progress,
      seconds: item.seconds,
      sessions: item.sessions,
      last: item.last
    };
  }).sort((a, b) => b.last - a.last);
  const maxSeconds = Math.max(...bookRows.map((row) => row.seconds), 1);
  const daily = [];
  const dayMs = 86400 * 1e3;
  const end = /* @__PURE__ */ new Date();
  end.setHours(0, 0, 0, 0);
  const start = days ? new Date(end.getTime() - (days - 1) * dayMs) : new Date(Math.min(...inRange.map((event) => event.time), end.getTime()));
  start.setHours(0, 0, 0, 0);
  for (let time = start.getTime(); time <= end.getTime(); time += dayMs) {
    const key = statsDateKey(time);
    daily.push({ key, seconds: dailyMap.get(key) ?? 0 });
  }
  const activeDays = daily.filter((day) => day.seconds > 0).length;
  return { daily, bookRows, totalSeconds, sessions: inRange.length, activeDays, bookCount: bookRows.length, maxSeconds };
}
function buildDailyMap(events) {
  const map = /* @__PURE__ */ new Map();
  for (const event of events) {
    const key = statsDateKey(event.time);
    map.set(key, (map.get(key) ?? 0) + event.seconds);
  }
  return map;
}
function buildDailyBooksMap(events) {
  const map = /* @__PURE__ */ new Map();
  for (const event of events) {
    const key = statsDateKey(event.time);
    let books = map.get(key);
    if (!books) {
      books = /* @__PURE__ */ new Map();
      map.set(key, books);
    }
    books.set(event.hash, (books.get(event.hash) ?? 0) + event.seconds);
  }
  return map;
}
function statsHeatLevel(seconds) {
  if (!seconds) return 0;
  if (seconds < 30 * 60) return 1;
  if (seconds < 60 * 60) return 2;
  if (seconds < 2 * 60 * 60) return 3;
  return 4;
}
function findCoverResource(app, coversFolder, hash) {
  if (!hash) return null;
  const folder = coversFolder.replace(/\/$/, "");
  const rasterExtensions = ["png", "jpg", "jpeg", "webp", "gif"];
  const candidates = app.vault.getFiles().filter((file) => {
    if (!file.path.startsWith(`${folder}/`)) return false;
    if (file.name.startsWith(`${hash}-`)) return true;
    const dot = file.name.lastIndexOf(".");
    if (dot < 0) return false;
    return file.name.slice(0, dot) === hash;
  });
  const raster = candidates.find((file) => rasterExtensions.includes(String(file.extension ?? "").toLowerCase()));
  const svg = candidates.find((file) => String(file.extension ?? "").toLowerCase() === "svg");
  const picked = raster ?? svg;
  return picked ? app.vault.getResourcePath(picked) : null;
}
function renderStatsChart(container, daily) {
  container.empty();
  const max = Math.max(...daily.map((day) => day.seconds), 1);
  const chart = container.createDiv({ cls: "readest-stats-chart" });
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  for (const day of daily) {
    const date = new Date(`${day.key}T00:00:00`);
    const weekday = weekdays[date.getDay()];
    const isToday = date.toDateString() === new Date().toDateString();
    const bar = chart.createDiv({ cls: "readest-stats-bar" + (isToday ? " is-today" : "") });
    bar.setAttribute("title", day.title ?? `${day.key} 周${weekday} · ${formatDuration(day.seconds)}`);
    const value = bar.createDiv({ cls: "readest-stats-bar-value", text: day.seconds ? formatDuration(day.seconds) : "" });
    value.setCssStyles({ bottom: `${day.seconds ? Math.max(4, (day.seconds / max) * 100) : 0}%` });
    const fill = bar.createDiv({ cls: "readest-stats-bar-fill" });
    const height = day.seconds ? Math.max(4, (day.seconds / max) * 100) : 0;
    fill.setCssStyles({ height: `${height}%` });
    bar.createDiv({ cls: "readest-stats-bar-label", text: day.label ?? day.key.slice(5).replace("-", "/") });
    bar.createDiv({ cls: "readest-stats-bar-weekday", text: day.sub ?? weekday });
  }
}
function buildDailyWindow(daily, mode, anchorKey, offset = 0) {
  const map = /* @__PURE__ */ new Map(daily.map((day) => [day.key, day.seconds]));
  const anchor = anchorKey ? new Date(`${anchorKey}T00:00:00`) : /* @__PURE__ */ new Date();
  let start;
  let count;
  if (mode === "month") {
    start = new Date(anchor.getFullYear(), anchor.getMonth() + offset, 1);
    count = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  } else {
    start = new Date(anchor);
    start.setDate(start.getDate() - (start.getDay() + 6) % 7 + offset * 7);
    count = 7;
  }
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  const bars = [];
  for (let i = 0; i < count; i++) {
    const date = new Date(start);
    date.setDate(start.getDate() + i);
    const key = statsDateKey(date.getTime());
    const seconds = map.get(key) ?? 0;
    bars.push({
      key,
      seconds,
      label: mode === "month" ? String(date.getDate()) : `${date.getMonth() + 1}/${date.getDate()}`,
      sub: weekdays[date.getDay()],
      title: `${key} 周${weekdays[date.getDay()]} · ${formatDuration(seconds)}`
    });
  }
  const end = bars[bars.length - 1]?.key ?? statsDateKey(start.getTime());
  const label = mode === "month"
    ? `${start.getFullYear()} 年 ${start.getMonth() + 1} 月`
    : `${statsDateKey(start.getTime())} — ${end}`;
  return { bars, label, start: statsDateKey(start.getTime()), end };
}
function buildOverviewWindow(dailyTotals, mode, offset = 0) {
  const keys = [...dailyTotals.keys()].sort();
  const anchor = keys.length ? new Date(`${keys[keys.length - 1]}T12:00:00`) : new Date();
  let start;
  let end;
  if (mode === "year") {
    const year = anchor.getFullYear() + offset;
    start = new Date(year, 0, 1);
    end = new Date(year, 11, 31);
  } else if (mode === "month") {
    const shifted = new Date(anchor.getFullYear(), anchor.getMonth() + offset, 1);
    start = new Date(shifted.getFullYear(), shifted.getMonth(), 1);
    end = new Date(shifted.getFullYear(), shifted.getMonth() + 1, 0);
  } else {
    start = new Date(anchor);
    start.setDate(start.getDate() - (start.getDay() + 6) % 7 + offset * 7);
    end = new Date(start);
    end.setDate(start.getDate() + 6);
  }
  const startKey = statsDateKey(start.getTime());
  const endKey = statsDateKey(end.getTime());
  const bars = [];
  if (mode === "year") {
    for (let month = 0; month < 12; month++) {
      const seconds = keys
        .filter((key) => key >= startKey && key <= endKey && Number(key.slice(5, 7)) === month + 1)
        .reduce((sum, key) => sum + (dailyTotals.get(key) ?? 0), 0);
      bars.push({
        key: `${start.getFullYear()}-${String(month + 1).padStart(2, "0")}`,
        seconds,
        label: `${month + 1}月`,
        sub: "",
        title: `${start.getFullYear()} 年 ${month + 1} 月 · ${formatDuration(seconds)}`
      });
    }
  } else {
    const cursor = new Date(start);
    const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
    while (cursor <= end) {
      const key = statsDateKey(cursor.getTime());
      const seconds = dailyTotals.get(key) ?? 0;
      bars.push({
        key,
        seconds,
        label: mode === "month" ? String(cursor.getDate()) : `${cursor.getMonth() + 1}/${cursor.getDate()}`,
        sub: weekdays[cursor.getDay()],
        title: `${key} 周${weekdays[cursor.getDay()]} · ${formatDuration(seconds)}`
      });
      cursor.setDate(cursor.getDate() + 1);
    }
  }
  const label = mode === "year"
    ? `${start.getFullYear()} 年`
    : mode === "month"
      ? `${start.getFullYear()} 年 ${start.getMonth() + 1} 月`
      : `${startKey} — ${endKey}`;
  return { bars, label, startKey, endKey };
}
function sessionMatchesBook(session, book, sessionHashes) {
  const doc = session.doc;
  const mapped = sessionHashes?.get(doc) ?? doc;
  if (book.hash && (doc === book.hash || mapped === book.hash)) return true;
  if (book.document && doc === book.document) return true;
  return false;
}
function getBookSessions(sessions, book, sessionHashes) {
  return (sessions ?? [])
    .filter((session) => sessionMatchesBook(session, book, sessionHashes))
    .sort((a, b) => a.start - b.start);
}
function buildHourlyBars(sessions, book, dayKey, sessionHashes) {
  const bars = Array.from({ length: 24 }, (_, hour) => {
    const label = String(hour).padStart(2, "0");
    return { key: dayKey, label, sub: "", seconds: 0, title: `${label}:00 · 0分钟` };
  });
  for (const session of getBookSessions(sessions, book, sessionHashes)) {
    const start = session.start;
    const end = start + session.seconds * 1e3;
    const cursor = new Date(start);
    cursor.setMinutes(0, 0, 0);
    while (cursor.getTime() < end) {
      const hour = cursor.getHours();
      const hourStart = cursor.getTime();
      const hourEnd = hourStart + 3600 * 1e3;
      const key = statsDateKey(hourStart);
      if (key === dayKey) {
        const overlap = Math.min(end, hourEnd) - Math.max(start, hourStart);
        if (overlap > 0) bars[hour].seconds += overlap / 1e3;
      }
      cursor.setTime(hourEnd);
    }
  }
  for (const bar of bars) {
    bar.seconds = Math.round(bar.seconds);
    bar.title = `${bar.label}:00 · ${formatDuration(bar.seconds)}`;
  }
  return bars;
}
function renderHeatmap(container, dailyMap, year) {
  container.empty();
  const months = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
  const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
  const yearEnd = new Date(year, 11, 31);
  const start = new Date(year, 0, 1);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const weeks = [];
  const cursor = new Date(start);
  while (cursor <= yearEnd || cursor.getDay() !== 1) {
    const week = [];
    for (let d = 0; d < 7; d++) {
      const inYear = cursor.getFullYear() === year;
      const key = statsDateKey(cursor.getTime());
      week.push({ inYear, key, seconds: inYear ? dailyMap.get(key) ?? 0 : 0 });
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push(week);
  }
  const totalSeconds = [...dailyMap.entries()].filter(([key]) => key.startsWith(`${year}-`)).reduce((sum, [, seconds]) => sum + seconds, 0);
  const activeDays = [...dailyMap.entries()].filter(([key, seconds]) => key.startsWith(`${year}-`) && seconds > 0).length;
  const legend = container.createDiv({ cls: "readest-heatmap-legend" });
  legend.createSpan({ text: `${year} 年 · ${activeDays} 天阅读 · 共 ${formatDuration(totalSeconds)}` });
  const scale = legend.createDiv({ cls: "readest-heatmap-scale" });
  scale.createSpan({ text: "少" });
  for (let i = 0; i <= 4; i++) scale.createDiv({ cls: `readest-heatmap-cell heat-${i}` });
  scale.createSpan({ text: "多" });
  const wrap = container.createDiv({ cls: "readest-heatmap-wrap" });
  const monthRow = wrap.createDiv({ cls: "readest-heatmap-months" });
  monthRow.createDiv({ cls: "readest-heatmap-month-spacer" });
  let lastMonth = -1;
  for (const week of weeks) {
    const mid = week[3];
    const month = new Date(`${mid.key}T00:00:00`).getMonth();
    const show = mid.inYear && month !== lastMonth ? months[month] : "";
    monthRow.createDiv({ cls: "readest-heatmap-month", text: show });
    if (show) lastMonth = month;
  }
  const body = wrap.createDiv({ cls: "readest-heatmap-body" });
  const dayLabels = body.createDiv({ cls: "readest-heatmap-daylabels" });
  for (let i = 0; i < 7; i++) dayLabels.createDiv({ text: i % 2 === 0 ? weekdays[i] : "" });
  const cells = body.createDiv({ cls: "readest-heatmap-cells" });
  for (const week of weeks) {
    const col = cells.createDiv({ cls: "readest-heatmap-week" });
    for (const day of week) {
      const cell = col.createDiv({ cls: `readest-heatmap-cell${day.inYear ? "" : " is-outside"} heat-${statsHeatLevel(day.seconds)}` });
      if (day.inYear) cell.setAttribute("title", `${day.key} · ${formatDuration(day.seconds)}`);
    }
  }
}
function renderCalendar(container, app, coversFolder, dailyMap, dailyBooksMap, bookTitles, year, month) {
  container.empty();
  const monthNames = ["一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "十一月", "十二月"];
  const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
  const head = container.createDiv({ cls: "readest-calendar-head" });
  const prev = head.createEl("button", { text: "‹" });
  const title = head.createSpan({ cls: "readest-calendar-title", text: `${year} 年 ${monthNames[month]}` });
  const next = head.createEl("button", { text: "›" });
  const grid = container.createDiv({ cls: "readest-calendar-grid" });
  for (const label of weekdays) grid.createDiv({ cls: "readest-calendar-weekday", text: label });
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  for (let i = 0; i < offset; i++) grid.createDiv({ cls: "readest-calendar-cell is-empty" });
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const today = new Date();
  let monthSeconds = 0;
  const coverCache = /* @__PURE__ */ new Map();
  const coverFor = (hash) => {
    if (!coverCache.has(hash)) coverCache.set(hash, findCoverResource(app, coversFolder, hash));
    return coverCache.get(hash);
  };
  for (let day = 1; day <= daysInMonth; day++) {
    const date = new Date(year, month, day);
    const key = statsDateKey(date.getTime());
    const seconds = dailyMap.get(key) ?? 0;
    monthSeconds += seconds;
    const books = dailyBooksMap.get(key);
    const cell = grid.createDiv({ cls: "readest-calendar-cell" + (seconds ? " has-read" : "") + (date.toDateString() === today.toDateString() ? " is-today" : "") });
    const bookLines = books ? [...books.entries()].sort((a, b) => b[1] - a[1]).map(([hash, sec]) => `${bookTitles.get(hash) || "未命名书籍"} · ${formatDuration(sec)}`) : [];
    cell.setAttribute("title", `${key}${bookLines.length ? "\n" + bookLines.join("\n") : seconds ? "\n" + formatDuration(seconds) : ""}`);
    cell.createDiv({ cls: "readest-calendar-day", text: String(day) });
    if (books && books.size) {
      const covers = cell.createDiv({ cls: "readest-calendar-covers" });
      const sorted = [...books.entries()].sort((a, b) => b[1] - a[1]);
      for (const [hash, sec] of sorted.slice(0, 6)) {
        const cover = covers.createDiv({ cls: "readest-calendar-cover" });
        const url = coverFor(hash);
        const title = bookTitles.get(hash) || "未命名书籍";
        const coverTip = `${title} · ${formatDuration(sec)}`;
        cover.setAttribute("title", coverTip);
        if (url) cover.createEl("img", { attr: { src: url, alt: title, title: coverTip } });
        else cover.createSpan({ cls: "readest-calendar-cover-ph", text: title.slice(0, 1).toUpperCase() });
      }
      if (sorted.length > 6) covers.createSpan({ cls: "readest-calendar-more", text: `+${sorted.length - 6}` });
    }
  }
  title.setAttribute("title", `本月共 ${formatDuration(monthSeconds)}`);
  return { prev, next };
}
var BookDetailModal = class extends import_obsidian3.Modal {
  constructor(app, plugin, book, events, sessions = [], sessionHashes = null) {
    super(app);
    this.plugin = plugin;
    this.book = book;
    this.events = events;
    this.sessions = sessions;
    this.sessionHashes = sessionHashes;
    this.chartGroup = "week";
    this.chartOffset = 0;
  }
  buildDaily() {
    const map = /* @__PURE__ */ new Map();
    for (const event of this.events) {
      if (event.hash !== this.book.hash) continue;
      const key = statsDateKey(event.time);
      map.set(key, (map.get(key) ?? 0) + event.seconds);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, seconds]) => ({ key, seconds }));
  }
  onOpen() {
    const { contentEl, modalEl } = this;
    contentEl.empty();
    modalEl.addClass("readest-stats-modal", "readest-book-detail-modal");
    modalEl.setCssStyles({ width: "90vw", maxWidth: "920px", height: "84vh", maxHeight: "84vh" });
    const header = contentEl.createDiv({ cls: "readest-selector-header" });
    header.createEl("button", { text: "← 返回统计" }).onclick = () => this.close();
    header.createDiv({ cls: "readest-selector-title", text: this.book.title || "书籍阅读详情" });
    header.createDiv({ cls: "readest-selector-count", text: "阅读统计" });
    const daily = this.buildDaily();
    const totalSeconds = daily.reduce((sum, day) => sum + day.seconds, 0);
    const activeDays = daily.filter((day) => day.seconds > 0).length;
    const info = contentEl.createDiv({ cls: "readest-book-detail-info" });
    const coverUrl = findCoverResource(this.app, this.plugin.settings.coversFolder, this.book.hash);
    const cover = info.createDiv({ cls: "readest-book-detail-cover" });
    if (coverUrl) {
      const img = cover.createEl("img", { attr: { src: coverUrl, alt: this.book.title } });
      img.setCssStyles({ objectFit: "cover" });
    } else {
      cover.createSpan({ cls: "readest-book-detail-cover-ph", text: (this.book.title || "?").slice(0, 1).toUpperCase() });
    }
    const meta = info.createDiv({ cls: "readest-book-detail-meta" });
    meta.createDiv({ cls: "readest-book-detail-title", text: this.book.title || "未命名书籍" });
    if (this.book.author) meta.createDiv({ cls: "readest-book-detail-author", text: this.book.author });
    const cards = meta.createDiv({ cls: "readest-stats-summary" });
    for (const [label, value] of [
      ["总阅读时长", formatDuration(totalSeconds)],
      ["阅读天数", `${activeDays} 天`],
      ["最近阅读", this.book.last ? statsDateKey(this.book.last) : "—"]
    ]) {
      const card = cards.createDiv({ cls: "readest-stats-card" });
      card.createDiv({ cls: "readest-stats-card-value", text: value });
      card.createDiv({ cls: "readest-stats-card-label", text: label });
    }
    const chartSection = contentEl.createDiv({ cls: "readest-stats-section readest-book-detail-section" });
    const chartHead = chartSection.createDiv({ cls: "readest-stats-section-head" });
    chartHead.createEl("h3", { text: "阅读时长趋势" });
    const chartControls = chartHead.createDiv({ cls: "readest-book-chart-controls" });
    const groupSelect = chartControls.createEl("select", { cls: "dropdown" });
    [["week", "按周"], ["month", "按月"], ["day", "按日"]].forEach(([value, label]) => {
      groupSelect.createEl("option", { value, text: label });
    });
    groupSelect.value = this.chartGroup;
    const nav = chartControls.createDiv({ cls: "readest-book-chart-nav" });
    const prev = nav.createEl("button", { text: "‹", cls: "readest-book-chart-nav-btn" });
    const rangeLabel = nav.createSpan({ cls: "readest-book-chart-range", text: "" });
    const next = nav.createEl("button", { text: "›", cls: "readest-book-chart-nav-btn" });
    const reset = nav.createEl("button", { text: "回到最近", cls: "readest-book-chart-reset" });
    const chartWrap = chartSection.createDiv({ cls: "readest-stats-chart-wrap" });
    const anchorKey = daily.length ? daily[daily.length - 1].key : null;
    const renderChart = () => {
      chartWrap.empty();
      chartWrap.removeClass("is-day");
      if (this.chartGroup === "day") {
        const bookSessions = getBookSessions(this.sessions, this.book, this.sessionHashes);
        const sessionDays = [...new Set(bookSessions.map((session) => statsDateKey(session.start)))].sort();
        const baseKey = sessionDays.length ? sessionDays[sessionDays.length - 1] : anchorKey;
        if (!baseKey) {
          rangeLabel.setText("—");
          chartWrap.createEl("p", { cls: "readest-selector-empty", text: "这本书还没有阅读记录" });
          return;
        }
        const date = new Date(`${baseKey}T12:00:00`);
        date.setDate(date.getDate() + this.chartOffset);
        const dayKey = statsDateKey(date.getTime());
        const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
        rangeLabel.setText(`${dayKey} 周${weekdays[date.getDay()]}`);
        chartWrap.addClass("is-day");
        const bars = buildHourlyBars(this.sessions, this.book, dayKey, this.sessionHashes);
        if (!bars.some((bar) => bar.seconds > 0)) {
          chartWrap.createEl("p", { cls: "readest-selector-empty", text: "这一天没有阅读时间段记录" });
          return;
        }
        renderStatsChart(chartWrap, bars);
        const total = bars.reduce((sum, bar) => sum + bar.seconds, 0);
        chartWrap.createDiv({
          cls: "readest-day-sessions-total",
          text: `当日共 ${formatDuration(total)}`
        });
        return;
      }
      if (!daily.length) {
        rangeLabel.setText("—");
        chartWrap.createEl("p", { cls: "readest-selector-empty", text: "这本书还没有阅读记录" });
        return;
      }
      const windowData = buildDailyWindow(daily, this.chartGroup, anchorKey, this.chartOffset);
      rangeLabel.setText(windowData.label);
      renderStatsChart(chartWrap, windowData.bars);
    };
    prev.onclick = () => {
      this.chartOffset -= 1;
      renderChart();
    };
    next.onclick = () => {
      this.chartOffset += 1;
      renderChart();
    };
    reset.onclick = () => {
      this.chartOffset = 0;
      renderChart();
    };
    groupSelect.addEventListener("change", () => {
      this.chartGroup = groupSelect.value;
      this.chartOffset = 0;
      renderChart();
    });
    renderChart();
    const listSection = contentEl.createDiv({ cls: "readest-stats-section readest-book-detail-section" });
    listSection.createEl("h3", { text: "阅读明细" });
    const list = listSection.createDiv({ cls: "readest-book-detail-list" });
    const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
    for (const day of [...daily].reverse()) {
      const date = new Date(`${day.key}T00:00:00`);
      const row = list.createDiv({ cls: "readest-book-detail-row" });
      row.createSpan({ cls: "readest-book-detail-date", text: `${day.key} 周${weekdays[date.getDay()]}` });
      row.createSpan({ cls: "readest-book-detail-time", text: formatDuration(day.seconds) });
    }
  }
  onClose() {
    this.contentEl.empty();
  }
};
var ReadestStatsModal = class extends import_obsidian3.Modal {
  constructor(app, plugin, onBack) {
    super(app);
    this.plugin = plugin;
    this.onBack = onBack;
    this.chartGroup = "week";
    this.overviewOffset = 0;
    this.events = [];
    this.statBooks = [];
    this.dailyTotals = /* @__PURE__ */ new Map();
    this.cpSessions = null;
    this.sessions = [];
    this.sessionHashes = /* @__PURE__ */ new Map();
    this.dailyMap = /* @__PURE__ */ new Map();
    this.dailyBooksMap = /* @__PURE__ */ new Map();
    this.bookTitles = /* @__PURE__ */ new Map();
    const now = new Date();
    this.heatYear = now.getFullYear();
    this.calendarYear = now.getFullYear();
    this.calendarMonth = now.getMonth();
  }
  async onOpen() {
    const { contentEl, modalEl } = this;
    contentEl.empty();
    modalEl.addClass("readest-stats-modal");
    modalEl.setCssStyles({ width: "94vw", maxWidth: "1080px", height: "86vh", maxHeight: "86vh" });
    const header = contentEl.createDiv({ cls: "readest-selector-header" });
    this.titleEl = header.createDiv({ cls: "readest-selector-title", text: "阅读统计" });
    this.statusEl = header.createDiv({ cls: "readest-selector-count" });
    if (this.onBack) header.createEl("button", { text: "返回选书" }).onclick = () => {
      this.close();
      this.onBack();
    };
    header.createEl("button", { text: "刷新" }).onclick = () => this.load();
    const tabs = contentEl.createDiv({ cls: "readest-stats-tabs" });
    const tabDefs = [["overview", "总览"], ["activity", "日历与热力图"], ["books", "书籍时长"]];
    this.tabEls = {};
    for (const [key, label] of tabDefs) {
      const tab = tabs.createEl("button", { text: label, cls: "readest-stats-tab" + (key === "overview" ? " is-active" : "") });
      tab.onclick = () => this.switchTab(key);
      this.tabEls[key] = tab;
    }
    this.activeTab = "overview";
    this.overviewEl = contentEl.createDiv({ cls: "readest-stats-section" });
    this.summaryEl = this.overviewEl.createDiv({ cls: "readest-stats-summary" });
    const chartHead = this.overviewEl.createDiv({ cls: "readest-stats-section-head" });
    chartHead.createEl("h3", { text: "阅读时长" });
    const rangeWrap = chartHead.createDiv({ cls: "readest-stats-range" });
    rangeWrap.createSpan({ text: "范围 " });
    const range = rangeWrap.createEl("select", { cls: "dropdown" });
    [["week", "按周（每日）"], ["month", "按月（每日）"], ["year", "按年（每月）"]].forEach(([value, label]) => {
      range.createEl("option", { value, text: label });
    });
    range.value = this.chartGroup;
    range.addEventListener("change", () => {
      this.chartGroup = range.value;
      this.overviewOffset = 0;
      this.renderOverview();
    });
    const overviewNav = rangeWrap.createDiv({ cls: "readest-book-chart-nav" });
    this.overviewPrevBtn = overviewNav.createEl("button", { text: "‹", cls: "readest-book-chart-nav-btn" });
    this.overviewRangeLabel = overviewNav.createSpan({ cls: "readest-book-chart-range", text: "" });
    this.overviewNextBtn = overviewNav.createEl("button", { text: "›", cls: "readest-book-chart-nav-btn" });
    overviewNav.createEl("button", { text: "回到最近", cls: "readest-book-chart-reset" }).onclick = () => {
      this.overviewOffset = 0;
      this.renderOverview();
    };
    this.overviewPrevBtn.onclick = () => {
      this.overviewOffset -= 1;
      this.renderOverview();
    };
    this.overviewNextBtn.onclick = () => {
      this.overviewOffset += 1;
      this.renderOverview();
    };
    this.chartEl = this.overviewEl.createDiv({ cls: "readest-stats-chart-wrap" });
    this.overviewEl.createEl("h3", { text: "各书籍阅读时长（按最近阅读排序）" });
    this.booksEl = this.overviewEl.createDiv({ cls: "readest-stats-books" });
    this.activitySection = contentEl.createDiv({ cls: "readest-stats-section readest-activity" });
    const heatCard = this.activitySection.createDiv({ cls: "readest-activity-card" });
    const heatHead = heatCard.createDiv({ cls: "readest-stats-section-head" });
    heatHead.createEl("h3", { text: "年度阅读热力图" });
    this.heatYearSelect = heatHead.createEl("select", { cls: "dropdown" });
    this.heatmapBody = heatCard.createDiv({ cls: "readest-heatmap-container" });
    const calCard = this.activitySection.createDiv({ cls: "readest-activity-card" });
    const calHead = calCard.createDiv({ cls: "readest-stats-section-head" });
    calHead.createEl("h3", { text: "读书日历" });
    this.calendarBody = calCard.createDiv({ cls: "readest-calendar-container" });
    this.heatmapSection = this.activitySection;
    this.calendarSection = this.activitySection;
    this.booksSection = contentEl.createDiv({ cls: "readest-stats-section" });
    this.booksSection.createEl("h3", { text: "各书籍阅读时长（按最近阅读排序）" });
    this.booksFullEl = this.booksSection.createDiv({ cls: "readest-stats-books" });
    for (const el of [this.activitySection, this.booksSection]) el.addClass("is-hidden");
    await this.load();
  }
  switchTab(key) {
    this.activeTab = key;
    for (const [name, tab] of Object.entries(this.tabEls)) tab.toggleClass("is-active", name === key);
    this.overviewEl.toggleClass("is-hidden", key !== "overview");
    this.activitySection.toggleClass("is-hidden", key !== "activity");
    this.booksSection.toggleClass("is-hidden", key !== "books");
    if (key === "activity") {
      this.renderHeatmap();
      this.renderCalendar();
    }
    if (key === "books") this.renderBooks(this.booksFullEl);
  }
  resetStatsData() {
    this.events = [];
    this.statBooks = [];
    this.dailyTotals = /* @__PURE__ */ new Map();
    this.cpSessions = null;
    this.sessions = [];
    this.sessionHashes = /* @__PURE__ */ new Map();
    this.dailyMap = /* @__PURE__ */ new Map();
    this.dailyBooksMap = /* @__PURE__ */ new Map();
    this.bookTitles = /* @__PURE__ */ new Map();
  }
  syncLatestPeriods() {
    const latestKeys = [...this.dailyTotals.keys()].sort();
    let latestDate = null;
    if (latestKeys.length) latestDate = new Date(`${latestKeys.at(-1)}T12:00:00`);
    else if (this.events.length) latestDate = new Date(Math.max(...this.events.map((event) => event.time)));
    if (!latestDate) return;
    this.calendarYear = latestDate.getFullYear();
    this.calendarMonth = latestDate.getMonth();
    this.heatYear = latestDate.getFullYear();
  }
  async load() {
    this.statusEl.setText("加载中…");
    this.booksEl.empty();
    this.booksFullEl.empty();
    this.resetStatsData();
    const source = normalizeStatsSource(this.plugin.settings.statsSource);
    const label = source === "readest" ? "Readest" : source === "combined" ? "Readest + Crosspoint（合计）" : "Crosspoint";
    this.titleEl?.setText(`阅读统计 · ${label}`);
    try {
      if (source === "readest") await this.loadReadestStats();
      else if (source === "combined") await this.loadCombinedStats();
      else await this.loadCrosspointStats();
      this.syncLatestPeriods();
      this.renderAll();
      void this.downloadMissingCovers();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.statusEl.setText("加载失败");
      this.booksEl.createEl("p", { cls: "readest-selector-error", text: `无法读取 ${label} 阅读统计：${message}` });
    }
  }
  async fetchCrosspointData() {
    const [items, globalPayload, sessions] = await Promise.all([
      this.plugin.crosspoint.fetchBooks(),
      this.plugin.crosspoint.fetchGlobal().catch(() => ({ devices: [] })),
      this.plugin.crosspoint.fetchSessions().catch(() => [])
    ]);
    const data = buildCrosspointStats(items, globalPayload, this.plugin.settings.knownBooks);
    const sessionHashes = /* @__PURE__ */ new Map();
    for (const book of data.statBooks) {
      if (book.document) sessionHashes.set(book.document, book.book_hash);
      if (book.book_hash) sessionHashes.set(book.book_hash, book.book_hash);
    }
    const titles = /* @__PURE__ */ new Map();
    for (const book of this.plugin.settings.knownBooks ?? []) {
      if (book.book_hash && book.title) titles.set(book.book_hash, book.title);
    }
    for (const [key, value] of data.titles) {
      if (key && value && !titles.has(key)) titles.set(key, value);
    }
    return {
      events: data.events,
      statBooks: data.statBooks,
      dailyTotals: data.dailyTotals,
      sessions,
      sessionHashes,
      titles,
      cpSessions: data.sessions,
      bookCount: items.length
    };
  }
  async fetchReadestData() {
    const response = await this.plugin.api.pullAllStats();
    const data = buildReadestStatsData(response, this.plugin.settings.knownBooks);
    return {
      events: data.events,
      statBooks: data.statBooks,
      dailyTotals: data.dailyTotals,
      sessions: data.sessions,
      sessionHashes: data.sessionHashes,
      titles: new Map(data.titles),
      cpSessions: null,
      batches: response.batches ?? 1,
      rawCount: Array.isArray(response.statPages) ? response.statPages.length : data.events.length
    };
  }
  applyStatsData(data) {
    this.events = data.events ?? [];
    this.statBooks = data.statBooks ?? [];
    this.dailyTotals = data.dailyTotals ?? /* @__PURE__ */ new Map();
    this.cpSessions = data.cpSessions ?? null;
    this.sessions = data.sessions ?? [];
    this.sessionHashes = data.sessionHashes ?? /* @__PURE__ */ new Map();
    this.dailyMap = new Map(this.dailyTotals);
    this.dailyBooksMap = buildDailyBooksMap(this.events);
    this.bookTitles = data.titles ?? /* @__PURE__ */ new Map();
  }
  async loadCrosspointStats() {
    const data = await this.fetchCrosspointData();
    this.applyStatsData(data);
    this.statusEl.setText(`Crosspoint · 共 ${data.bookCount} 本书 · ${this.events.length} 条书籍日记录`);
  }
  latestRecordLabel() {
    const times = (this.events ?? []).map((event) => event.time).filter((time) => Number(time) > 0);
    if (!times.length) return "无记录";
    const date = new Date(Math.max(...times));
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  async loadReadestStats() {
    const data = await this.fetchReadestData();
    this.applyStatsData(data);
    this.statusEl.setText(`Readest · ${data.batches} 页 · 共 ${this.events.length} 条 · 最新 ${this.latestRecordLabel()}`);
  }
  async loadCombinedStats() {
    const [readestResult, crosspointResult] = await Promise.all([
      this.fetchReadestData().then((data) => ({ ok: true, data })).catch((error) => ({ ok: false, error })),
      this.fetchCrosspointData().then((data) => ({ ok: true, data })).catch((error) => ({ ok: false, error }))
    ]);
    if (!readestResult.ok && !crosspointResult.ok) {
      const readestMessage = readestResult.error instanceof Error ? readestResult.error.message : String(readestResult.error);
      const crosspointMessage = crosspointResult.error instanceof Error ? crosspointResult.error.message : String(crosspointResult.error);
      throw new Error(`两个数据源都读取失败：Readest（${readestMessage}）；Crosspoint（${crosspointMessage}）`);
    }
    const merged = mergeStatsDataSets(readestResult.ok ? readestResult.data : null, crosspointResult.ok ? crosspointResult.data : null);
    this.applyStatsData(merged);
    const parts = [];
    if (readestResult.ok) parts.push(`Readest ${readestResult.data.events.length} 条 / ${readestResult.data.batches ?? 1} 页`);
    if (crosspointResult.ok) parts.push(`Crosspoint ${crosspointResult.data.events.length} 条`);
    if (parts.length < 2) parts.push("（另一数据源未连接或读取失败）");
    this.statusEl.setText(`合计 · ${parts.join(" + ")} · 最新 ${this.latestRecordLabel()}`);
  }
  async downloadMissingCovers() {
    try {
      if (typeof this.plugin.isConnected === "function" && !this.plugin.isConnected()) return;
      const response = await this.plugin.api.pull("books");
      syncKnownBooks(this.plugin.settings, response.books ?? []);
      await this.plugin.saveSettings();
      const added = await this.plugin.ensureCovers(this.plugin.settings.knownBooks ?? []);
      if (added > 0) this.renderAll();
    } catch {
    }
  }
  renderAll() {
    this.renderOverview();
    this.renderYearOptions();
    if (this.activeTab === "activity") {
      this.renderHeatmap();
      this.renderCalendar();
    }
    if (this.activeTab === "books") this.renderBooks(this.booksFullEl);
  }
  getStats() {
    const windowData = buildOverviewWindow(this.dailyTotals, this.chartGroup, this.overviewOffset ?? 0);
    const startTime = Date.parse(`${windowData.startKey}T00:00:00`);
    const endTime = Date.parse(`${windowData.endKey}T23:59:59.999`);
    const filteredEvents = this.events.filter((event) => event.time >= startTime && event.time <= endTime);
    const stats = aggregateReadestStats(
      filteredEvents,
      null,
      this.plugin.settings.knownBooks,
      this.statBooks,
      new Map([...this.dailyTotals].filter(([key]) => key >= windowData.startKey && key <= windowData.endKey))
    );
    const sessions = this.sessions.length
      ? this.sessions.filter((session) => session.start >= startTime && session.start <= endTime).length
      : filteredEvents.length;
    const windowActiveDays = [...this.dailyTotals].filter(([key, seconds]) => key >= windowData.startKey && key <= windowData.endKey && seconds > 0).length;
    return { ...stats, sessions, activeDays: windowActiveDays, windowData };
  }
  renderOverview() {
    this.summaryEl.empty();
    this.chartEl.empty();
    this.booksEl.empty();
    const stats = this.getStats();
    const cards = [
      ["总阅读时长", formatDuration(stats.totalSeconds)],
      ["阅读天数", `${stats.activeDays} 天`],
      ["阅读会话", `${stats.sessions} 次`],
      ["涉及书籍", `${stats.bookCount} 本`]
    ];
    for (const [label, value] of cards) {
      const card = this.summaryEl.createDiv({ cls: "readest-stats-card" });
      card.createDiv({ cls: "readest-stats-card-value", text: value });
      card.createDiv({ cls: "readest-stats-card-label", text: label });
    }
    if (this.overviewRangeLabel) this.overviewRangeLabel.setText(stats.windowData.label);
    renderStatsChart(this.chartEl, stats.windowData.bars);
    this.chartEl.setAttribute("title", stats.windowData.label);
    this.renderBooksInto(this.booksEl, stats, 8);
  }
  renderBooksInto(container, stats, limit) {
    container.empty();
    if (!stats.bookRows.length) {
      container.createEl("p", { cls: "readest-selector-empty", text: "这个范围内还没有阅读记录" });
      return;
    }
    const rows = limit ? stats.bookRows.slice(0, limit) : stats.bookRows;
    const max = stats.maxSeconds || 1;
    for (const row of rows) {
      const item = container.createDiv({ cls: "readest-stats-book is-clickable" });
      item.setAttribute("title", `查看 ${row.title} 的每日阅读时长`);
      item.onclick = () => new BookDetailModal(this.app, this.plugin, row, this.events, this.sessions, this.sessionHashes).open();
      const coverUrl = findCoverResource(this.app, this.plugin.settings.coversFolder, row.hash);
      const cover = item.createDiv({ cls: "readest-stats-book-cover" });
      if (coverUrl) {
        const img = cover.createEl("img", { attr: { src: coverUrl, alt: row.title } });
        img.setCssStyles({ objectFit: "cover" });
      } else {
        cover.createSpan({ cls: "readest-stats-book-cover-ph", text: (row.title || "?").slice(0, 1).toUpperCase() });
      }
      const info = item.createDiv({ cls: "readest-stats-book-info" });
      const top = info.createDiv({ cls: "readest-stats-book-top" });
      top.createSpan({ cls: "readest-stats-book-title", text: row.title });
      top.createSpan({ cls: "readest-stats-book-time", text: formatDuration(row.seconds) });
      const meta = info.createDiv({ cls: "readest-stats-book-meta", text: `${row.sessions} 次阅读 · 最近 ${statsDateKey(row.last)}` });
      if (row.progress != null) {
        const progressText = Array.isArray(row.progress) ? `${row.progress[0]}/${row.progress[1]}` : `${row.progress}%`;
        meta.appendText(` · 进度 ${progressText}`);
      }
      const track = info.createDiv({ cls: "readest-stats-progress" });
      const fill = track.createDiv({ cls: "readest-stats-progress-fill" });
      fill.setCssStyles({ width: `${Math.min(100, (row.seconds / max) * 100)}%` });
    }
  }
  renderBooks(container) {
    this.renderBooksInto(container, this.getStats(), 0);
  }
  renderYearOptions() {
    const years = /* @__PURE__ */ new Set();
    for (const event of this.events) years.add(new Date(event.time).getFullYear());
    for (const key of this.dailyTotals.keys()) years.add(Number(key.slice(0, 4)));
    years.add(new Date().getFullYear());
    const sorted = [...years].sort((a, b) => b - a);
    this.heatYearSelect.empty();
    for (const year of sorted) this.heatYearSelect.createEl("option", { value: String(year), text: `${year} 年` });
    const latestKeys = [...this.dailyTotals.keys()].sort();
    const latestDataYear = latestKeys.length
      ? Number(latestKeys.at(-1).slice(0, 4))
      : this.events.length ? new Date(Math.max(...this.events.map((event) => event.time))).getFullYear() : sorted[0];
    this.heatYear = sorted.includes(this.heatYear) && this.dailyMap.size ? this.heatYear : latestDataYear;
    this.heatYearSelect.value = String(this.heatYear);
    this.heatYearSelect.onchange = () => {
      this.heatYear = Number(this.heatYearSelect.value);
      this.renderHeatmap();
    };
  }
  renderHeatmap() {
    this.heatmapBody.empty();
    if (!this.dailyMap.size) {
      this.heatmapBody.createEl("p", { cls: "readest-selector-empty", text: "还没有阅读记录。先触发一次同步，或点右上角「刷新」重试。" });
      return;
    }
    renderHeatmap(this.heatmapBody, this.dailyMap, this.heatYear);
  }
  renderCalendar() {
    this.calendarBody.empty();
    if (!this.dailyMap.size) {
      this.calendarBody.createEl("p", { cls: "readest-selector-empty", text: "还没有阅读记录。先触发一次同步，或点右上角「刷新」重试。" });
      return;
    }
    const { prev, next } = renderCalendar(this.calendarBody, this.app, this.plugin.settings.coversFolder, this.dailyMap, this.dailyBooksMap, this.bookTitles, this.calendarYear, this.calendarMonth);
    prev.onclick = () => {
      this.calendarMonth -= 1;
      if (this.calendarMonth < 0) { this.calendarMonth = 11; this.calendarYear -= 1; }
      this.renderCalendar();
    };
    next.onclick = () => {
      this.calendarMonth += 1;
      if (this.calendarMonth > 11) { this.calendarMonth = 0; this.calendarYear += 1; }
      this.renderCalendar();
    };
  }
  onClose() {
    this.contentEl.empty();
  }
};

// src/main.ts
var DEFAULT_SETTINGS = {
  email: "",
  booksFolder: "Readest/Books",
  coversFolder: "Readest/Covers",
  templatePath: "",
  pollMinutes: 15,
  syncOnStartup: true,
  onlySelected: false,
  selectedBooks: [],
  knownBooks: [],
  crosspointServer: "https://sync.crosspointreader.com",
  crosspointUsername: "",
  statsSource: "crosspoint",
  noteSource: "readest",
  highlightTextColor: true,
  highlightTemplate: DEFAULT_HIGHLIGHT_TEMPLATE
};
var SESSION_SECRET_ID = "koreader-readest-sync-session";
var LEGACY_SESSION_SECRET_ID = "readest-highlights-session";
var LEGACY_PLUGIN_SESSION_SECRET_ID = "readest-selective-sync-session";
var CROSSPOINT_KEY_SECRET_ID = "koreader-readest-sync-crosspoint-key";
var LEGACY_CROSSPOINT_KEY_SECRET_ID = "readest-selective-sync-crosspoint-key";
var ReadestPlugin = class extends import_obsidian4.Plugin {
  settings = DEFAULT_SETTINGS;
  api = new ReadestApi(null);
  crosspoint = new CrosspointApi(DEFAULT_SETTINGS.crosspointServer, "", "");
  syncing = null;
  statusEl = null;
  pollTimer = null;
  highlightState = {};
  coverAttempts = /* @__PURE__ */ new Set();
  async onload() {
    let stored = await this.loadData();
    if (!stored || Object.keys(stored).length === 0) {
      for (const oldId of ["readest-highlights-web", "readest-highlights"]) {
        const oldPath = (0, import_obsidian4.normalizePath)(`${this.app.vault.configDir}/plugins/${oldId}/data.json`);
        try {
          stored = JSON.parse(await this.app.vault.adapter.read(oldPath));
          if (stored && Object.keys(stored).length) break;
        } catch {
        }
      }
    }
    const savedHighlightTemplate = stored?.highlightTemplate ?? DEFAULT_SETTINGS.highlightTemplate;
    const migratedHighlightTemplate = savedHighlightTemplate === LEGACY_DEFAULT_HIGHLIGHT_TEMPLATE || savedHighlightTemplate === OLD_DEFAULT_HIGHLIGHT_TEMPLATE || savedHighlightTemplate === SECTIONLESS_DEFAULT_HIGHLIGHT_TEMPLATE
      ? DEFAULT_HIGHLIGHT_TEMPLATE
      : savedHighlightTemplate;
    this.settings = {
      email: stored?.email ?? DEFAULT_SETTINGS.email,
      booksFolder: stored?.booksFolder ?? DEFAULT_SETTINGS.booksFolder,
      coversFolder: stored?.coversFolder ?? DEFAULT_SETTINGS.coversFolder,
      templatePath: stored?.templatePath ?? DEFAULT_SETTINGS.templatePath,
      pollMinutes: stored?.pollMinutes ?? DEFAULT_SETTINGS.pollMinutes,
      syncOnStartup: stored?.syncOnStartup ?? DEFAULT_SETTINGS.syncOnStartup,
      onlySelected: stored?.onlySelected ?? DEFAULT_SETTINGS.onlySelected,
      selectedBooks: Array.isArray(stored?.selectedBooks) ? stored.selectedBooks : [],
      knownBooks: Array.isArray(stored?.knownBooks) ? stored.knownBooks : [],
      crosspointServer: stored?.crosspointServer ?? DEFAULT_SETTINGS.crosspointServer,
      crosspointUsername: stored?.crosspointUsername ?? "",
      statsSource: normalizeStatsSource(stored?.statsSource),
      noteSource: normalizeNoteSource(stored?.noteSource),
      highlightTextColor: stored?.highlightTextColor ?? DEFAULT_SETTINGS.highlightTextColor,
      highlightTemplate: migratedHighlightTemplate
    };
    let crosspointKey = this.app.secretStorage.getSecret(CROSSPOINT_KEY_SECRET_ID) ?? "";
    if (!crosspointKey) {
      crosspointKey = this.app.secretStorage.getSecret(LEGACY_CROSSPOINT_KEY_SECRET_ID) ?? "";
      if (crosspointKey) this.app.secretStorage.setSecret(CROSSPOINT_KEY_SECRET_ID, crosspointKey);
    }
    this.crosspoint = new CrosspointApi(
      this.settings.crosspointServer,
      this.settings.crosspointUsername,
      crosspointKey
    );
    this.highlightState = stored?.highlightState ?? {};
    let session = readSessionSecret(this.app.secretStorage.getSecret(SESSION_SECRET_ID));
    if (!session) {
      const legacy = readSessionSecret(this.app.secretStorage.getSecret(LEGACY_SESSION_SECRET_ID))
        ?? readSessionSecret(this.app.secretStorage.getSecret(LEGACY_PLUGIN_SESSION_SECRET_ID));
      if (legacy) {
        session = legacy;
        this.app.secretStorage.setSecret(SESSION_SECRET_ID, JSON.stringify(session));
      }
    }
    if (!session && stored?.session) {
      session = stored.session;
      this.app.secretStorage.setSecret(SESSION_SECRET_ID, JSON.stringify(session));
      delete stored.session;
      await this.saveSettings();
    }
    this.api.setSession(session);
    if (stored) await this.saveSettings();
    this.addSettingTab(new ReadestSettingTab(this.app, this));
    this.addRibbonIcon("list-checks", "Choose books to sync", () => this.openBookSelector());
    this.addRibbonIcon("bar-chart3", "Readest reading stats", () => this.openStatsModal());
    const statusEl = this.addStatusBarItem();
    this.statusEl = statusEl;
    statusEl.addClass("readest-status");
    statusEl.setText("Readest");
    statusEl.setAttribute("aria-label", "Readest sync is ready");
    statusEl.addEventListener("click", () => this.triggerSync(true));
    this.addCommand({ id: "sync-now", name: "Sync library and highlights", callback: () => this.triggerSync(true) });
    this.addCommand({ id: "select-books", name: "Choose books to sync", callback: () => this.openBookSelector() });
    this.addCommand({ id: "show-stats", name: "Show reading stats", callback: () => this.openStatsModal() });
    this.addCommand({ id: "crosspoint-settings", name: "Open Crosspoint settings", callback: () => this.openCrosspointSettings() });
    this.resetPolling();
    if (this.settings.syncOnStartup && this.isConnected()) {
      this.app.workspace.onLayoutReady(() => window.setTimeout(() => this.triggerSync(false), 1500));
    }
  }
  async connect(password) {
    if (!this.settings.email) throw new Error("Enter your Readest email address.");
    if (!password) throw new Error("Enter your Readest password.");
    const session = await this.api.login(this.settings.email, password);
    this.app.secretStorage.setSecret(SESSION_SECRET_ID, JSON.stringify(session));
    await this.saveSettings();
  }
  async disconnect() {
    this.api.setSession(null);
    this.app.secretStorage.setSecret(SESSION_SECRET_ID, "");
    await this.saveSettings();
  }
  syncCrosspointApi() {
    this.crosspoint.setCredentials(
      this.settings.crosspointServer,
      this.settings.crosspointUsername,
      this.crosspoint.authKey ?? ""
    );
  }
  async connectCrosspoint(password) {
    if (!this.settings.crosspointUsername) throw new Error("请先填写 Crosspoint 用户名。");
    const key = password ? md5Hex(password) : this.crosspoint.authKey;
    if (!key) throw new Error("请输入 Crosspoint 密码。");
    const api = new CrosspointApi(this.settings.crosspointServer, this.settings.crosspointUsername, key);
    await api.verify();
    this.crosspoint = api;
    await this.app.secretStorage.setSecret(CROSSPOINT_KEY_SECRET_ID, key);
    await this.saveSettings();
  }
  async disconnectCrosspoint() {
    this.crosspoint = new CrosspointApi(this.settings.crosspointServer, this.settings.crosspointUsername, "");
    await this.app.secretStorage.setSecret(CROSSPOINT_KEY_SECRET_ID, "");
  }
  isCrosspointConnected() {
    return this.crosspoint.isReady();
  }
  isConnected() {
    return this.api.getSession() !== null;
  }
  openCrosspointSettings() {
    const setting = this.app.setting;
    if (!setting) {
      new import_obsidian4.Notice("请到 设置 → 第三方插件 → Koreader + Readest Sync 中填写 Crosspoint 账号。");
      return;
    }
    setting.open();
    if (typeof setting.openTabById === "function") setting.openTabById("koreader-readest-sync");
  }
  openStatsModal(onBack) {
    const source = normalizeStatsSource(this.settings.statsSource);
    if (source === "crosspoint" && !this.isCrosspointConnected()) {
      new import_obsidian4.Notice("请先到插件设置里的「Crosspoint 阅读统计」填写账号和密码，或把统计数据源切换为 Readest。");
      return;
    }
    if (source === "readest" && !this.isConnected()) {
      new import_obsidian4.Notice("请先在插件设置中连接 Readest 账号，或把统计数据源切换为 Crosspoint。");
      return;
    }
    if (source === "combined" && !this.isConnected() && !this.isCrosspointConnected()) {
      new import_obsidian4.Notice("合计模式需要至少连接一个数据源：请在插件设置中连接 Readest 或 Crosspoint 账号。");
      return;
    }
    new ReadestStatsModal(this.app, this, onBack).open();
  }
  hasLocalCover(hash) {
    if (!hash) return false;
    const folder = this.settings.coversFolder.replace(/\/$/, "");
    const raster = ["png", "jpg", "jpeg", "webp", "gif"];
    return this.app.vault.getFiles().some((file) => {
      if (!file.path.startsWith(`${folder}/`)) return false;
      if (!raster.includes(String(file.extension ?? "").toLowerCase())) return false;
      if (file.name.startsWith(`${hash}-`)) return true;
      const dot = file.name.lastIndexOf(".");
      return dot >= 0 && file.name.slice(0, dot) === hash;
    });
  }
  async ensureCovers(books) {
    if (!this.isConnected()) return 0;
    const missing = (books ?? []).filter((book) => book && /^[a-zA-Z0-9_-]+$/.test(book.book_hash ?? "") && !this.hasLocalCover(book.book_hash));
    if (!missing.length) return 0;
    await ensureFolder(this.app.vault, this.settings.coversFolder);
    let added = 0;
    for (const book of missing) {
      if (this.coverAttempts.has(book.book_hash)) continue;
      this.coverAttempts.add(book.book_hash);
      try {
        const bytes = await this.api.downloadCover(book.book_hash);
        const extension = bytes && imageExtension(bytes);
        if (bytes && extension) {
          const coverHash = book.cover_hash && /^[a-zA-Z0-9_-]+$/.test(book.cover_hash) ? book.cover_hash : null;
          const key = coverHash ? `${book.book_hash}-${coverHash}` : book.book_hash;
          const path = (0, import_obsidian2.normalizePath)(`${this.settings.coversFolder.replace(/\/$/, "")}/${key}.${extension}`);
          if (!(this.app.vault.getAbstractFileByPath(path) instanceof import_obsidian2.TFile)) {
            await this.app.vault.createBinary(path, bytes);
            added += 1;
          }
        }
      } catch {
      }
    }
    return added;
  }
  openBookSelector(afterSave) {
    if (!this.isConnected()) {
      new import_obsidian4.Notice("Connect your Readest account in the plugin settings first.");
      return;
    }
    new BookSelectorModal(this.app, this, async (hashes, syncNow) => {
      this.settings.selectedBooks = hashes;
      this.settings.onlySelected = true;
      await this.saveSettings();
      new import_obsidian4.Notice(`Selected ${hashes.length} book(s) to sync.`);
      if (afterSave) afterSave();
      if (syncNow) this.triggerSync(true);
    }).open();
  }
  async saveSettings() {
    await this.saveData({ ...this.settings, highlightState: this.highlightState });
  }
  resetPolling() {
    if (this.pollTimer != null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.settings.pollMinutes > 0) {
      this.pollTimer = window.setInterval(() => this.triggerSync(false), this.settings.pollMinutes * 6e4);
      this.registerInterval(this.pollTimer);
    }
  }
  async sync(showNotice) {
    if (this.syncing) return this.syncing;
    this.syncing = this.performSync(showNotice).finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }
  triggerSync(showNotice) {
    void this.sync(showNotice).catch(() => {
    });
  }
  async performSync(showNotice) {
    const source = normalizeNoteSource(this.settings.noteSource);
    this.setStatus("syncing", "Syncing\u2026");
    try {
      let books = [];
      let annotations = [];
      let mergedCount = 0;

      if (source === "koreader") {
        if (!this.crosspoint.isReady()) throw new Error("请先在插件设置中连接 Crosspoint 账号（KOReader 划线来源）。");
        const [clippings, progressBooks] = await Promise.all([this.crosspoint.fetchClippings(), this.crosspoint.fetchProgressBooks()]);
        const bookByDoc = /* @__PURE__ */ new Map();
        for (const book of progressBooks) if (book.document) bookByDoc.set(book.document, book);
        const docsWithClips = /* @__PURE__ */ new Set();
        for (const clip of clippings) {
          if (!clip?.text || !clip.document) continue;
          docsWithClips.add(clip.document);
          annotations.push(clippingToAnnotation(clip, clip.document));
        }
        for (const doc of docsWithClips) {
          const meta = bookByDoc.get(doc);
          books.push(koreaderBook(doc, meta));
        }
      } else {
        const [bookResponse, noteResponse] = await Promise.all([this.api.pull("books"), this.api.pull("notes")]);
        books = bookResponse.books ?? [];
        annotations = noteResponse.notes ?? [];
        syncKnownBooks(this.settings, books);
        if (source === "combined") {
          if (this.crosspoint.isReady()) {
            let koAnnotations = [];
            let koBooks = [];
            try {
              const [clippings, progressBooks] = await Promise.all([this.crosspoint.fetchClippings(), this.crosspoint.fetchProgressBooks()]);
              const bookByDoc = /* @__PURE__ */ new Map();
              for (const book of progressBooks) if (book.document) bookByDoc.set(book.document, book);
              const docToHash = buildDocumentToBookHash(progressBooks, books);
              const docsWithClips = /* @__PURE__ */ new Set();
              for (const clip of clippings) {
                if (!clip?.text || !clip.document) continue;
                docsWithClips.add(clip.document);
                koAnnotations.push(clippingToAnnotation(clip, docToHash.get(clip.document) ?? clip.document));
              }
              const readestHashes = new Set(books.map((book) => book.book_hash));
              for (const doc of docsWithClips) {
                const mapped = docToHash.get(doc) ?? doc;
                if (readestHashes.has(mapped)) continue;
                koBooks.push(koreaderBook(doc, bookByDoc.get(doc)));
              }
              const perBook = groupAnnotations(koAnnotations);
              for (const [bookHash, items] of perBook) {
                const existing = annotations.filter((item) => item.book_hash === bookHash && !item.deleted_at);
                const result = dedupeAnnotations(existing, items);
                annotations = annotations.filter((item) => !(item.book_hash === bookHash && !item.deleted_at));
                annotations.push(...result.annotations);
                mergedCount += result.merged;
              }
              books = books.concat(koBooks);
              syncKnownBooks(this.settings, koBooks);
            } catch {
              // Combined mode degrades gracefully to Readest-only when Crosspoint is unavailable.
            }
          }
        }
      }

      // Ensure KOReader-only books are included when onlySelected filtering is active.
      if (this.settings.onlySelected === true) {
        const extra = books.filter((book) => String(book.book_hash ?? "").length > 0 && !this.settings.selectedBooks.includes(book.book_hash));
        for (const book of extra) if (book.source === "koreader") this.settings.selectedBooks.push(book.book_hash);
      }

      const writer = new LibraryWriter(this.app, this.settings, this.highlightState, this.api);
      const summary = await writer.write(books, annotations);
      const refreshedSession = this.api.getSession();
      if (refreshedSession) this.app.secretStorage.setSecret(SESSION_SECRET_ID, JSON.stringify(refreshedSession));
      await this.saveSettings();
      const sourceLabel = source === "koreader" ? "KOReader" : source === "combined" ? "合并" : "Readest";
      const mergeNote = mergedCount ? ` \xB7 ${mergedCount} duplicates merged` : "";
      const message = `${sourceLabel}: ${summary.books} books \xB7 ${summary.newHighlights} new highlights${mergeNote}`;
      this.setStatus("ready", message);
      if (showNotice) new import_obsidian4.Notice(message);
      return summary;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Sync failed.";
      this.setStatus("error", message);
      if (showNotice) new import_obsidian4.Notice(message, 8e3);
      throw error;
    }
  }
  setStatus(state, label) {
    if (!this.statusEl) return;
    this.statusEl.dataset.state = state;
    this.statusEl.setText(state === "syncing" ? "Readest \u21BB" : state === "error" ? "Readest !" : "Readest \u2713");
    this.statusEl.setAttribute("aria-label", label);
  }
};
function readSessionSecret(value) {
  if (!value) return null;
  try {
    const session = JSON.parse(value);
    return session.accessToken && session.refreshToken && session.anonKey ? session : null;
  } catch {
    return null;
  }
}

/* nosourcemap */
