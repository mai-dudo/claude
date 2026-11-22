// Звук своих треков для мини-приложения и обложки из присланных файлов.
//  GET /api/file?pl=<id>&i=<n>&sign=1 + заголовок X-Init-Data → { url }: ссылка на файл на 6 часов
//  GET /api/file?t=<подписанная ссылка>                    → сам файл (по кускам, Range)
//  GET /api/file?pl=<id>&i=<n> + X-Init-Data (или &auth=…)  → сам файл
//  GET /api/file?thumb=<file_id>                           → обложка, вшитая в аудиофайл (только миниатюры)
// Свой трек отдаётся только тому, кто его прислал. Токен бота наружу не попадает: файл идёт через функцию.
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { tg, fileDownloadUrl, verifyInitData, signToken, verifyToken } from './_lib/telegram.js';
import { getPlaylist } from './_lib/store.js';

const CHUNK = 3 * 1024 * 1024;     // Vercel отдаёт из функции не больше ~4.5 МБ за ответ: длинный файл идёт кусками
const LINK_TTL = 6 * 3600;
const ID_RE = /^[A-Za-z0-9]{10}$/;
const MIME = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', flac: 'audio/flac', wav: 'audio/wav', weba: 'audio/webm', webm: 'audio/webm',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
};

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'X-Init-Data, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).json({ error: 'нужен GET' });
  const q = query(req);
  try {
    if (q.thumb) return await serveThumb(req, res, String(q.thumb));

    if (q.t) {
      const p = verifyToken(String(q.t));
      if (!p) return res.status(401).json({ error: 'ссылка устарела, откройте плеер ещё раз' });
      const own = await ownTrack(p.p, p.i, p.u);
      if (!own.ok) return res.status(own.status).json({ error: own.error });
      return await serveFile(req, res, own.track.file);
    }

    const init = verifyInitData(String(req.headers['x-init-data'] || q.auth || ''));
    if (!init) return res.status(401).json({ error: 'свои треки играют только в плеере внутри Telegram' });
    const i = Number(q.i);
    if (!ID_RE.test(String(q.pl || '')) || !Number.isInteger(i) || i < 0) return res.status(400).json({ error: 'нужны pl и i' });
    const own = await ownTrack(String(q.pl), i, init.user.id);
    if (!own.ok) return res.status(own.status).json({ error: own.error });
    if (q.sign) {
      res.setHeader('Cache-Control', 'no-store');
      const token = signToken({ p: String(q.pl), i, u: init.user.id }, LINK_TTL);
      return res.status(200).json({ url: `/api/file?t=${token}`, expires: Math.floor(Date.now() / 1000) + LINK_TTL });
    }
    return await serveFile(req, res, own.track.file);
  } catch (e) {
    console.error('file failed:', e && (e.description || e.message || e));
    if (!res.headersSent) return res.status(502).json({ error: 'не получилось отдать файл' });
    res.destroy();
  }
}

function query(req) {
  if (req.query && typeof req.query === 'object') return req.query;
  return Object.fromEntries(new URL(req.url || '/', 'http://local').searchParams);
}

async function ownTrack(plId, i, userId) {
  if (!ID_RE.test(String(plId || '')) || !Number.isInteger(i) || i < 0) return { ok: false, status: 400, error: 'плохая ссылка' };
  const pl = await getPlaylist(plId);
  if (!pl) return { ok: false, status: 404, error: 'плейлист не найден' };
  const track = Array.isArray(pl.tracks) ? pl.tracks[i] : null;
  if (!track || !track.file || !track.file.id) return { ok: false, status: 404, error: 'у этого трека нет своего файла' };
  if (Number(pl.owner) !== Number(userId)) return { ok: false, status: 403, error: 'трек слушает только тот, кто его прислал' };
  return { ok: true, track };
}

async function serveFile(req, res, file) {
  const info = await getFile(file.id);
  if (!info.ok) return res.status(info.status).json({ error: info.error });
  const mime = mimeFor(info.path, file.mime);
  return proxy(req, res, fileDownloadUrl(info.path), info.size || Number(file.size) || 0, mime, 'private, max-age=3600');
}

async function serveThumb(req, res, fileId) {
  if (fileId.length > 256) return res.status(400).json({ error: 'плохой file_id' });
  const info = await getFile(fileId);
  if (!info.ok) return res.status(info.status).json({ error: info.error });
  if (!/^thumbnails\//.test(info.path)) return res.status(404).json({ error: 'это не обложка' });
  return proxy(req, res, fileDownloadUrl(info.path), info.size, mimeFor(info.path, 'image/jpeg'), 'public, max-age=86400');
}

async function getFile(fileId) {
  try {
    const r = await tg('getFile', { file_id: fileId });
    if (!r || !r.file_path) return { ok: false, status: 404, error: 'файл не найден' };
    return { ok: true, path: r.file_path, size: Number(r.file_size) || 0 };
  } catch (e) {
    const big = /too big/i.test((e && e.description) || '');
    return { ok: false, status: big ? 413 : 404, error: big ? 'файл больше 20 МБ: Telegram не отдаёт такие ботам' : 'файл не найден' };
  }
}

function mimeFor(path, hint) {
  if (hint && /^(audio|image)\//.test(hint)) return hint;
  const ext = (String(path).split('.').pop() || '').toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}

// bytes=a-b | bytes=a- | bytes=-n → { start, end } не длиннее CHUNK; null — без Range; 'bad' — мимо файла.
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (!m[1] && !m[2])) return null;
  if (!size) return { start: Number(m[1] || 0), end: null };
  let start, end;
  if (!m[1]) { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  if (start >= size || end < start) return 'bad';
  return { start, end: Math.min(end, start + CHUNK - 1) };
}

async function proxy(req, res, url, size, mime, cache) {
  const range = parseRange(req.headers.range, size);
  if (range === 'bad') {
    res.setHeader('Content-Range', `bytes */${size}`);
    return res.status(416).end();
  }
  const headers = {};
  if (range) headers.Range = range.end == null ? `bytes=${range.start}-` : `bytes=${range.start}-${range.end}`;
  const up = await fetch(url, { headers });
  if (!up.ok) return res.status(502).json({ error: 'Telegram не отдал файл' });

  res.setHeader('Content-Type', mime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', cache);
  let body = up.body ? Readable.fromWeb(up.body) : null;
  if (range && range.end != null) {
    // сервер мог не понять Range и прислать весь файл — тогда вырезаем кусок сами
    if (up.status === 200 && body) body = body.pipe(slice(range.start, range.end));
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    res.setHeader('Content-Length', String(range.end - range.start + 1));
  } else {
    // размер неизвестен или Range не просили: отдаём как есть
    res.statusCode = up.status === 206 ? 206 : 200;
    for (const h of ['content-range', 'content-length']) {
      const v = up.headers.get(h);
      if (v) res.setHeader(h, v);
    }
  }
  if (req.method === 'HEAD' || !body) {
    if (body) body.destroy();
    return res.end();
  }
  await pipeline(body, res);
}

function slice(start, end) {
  let pos = 0, done = false;
  return new Transform({
    transform(chunk, enc, cb) {
      if (done) return cb();
      const from = Math.max(0, start - pos);
      const to = Math.min(chunk.length, end + 1 - pos);
      pos += chunk.length;
      if (to > from) this.push(chunk.subarray(from, to));
      if (pos > end) { done = true; this.push(null); }
      cb();
    },
  });
}
