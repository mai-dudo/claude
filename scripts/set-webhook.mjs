#!/usr/bin/env node
// Подключает бота к сайту: регистрирует вебхук /api/bot и команды.
//
//   TELEGRAM_BOT_TOKEN=… TELEGRAM_WEBHOOK_SECRET=… node scripts/set-webhook.mjs https://ваш-сайт.vercel.app
//   node scripts/set-webhook.mjs --delete      — отключить вебхук
//
// Адрес можно не писать, если задан PUBLIC_BASE_URL. Секрет — любые 1–256 символов из A–Z, a–z, 0–9, _ и -;
// тот же самый должен стоять в переменной TELEGRAM_WEBHOOK_SECRET на Vercel.

const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const args = process.argv.slice(2);
const remove = args.includes('--delete');
const drop = args.includes('--drop-pending');
const base = (args.find((a) => !a.startsWith('--')) || process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');

async function call(method, params = {}) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
  if (!data.ok) throw new Error(`${method}: ${data.description}`);
  return data.result;
}

async function main() {
  if (!token) throw new Error('задайте TELEGRAM_BOT_TOKEN');
  if (remove) {
    await call('deleteWebhook', { drop_pending_updates: drop });
    console.log('Вебхук отключён.');
    return;
  }
  if (!secret || !/^[A-Za-z0-9_-]{1,256}$/.test(secret)) throw new Error('задайте TELEGRAM_WEBHOOK_SECRET: 1–256 символов A–Z, a–z, 0–9, _ и -');
  if (!/^https:\/\//.test(base)) throw new Error('укажите адрес сайта: node scripts/set-webhook.mjs https://ваш-сайт.vercel.app');

  await call('setWebhook', {
    url: `${base}/api/bot`,
    secret_token: secret,
    allowed_updates: ['message', 'widget_query', 'shared_widget_query', 'callback_query'],
    drop_pending_updates: drop,
  });
  await call('setMyCommands', {
    commands: [
      { command: 'start', description: 'Что умеет бот' },
      { command: 'my', description: 'Мои треки' },
      { command: 'help', description: 'Какие ссылки я понимаю' },
    ],
  });
  const info = await call('getWebhookInfo');
  console.log(`Вебхук: ${info.url}`);
  console.log(`Ждут доставки: ${info.pending_update_count}`);
  if (info.last_error_message) console.log(`Последняя ошибка: ${info.last_error_message}`);
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
