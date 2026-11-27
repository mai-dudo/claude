/* Связь с площадкой. На Яндекс Играх подключается их SDK (скрипт /sdk.js
   добавляет сборка scripts/build-yandex.mjs); на обычном сайте всё это
   спокойно ничего не делает, и игра работает как раньше. */

export const LEADERBOARD = 'score'; // техническое название таблицы рекордов в Консоли Яндекс Игр

export const platform = {
  name: 'web',
  lang: '',
  rewarded: false,
  ysdk: null,
  hooks: { adOpen() {}, adClose() {}, pause() {}, resume() {}, attached() {} },
};

let playing = false, gameReady = false, readySent = false;
const call = (fn) => { try { fn(); } catch (_) { /* площадка не ответила — игра продолжает работать */ } };

export async function initPlatform() {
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
