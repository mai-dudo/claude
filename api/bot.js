// Вебхук музыкального бота Telegram.
//  • ссылка на плейлист, альбом или трек (Spotify, Deezer, Apple Music) → виджет-плеер в чате;
//  • свой аудиофайл → трек в плейлисте «Мои треки» (/my);
//  • запросы из виджета: обложка «c<i>», звук «p<i>», следующие треки «m<k>».
// Пока Telegram не даёт ботам отправлять виджеты (с ноября 2026), вместо виджета
// приходит обложка с кнопкой «Открыть плеер» — так бот работает уже сейчас.
// Звук — только официальные 30-секундные превью и файлы, которые человек прислал сам.
import crypto from 'node:crypto';
import {
  tg, readJson, plural, utf8Length, cut, withTimeout, miniAppLink, publicBase,
} from './_lib/telegram.js';
import { resolveLink, enrichTrack, coverForWidget } from './_lib/music.js';
import { savePlaylist, getPlaylist, linkMessage, messagePlaylist, cacheGet, cacheSet, redis } from './_lib/store.js';
import { buildWidgetHtml, WIDGET_COVER_B64 } from './_lib/widget.js';

const BUDGET_MS = 9000;            // Vercel может оборвать функцию: всё делаем за ~9 с
const MAX_TRACKS = 100;            // треков из одной ссылки
const MAX_OWN = 200;               // своих треков у одного человека
const ENRICH_PARALLEL = 5;         // одновременных поисков обложек и превью
const ANSWER_MAX = 1024;           // байт в ответе виджету
const ONE_PART = (WIDGET_COVER_B64 && WIDGET_COVER_B64.one) || 1020;
const TWO_PARTS = (WIDGET_COVER_B64 && WIDGET_COVER_B64.two) || 2030;
const FILES_TTL = 60 * 60 * 24 * 365 * 3;

const URL_RE = /https?:\/\/[^\s<>"'«»]+/gi;
const MUSIC_HOST_RE = /^(?:[a-z0-9-]+\.)*(?:spotify\.com|spotify\.link|spoti\.fi|deezer\.com|deezer\.page\.link|dzr\.page\.link|apple\.com)$/i;

const START_TEXT = [
  'Привет! Я собираю плеер с пластинкой прямо в чате.',
  '',
  'Пришлите ссылку на плейлист, альбом или трек из Spotify, Deezer или Apple Music — найду треки и обложки. Треки листаются влево и вправо, а кнопка звука включает их.',
  '',
  'Звук — это официальные 30-секундные превью или ваши собственные аудиофайлы: пришлите их мне, и они попадут в «Мои треки» (/my). Целиком песни слушайте по ссылке «Слушать полностью».',
].join('\n');

const HELP_TEXT = [
  'Что я понимаю:',
  '• open.spotify.com — плейлист, альбом или трек;',
  '• deezer.com и короткие ссылки deezer.page.link;',
  '• music.apple.com — плейлист, альбом или песня;',
  '• аудиофайлы — добавлю в «Мои треки».',
  '',
  'Команды: /my — мои треки, /help — эта справка.',
  '',
  'Звук: 30-секундные превью из Deezer и iTunes или ваши файлы. Песни целиком я не скачиваю — для этого есть ссылка «Слушать полностью».',
].join('\n');

const HINT = 'Пришлите ссылку на плейлист из Spotify, Deezer или Apple Music или аудиофайл. Подробнее — /help.';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(200).json({ ok: true });
  if (!secretOk(req.headers['x-telegram-bot-api-secret-token'])) return res.status(401).json({ ok: false });
  let update;
  try { update = await readJson(req); } catch { return res.status(200).json({ ok: true }); }
  const deadline = Date.now() + BUDGET_MS;
  await withTimeout(handleUpdate(update || {}, deadline), BUDGET_MS + 500, null);
  return res.status(200).json({ ok: true });
}

function secretOk(got) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || typeof got !== 'string') return false;
  const a = Buffer.from(got), b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function handleUpdate(u, deadline) {
  try {
    if (u.message) return await onMessage(u.message, deadline);
    if (u.callback_query) return await onCallback(u.callback_query, deadline);
    if (u.widget_query) return await onWidgetQuery(u.widget_query, false, deadline);
    if (u.shared_widget_query) return await onWidgetQuery(u.shared_widget_query, true, deadline);
  } catch (e) {
    console.error('update failed:', e && (e.description || e.message || e));
  }
  return null;
}

const left = (deadline) => deadline - Date.now();

// ---------------------------------------------------------------- сообщения

async function onMessage(msg, deadline) {
  if (!msg.chat || !msg.from || msg.from.is_bot) return;
  if (msg.chat.type !== 'private') return;          // виджеты сейчас живут только в личном чате с ботом
  const doc = msg.document && /^audio\//i.test(msg.document.mime_type || '') ? msg.document : null;
  const audio = msg.audio || doc;
  if (audio) return onAudio(msg, audio, deadline);
  const text = (msg.text || msg.caption || '').trim();
  if (text.startsWith('/')) return onCommand(msg, text, deadline);
  const urls = findUrls(msg);
  if (urls.length) return onLink(msg, urls, deadline);
  return send(msg.chat.id, HINT);
}

async function onCommand(msg, text, deadline) {
  const [head, ...rest] = text.split(/\s+/);
  const cmd = head.slice(1).split('@')[0].toLowerCase();
  const arg = rest.join(' ').trim();
  const chatId = msg.chat.id;
  if (cmd === 'start') {
    const m = /^(?:pl_)?([A-Za-z0-9]{10})(?:_(\d{1,4}))?$/.exec(arg);
    if (m) {
      const pl = await getPlaylist(m[1]).catch(() => null);
      if (pl && Array.isArray(pl.tracks) && pl.tracks.length) return deliver(chatId, pl, deadline, clampIndex(pl, Number(m[2]) || 0));
      return send(chatId, 'Этот плейлист не нашёлся. Пришлите ссылку на него ещё раз.');
    }
    return send(chatId, START_TEXT);
  }
  if (cmd === 'help') return send(chatId, HELP_TEXT);
  if (cmd === 'my') return showOwn(chatId, msg.from.id, deadline);
  const urls = findUrls(msg);
  if (urls.length) return onLink(msg, urls, deadline);
  return send(chatId, HINT);
}

// Ссылки из текста и из «скрытых» ссылок (text_link).
function findUrls(msg) {
  const text = msg.text || msg.caption || '';
  const out = text.match(URL_RE) || [];
  for (const e of msg.entities || msg.caption_entities || []) if (e.type === 'text_link' && e.url) out.push(e.url);
  return out.map((u) => u.replace(/[).,!?;:]+$/, ''));
}

function isMusicUrl(u) {
  try { return MUSIC_HOST_RE.test(new URL(u).hostname); } catch { return false; }
}

async function onLink(msg, urls, deadline) {
  const chatId = msg.chat.id;
  const url = urls.find(isMusicUrl);
  if (!url) return send(chatId, 'Такие ссылки я пока не понимаю. Пришлите ссылку на плейлист, альбом или трек из Spotify, Deezer или Apple Music.');
  const status = await tg('sendMessage', {
    chat_id: chatId,
    text: 'Ищу треки…',
    reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
  }).catch(() => null);

  const found = await withTimeout(resolveLink(url), Math.min(4500, left(deadline) - 4000), null);
  if (!found || !Array.isArray(found.tracks) || !found.tracks.length) {
    return finishStatus(chatId, status, 'Не получилось достать треки по этой ссылке. Проверьте, что плейлист открыт для всех, и пришлите ссылку ещё раз.');
  }
  // Обложки и превью ищем, пока есть время; остальные треки дозаполнятся, когда до них долистают.
  const tracks = await enrichAll(found.tracks.slice(0, MAX_TRACKS).map(normTrack), deadline - 3000);
  let pl;
  try {
    pl = await savePlaylist({
      owner: msg.from.id,
      title: cut(found.title || 'Плейлист', 120),
      source: found.source || 'spotify',
      url: found.url || url,
      tracks,
      created: Date.now(),
    });
  } catch (e) {
    console.error('savePlaylist failed:', e && e.message);
    return finishStatus(chatId, status, 'Не получилось сохранить плейлист. Попробуйте ещё раз чуть позже.');
  }
  await deliver(chatId, pl, deadline, 0);
  await dropStatus(chatId, status);
}

function normTrack(t) {
  return {
    title: '', artist: '', duration: null, cover: null, colors: null, preview: null,
    deezerId: null, itunesId: null, link: null, file: null,
    ...(t || {}),
  };
}

async function enrichAll(tracks, until) {
  const out = tracks.slice();
  let next = 0;
  async function worker() {
    while (next < out.length) {
      const ms = until - Date.now();
      if (ms < 300) return;
      const i = next++;
      const r = await withTimeout(enrichTrack(out[i]), ms, null);
      if (r && typeof r === 'object') out[i] = { ...out[i], ...r, enriched: true };
    }
  }
  await Promise.all(Array.from({ length: Math.min(ENRICH_PARALLEL, out.length) }, worker));
  return out;
}

// Отправляет плейлист виджетом, а если виджеты недоступны — обложкой с кнопкой плеера.
async function deliver(chatId, pl, deadline, start = 0) {
  const first = pl.tracks[start] || pl.tracks[0];
  let html = null;
  try {
    const opts = { start };
    const ms = Math.min(2500, left(deadline) - 2500);
    const cover = first && ms > 300 ? await withTimeout(coverForWidget(first, ONE_PART), ms, null) : null;
    if (typeof cover === 'string' && cover) opts.firstCoverB64 = cover;
    const playUrl = miniAppLink(pl.id);
    if (playUrl) opts.playUrl = playUrl;
    html = buildWidgetHtml(pl, opts).html;
  } catch (e) {
    console.warn('widget build failed:', e && e.message);
  }
  if (html) {
    try {
      const m = await tg('sendWidget', { chat_id: chatId, html, caption: widgetCaption(pl), allow_queries: true });
      await linkMessage(chatId, m.message_id, pl.id).catch((e) => console.warn('linkMessage failed:', e && e.message));
      return m;
    } catch (e) {
      console.warn('sendWidget failed, sending a photo instead:', e && (e.description || e.message));
    }
  }
  return sendFallback(chatId, pl, start);
}

async function sendFallback(chatId, pl, start = 0) {
  const caption = plainCaption(pl);
  const reply_markup = playerKeyboard(pl.id, start);
  const t = pl.tracks[start] || pl.tracks[0];
  const photo = (t && t.cover) || (pl.tracks.find((x) => x && x.cover) || {}).cover;
  if (photo) {
    try { return await tg('sendPhoto', { chat_id: chatId, photo, caption, reply_markup }); }
    catch (e) { console.warn('sendPhoto failed:', e && e.description); }
  }
  return tg('sendMessage', { chat_id: chatId, text: caption, reply_markup, link_preview_options: { is_disabled: true } })
    .catch((e) => console.warn('fallback sendMessage failed:', e && e.description));
}

// Кнопка мини-приложения: по адресу сайта (web_app) или по ссылке t.me/<бот>/<приложение>.
function playerKeyboard(id, i = 0) {
  const base = publicBase();
  if (base) return { inline_keyboard: [[{ text: 'Открыть плеер', web_app: { url: `${base}/tg-player/?pl=${id}&i=${i}` } }]] };
  const link = miniAppLink(id);
  if (link) return { inline_keyboard: [[{ text: 'Открыть плеер', url: `${link}_${i}` }]] };
  return undefined;
}

const countText = (n) => `${n} ${plural(n, 'трек', 'трека', 'треков')}`;

function trackName(t) {
  return `${t.title || 'Без названия'}${t.artist ? ' — ' + t.artist : ''}`;
}

function widgetCaption(pl) {
  const n = pl.tracks.length;
  if (n === 1) return cut(trackName(pl.tracks[0]), 1000);
  return `${cut(pl.title, 900)} · ${countText(n)} · листайте ← →`;
}

function plainCaption(pl) {
  const n = pl.tracks.length;
  if (n === 1) return cut(trackName(pl.tracks[0]), 1000);
  return `${cut(pl.title, 900)} · ${countText(n)}`;
}

function clampIndex(pl, i) {
  return Math.max(0, Math.min(pl.tracks.length - 1, i | 0));
}

async function finishStatus(chatId, status, text) {
  if (status) {
    try { return await tg('editMessageText', { chat_id: chatId, message_id: status.message_id, text }); } catch { /* сообщение уже удалено */ }
  }
  return send(chatId, text);
}

async function dropStatus(chatId, status) {
  if (status) await tg('deleteMessage', { chat_id: chatId, message_id: status.message_id }).catch(() => {});
}

function send(chatId, text, extra = {}) {
  return tg('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true }, ...extra })
    .catch((e) => console.warn('sendMessage failed:', e && e.description));
}

// ---------------------------------------------------------------- свои треки

async function onAudio(msg, a, deadline) {
  const chatId = msg.chat.id, userId = msg.from.id;
  const named = parseFileName(a.file_name);
  let track = normTrack({
    title: cut(a.title || named.title || 'Без названия', 120),
    artist: cut(a.performer || named.artist || '', 80),
    duration: Number(a.duration) || null,
    file: { id: a.file_id, unique: a.file_unique_id, size: Number(a.file_size) || null, mime: a.mime_type || null },
  });
  const thumb = a.thumbnail || a.thumb;
  const base = publicBase();
  if (thumb && thumb.file_id && base) {
    // своя обложка из файла: отдаём её через /api/file, токен бота наружу не попадает
    track.cover = `${base}/api/file?thumb=${encodeURIComponent(thumb.file_id)}`;
  } else {
    const r = await withTimeout(enrichTrack(track), Math.min(4000, left(deadline) - 3500), null);
    if (r && typeof r === 'object') track = { ...track, ...r, file: track.file, enriched: true };
  }
  track.preview = null;               // играет сам файл, а не превью

  const key = `files:${userId}`;
  let saved = null;
  let duplicate = false;
  try {
    saved = await withLock(`lock:${key}`, async () => {
      let pl = null;
      const id = await cacheGet(key).catch(() => null);
      if (id) pl = await getPlaylist(id).catch(() => null);
      if (!pl || pl.owner !== userId) pl = { owner: userId, title: 'Мои треки', source: 'files', url: null, tracks: [], created: Date.now() };
      if (pl.tracks.some((t) => t && t.file && t.file.unique && t.file.unique === track.file.unique)) {
        duplicate = true;
        return pl;
      }
      pl.tracks.push(track);
      if (pl.tracks.length > MAX_OWN) pl.tracks = pl.tracks.slice(-MAX_OWN);
      pl = await savePlaylist(pl);
      await cacheSet(key, pl.id, FILES_TTL);
      return pl;
    });
  } catch (e) {
    console.error('own track not saved:', e && e.message);
    return send(chatId, 'Не получилось сохранить трек. Попробуйте прислать его ещё раз.');
  }
  const n = saved.tracks.length;
  const at = Math.max(0, saved.tracks.findIndex((t) => t && t.file && t.file.unique === track.file.unique));
  const text = duplicate
    ? `«${track.title}» уже есть в «Мои треки».`
    : `Добавил «${trackName(track)}» в «Мои треки». Там ${countText(n)}.`;
  return send(chatId, text, { reply_markup: ownKeyboard(saved, at) });
}

// «Артист - Название.mp3» → { artist, title }
function parseFileName(name) {
  const base = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ').trim();
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: '', title: base };
}

function ownKeyboard(pl, at = 0) {
  const rows = [[{ text: 'Показать плеер', callback_data: `w:${pl.id}:${at}` }]];
  const open = playerKeyboard(pl.id, at);
  if (open) rows.push(open.inline_keyboard[0]);
  return { inline_keyboard: rows };
}

async function showOwn(chatId, userId, deadline) {
  const id = await cacheGet(`files:${userId}`).catch(() => null);
  const pl = id ? await getPlaylist(id).catch(() => null) : null;
  if (!pl || !pl.tracks || !pl.tracks.length) return send(chatId, 'В «Мои треки» пока пусто. Пришлите мне аудиофайл — он появится здесь.');
  return deliver(chatId, pl, deadline, 0);
}

// Несколько файлов разом приходят параллельными запросами: без замка они затёрли бы друг друга.
async function withLock(key, fn) {
  const token = crypto.randomUUID();
  let locked = false;
  for (let i = 0; i < 20; i++) {
    let val;
    try {
      const r = await redis([['SET', key, token, 'NX', 'PX', '8000']]);
      const v = Array.isArray(r) ? r[0] : r;
      val = v && typeof v === 'object' && 'result' in v ? v.result : v;
    } catch { break; }                 // без Redis (локальные проверки) работаем без замка
    if (val === 'OK') { locked = true; break; }
    if (val !== null) break;           // хранилище не умеет SET NX — тоже без замка
    await new Promise((r) => setTimeout(r, 150));
  }
  try { return await fn(); }
  finally {
    if (locked) await redis([['DEL', key]]).catch(() => {});
  }
}

// ---------------------------------------------------------------- кнопки под сообщениями

async function onCallback(cq, deadline) {
  const m = /^w:([A-Za-z0-9]{10})(?::(\d{1,4}))?$/.exec(cq.data || '');
  const chatId = (cq.message && cq.message.chat && cq.message.chat.id) || (cq.from && cq.from.id);
  if (!m || !chatId) return tg('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {});
  const pl = await getPlaylist(m[1]).catch(() => null);
  if (!pl || !Array.isArray(pl.tracks) || !pl.tracks.length) {
    return tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Плейлист не нашёлся' }).catch(() => {});
  }
  await tg('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {});
  return deliver(chatId, pl, deadline, clampIndex(pl, Number(m[2]) || 0));
}

// ---------------------------------------------------------------- запросы из виджета

// Ответы: «c» → «1|<base64>», «2|<часть 1>» (часть 2 уже в chat_data) или «0|» (обложки нет);
// «p» → «ok»; «m» → JSON [[название, исполнитель, цвет1, цвет2], …]; ошибка → «e|<текст>».
async function onWidgetQuery(q, shared, deadline) {
  const answer = (data) => tg('answerWidgetQuery', { widget_query_id: q.id, data: cutBytes(data, ANSWER_MAX) })
    .catch((e) => console.warn('answerWidgetQuery failed:', e && e.description));
  const m = /^([cpm])(\d{1,4})$/.exec(typeof q.data === 'string' ? q.data : '');
  if (!m) return answer('e|Непонятный запрос');
  const kind = m[1], n = Number(m[2]);

  let plId = null;
  if (!shared && q.chat && q.message_id) plId = await messagePlaylist(q.chat.id, q.message_id).catch(() => null);
  else if (!shared && q.inline_message_id) plId = await messagePlaylist('inline', q.inline_message_id).catch(() => null);
  if (!plId && q.widget_id) plId = await cacheGet(`widget:${q.widget_id}`).catch(() => null);
  const pl = plId ? await getPlaylist(plId).catch(() => null) : null;
  if (!pl || !Array.isArray(pl.tracks)) return answer(shared ? 'e|Откройте плеер в чате с ботом' : 'e|Плейлист не найден');

  let out;
  try {
    if (kind === 'c') out = await withTimeout(coverAnswer(q, pl, n, deadline), Math.max(1000, left(deadline) - 300), 'e|Обложка не успела загрузиться');
    else if (kind === 'p') out = await playAnswer(q, pl, n);
    else out = metaPage(pl, n);
  } catch (e) {
    console.warn('widget query failed:', e && (e.description || e.message));
    out = 'e|Не получилось, попробуйте ещё раз';
  }
  return answer(out);
}

async function coverAnswer(q, pl, i, deadline) {
  if (i >= pl.tracks.length) return 'e|Нет такого трека';
  let t = pl.tracks[i];
  if (!t.cover && !t.enriched) {
    // трек, до которого не дошли при разборе ссылки: ищем обложку сейчас и запоминаем
    const r = await withTimeout(enrichTrack(t), Math.min(3500, left(deadline) - 4500), null);
    if (r && typeof r === 'object') {
      t = { ...t, ...r, enriched: true };
      if (pl.tracks[i].file) { t.file = pl.tracks[i].file; t.preview = null; }
      pl.tracks[i] = t;
      await withTimeout(savePlaylist(pl), 1500, null);
    }
  }
  if (!t.cover) return '0|';
  const b64 = await withTimeout(coverForWidget(t, TWO_PARTS), Math.min(4500, left(deadline) - 1500), null);
  if (typeof b64 !== 'string' || !b64) return '0|';
  if (b64.length <= ONE_PART) return '1|' + b64;

  const part1 = b64.slice(0, ONE_PART);
  const chatData = `${i}|${b64.slice(ONE_PART)}`;
  const target = q.chat && q.message_id
    ? { chat_id: q.chat.id, message_id: q.message_id }
    : q.inline_message_id ? { inline_message_id: q.inline_message_id } : null;
  let delivered = false;
  if (target && utf8Length(chatData) <= 1024) {
    try {
      await tg('editMessageWidgetData', { ...target, chat_data: chatData });
      delivered = true;
    } catch (e) {
      delivered = /not modified/i.test((e && e.description) || '');   // та же вторая часть уже лежит в chat_data
      if (!delivered) console.warn('editMessageWidgetData failed:', e && e.description);
    }
  }
  if (delivered) return '2|' + part1;
  // вторую часть доставить нельзя (пересланный виджет, ошибка): шлём обложку поменьше одним куском
  const small = await withTimeout(coverForWidget(t, ONE_PART), Math.min(3000, left(deadline) - 800), null);
  return typeof small === 'string' && small && small.length <= ONE_PART ? '1|' + small : '0|';
}

async function playAnswer(q, pl, i) {
  if (i >= pl.tracks.length) return 'e|Нет такого трека';
  const t = pl.tracks[i];
  const chatId = (q.chat && q.chat.id) || (q.from && q.from.id);
  if (!chatId) return 'e|Откройте чат с ботом';
  if (t.file && t.file.id) {
    if (!q.from || q.from.id !== pl.owner) return 'e|Этот трек слушает только тот, кто его прислал';
    await tg('sendAudio', { chat_id: chatId, audio: t.file.id });
    return 'ok';
  }
  const kb = playerKeyboard(pl.id, i);
  if (t.link) {
    await tg('sendMessage', {
      chat_id: chatId,
      text: `🎧 ${trackName(t)}\nСлушать полностью: ${t.link}`,
      reply_markup: kb,
    });
    return 'ok';
  }
  if (kb) {
    await tg('sendMessage', { chat_id: chatId, text: `🎧 ${trackName(t)}`, reply_markup: kb });
    return 'ok';
  }
  return 'e|Для этого трека нет звука';
}

// Треки, которые не влезли в HTML виджета: столько, сколько входит в 1024 байта.
function metaPage(pl, k) {
  const rows = [];
  let size = 2;
  for (let j = k; j < pl.tracks.length; j++) {
    const t = pl.tracks[j] || {};
    const c = Array.isArray(t.colors) ? t.colors : [];
    const row = [cut(t.title, 60), cut(t.artist, 40), c[0] || '', c[1] || ''];
    const add = utf8Length(JSON.stringify(row)) + (rows.length ? 1 : 0);
    if (size + add > ANSWER_MAX) break;
    rows.push(row);
    size += add;
  }
  return JSON.stringify(rows);
}

// Обрезка по байтам UTF-8 (ответ виджету — не больше 1024 байт).
function cutBytes(s, max) {
  s = String(s);
  if (utf8Length(s) <= max) return s;
  let out = '';
  for (const ch of s) {
    if (utf8Length(out + ch) > max) break;
    out += ch;
  }
  return out;
}
