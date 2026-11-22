#!/usr/bin/env node
// Живая проверка поиска музыки: node scripts/test-music.mjs [папка для WebP]
// Нужна сеть. Без UPSTASH_* кэш живёт в памяти; без SPOTIFY_CLIENT_ID список треков Spotify берётся
// со страницы встраивания. TEST_LIMIT — сколько треков дополнять в каждом списке (по умолчанию 20).
import { mkdir, writeFile } from 'node:fs/promises';
import { resolveLink, enrichTrack, coverForWidget, freshPreview } from '../api/_lib/music.js';

const outDir = process.argv[2] || null;
const LIMIT = Number(process.env.TEST_LIMIT || 20);

const CASES = [
  ['Spotify, плейлист Spotify', 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'],
  ['Spotify, чужой плейлист', 'Глянь: https://open.spotify.com/playlist/6UeSakyzhiEt4NB3UAd6NQ?si=abc'],
  ['Spotify, альбом', 'https://open.spotify.com/intl-ru/album/78bpIziExqiI9qztvNFlQu'],
  ['Spotify, трек', 'https://open.spotify.com/track/5XeFesFbtLpXzIVDNQP22n'],
  ['Spotify, короткая ссылка', 'https://spotify.link/6tpneu0iVIb'],
  ['Deezer, плейлист', 'https://www.deezer.com/ru/playlist/3155776842'],
  ['Deezer, короткая ссылка', 'https://link.deezer.com/s/323PqkXszVOvV4NJVbO6j'],
  ['Apple Music, альбом', 'https://music.apple.com/us/album/am/663097964'],
  ['Apple Music, плейлист', 'https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb'],
  ['Не музыка', 'просто текст https://example.com/page'],
];

const pad = (s, n) => String(s).padEnd(n).slice(0, n);
const saved = [];
console.log(`SPOTIFY_CLIENT_ID: ${process.env.SPOTIFY_CLIENT_ID ? 'задан' : 'не задан'}, треков на список: ${LIMIT}\n`);
console.log(`${pad('случай', 26)} ${pad('название', 24)} ${pad('треков', 6)} ${pad('обл.', 6)} ${pad('превью', 7)} ${pad('цвета', 6)} ${pad('b64≤1020', 9)} ${pad('b64≤2030', 9)} время`);

for (const [name, text] of CASES) {
  const t0 = Date.now();
  let r = null;
  try { r = await resolveLink(text); } catch (err) { console.log(`${pad(name, 26)} ОШИБКА ${err.message}`); continue; }
  if (!r) { console.log(`${pad(name, 26)} — не распознано (${Date.now() - t0} мс)`); continue; }
  const part = await Promise.all(r.tracks.slice(0, LIMIT).map((t) => enrichTrack(t)));
  const covers = part.filter((t) => t.cover).length;
  const previews = part.filter((t) => t.preview).length;
  const colors = part.filter((t) => t.colors).length;
  const first = part.find((t) => t.cover);
  const one = first ? await coverForWidget(first, 1020) : null;
  const two = first ? await coverForWidget(first, 2030) : null;
  console.log(`${pad(name, 26)} ${pad(r.title, 24)} ${pad(r.tracks.length, 6)} ${pad(`${covers}/${part.length}`, 6)} ${pad(`${previews}/${part.length}`, 7)} ${pad(`${colors}/${part.length}`, 6)} ${pad(one ? one.length : '—', 9)} ${pad(two ? two.length : '—', 9)} ${((Date.now() - t0) / 1000).toFixed(1)} с`);
  const miss = part.filter((t) => !t.preview).slice(0, 3).map((t) => `${t.artist} — ${t.title}`);
  if (miss.length) console.log(`${' '.repeat(27)}без превью: ${miss.join('; ')}`);
  if (first) console.log(`${' '.repeat(27)}пример: ${first.artist} — ${first.title} | ${first.colors?.join(' ')} | deezer ${first.deezerId ?? '—'} itunes ${first.itunesId ?? '—'}`);
  if (outDir && two && saved.length < 3) saved.push([`${saved.length + 1}-${r.source}`, one, two, first]);
}

// свежая ссылка на превью Deezer по id
const fresh = await freshPreview({ deezerId: 70322142 });
console.log(`\nfreshPreview(deezerId 70322142): ${fresh ? `${fresh.slice(0, 60)}…` : 'нет'}`);
const cyr = await enrichTrack({ title: 'Группа крови', artist: 'КИНО', duration: 286 });
console.log(`Кириллица «КИНО — Группа крови»: deezer ${cyr.deezerId ?? '—'}, обложка ${cyr.cover ? 'есть' : 'нет'}, превью ${cyr.preview ? 'есть' : 'нет'}, цвета ${cyr.colors?.join(' ') ?? '—'}`);

if (outDir) {
  await mkdir(outDir, { recursive: true });
  for (const [name, one, two, t] of saved) {
    await writeFile(`${outDir}/${name}-1020.webp`, Buffer.from(one, 'base64'));
    await writeFile(`${outDir}/${name}-2030.webp`, Buffer.from(two, 'base64'));
    console.log(`сохранено: ${outDir}/${name}-{1020,2030}.webp (${t.artist} — ${t.title})`);
  }
}
