// Поиск музыки для бота: список треков по ссылке, обложки, превью и цвета. Что используется и почему
// (проверено в ноябре 2026):
// • Spotify. Новые приложения Spotify с февраля 2026 года работают в Development Mode: владельцу нужен Premium,
//   до 5 пользователей, поиск отдаёт не больше 10 результатов, пакетные запросы убраны, а треки плейлиста Web API
//   отдаёт только для плейлистов, которыми владеет пользователь токена. С токеном client credentials чужой
//   плейлист приходит без треков, редакторские плейлисты Spotify закрыты ещё с ноября 2024. Поэтому список треков
//   берётся со страницы встраивания open.spotify.com/embed/<тип>/<id> (JSON __NEXT_DATA__, ключ не нужен,
//   не больше 100 треков). Если заданы SPOTIFY_CLIENT_ID и SPOTIFY_CLIENT_SECRET, Web API используется для
//   альбомов и треков (ISRC даёт точное совпадение в Deezer) и для плейлистов, если он отдаёт треки; при любой
//   ошибке — та же страница встраивания. Превью Spotify не используются.
// • Deezer API без ключа: track, album, playlist, поиск artist:"…" track:"…", трек по ISRC. Лимит — 50 запросов
//   за 5 секунд с одного адреса (держим 40). Ссылка на превью (30 с, mp3) подписана и живёт около 15 минут
//   (hdnea=exp=…), поэтому храним deezerId, а свежую ссылку даёт freshPreview. Размер обложки на
//   cdn-images.dzcdn.net задаётся в адресе: …/<md5>/<W>x<H>-000000-80-0-0.jpg (с другим качеством бывает редирект).
//   Короткие ссылки link.deezer.com/s/… и spotify.link/… раскрываются по редиректу. deezer.page.link больше
//   не работают (Firebase Dynamic Links закрыты в 2025 году): пробуем так же и пропускаем, если не открылись.
// • iTunes Search и Lookup без ключа: запасной источник обложек и превью (m4a, без срока действия), альбомы и песни
//   Apple Music (lookup по id, страна из адреса). Обложка любого размера: …/100x100bb.jpg → …/600x600bb.jpg.
//   Лимит около 20 запросов в минуту, поэтому iTunes спрашиваем, только если Deezer не нашёл. Плейлисты Apple Music
//   через lookup недоступны: треки берутся из JSON страницы music.apple.com (serialized-server-data).
// Полные треки нигде не скачиваются: звук — только официальные превью по ссылке, свои файлы пользователя
// и ссылка «слушать полностью».
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { cacheGet, cacheSet } from './store.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const TIMEOUT_MS = 8000;
const MAX_TRACKS = 300;
const DAY = 24 * 3600;

// ======================= сеть: не больше 5 запросов одновременно, лимиты сервисов =======================

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let active = 0;
const waiting = [];
function withSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      active++;
      Promise.resolve().then(fn).then(resolve, reject).finally(() => {
        active--;
        const next = waiting.shift();
        if (next) next();
      });
    };
    if (active < 5) run(); else waiting.push(run);
  });
}

function rateBucket(max, windowMs) {
  const stamps = [];
  return async (maxWaitMs = 15000) => {
    for (;;) {
      const now = Date.now();
      while (stamps.length && now - stamps[0] >= windowMs) stamps.shift();
      if (stamps.length < max) { stamps.push(now); return true; }
      const wait = stamps[0] + windowMs - now + 5;
      if (wait > maxWaitMs) return false;
      await sleep(wait);
    }
  };
}
const RATE = {
  deezer: rateBucket(40, 5000),
  itunes: rateBucket(18, 60000),
  spotify: rateBucket(20, 5000),
};

// as: 'json' | 'text' | 'buffer' | 'response'; rate: ключ RATE; maxWait: сколько ждать лимит, иначе ошибка
async function get(url, { as = 'json', rate, maxWait, headers, method = 'GET', body, redirect = 'follow', timeout = TIMEOUT_MS } = {}) {
  if (rate && !(await RATE[rate](maxWait))) throw new Error(`лимит запросов: ${rate}`);
  return withSlot(async () => {
    let last;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          method, body, redirect,
          headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.8', ...headers },
          signal: AbortSignal.timeout(timeout),
        });
        if ((res.status === 429 || res.status >= 500) && attempt === 0) {
          const ra = Number(res.headers.get('retry-after'));
          await res.body?.cancel().catch(() => {});
          await sleep(Math.min(ra > 0 ? ra * 1000 : 800, 3000));
          continue;
        }
        if (as === 'response') return res;
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          throw Object.assign(new Error(`HTTP ${res.status}: ${url}`), { status: res.status });
        }
        if (as === 'json') {
          const j = await res.json();
          // Deezer отвечает 200 с { error: { code: 4 } }, когда превышен лимит
          if (j && j.error && j.error.code === 4 && attempt === 0) { await sleep(1500); continue; }
          return j;
        }
        if (as === 'text') return await res.text();
        return Buffer.from(await res.arrayBuffer());
      } catch (err) {
        last = err;
        if (err.status && err.status < 500 && err.status !== 429) throw err;
        if (attempt === 0) { await sleep(400); continue; }
      }
    }
    throw last || new Error(`запрос не удался: ${url}`);
  });
}

const hashKey = (s) => createHash('sha1').update(String(s)).digest('base64url').slice(0, 16);

// ======================= треки и сравнение названий =======================

function str(v) { return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim(); }
function num(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : null; }

// трек ровно в форме из SPEC.md (+ необязательный isrc, если он известен)
function mkTrack(x = {}) {
  const t = {
    title: str(x.title) || 'Без названия',
    artist: str(x.artist),
    duration: num(x.duration),
    cover: x.cover || null,
    colors: Array.isArray(x.colors) && x.colors.length === 2 ? x.colors : null,
    preview: x.preview || null,
    deezerId: num(x.deezerId),
    itunesId: num(x.itunesId),
    link: x.link || null,
    file: x.file || null,
  };
  if (x.isrc) t.isrc = String(x.isrc);
  return t;
}

const TAIL_WORDS = /\b(remaster(ed)?|version|edit|mix|live|mono|stereo|from|feat|radio|acoustic|deluxe|single|bonus|instrumental|re-?recorded|anniversary|demo|session|sped up|slowed|taylor'?s)\b/i;
// название без «(feat. …)», «[Remastered]», « - Remastered 2011» и подобного: для поиска и сравнения
export function cleanTitle(s) {
  let t = str(s);
  const noBrackets = t.replace(/\s*[([{][^)\]}]*[)\]}]/g, ' ').replace(/\s+/g, ' ').trim();
  if (noBrackets) t = noBrackets;
  const dash = t.search(/\s[-–—]\s/);
  if (dash > 0 && TAIL_WORDS.test(t.slice(dash))) t = t.slice(0, dash);
  t = t.replace(/\s(feat|ft|featuring)\.?\s.*$/i, '');
  return t.replace(/\s+/g, ' ').trim() || str(s);
}

function norm(s) {
  return cleanTitle(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function firstArtist(s) {
  return str(s).split(/\s*,\s*|\s+(?:feat|ft|featuring)\.?\s+/i)[0] || str(s);
}

function bigrams(s) {
  const t = ` ${s} `, out = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}
function dice(a, b) {
  const A = bigrams(a), B = bigrams(b), m = new Map();
  for (const x of A) m.set(x, (m.get(x) || 0) + 1);
  let inter = 0;
  for (const x of B) { const n = m.get(x); if (n) { inter++; m.set(x, n - 1); } }
  return (2 * inter) / (A.length + B.length);
}
function sim(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ta = a.split(' '), tb = b.split(' ');
  const [short, long] = ta.length <= tb.length ? [ta, new Set(tb)] : [tb, new Set(ta)];
  if (short.every((w) => long.has(w))) return 0.92;
  return dice(a, b);
}

// 0, если не тот трек; иначе чем больше, тем лучше. Длительность: ±3 с, если известна у обоих
function matchScore(src, cand) {
  const ts = Math.max(sim(src.title, cand.title), cand.titleShort ? sim(src.title, cand.titleShort) : 0);
  const d = src.duration && cand.duration ? Math.abs(src.duration - cand.duration) : null;
  // свой файл без исполнителя: только точное название и длительность ±3 с
  if (!str(src.artist)) return ts >= 0.95 && d != null && d <= 3 ? 0.5 * ts + 0.15 : 0;
  const as = Math.max(sim(src.artist, cand.artist), sim(firstArtist(src.artist), cand.artist), sim(firstArtist(src.artist), firstArtist(cand.artist)));
  if (ts < 0.7 || as < 0.6) return 0;
  if (d != null && d > 3 && !(d <= 12 && ts >= 0.95 && as >= 0.9)) return 0;
  const ds = d == null ? 0.6 : d <= 3 ? 1 : 0.3;
  return 0.5 * ts + 0.35 * as + 0.15 * ds;
}

function pickBest(src, list, toCand) {
  let best = null, bestScore = 0;
  for (const item of list) {
    const s = matchScore(src, toCand(item));
    if (s > bestScore) { best = item; bestScore = s; }
  }
  return best;
}

// ======================= обложки: адрес нужного размера =======================

const EMPTY_MD5 = 'd41d8cd98f00b204e9800998ecf8427e';
function dzCover(md5, px = 1000) {
  return md5 && md5 !== EMPTY_MD5 ? `https://cdn-images.dzcdn.net/images/cover/${md5}/${px}x${px}-000000-80-0-0.jpg` : null;
}
function dzAlbumCover(album) {
  if (!album) return null;
  if (album.md5_image) return dzCover(album.md5_image);
  const u = album.cover_xl || album.cover_big;
  return u && !/\/cover\/\//.test(u) ? u : null;
}
function itArtwork(url, px = 600) {
  return url ? url.replace(/\/(?:\d+x\d+|\{w\}x\{h\})bb(?:-\d+)?\.(?:jpg|jpeg|png|webp|\{f\})$/i, `/${px}x${px}bb.jpg`) : null;
}
// та же обложка, но не больше px (чтобы не качать 1000×1000 ради цветов и картинки для виджета)
function sizedCover(url, px) {
  if (!url) return null;
  const dz = url.match(/^(https:\/\/[^/]*dzcdn\.net\/images\/(?:cover|artist|playlist|misc)\/[0-9a-f]+\/)\d+x\d+-.*$/i);
  if (dz) return `${dz[1]}${px}x${px}-000000-80-0-0.jpg`;
  if (/mzstatic\.com\/image\/thumb\//.test(url)) return itArtwork(url, px);
  if (/(?:i\.scdn\.co|spotifycdn\.com)\/image\/ab67616d0000b273/.test(url) && px <= 300) return url.replace('ab67616d0000b273', 'ab67616d00001e02');
  return url;
}

// ======================= Spotify =======================

let spToken = null; // { value, exp }
async function spotifyToken() {
  const id = process.env.SPOTIFY_CLIENT_ID, secret = process.env.SPOTIFY_CLIENT_SECRET;
  if (!id || !secret) return null;
  if (spToken && spToken.exp > Date.now() + 30000) return spToken.value;
  const j = await get('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  spToken = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return spToken.value;
}
async function spotifyApi(pathOrUrl) {
  const token = await spotifyToken();
  if (!token) return null;
  const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `https://api.spotify.com/v1${pathOrUrl}`;
  return get(url, { rate: 'spotify', headers: { Authorization: `Bearer ${token}` } });
}

const spLink = (uriOrId) => {
  const id = String(uriOrId || '').split(':').pop();
  return /^[A-Za-z0-9]{22}$/.test(id) ? `https://open.spotify.com/track/${id}` : null;
};
const spImages = (imgs) => (Array.isArray(imgs) && imgs.length
  ? imgs.reduce((a, b) => ((b.width || b.maxWidth || 0) > (a.width || a.maxWidth || 0) ? b : a)).url
  : null);

async function spotifyEmbed(type, id) {
  const html = await get(`https://open.spotify.com/embed/${type}/${id}`, { as: 'text', rate: 'spotify' });
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) return null;
  return JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity || null;
}

async function spotifyFromEmbed(c) {
  const e = await spotifyEmbed(c.type, c.id);
  if (!e) return null;
  const image = spImages(e.visualIdentity?.image) || e.coverArt?.sources?.[0]?.url || null;
  const url = `https://open.spotify.com/${c.type}/${c.id}`;
  if (c.type === 'track') {
    const t = mkTrack({
      title: e.name || e.title,
      artist: (e.artists || []).map((a) => a.name).join(', '),
      duration: e.duration / 1000, cover: image, link: url,
    });
    return { title: t.title, source: 'spotify', url, tracks: [t] };
  }
  const tracks = (e.trackList || [])
    .filter((x) => !x.entityType || x.entityType === 'track')
    .slice(0, MAX_TRACKS)
    .map((x) => mkTrack({
      title: x.title, artist: x.subtitle, duration: x.duration / 1000,
      cover: c.type === 'album' ? image : null, link: spLink(x.uri),
    }));
  return { title: e.name || e.title || 'Плейлист', source: 'spotify', url, tracks };
}

function spApiTrack(x, albumCover) {
  if (!x || (x.type && x.type !== 'track')) return null;
  return mkTrack({
    title: x.name,
    artist: (x.artists || []).map((a) => a.name).join(', '),
    duration: x.duration_ms / 1000,
    cover: spImages(x.album?.images) || albumCover || null,
    link: x.external_urls?.spotify || spLink(x.id),
    isrc: x.external_ids?.isrc,
  });
}

async function spotifyFromApi(c) {
  const url = `https://open.spotify.com/${c.type}/${c.id}`;
  if (c.type === 'track') {
    const j = await spotifyApi(`/tracks/${c.id}`);
    const t = j && spApiTrack(j);
    return t ? { title: t.title, source: 'spotify', url, tracks: [t] } : null;
  }
  if (c.type === 'album') {
    const j = await spotifyApi(`/albums/${c.id}`);
    if (!j) return null;
    const cover = spImages(j.images);
    const items = [...(j.tracks?.items || [])];
    let next = j.tracks?.next;
    while (next && items.length < MAX_TRACKS) { const p = await spotifyApi(next); items.push(...(p?.items || [])); next = p?.next; }
    const tracks = items.map((x) => spApiTrack(x, cover)).filter(Boolean);
    return tracks.length ? { title: j.name, source: 'spotify', url, tracks } : null;
  }
  // плейлист: в Development Mode треки приходят только для своих плейлистов, иначе поля items нет
  const j = await spotifyApi(`/playlists/${c.id}`);
  if (!j) return null;
  const page = j.items || j.tracks;
  if (!page || !Array.isArray(page.items) || !page.items.length) return { title: j.name, source: 'spotify', url, tracks: [] };
  const items = [...page.items];
  let next = page.next;
  while (next && items.length < MAX_TRACKS) { const p = await spotifyApi(next); items.push(...(p?.items || [])); next = p?.next; }
  const tracks = items.map((x) => spApiTrack(x.item || x.track)).filter(Boolean);
  return { title: j.name, source: 'spotify', url, tracks };
}

async function spotifyResolve(c) {
  let api = null;
  if (process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET) {
    api = await spotifyFromApi(c).catch(() => null);
    if (api && api.tracks.length) return api;
  }
  const embed = await spotifyFromEmbed(c);
  if (embed && api && api.title) embed.title = api.title;
  return embed;
}

// ======================= Deezer =======================

function dzTrack(j, albumCover) {
  return mkTrack({
    title: j.title, artist: j.artist?.name, duration: j.duration,
    cover: dzAlbumCover(j.album) || (j.md5_image ? dzCover(j.md5_image) : null) || albumCover || null,
    preview: j.preview || null, deezerId: j.id, link: j.link || (j.id ? `https://www.deezer.com/track/${j.id}` : null),
    isrc: j.isrc,
  });
}

async function dzList(first, nextUrl) {
  const items = [...(first || [])];
  let next = nextUrl;
  while (next && items.length < MAX_TRACKS) {
    const p = await get(next, { rate: 'deezer' });
    items.push(...(p?.data || []));
    next = p?.next;
  }
  return items.slice(0, MAX_TRACKS);
}

async function deezerResolve(c) {
  const j = await get(`https://api.deezer.com/${c.type}/${c.id}`, { rate: 'deezer' });
  if (!j || j.error) return null;
  if (c.type === 'track') {
    const t = dzTrack(j);
    return { title: t.title, source: 'deezer', url: j.link || `https://www.deezer.com/track/${c.id}`, tracks: [t] };
  }
  const cover = c.type === 'album' ? dzAlbumCover(j) : null;
  const list = await dzList(j.tracks?.data, j.tracks?.next);
  const tracks = list.filter((x) => x && (!x.type || x.type === 'track')).map((x) => dzTrack(x, cover));
  return { title: j.title || 'Плейлист', source: 'deezer', url: j.link || `https://www.deezer.com/${c.type}/${c.id}`, tracks };
}

async function deezerSearch(q) {
  const j = await get(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=10`, { rate: 'deezer' });
  return Array.isArray(j?.data) ? j.data : [];
}

const dzCand = (x) => ({ title: x.title, titleShort: x.title_short, artist: x.artist?.name, duration: x.duration });
const q = (s) => s.replace(/"/g, ' ').trim();

async function findDeezer(t) {
  if (t.isrc) {
    const j = await get(`https://api.deezer.com/track/isrc:${encodeURIComponent(t.isrc)}`, { rate: 'deezer' }).catch(() => null);
    if (j && j.id && !j.error) return dzTrack(j);
  }
  const title = cleanTitle(t.title), artist = firstArtist(t.artist);
  const queries = artist ? [`artist:"${q(artist)}" track:"${q(title)}"`, `${artist} ${title}`] : [title];
  for (const query of queries) {
    const list = await deezerSearch(query).catch(() => []);
    const best = pickBest(t, list, dzCand);
    if (best) return dzTrack(best);
  }
  return null;
}

// ======================= Apple Music / iTunes =======================

function itTrack(r) {
  return mkTrack({
    title: r.trackName, artist: r.artistName, duration: r.trackTimeMillis / 1000,
    cover: itArtwork(r.artworkUrl100 || r.artworkUrl60), preview: r.previewUrl || null,
    itunesId: r.trackId, link: r.trackViewUrl ? r.trackViewUrl.replace(/[?&]uo=\d+/, '') : null,
  });
}

async function itunesLookup(ids, country, entity) {
  const u = `https://itunes.apple.com/lookup?id=${ids.join(',')}&country=${country || 'us'}${entity ? `&entity=${entity}&limit=200` : ''}`;
  const j = await get(u, { rate: 'itunes' });
  return Array.isArray(j?.results) ? j.results : [];
}

async function findItunes(t, country = 'us') {
  const term = `${firstArtist(t.artist)} ${cleanTitle(t.title)}`.trim();
  const j = await get(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=10&country=${country}`,
    { rate: 'itunes', maxWait: 4000 }).catch(() => null);
  const list = Array.isArray(j?.results) ? j.results : [];
  const best = pickBest(t, list, (r) => ({ title: r.trackName, artist: r.artistName, duration: r.trackTimeMillis / 1000 }));
  return best ? itTrack(best) : null;
}

async function applePlaylist(c) {
  const html = await get(c.url, { as: 'text' });
  const m = html.match(/<script type="application\/json" id="serialized-server-data">([\s\S]*?)<\/script>/);
  if (!m) return null;
  const lockups = [];
  (function walk(o) {
    if (!o || typeof o !== 'object' || lockups.length >= MAX_TRACKS) return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (typeof o.id === 'string' && o.id.startsWith('track-lockup') && o.title) { lockups.push(o); return; }
    Object.values(o).forEach(walk);
  })(JSON.parse(m[1]));
  const og = (html.match(/<meta property="og:title" content="([^"]*)"/) || [])[1] || '';
  const title = og.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+(?:on|в|auf|sur|en|su|no|op|w|na)\s+Apple Music$/i, '').trim() || 'Плейлист';
  const tracks = lockups.map((x) => {
    const sid = x.contentDescriptor?.identifiers?.storeAdamID;
    return mkTrack({
      title: x.title, artist: x.artistName, duration: x.duration / 1000,
      cover: itArtwork(x.artwork?.dictionary?.url), itunesId: sid, link: x.contentDescriptor?.url || null,
    });
  });
  // превью одним-двумя запросами lookup на все песни
  const ids = tracks.map((t) => t.itunesId).filter(Boolean);
  for (let i = 0; i < ids.length; i += 150) {
    const res = await itunesLookup(ids.slice(i, i + 150), c.country).catch(() => []);
    const byId = new Map(res.map((r) => [r.trackId, r]));
    for (const t of tracks) {
      const r = byId.get(t.itunesId);
      if (r) { t.preview = r.previewUrl || t.preview; t.cover = t.cover || itArtwork(r.artworkUrl100); }
    }
  }
  return { title, source: 'apple', url: c.url, tracks };
}

async function appleResolve(c) {
  if (c.type === 'playlist') return applePlaylist(c);
  const res = await itunesLookup([c.id], c.country, c.type === 'album' ? 'song' : null);
  const songs = res.filter((r) => r.wrapperType === 'track' && (!r.kind || r.kind === 'song')).slice(0, MAX_TRACKS);
  if (!songs.length) return null;
  const album = res.find((r) => r.wrapperType === 'collection');
  const tracks = songs.map(itTrack);
  return { title: c.type === 'album' ? album?.collectionName || tracks[0].title : tracks[0].title, source: 'apple', url: c.url, tracks };
}

// ======================= ссылки =======================

const SHORT_HOSTS = /^(spotify\.link|spotify\.app\.link|link\.deezer\.com|deezer\.page\.link|dzr\.page\.link)$/i;

function findUrls(text) {
  const s = String(text || '');
  const urls = [...s.matchAll(/https?:\/\/[^\s<>"'«»]+/gi)].map((m) => m[0].replace(/[),.!?;:]+$/, ''));
  for (const m of s.matchAll(/spotify:(track|album|playlist):([A-Za-z0-9]{22})/g)) urls.push(`https://open.spotify.com/${m[1]}/${m[2]}`);
  return urls;
}

function classify(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'open.spotify.com' || host === 'play.spotify.com') {
    const m = u.pathname.match(/^(?:\/intl-[a-z]{2}(?:-[a-z]{2,4})?)?(?:\/embed)?\/(playlist|album|track)\/([A-Za-z0-9]{22})/i);
    return m ? { source: 'spotify', type: m[1].toLowerCase(), id: m[2] } : null;
  }
  if (host === 'deezer.com') {
    const m = u.pathname.match(/^(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/(playlist|album|track)\/(\d+)/i);
    return m ? { source: 'deezer', type: m[1].toLowerCase(), id: m[2] } : null;
  }
  if (host === 'music.apple.com' || host === 'itunes.apple.com' || host === 'geo.music.apple.com') {
    const m = u.pathname.match(/^\/([a-z]{2})\/(album|playlist|song)\/(?:[^/]+\/)?((?:pl\.)?[A-Za-z0-9.-]+)\/?$/i);
    if (!m) return null;
    let type = m[2].toLowerCase(), id = m[3];
    if (type === 'album' && /^\d+$/.test(u.searchParams.get('i') || '')) { type = 'song'; id = u.searchParams.get('i'); }
    if (type !== 'playlist' && !/^\d+$/.test(id)) return null;
    return { source: 'apple', type, id, country: m[1].toLowerCase(), url: `https://music.apple.com${u.pathname}` };
  }
  if (SHORT_HOSTS.test(host)) return { short: true };
  return null;
}

// короткая ссылка → полный адрес (до 5 редиректов)
async function expand(url) {
  let u = url;
  for (let hop = 0; hop < 5; hop++) {
    const res = await get(u, { as: 'response', redirect: 'manual' });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      await res.body?.cancel().catch(() => {});
      const next = new URL(loc, u);
      // link.deezer.com отдаёт адрес назначения в параметре dest
      const dest = next.searchParams.get('dest');
      if (dest && /^https:\/\/(www\.)?deezer\.com\//.test(dest)) return dest;
      u = next.href;
      if (!SHORT_HOSTS.test(next.hostname)) return u;
      continue;
    }
    if (res.ok) {
      const html = await res.text();
      const m = html.match(/https?:\/\/(?:open\.spotify\.com|www\.deezer\.com|music\.apple\.com)\/[^\s"'<>\\]+/);
      return m ? m[0] : null;
    }
    await res.body?.cancel().catch(() => {});
    return null;
  }
  return null;
}

// ======================= публичные функции (SPEC.md) =======================

export async function resolveLink(text) {
  for (const raw of findUrls(text)) {
    let c = classify(raw);
    if (c && c.short) {
      const full = await expand(raw).catch(() => null);
      c = full ? classify(full) : null;
    }
    if (!c || c.short) continue;
    try {
      const r = c.source === 'spotify' ? await spotifyResolve(c) : c.source === 'deezer' ? await deezerResolve(c) : await appleResolve(c);
      if (r && r.tracks.length) return { title: r.title, source: r.source, url: r.url, tracks: r.tracks };
    } catch { /* следующая ссылка */ }
  }
  return null;
}

function merge(t, m) {
  if (!m) return;
  t.deezerId ??= m.deezerId;
  t.itunesId ??= m.itunesId;
  t.preview ||= m.preview;
  t.cover ||= m.cover;
  t.link ||= m.link;
  t.duration ??= m.duration;
  if (m.isrc && !t.isrc) t.isrc = m.isrc;
}

// дополняет трек обложкой, цветами, превью и ссылкой; не бросает исключений
export async function enrichTrack(track) {
  const t = mkTrack(track || {});
  try {
    // у своего файла без исполнителя название часто «Исполнитель - Песня»: так и ищем, сам трек не меняем
    const split = !t.artist && t.title.match(/^(.+?)\s[-–—]\s(.+)$/);
    const look = split ? { ...t, artist: split[1], title: split[2] } : t;
    if (!t.cover || !t.preview) {
      if (t.deezerId) {
        const j = await get(`https://api.deezer.com/track/${t.deezerId}`, { rate: 'deezer' }).catch(() => null);
        if (j && !j.error) merge(t, dzTrack(j));
      } else {
        const key = `dzm:${hashKey(`${norm(look.artist)}|${norm(look.title)}|${t.duration || ''}|${t.isrc || ''}`)}`;
        let dz = null;
        const hit = await cacheGet(key);
        if (hit) dz = hit === '-' ? null : JSON.parse(hit);
        else {
          dz = await findDeezer(look).catch(() => null);
          await cacheSet(key, dz ? JSON.stringify(dz) : '-', dz ? 30 * DAY : DAY);
        }
        merge(t, dz);
      }
    }
    if ((!t.cover || !t.preview) && !t.itunesId) merge(t, await findItunes(look).catch(() => null));
    if (t.cover && !t.colors) t.colors = await coverColors(t.cover).catch(() => null);
  } catch { /* что нашли, то и вернём */ }
  return t;
}

// не из спецификации: дополнить много треков сразу (сеть всё равно ограничена 5 запросами одновременно)
export async function enrichTracks(tracks) {
  return Promise.all((tracks || []).map((t) => enrichTrack(t)));
}

function previewExpiry(url) {
  const m = String(url || '').match(/exp=(\d{9,})/) || decodeURIComponent(String(url || '')).match(/exp=(\d{9,})/);
  return m ? Number(m[1]) * 1000 : null;
}

// ссылка на превью, которая работает сейчас: Deezer по deezerId, иначе iTunes по itunesId, иначе как есть
export async function freshPreview(track) {
  try {
    if (track?.deezerId) {
      const key = `dzp:${track.deezerId}`;
      const hit = await cacheGet(key);
      if (hit) return hit;
      const j = await get(`https://api.deezer.com/track/${track.deezerId}`, { rate: 'deezer' });
      if (j && !j.error && j.preview) {
        const exp = previewExpiry(j.preview);
        const ttl = exp ? (exp - Date.now()) / 1000 - 90 : 600;
        if (ttl > 30) await cacheSet(key, j.preview, ttl);
        return j.preview;
      }
    }
    if (track?.itunesId) {
      const key = `itp:${track.itunesId}`;
      const hit = await cacheGet(key);
      if (hit) return hit === '-' ? null : hit;
      const [r] = await itunesLookup([track.itunesId]);
      const url = r?.previewUrl || null;
      await cacheSet(key, url || '-', url ? 7 * DAY : DAY);
      if (url) return url;
    }
  } catch { /* ниже — что есть */ }
  const p = track?.preview || null;
  const exp = previewExpiry(p);
  return exp && exp < Date.now() + 30000 ? null : p;
}

// ======================= цвета обложки =======================

const hex = (r, g, b) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;

async function coverColors(url) {
  const key = `col:${hashKey(url)}`;
  const hit = await cacheGet(key);
  if (hit) return JSON.parse(hit);
  const buf = await get(sizedCover(url, 120), { as: 'buffer' });
  const { data } = await sharp(buf, { failOn: 'none' }).flatten({ background: '#000000' })
    .resize(24, 24, { fit: 'cover' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  // самый частый цвет (сетка 8×8×8), с небольшим предпочтением насыщенных
  const bins = new Map();
  for (let i = 0; i + 2 < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const sat = mx ? (mx - mn) / mx : 0;
    const k = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const e = bins.get(k) || { w: 0, r: 0, g: 0, b: 0, n: 0 };
    e.w += 1 + 1.5 * sat; e.r += r; e.g += g; e.b += b; e.n++;
    bins.set(k, e);
  }
  let top = null;
  for (const e of bins.values()) if (!top || e.w > top.w) top = e;
  const r = top.r / top.n, g = top.g / top.n, b = top.b / top.n;
  const colors = [hex(r, g, b), hex(r * 0.42, g * 0.42, b * 0.42)];
  await cacheSet(key, JSON.stringify(colors), 90 * DAY);
  return colors;
}

// ======================= обложка для виджета: WebP в base64 не длиннее maxB64Chars =======================

const SIZES = [200, 180, 160, 144, 128, 120, 112, 104, 96, 88, 80, 72, 64, 56, 48, 40];
const Q_GOOD = 40; // берём самый крупный размер, где помещается качество не ниже этого
const Q_MIN = 28;

export async function coverForWidget(track, maxB64Chars) {
  try {
    const src = track?.cover;
    const max = Math.floor(Number(maxB64Chars) || 0);
    if (!src || max < 200) return null;
    const key = `cw:${hashKey(src)}:${max}`;
    const hit = await cacheGet(key);
    if (hit) return hit === '-' ? null : hit;

    const buf = await get(sizedCover(src, 500), { as: 'buffer' });
    const base = await sharp(buf, { failOn: 'none' }).flatten({ background: '#000000' })
      .resize(256, 256, { fit: 'cover' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const maxBytes = Math.floor(max / 4) * 3;
    const b64len = (n) => Math.ceil(n / 3) * 4;

    let fallback = null;
    let chosen = null;
    for (const size of SIZES) {
      const px = await sharp(base.data, { raw: base.info }).resize(size, size, { kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true });
      const enc = (quality) => sharp(px.data, { raw: px.info }).webp({ quality, effort: 6, smartSubsample: true }).toBuffer();
      const fits = (b) => b.length <= maxBytes && b64len(b.length) <= max;
      const good = await enc(Q_GOOD);
      if (fits(good)) {
        let lo = Q_GOOD, hi = 85, bestBuf = good; // наибольшее качество, которое помещается
        while (hi - lo > 2) {
          const mid = Math.round((lo + hi) / 2);
          const b = await enc(mid);
          if (fits(b)) { lo = mid; bestBuf = b; } else hi = mid;
        }
        chosen = bestBuf;
        break;
      }
      if (!fallback) {
        const low = await enc(Q_MIN);
        if (fits(low)) fallback = low;
      }
    }
    if (!chosen) chosen = fallback;
    if (!chosen) {
      const px = await sharp(base.data, { raw: base.info }).resize(32, 32).webp({ quality: 20, effort: 6 }).toBuffer();
      if (b64len(px.length) <= max) chosen = px;
    }
    const out = chosen ? chosen.toString('base64') : null;
    await cacheSet(key, out || '-', out ? 30 * DAY : DAY);
    return out;
  } catch {
    return null;
  }
}
