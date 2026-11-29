/* Тексты игры на русском и английском. Язык берётся у платформы (Яндекс Игры)
   или у браузера; русский показываем и для белорусского, казахского, украинского и узбекского. */

const DICT = {
  ru: {
    docTitle: 'Небесная трасса', title1: 'Небесная', title2: 'трасса',
    lede: 'Горная дорога не кончается. Объезжай камни, упавшие ели, заграждения и машины, собирай сферы: они заряжают ускорение.',
    kicker: 'перевал над облаками · высота {alt} м', start: 'Поехали',
    lens: 'Линза', lensOff: 'Нет', lensSoft: 'Мягкая', lensFull: 'Полная',
    control: 'Руль', ctlTouch: 'Касание', ctlTilt: 'Наклон',
    quality: 'Графика', qAuto: 'Авто', qLow: 'Проще', qHigh: 'Чётче',
    bike: 'Байк', bikeTeal: 'Бирюзовый мотоцикл', bikeRed: 'Красный мотоцикл', bikeBlack: 'Чёрный мотоцикл', bikeWhite: 'Белый мотоцикл',
    soundOn: 'Звук включён', soundOff: 'Звук выключен', fsOn: 'Во весь экран', fsOff: 'Выйти из полного экрана',
    bestNone: 'Рекорда пока нет. Самое время поставить.', best: 'Рекорд: <b>{score}</b> очков · {dist}',
    hintPad: 'Стик или крестовина — руль · <kbd>A</kbd> — ускорение · <kbd>B</kbd> — тормоз · <kbd>Start</kbd> — пауза',
    hintTilt: 'Наклоняй устройство — руль. Кнопка с молнией или свайп вверх — ускорение.',
    hintTouch: 'Держи палец слева или справа — руль. Молния или свайп вверх — ускорение, кнопка рядом — тормоз.',
    hintTouchLand: 'Держи палец слева или справа — руль. Молния справа — ускорение, кнопка слева — тормоз.',
    brake: 'тормоз', brakeAria: 'Тормоз', rotate: 'Поверни устройство горизонтально', rotateHint: 'Если экран не поворачивается, включи автоповорот',
    hintKeys: '<kbd>←</kbd> <kbd>→</kbd> или <kbd>A</kbd> <kbd>D</kbd> — руль · <kbd>пробел</kbd> — ускорение · <kbd>↓</kbd> — тормоз · <kbd>P</kbd> — пауза',
    lensHintTouch: 'Веди пальцем по экрану, чтобы осмотреться. Разведи два пальца, чтобы раскрыть линзу',
    lensHintMouse: 'Тяни мышью, чтобы осмотреться. Колесо раскрывает линзу',
    keyPad: 'кнопка A', keyTouch: 'ускорение', keyKeys: 'пробел',
    left: 'влево', right: 'вправо', lives: 'Жизни', pauseAria: 'Пауза', boostAria: 'Ускорение', kmh: 'км/ч',
    pauseTitle: 'Пауза', resume: 'Продолжить', restart: 'Заново', toMenu: 'В меню',
    record: 'Новый рекорд', overTitle: 'Поездка окончена', overBest: 'Лучшая поездка',
    overSaved: 'Рекорд сохранён на этом устройстве.', overRecord: 'Рекорд: {score} очков',
    stScore: 'Очки', stDist: 'Путь', stOrbs: 'Сферы', stSpeed: 'Быстрее всего',
    again: 'Ещё раз', revive: 'Смотреть рекламу и продолжить', loading: 'Поднимаемся на перевал…', reload: 'Перезагрузить',
    fatalGL: 'Не получилось включить 3D-графику. Обновите браузер или включите аппаратное ускорение в его настройках.',
    fatalLost: 'Графика устройства сбросилась. Перезагрузите игру, рекорд сохранён.',
    toastTiltNo: 'Наклон недоступен, руль касанием', toastNeedOrbs: 'Собери сферы для ускорения', toastCones: 'Сбил конусы +20',
    toastOneLife: 'Осталась одна жизнь', toastCareful: 'Осторожно!', toastBoostEmpty: 'Ускорение кончилось, собирай сферы',
    toastLife: '+1 жизнь', toastNear: 'Впритирку +40', toastKm: '{n} км', toastRevived: 'Ещё одна жизнь',
    km: 'км', m: 'м', canvas: 'Мотоцикл едет по горной трассе над облаками',
  },
  en: {
    docTitle: 'Sky Road', title1: 'Sky', title2: 'Road',
    lede: 'The mountain road never ends. Dodge rocks, fallen pines, barriers and cars, and collect orbs to charge your boost.',
    kicker: 'a pass above the clouds · altitude {alt} m', start: 'Ride',
    lens: 'Lens', lensOff: 'Off', lensSoft: 'Soft', lensFull: 'Full',
    control: 'Steering', ctlTouch: 'Touch', ctlTilt: 'Tilt',
    quality: 'Graphics', qAuto: 'Auto', qLow: 'Low', qHigh: 'High',
    bike: 'Bike', bikeTeal: 'Teal bike', bikeRed: 'Red bike', bikeBlack: 'Black bike', bikeWhite: 'White bike',
    soundOn: 'Sound on', soundOff: 'Sound off', fsOn: 'Fullscreen', fsOff: 'Exit fullscreen',
    bestNone: 'No record yet. Time to set one.', best: 'Best: <b>{score}</b> points · {dist}',
    hintPad: 'Stick or D-pad to steer · <kbd>A</kbd> boost · <kbd>B</kbd> brake · <kbd>Start</kbd> pause',
    hintTilt: 'Tilt the device to steer. Tap the bolt button or swipe up to boost.',
    hintTouch: 'Hold the left or right side of the screen to steer. The bolt or a swipe up boosts, the button next to it brakes.',
    hintTouchLand: 'Hold the left or right side to steer. The bolt on the right boosts, the button on the left brakes.',
    brake: 'brake', brakeAria: 'Brake', rotate: 'Turn your device sideways', rotateHint: 'If the screen doesn’t turn, switch on auto-rotate',
    hintKeys: '<kbd>←</kbd> <kbd>→</kbd> or <kbd>A</kbd> <kbd>D</kbd> to steer · <kbd>Space</kbd> boost · <kbd>↓</kbd> brake · <kbd>P</kbd> pause',
    lensHintTouch: 'Drag to look around. Spread two fingers to widen the lens',
    lensHintMouse: 'Drag with the mouse to look around. The wheel widens the lens',
    keyPad: 'button A', keyTouch: 'boost', keyKeys: 'space',
    left: 'left', right: 'right', lives: 'Lives', pauseAria: 'Pause', boostAria: 'Boost', kmh: 'km/h',
    pauseTitle: 'Paused', resume: 'Resume', restart: 'Restart', toMenu: 'Menu',
    record: 'New record', overTitle: 'Ride over', overBest: 'Best ride',
    overSaved: 'Your record is saved on this device.', overRecord: 'Best: {score} points',
    stScore: 'Points', stDist: 'Distance', stOrbs: 'Orbs', stSpeed: 'Top speed',
    again: 'Ride again', revive: 'Watch an ad to continue', loading: 'Climbing to the pass…', reload: 'Reload',
    fatalGL: 'Could not start 3D graphics. Update your browser or turn on hardware acceleration in its settings.',
    fatalLost: 'The graphics device was reset. Reload the game; your record is saved.',
    toastTiltNo: 'Tilt is not available, switched to touch', toastNeedOrbs: 'Collect orbs to boost', toastCones: 'Cones smashed +20',
    toastOneLife: 'One life left', toastCareful: 'Careful!', toastBoostEmpty: 'Boost is empty, collect orbs',
    toastLife: '+1 life', toastNear: 'Close call +40', toastKm: '{n} km', toastRevived: 'One more life',
    km: 'km', m: 'm', canvas: 'A motorcycle rides a mountain road above the clouds',
  },
};
const RU_LIKE = ['ru', 'be', 'kk', 'uk', 'uz'];

export let lang = 'ru';
export let locale = 'ru-RU';

export function setLang(code) {
  const base = String(code || '').toLowerCase().slice(0, 2);
  lang = RU_LIKE.includes(base) ? 'ru' : 'en';
  locale = lang === 'ru' ? 'ru-RU' : 'en-US';
  document.documentElement.lang = lang;
  document.title = t('docTitle');
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
}

export function t(key, vars) {
  let s = DICT[lang][key] ?? DICT.ru[key] ?? key;
  if (vars) for (const k of Object.keys(vars)) s = s.split(`{${k}}`).join(vars[k]);
  return s;
}
