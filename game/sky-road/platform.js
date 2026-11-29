/* Связь с площадкой.
   - Telegram Mini App: игру открывают из бота, Telegram добавляет к адресу #tgWebAppData=…
     (для надёжности в адресе мини-приложения стоит ещё ?tg=1). Тогда подгружаем telegram-web-app.js:
     полный экран, запрет закрытия свайпом, вибрация, кнопка «Назад», рекорд в облаке Telegram.
   - Яндекс Игры: их SDK подключает сборка scripts/build-yandex.mjs (скрипт /sdk.js).
   На обычном сайте всё это ничего не делает, и игра работает как раньше. */

export const LEADERBOARD = 'score'; // техническое название таблицы рекордов в Консоли Яндекс Игр

export const platform = {
  name: 'web',
  lang: '',
  rewarded: false,
  ysdk: null,
  tg: null,
  hooks: { adOpen() {}, adClose() {}, pause() {}, resume() {}, attached() {}, back() {} },
};

let playing = false, gameReady = false, readySent = false;
const call = (fn) => { try { fn(); } catch (_) { /* площадка не ответила — игра продолжает работать */ } };

const TG_SCRIPT = 'https://telegram.org/js/telegram-web-app.js';
const inTelegram = () => /tgWebApp(Data|Version|Platform)=/.test(location.hash) || /[?&]tg(=|&|$)/.test(location.search);
const tgAt = (v) => { try { return !!platform.tg && platform.tg.isVersionAtLeast(v); } catch (_) { return false; } };

function loadScript(src, ms) {
  return new Promise((resolve) => {
    const el = document.createElement('script');
    const timer = setTimeout(() => resolve(false), ms);
    el.src = src; el.async = true;
    el.onload = () => { clearTimeout(timer); resolve(true); };
    el.onerror = () => { clearTimeout(timer); resolve(false); };
    document.head.appendChild(el);
  });
}

async function initTelegram() {
  if (!(window.Telegram && window.Telegram.WebApp)) await loadScript(TG_SCRIPT, 6000);
  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg) return false;
  platform.tg = tg;
  platform.name = 'telegram';
  platform.lang = (tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.language_code) || '';
  document.documentElement.classList.add('tg');
  call(() => tg.ready());
  call(() => tg.expand());
  // свайп вниз по игре не должен сворачивать мини-приложение: руль и ускорение — это свайпы
  if (tgAt('7.7')) call(() => tg.disableVerticalSwipes());
  if (tgAt('6.1')) { call(() => tg.setHeaderColor('#1b1640')); call(() => tg.setBackgroundColor('#1b1640')); }
  if (tgAt('7.10')) call(() => tg.setBottomBarColor('#1b1640'));
  // на телефоне — во весь экран и только вертикально: как только экран стоит, фиксируем ориентацию
  if (/^(android|ios)$/.test(tg.platform || '')) {
    document.documentElement.classList.add('tg-portrait');
    platform.portraitOnly = true;
    if (tgAt('8.0')) {
      call(() => tg.requestFullscreen());
      let locked = false;
      const lockUpright = () => { if (!locked && innerHeight >= innerWidth) { locked = true; call(() => tg.lockOrientation()); } };
      lockUpright();
      addEventListener('resize', lockUpright);
    }
  }
  if (tgAt('8.0')) {
    tg.onEvent('deactivated', () => platform.hooks.pause());
    tg.onEvent('activated', () => platform.hooks.resume());
  }
  if (tgAt('6.1')) tg.BackButton.onClick(() => platform.hooks.back());
  return true;
}

export async function initPlatform() {
  if (inTelegram() && await initTelegram()) return platform;
  const YG = window.YaGames;
  if (!YG || typeof YG.init !== 'function') return platform;
  let init;
  try { init = Promise.resolve(YG.init()).then(attach, () => null); } catch (_) { return platform; }
  // init не держит загрузку дольше 6 секунд; если площадка ответит позже, подключимся тогда
  await Promise.race([init, new Promise((r) => setTimeout(r, 6000))]);
  return platform;
}

function attach(ysdk) {
  if (!ysdk || platform.ysdk) return;
  platform.ysdk = ysdk;
  platform.name = 'yandex';
  platform.rewarded = !!(ysdk.adv && ysdk.adv.showRewardedVideo);
  platform.lang = (ysdk.environment && ysdk.environment.i18n && ysdk.environment.i18n.lang) || '';
  if (typeof ysdk.on === 'function') {
    ysdk.on('game_api_pause', () => platform.hooks.pause());
    ysdk.on('game_api_resume', () => platform.hooks.resume());
  }
  // SDK пришёл, когда игра уже загрузилась: догоняем отметки, которые она успела поставить
  if (gameReady) sendReady();
  if (playing) call(() => ysdk.features.GameplayAPI?.start());
  platform.hooks.attached();
}
function sendReady() {
  const y = platform.ysdk;
  if (!y || readySent) return;
  readySent = true;
  call(() => y.features.LoadingAPI?.ready());
}

/** Игра загрузилась и готова к игре: экран загрузки убран */
platform.ready = () => { gameReady = true; sendReady(); };

/** Разметка игрового процесса: start — едем, stop — пауза, меню, конец поездки, реклама */
platform.start = () => { if (playing) return; playing = true; const y = platform.ysdk; if (y) call(() => y.features.GameplayAPI?.start()); };
platform.stop = (force = false) => { if (!playing && !force) return; playing = false; const y = platform.ysdk; if (y) call(() => y.features.GameplayAPI?.stop()); };

/** Полноэкранная реклама в паузе между поездками. Как часто её показывать, решает площадка */
platform.fullscreenAd = () => new Promise((resolve) => {
  const y = platform.ysdk;
  if (!y || !y.adv) { resolve(false); return; }
  let done = false;
  const finish = (shown) => { if (done) return; done = true; platform.hooks.adClose(); resolve(!!shown); };
  platform.stop();
  try {
    y.adv.showFullscreenAdv({ callbacks: { onOpen: () => platform.hooks.adOpen(), onClose: (wasShown) => finish(wasShown), onError: () => finish(false) } });
  } catch (_) { finish(false); }
});

/** Реклама за награду: true, если игрок досмотрел и награду нужно выдать */
platform.rewardedAd = () => new Promise((resolve) => {
  const y = platform.ysdk;
  if (!y || !y.adv) { resolve(false); return; }
  let rewarded = false, done = false;
  const finish = () => { if (done) return; done = true; platform.hooks.adClose(); resolve(rewarded); };
  platform.stop();
  try {
    y.adv.showRewardedVideo({ callbacks: { onOpen: () => platform.hooks.adOpen(), onRewarded: () => { rewarded = true; }, onClose: finish, onError: finish } });
  } catch (_) { finish(); }
});

/** Рекорд в таблицу рекордов Яндекса (только для вошедших игроков и если таблица создана в Консоли) */
platform.submitScore = async (score) => {
  const y = platform.ysdk;
  if (!y || !y.leaderboards) return;
  try {
    if (await y.isAvailableMethod('leaderboards.setScore')) await y.leaderboards.setScore(LEADERBOARD, Math.max(0, Math.floor(score)));
  } catch (_) { /* таблицы нет или игрок не вошёл — это нормально */ }
};

/* ---------- Telegram: вибрация, ориентация, кнопка «Назад», облако ---------- */

/** Короткая вибрация через Telegram. Возвращает false, если Telegram её не умеет — тогда игра вибрирует сама */
platform.haptic = (kind) => {
  const h = platform.tg && tgAt('6.1') && platform.tg.HapticFeedback;
  if (!h) return false;
  call(() => {
    if (kind === 'crash') h.impactOccurred('heavy');
    else if (kind === 'boost') h.impactOccurred('medium');
    else if (kind === 'orb') h.selectionChanged();
    else if (kind === 'over') h.notificationOccurred('error');
    else if (kind === 'record') h.notificationOccurred('success');
    else h.impactOccurred('light');
  });
  return true;
};

/** Во время поездки экран не переворачивается, даже если телефон наклонили */
platform.lockOrientation = (on) => { const tg = platform.tg; if (tg && !platform.portraitOnly && tgAt('8.0')) call(() => (on ? tg.lockOrientation() : tg.unlockOrientation())); };

/** Кнопка «Назад» в шапке Telegram: в меню её нет, тогда Telegram показывает «Закрыть» */
platform.setBack = (visible) => { const tg = platform.tg; if (tg && tgAt('6.1')) call(() => (visible ? tg.BackButton.show() : tg.BackButton.hide())); };

/** Облачное хранилище Telegram: рекорд виден на всех устройствах игрока */
platform.cloudGet = (key) => new Promise((resolve) => {
  const cs = platform.tg && tgAt('6.9') && platform.tg.CloudStorage;
  if (!cs) { resolve(null); return; }
  setTimeout(() => resolve(null), 5000); // облако не ответило — играем с рекордом с устройства
  try { cs.getItem(key, (err, value) => resolve(err ? null : value || null)); } catch (_) { resolve(null); }
});
platform.cloudSet = (key, value) => { const cs = platform.tg && tgAt('6.9') && platform.tg.CloudStorage; if (cs) call(() => cs.setItem(key, value)); };
