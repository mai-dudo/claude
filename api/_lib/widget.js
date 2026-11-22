// Сборщик HTML-виджета Telegram с плеером-пластинкой.
// Шаблон лежит в tg-widget/player.html. Здесь он сжимается (комментарии и пробелы),
// в него подставляются треки, и проверяется лимит Telegram: 32768 байт HTML
// и 4096 байт после zlib уровня 9 (сервер считает так же, как Python zlib.compress(html, 9)).
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

// Сколько символов base64 может занять обложка: одна часть приходит в ответе на запрос
// (до 1024 байт с префиксом "1|"), вторая — в данных чата ("<i>|<base64>").
export const WIDGET_COVER_B64 = { one: 1020, two: 2030 };

// Высота виджета в CSS px при подписи под ним: её можно передать в sendWidget как height,
// чтобы пузырь не прыгал при загрузке.
export const WIDGET_HEIGHT = 106;

// Node считает zlib на несколько десятков байт иначе, чем сервер: держим запас до 4096.
const COMPRESSED_LIMIT = 3990;
const HTML_LIMIT = 32768;
const TITLE_MAX = 40;
const ARTIST_MAX = 40;

let cached = null;

function template() {
  if (!cached) {
    const src = readFileSync(new URL('../../tg-widget/player.html', import.meta.url), 'utf8');
    cached = minify(unitsToPx(src));
  }
  return cached;
}

// В шаблоне размеры записаны как calc(N*var(--u)), где --u = 1px / 2.83 (пиксели записи экрана).
// В виджет уходят готовые px: так HTML короче, а лимит Telegram жёсткий.
export function unitsToPx(html) {
  const m = html.match(/--u:calc\(1px\/([\d.]+)\);?/);
  if (!m) return html;
  const k = Number(m[1]);
  const px = (n) => String(Math.round((n / k) * 100) / 100).replace(/^0\./, '.').replace(/^-0\./, '-.') + 'px';
  return html
    .replace(m[0], '')
    .replace(/calc\((-?[\d.]+)\*var\(--u\)\)/g, (_, n) => px(Number(n)))
    .replace(/(-?[\d.]+)\*var\(--u\)/g, (_, n) => px(Number(n)));
}

// Безопасное сжатие без парсера: CSS — без комментариев и лишних пробелов, JS — без строк
// с комментариями и отступов (переводы строк остаются), разметка — без пробелов между тегами.
export function minify(html) {
  const parts = html.split(/(<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>)/);
  return parts
    .map((part) => {
      if (part.startsWith('<style>')) return '<style>' + minifyCss(part.slice(7, -8)) + '</style>';
      if (part.startsWith('<script>')) return '<script>' + minifyJs(part.slice(8, -9)) + '</script>';
      return part.replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '><').trim();
    })
    .join('');
}

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,])\s*/g, '$1')
    .replace(/:\s+/g, ':')
    .replace(/;}/g, '}')
    .trim();
}

function minifyJs(js) {
  return js
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//'))
    .join('\n');
}

// Строка без управляющих символов, обрезанная по символам (не по половинкам суррогатных пар).
function clean(value, max) {
  const s = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('').trim() : s;
}

function color(c) {
  const s = String(c || '').replace('#', '');
  return /^[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : '';
}

// Трек в виджете: [название, исполнитель, цвет обложки без «#»]. Пока обложка не пришла,
// виджет рисует градиент от этого цвета к почти чёрному. Пустой цвет не пишем.
export function widgetRow(track) {
  const t = track || {};
  const row = [clean(t.title, TITLE_MAX), clean(t.artist, ARTIST_MAX)];
  const c1 = color(t.colors && t.colors[0]);
  if (c1) row.push(c1);
  return row;
}

// JSON внутри <script>: «<» экранируется, чтобы название вроде "</script>" не закрыло тег.
function scriptJson(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function validPlayUrl(url) {
  // к ссылке виджет добавляет "_<номер трека>", а Telegram принимает до 256 символов
  return typeof url === 'string' && /^https:\/\/t\.me\/[A-Za-z0-9_]+\/[A-Za-z0-9_]+\?startapp=[A-Za-z0-9_-]+$/.test(url) && url.length <= 250;
}

function validB64(s) {
  return typeof s === 'string' && s.length > 0 && s.length <= 8000 && /^[A-Za-z0-9+/]+={0,2}$/.test(s);
}

/**
 * Собирает HTML виджета для плейлиста.
 * @param {{tracks: Array}} pl плейлист (см. общую спецификацию)
 * @param {{firstCoverB64?: string, playUrl?: string, start?: number}} opts
 *   firstCoverB64 — обложка трека, который показывается первым (start), base64 WebP без "data:";
 *   playUrl — ссылка на мини-приложение вида https://t.me/<бот>/<приложение>?startapp=<id плейлиста>;
 *   start — номер первого трека.
 * @returns {{html: string, bytes: number, compressed: number, included: number}}
 */
export function buildWidgetHtml(pl, opts = {}) {
  const tpl = template();
  const rows = ((pl && pl.tracks) || []).map(widgetRow);
  const total = rows.length;
  const start = Math.max(0, Math.min(Number.isInteger(opts.start) ? opts.start : 0, Math.max(0, total - 1)));
  const cover = validB64(opts.firstCoverB64) ? opts.firstCoverB64 : '';
  const playUrl = validPlayUrl(opts.playUrl) ? opts.playUrl : '';

  const make = (k, withCover) => {
    const data = { t: rows.slice(0, k) };
    if (k < total) data.n = total;
    if (playUrl) data.u = playUrl;
    // первый трек должен попасть в виджет, иначе начинаем с последнего вложенного и без обложки
    const s = Math.min(start, Math.max(0, k - 1));
    if (s) data.s = s;
    if (withCover && cover && s === start) data.f = cover;
    const html = tpl.split('__DATA__').join(scriptJson(data));
    const buf = Buffer.from(html, 'utf8');
    return { html, bytes: buf.length, compressed: deflateSync(buf, { level: 9 }).length, included: Math.min(k, total) };
  };
  const fits = (r) => r.bytes <= HTML_LIMIT && r.compressed <= COMPRESSED_LIMIT;

  // наибольшее число треков, которое влезает; остальные виджет попросит у бота запросом m<k>
  const best = (withCover) => {
    let lo = 1;
    let hi = Math.max(1, total);
    let ok = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = make(mid, withCover);
      if (fits(r)) { ok = r; lo = mid + 1; } else { hi = mid - 1; }
    }
    return ok;
  };

  let result = cover ? best(true) : null;
  // обложку жертвуем, если из-за неё влезает меньше пяти треков
  if (!result || result.included < Math.min(5, total)) {
    const plain = best(false);
    if (plain && (!result || plain.included > result.included)) result = plain;
  }
  if (!result) throw new Error('Шаблон виджета не влезает в лимит Telegram');
  return result;
}

/**
 * Ответ бота на запрос "c<i>": обложка в одной или двух частях.
 * Если chatData не null, сначала editMessageWidgetData(chat_data = chatData), потом answerWidgetQuery(answer).
 */
export function coverParts(i, b64) {
  if (!validB64(b64) || b64.length > WIDGET_COVER_B64.two) return { answer: null, chatData: null };
  if (b64.length <= WIDGET_COVER_B64.one) return { answer: '1|' + b64, chatData: null };
  const cut = WIDGET_COVER_B64.one;
  return { answer: '2|' + b64.slice(0, cut), chatData: i + '|' + b64.slice(cut) };
}

/** Ответ бота на запрос "m<k>": треки начиная с k, сколько влезает в 1024 байта. */
export function metaAnswer(pl, k) {
  const tracks = (pl && pl.tracks) || [];
  const out = [];
  for (let j = k; j < tracks.length; j++) {
    const next = JSON.stringify(out.concat([widgetRow(tracks[j])]));
    if (Buffer.byteLength(next, 'utf8') > 1024) break;
    out.push(widgetRow(tracks[j]));
  }
  return JSON.stringify(out);
}
