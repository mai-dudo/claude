// Хранилище бота: плейлисты, связь «сообщение с виджетом → плейлист» и кэш.
// Upstash Redis через REST (как в api/visit.js): переменные UPSTASH_REDIS_REST_URL и UPSTASH_REDIS_REST_TOKEN.
// Без них всё хранится в памяти процесса — этого хватает для локальных проверок, но на Vercel данные
// между вызовами функции не сохраняются.
import { randomInt } from 'node:crypto';

const YEAR = 365 * 24 * 3600;
const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

// ---------- Redis ----------
export async function redis(commands) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return commands.map((c) => memExec(c));
  const r = await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands.map((c) => c.map(String))),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`Upstash HTTP ${r.status}`);
  const data = await r.json();
  return data.map((x, i) => {
    if (x.error) throw new Error(`Upstash ${commands[i][0]}: ${x.error}`);
    return x.result;
  });
}

// ---------- плейлисты ----------
export function newId() {
  let s = '';
  for (let i = 0; i < 10; i++) s += ID_CHARS[randomInt(ID_CHARS.length)];
  return s;
}

export async function savePlaylist(pl) {
  const saved = { ...pl, id: pl.id || newId(), created: pl.created || Date.now() };
  await redis([['SET', `pl:${saved.id}`, JSON.stringify(saved), 'EX', YEAR]]);
  return saved;
}

export async function getPlaylist(id) {
  if (!/^[A-Za-z0-9]{10}$/.test(String(id || ''))) return null;
  const [raw] = await redis([['GET', `pl:${id}`]]);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

// ---------- сообщение с виджетом → плейлист ----------
export async function linkMessage(chatId, messageId, playlistId) {
  await redis([['SET', `msg:${chatId}:${messageId}`, playlistId, 'EX', YEAR]]);
}

export async function messagePlaylist(chatId, messageId) {
  const [id] = await redis([['GET', `msg:${chatId}:${messageId}`]]);
  return id || null;
}

// ---------- кэш ----------
export async function cacheGet(key) {
  try {
    const [v] = await redis([['GET', `c:${key}`]]);
    return v ?? null;
  } catch {
    return null;
  }
}

export async function cacheSet(key, value, ttlSec = 7 * 24 * 3600) {
  try {
    const ttl = Math.max(1, Math.round(ttlSec));
    await redis([['SET', `c:${key}`, String(value), 'EX', ttl]]);
  } catch { /* кэш не обязателен */ }
}

// ---------- запасное хранилище в памяти: подмножество команд Redis ----------
const mem = (globalThis.__tgPlayerStore ??= new Map()); // key -> { v, exp }

function live(key) {
  const e = mem.get(key);
  if (!e) return undefined;
  if (e.exp && e.exp <= Date.now()) { mem.delete(key); return undefined; }
  return e;
}
function put(key, v, exp) { mem.set(key, { v, exp: exp || 0 }); }

function memExec([cmd, ...a]) {
  const c = String(cmd).toUpperCase();
  const k = a[0];
  const e = live(k);
  switch (c) {
    case 'GET': return e && typeof e.v === 'string' ? e.v : null;
    case 'MGET': return a.map((key) => { const x = live(key); return x && typeof x.v === 'string' ? x.v : null; });
    case 'SET': {
      let exp = 0, nx = false, xx = false;
      for (let i = 2; i < a.length; i++) {
        const o = String(a[i]).toUpperCase();
        if (o === 'EX') exp = Date.now() + Number(a[++i]) * 1000;
        else if (o === 'PX') exp = Date.now() + Number(a[++i]);
        else if (o === 'NX') nx = true;
        else if (o === 'XX') xx = true;
      }
      if ((nx && e) || (xx && !e)) return null;
      put(k, String(a[1]), exp);
      return 'OK';
    }
    case 'DEL': return a.reduce((n, key) => n + (live(key) && mem.delete(key) ? 1 : 0), 0);
    case 'EXISTS': return a.reduce((n, key) => n + (live(key) ? 1 : 0), 0);
    case 'EXPIRE': if (!e) return 0; e.exp = Date.now() + Number(a[1]) * 1000; return 1;
    case 'TTL': return !e ? -2 : e.exp ? Math.ceil((e.exp - Date.now()) / 1000) : -1;
    case 'INCR': case 'INCRBY': {
      const n = Number(e ? e.v : 0) + (c === 'INCR' ? 1 : Number(a[1]));
      put(k, String(n), e && e.exp); return n;
    }
    case 'HSET': {
      const h = e && e.v instanceof Map ? e.v : new Map(); let added = 0;
      for (let i = 1; i + 1 < a.length; i += 2) { if (!h.has(String(a[i]))) added++; h.set(String(a[i]), String(a[i + 1])); }
      put(k, h, e && e.exp); return added;
    }
    case 'HGET': return e && e.v instanceof Map ? e.v.get(String(a[1])) ?? null : null;
    case 'HDEL': return e && e.v instanceof Map ? a.slice(1).reduce((n, f) => n + (e.v.delete(String(f)) ? 1 : 0), 0) : 0;
    case 'HGETALL': return e && e.v instanceof Map ? [...e.v].flat() : [];
    case 'SADD': {
      const s = e && e.v instanceof Set ? e.v : new Set(); const n0 = s.size;
      a.slice(1).forEach((m) => s.add(String(m))); put(k, s, e && e.exp); return s.size - n0;
    }
    case 'SREM': return e && e.v instanceof Set ? a.slice(1).reduce((n, m) => n + (e.v.delete(String(m)) ? 1 : 0), 0) : 0;
    case 'SMEMBERS': return e && e.v instanceof Set ? [...e.v] : [];
    case 'SISMEMBER': return e && e.v instanceof Set && e.v.has(String(a[1])) ? 1 : 0;
    case 'SCARD': return e && e.v instanceof Set ? e.v.size : 0;
    case 'LPUSH': case 'RPUSH': {
      const l = e && Array.isArray(e.v) ? e.v : [];
      const items = a.slice(1).map(String);
      if (c === 'LPUSH') l.unshift(...items.reverse()); else l.push(...items);
      put(k, l, e && e.exp); return l.length;
    }
    case 'LLEN': return e && Array.isArray(e.v) ? e.v.length : 0;
    case 'LRANGE': {
      if (!e || !Array.isArray(e.v)) return [];
      const n = e.v.length; let s = Number(a[1]), t = Number(a[2]);
      if (s < 0) s += n; if (t < 0) t += n;
      return e.v.slice(Math.max(0, s), t + 1);
    }
    case 'LTRIM': {
      if (!e || !Array.isArray(e.v)) return 'OK';
      const n = e.v.length; let s = Number(a[1]), t = Number(a[2]);
      if (s < 0) s += n; if (t < 0) t += n;
      e.v = e.v.slice(Math.max(0, s), t + 1); return 'OK';
    }
    default: throw new Error(`memory store: команда ${c} не поддерживается`);
  }
}
