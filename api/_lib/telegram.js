// Общие помощники бота: вызовы Bot API, проверка данных мини-приложения и подписанные ссылки на файлы.
// Файлы и папки с «_» в api/ Vercel не делает отдельными адресами, поэтому этот модуль виден только коду.
import crypto from 'node:crypto';

const API = 'https://api.telegram.org';

// Ошибка, которую вернул Telegram (ok: false), или сбой сети / тайм-аут (code 0).
export class TelegramError extends Error {
  constructor(method, code, description, parameters) {
    super(`${method}: ${code} ${description}`);
    this.name = 'TelegramError';
    this.method = method;
    this.code = code;
    this.description = description || '';
    this.parameters = parameters || null;
  }
}

function botToken() {
  const t = process.env.TELEGRAM_BOT_TOKEN;
  if (!t) throw new TelegramError('config', 0, 'TELEGRAM_BOT_TOKEN не задан');
  return t;
}

// Вызов метода Bot API: tg('sendMessage', { chat_id, text }). Возвращает result или бросает TelegramError.
export async function tg(method, params = {}, { timeout = 8000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(`${API}/bot${botToken()}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: ctrl.signal,
    });
    let data;
    try { data = await r.json(); } catch { data = { ok: false, error_code: r.status, description: `HTTP ${r.status}` }; }
    if (!data || !data.ok) {
      throw new TelegramError(method, (data && data.error_code) || r.status, data && data.description, data && data.parameters);
    }
    return data.result;
  } catch (e) {
    if (e instanceof TelegramError) throw e;
    throw new TelegramError(method, 0, e && e.name === 'AbortError' ? 'timeout' : String((e && e.message) || e));
  } finally {
    clearTimeout(timer);
  }
}

// Адрес скачивания файла бота. В нём токен: наружу его не отдавать никогда.
export function fileDownloadUrl(filePath) {
  return `${API}/file/bot${botToken()}/${filePath}`;
}

// Тело запроса вебхука: Vercel обычно уже разобрал JSON, но на всякий случай читаем и сами.
export async function readJson(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  if (typeof b === 'string') return JSON.parse(b || '{}');
  if (Buffer.isBuffer(b)) return JSON.parse(b.toString('utf8') || '{}');
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

// Проверка initData мини-приложения по документации Telegram:
// ключ = HMAC_SHA256("WebAppData", токен бота), подпись = HMAC_SHA256(ключ, строка проверки).
// Возвращает { user, authDate, startParam } или null.
export function verifyInitData(initData, { maxAgeSec = 86400 } = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || typeof initData !== 'string' || !initData || initData.length > 8192) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  const pairs = [];
  for (const [k, v] of params) if (k !== 'hash') pairs.push([k, v]);
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const check = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const calc = crypto.createHmac('sha256', secret).update(check).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== calc.length || !crypto.timingSafeEqual(given, calc)) return null;
  const authDate = Number(params.get('auth_date'));
  if (!authDate || Date.now() / 1000 - authDate > maxAgeSec) return null;
  let user = null;
  try { user = JSON.parse(params.get('user') || 'null'); } catch { user = null; }
  if (!user || typeof user.id !== 'number') return null;
  return { user, authDate, startParam: params.get('start_param') || null };
}

// Короткоживущие ссылки на свои треки: <audio> не умеет слать заголовки, поэтому
// мини-приложение один раз показывает initData и получает подписанный адрес.
function linkKey() {
  return crypto.createHmac('sha256', 'TrackLink').update(botToken()).digest();
}

export function signToken(payload, ttlSec) {
  const body = Buffer.from(JSON.stringify({ ...payload, e: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url');
  const sig = crypto.createHmac('sha256', linkKey()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyToken(token) {
  if (typeof token !== 'string' || token.length > 600) return null;
  const dot = token.indexOf('.');
  if (dot < 1) return null;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), 'base64url');
  const calc = crypto.createHmac('sha256', linkKey()).update(body).digest();
  if (given.length !== calc.length || !crypto.timingSafeEqual(given, calc)) return null;
  let p;
  try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!p || typeof p.e !== 'number' || p.e < Date.now() / 1000) return null;
  return p;
}

// 1 трек, 2 трека, 5 треков
export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

export function utf8Length(s) {
  return Buffer.byteLength(String(s), 'utf8');
}

// Обрезает строку до max символов, не разрывая суррогатные пары.
export function cut(s, max) {
  const chars = Array.from(String(s || ''));
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
}

// Ждёт promise не дольше ms; по тайм-ауту или ошибке возвращает fallback.
export function withTimeout(promise, ms, fallback) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), Math.max(0, ms)); }),
  ]).finally(() => clearTimeout(timer));
}

// https://t.me/<бот>/<мини-приложение>?startapp=<id>, если в настройках есть оба имени.
export function miniAppLink(playlistId) {
  const bot = (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '').trim();
  const app = (process.env.TELEGRAM_MINIAPP_NAME || '').trim();
  if (!bot || !app) return null;
  return `https://t.me/${bot}/${app}?startapp=${playlistId}`;
}

export function publicBase() {
  return (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
}
