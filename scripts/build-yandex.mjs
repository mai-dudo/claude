#!/usr/bin/env node
/* Собирает архив «Небесной трассы» для Яндекс Игр.
   Запуск из корня репозитория:  node scripts/build-yandex.mjs
   Результат: dist/sky-road-yandex.zip — его загружают в Консоль Яндекс Игр.

   Что меняется по сравнению с версией для сайта: в начало страницы добавляется
   SDK Яндекс Игр (/sdk.js), убираются манифест и значки для домашнего экрана.
   Внешних зависимостей нет: архив пишется встроенным zlib. */
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const game = join(root, 'game', 'sky-road');
const out = join(root, 'dist');

const files = [
  'game.js', 'util.js', 'models.js', 'texgen.js', 'shaders.js', 'i18n.js', 'platform.js', 'three.module.min.js',
  ...readdirSync(join(game, 'fonts')).sort().map((f) => `fonts/${f}`),
];

let html = readFileSync(join(game, 'index.html'), 'utf8');
html = html.replace('<title>', '<script src="/sdk.js"></script>\n<title>');
html = html.split('\n').filter((l) => !/rel="manifest"|rel="icon"|rel="apple-touch-icon"|apple-mobile-web-app|mobile-web-app-capable/.test(l)).join('\n');

const entries = [['index.html', Buffer.from(html, 'utf8')], ...files.map((f) => [f, readFileSync(join(game, f))])];
entries.push(['LICENSE-three.js.txt', readFileSync(join(root, 'LICENSES', 'three.js', 'LICENSE'))]);
for (const [name] of entries) {
  // требование Яндекс Игр: без пробелов и кириллицы в именах файлов и папок
  if (/[^A-Za-z0-9._/-]/.test(name)) throw new Error(`Имя файла не подходит для Яндекс Игр: ${name}`);
}

mkdirSync(out, { recursive: true });
const zip = makeZip(entries);
writeFileSync(join(out, 'sky-road-yandex.zip'), zip);
const unpacked = entries.reduce((a, [, d]) => a + d.length, 0);
console.log(`Готово: dist/sky-road-yandex.zip — ${(zip.length / 1024).toFixed(0)} КБ, в распакованном виде ${(unpacked / 1048576).toFixed(1)} МБ, файлов: ${entries.length}`);

function makeZip(list) {
  const CRC = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; }
  const crc32 = (buf) => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const time = 12 << 11, date = ((2026 - 1980) << 9) | (11 << 5) | 27;
  const parts = [], central = [];
  let offset = 0;
  for (const [name, data] of list) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const deflate = packed.length < data.length;
    const body = deflate ? packed : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(deflate ? 8 : 0, 10);
    cen.writeUInt16LE(time, 12); cen.writeUInt16LE(date, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length, 8); end.writeUInt16LE(list.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}
