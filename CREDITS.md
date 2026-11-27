# Авторы и лицензии

Сайт оформлен как XMB (XrossMediaBar) PlayStation 3. PlayStation и XMB — товарные знаки
Sony Interactive Entertainment; это фанатская страница, с Sony не связанная.
Код сайта (`index.html`, `css/`, `js/`, `api/`, `scripts/`) и рисунки `assets/photos/*.svg`,
`assets/icons/thermometer.svg`, `assets/icons/aero/visits-steps.svg` сделаны для этого репозитория.

## Фон

| Что | Автор | Лицензия | Источник |
| --- | --- | --- | --- |
| Аквариум на холсте (`js/aquarium.js`) | код сайта | — | — |
| Видео аквариума `assets/video/bg-720p.mp4`, `bg-540p.mp4`, `bg-720p.webm`, `bg-poster.jpg` — «Tropical fish in an aquarium» | Mixkit | Mixkit Stock Video Free License (`assets/video/SOURCE.md`) | https://mixkit.co/free-stock-video/tropical-fish-in-an-aquarium-45376/ |

## Иконки

| Что | Автор | Лицензия | Источник |
| --- | --- | --- | --- |
| Иконки разделов и пунктов `assets/icons/aero/*.png` (кроме перечисленных ниже) | KDE / Oxygen contributors | LGPL-3.0-or-later (`LICENSES/oxygen/`) | https://invent.kde.org/frameworks/oxygen-icons |
| `assets/icons/aero/photos.png` — альбом из набора Crystal Remix (иконка digiKam) | Everaldo Coelho, адаптация Viet Dang | LGPL-2.1 (`LICENSES/crystal-remix/`) | https://github.com/dangvd/crystal-remix-icon-theme |
| `assets/icons/aero/inspiration-bulb.png` — лампочка из набора Crystal Clear (ktip) | Everaldo Coelho | LGPL | https://commons.wikimedia.org/wiki/File:Crystal_Clear_app_ktip.png |
| `assets/icons/aero/skate.png` — скейтборд из Noto Emoji (картинки набора под Apache-2.0, шрифты под OFL) | Google | Apache-2.0 (`LICENSES/noto-emoji/`) | https://github.com/googlefonts/noto-emoji |
| `assets/icons/aero/hexgl.png`, `astray.png` — значки игр из их же репозиториев | см. раздел «Игры» | см. раздел «Игры» | см. раздел «Игры» |
| `assets/icons/social/tiktok.svg` | ByteDance | CC0 (Wikimedia Commons), товарный знак | https://commons.wikimedia.org/wiki/File:Tiktok_icon.svg |
| `assets/icons/social/vk.svg` | VK | Public domain (Wikimedia Commons), товарный знак | https://commons.wikimedia.org/wiki/File:VK_Compact_Logo_(2021-present).svg |
| `assets/icons/social/twitch.svg` — значок Twitch 2012 года | Twitch Interactive | Public domain (Wikimedia Commons), товарный знак | https://commons.wikimedia.org/wiki/File:Twitch_icon_2012.svg |
| `assets/icons/social/telegram.svg`, `youtube.svg`, `instagram.svg`, `github.svg`, `discord.svg` | Simple Icons | CC0-1.0 (`LICENSES/simple-icons.md`), товарные знаки владельцев | https://simpleicons.org |
| `assets/frames/amsn-dp-border.png` — стеклянная рамка аватарки с экрана входа aMSN 2 | aMSN 2 contributors | GNU GPL-2.0 (`LICENSES/amsn2/`) | https://github.com/drf/amsn2 |

Логотипы сервисов используются только как ссылки на профили. Глянец плиток под логотипами
и серебристый цвет иконок разделов заданы стилями CSS, сами файлы не менялись.

## Анимация

| Что | Автор | Лицензия | Источник |
| --- | --- | --- | --- |
| `js/lib/lottie_light_canvas.min.js` — проигрыватель lottie-web 5.13.0 для стикеров TGS | Airbnb | MIT (`LICENSES/lottie-web/`) | https://github.com/airbnb/lottie-web |

## Игры

| Что | Автор | Лицензия | Источник |
| --- | --- | --- | --- |
| `game/hexgl/` — гонка HexGL. Убраны счётчик Google Analytics, appcache и исходники CoffeeScript | Thibaut Despoulain (BKcore) | MIT (`game/hexgl/LICENSE`) | https://github.com/BKcore/HexGL |
| `game/astray/` — лабиринт Astray на Three.js и Box2D | Rye Terrell (wwwtyro) | Unlicense (`game/astray/License.md`) | https://github.com/wwwtyro/Astray |
| `game/sky-road/` — «Небесная трасса»: код, модели из фигур, звук и иконки (`icon-*.png`, `assets/icons/aero/sky-road.png` — кадры из самой игры) | сделано для этого репозитория | — | — |
| `game/sky-road/three.module.min.js` — three.js r170 | three.js authors | MIT (`LICENSES/three.js/LICENSE`) | https://github.com/mrdoob/three.js |

Идея камеры «рыбий глаз» с dolly zoom взята из открытого навыка Meng To `scroll-fisheye-dolly-zoom`
(https://github.com/MengTo/Skills/tree/main/agent-skills/3d/scroll-fisheye-dolly-zoom): формулы
`spread = 1 + 0.72·w` и `curve = 0.3·w²` и бочкообразный проход вокруг гонщика. Код написан заново.

## Шрифт

| Шрифт | Автор | Лицензия |
| --- | --- | --- |
| M PLUS 1p (Google Fonts) | M+ Fonts Project | SIL OFL 1.1 |
| Unbounded и Onest в игре «Небесная трасса» (`game/sky-road/fonts/`, файлы с Google Fonts) | The Unbounded Project Authors, The Onest Project Authors | SIL OFL 1.1 (`game/sky-road/fonts/OFL-*.txt`) |
