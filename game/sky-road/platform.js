/* Связь с площадкой. На Яндекс Играх подключается их SDK (скрипт /sdk.js
   добавляет сборка scripts/build-yandex.mjs); на обычном сайте всё это
   спокойно ничего не делает, и игра работает как раньше. */

export const LEADERBOARD = 'score'; // техническое название таблицы рекордов в Консоли Яндекс Игр

export const platform = {
  name: 'web',
  lang: '',
  rewarded: false,
  ysdk: null,
  hooks: { adOpen() {}, adClose() {}, pause() {}, resume() {} },
};

let playing = false;
const call = (fn) => { try { fn(); } catch (_) { /* площадка не ответила — игра продолжает работать */ } };

export async function initPlatform() {
  const YG = window.YaGames;
  if (!YG || typeof YG.init !== 'function') return platform;
  try {
    // init не должен держать игру дольше 6 секунд, даже если сеть плохая
    const ysdk = await Promise.race([YG.init(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000))]);
    platform.ysdk = ysdk;
    platform.name = 'yandex';
    platform.rewarded = !!(ysdk.adv && ysdk.adv.showRewardedVideo);
    platform.lang = (ysdk.environment && ysdk.environment.i18n && ysdk.environment.i18n.lang) || '';
    if (typeof ysdk.on === 'function') {
      ysdk.on('game_api_pause', () => platform.hooks.pause());
      ysdk.on('game_api_resume', () => platform.hooks.resume());
    }
  } catch (_) {
    platform.ysdk = null;
  }
  return platform;
}

/** Игра загрузилась и готова к игре: экран загрузки убран */
platform.ready = () => { const y = platform.ysdk; if (y) call(() => y.features.LoadingAPI?.ready()); };

/** Разметка игрового процесса: start — едем, stop — пауза, меню, конец поездки, реклама */
platform.start = () => { const y = platform.ysdk; if (y && !playing) { playing = true; call(() => y.features.GameplayAPI?.start()); } };
platform.stop = (force = false) => { const y = platform.ysdk; if (y && (playing || force)) { playing = false; call(() => y.features.GameplayAPI?.stop()); } };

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
