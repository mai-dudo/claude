#!/usr/bin/env bash
# «Небесная трасса» как мини-приложение Telegram на своём сервере, бесплатно и без аккаунтов.
# Ставит cloudflared, скачивает игру в /opt/sky-road и запускает службу sky-road: она раздаёт игру
# через бесплатный туннель Cloudflare (адрес *.trycloudflare.com) и при каждом запуске сама ставит
# кнопку «Играть» в боте на новый адрес. Служба перезапускается сама и стартует после перезагрузки.
#
# Запуск на сервере (Debian/Ubuntu, root):
#   curl -fsSL https://raw.githubusercontent.com/mai-dudo/claude/ccr-0a5236da-x02y9y/scripts/tg-tunnel-server.sh | sudo bash
# Токен бота скрипт спросит один раз (ввод не виден) и сохранит в /etc/sky-road.env с правами 600.
# Можно передать заранее: sudo TELEGRAM_BOT_TOKEN=… bash tg-tunnel-server.sh
set -euo pipefail

BRANCH=ccr-0a5236da-x02y9y
REPO=https://github.com/mai-dudo/claude
DIR=/opt/sky-road
ENVF=/etc/sky-road.env

[ "$(id -u)" = 0 ] || { echo "Запустите от root: sudo bash $0"; exit 1; }

need() { command -v "$1" >/dev/null 2>&1; }
if ! need git || ! need python3 || ! need curl; then
  apt-get update -qq && apt-get install -y -qq git python3 curl ca-certificates
fi

if ! need cloudflared; then
  case "$(uname -m)" in
    x86_64|amd64) a=amd64 ;;
    aarch64|arm64) a=arm64 ;;
    armv7l|armhf) a=arm ;;
    *) echo "Неизвестная архитектура: $(uname -m)"; exit 1 ;;
  esac
  curl -fsSL -o /usr/local/bin/cloudflared "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$a"
  chmod +x /usr/local/bin/cloudflared
fi
echo "cloudflared: $(cloudflared --version 2>&1 | head -1)"

if [ -d "$DIR/.git" ]; then
  git -C "$DIR" fetch -q --depth 1 origin "$BRANCH" && git -C "$DIR" reset -q --hard FETCH_HEAD
else
  git clone -q --depth 1 -b "$BRANCH" "$REPO" "$DIR"
fi
echo "Игра: $DIR/game/sky-road"

if [ ! -s "$ENVF" ]; then
  tok="${TELEGRAM_BOT_TOKEN:-}"
  if [ -z "$tok" ]; then read -rsp "Токен бота от @BotFather (не отображается): " tok </dev/tty; echo; fi
  [ -n "$tok" ] || { echo "Нужен токен бота."; exit 1; }
  ( umask 077; printf 'TELEGRAM_BOT_TOKEN=%s\nPORT=8790\nPYTHONUNBUFFERED=1\n' "$tok" > "$ENVF" )
fi

cat > /etc/systemd/system/sky-road.service <<EOF
[Unit]
Description=Sky Road: Telegram Mini App через бесплатный туннель Cloudflare
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=$ENVF
# перед каждым запуском — свежая версия игры из GitHub
ExecStartPre=-/bin/sh -c 'git -C $DIR fetch -q --depth 1 origin $BRANCH && git -C $DIR reset -q --hard FETCH_HEAD'
ExecStart=/usr/bin/python3 $DIR/scripts/tg-tunnel.py
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable sky-road >/dev/null 2>&1
systemctl restart sky-road
echo "Служба sky-road запущена, жду адрес туннеля…"
for _ in $(seq 1 30); do
  if journalctl -u sky-road --since "-2min" --no-pager 2>/dev/null | grep -q "Готово:"; then break; fi
  sleep 2
done
journalctl -u sky-road --since "-2min" --no-pager 2>/dev/null | grep -E "Адрес туннеля|Готово|не принял|Нужен" | tail -3
echo
echo "Закройте и заново откройте чат с ботом — кнопка «Играть» ведёт на игру."
echo "Обновить игру: systemctl restart sky-road   Журнал: journalctl -u sky-road -f"
