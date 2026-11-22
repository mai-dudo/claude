// Плейлист для мини-приложения: GET /api/playlist?id=<id>.
// Превью Deezer живут около 15 минут, поэтому для треков с deezerId в поле preview стоит адрес
// /api/playlist?id=<id>&play=<номер>: он каждый раз перенаправляет на свежую ссылку Deezer.
// Превью iTunes не истекают и отдаются как есть. Идентификаторы файлов Telegram наружу не попадают:
// свои треки помечены own: true и играют через /api/file.
import { getPlaylist } from './_lib/store.js';
import { freshPreview } from './_lib/music.js';

function baseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const proto = req.headers['x-forwarded-proto'] || (/^(localhost|127\.)/.test(host) ? 'http' : 'https');
  return `${proto}://${host}`;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Init-Data');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'method not allowed' });

  const id = String(req.query.id || '');
  let pl;
  try {
    pl = await getPlaylist(id);
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
  if (!pl) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).json({ error: 'playlist not found' });
  }

  // ?play=<номер>: перенаправление на свежее превью этого трека
  if (req.query.play !== undefined) {
    const t = pl.tracks[Number(req.query.play)];
    const url = t && !t.file ? await freshPreview(t) : null;
    res.setHeader('Cache-Control', 'no-store');
    if (!url) return res.status(404).json({ error: 'no preview' });
    res.statusCode = 302;
    res.setHeader('Location', url);
    return res.end();
  }

  const base = baseUrl(req);
  const tracks = pl.tracks.map((t, i) => ({
    title: t.title,
    artist: t.artist,
    duration: t.duration ?? null,
    cover: t.cover ?? null,
    colors: t.colors ?? null,
    preview: t.file || !t.preview ? null
      : t.deezerId && /dzcdn\.net\//.test(t.preview) ? `${base}/api/playlist?id=${pl.id}&play=${i}` : t.preview,
    link: t.link ?? null,
    own: Boolean(t.file),
  }));
  res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=60');
  return res.status(200).json({ id: pl.id, title: pl.title, tracks });
}
