#!/usr/bin/env bash
# «Небесная трасса» как мини-приложение Telegram на своём сервере, бесплатно и без аккаунтов.
# Ставит cloudflared, скачивает игру в /opt/sky-road и запускает службу sky-road: она раздаёт игру
# через бесплатный туннель Cloudflare (адрес *.trycloudflare.com) и при каждом запуске сама ставит
# кнопку «Играть» в боте на новый адрес. Служба перезапускается сама и стартует после перезагрузки.
#
# Безопасность: служба работает не от root, а от временного пользователя без прав (DynamicUser),
# видит файлы только для чтения и ничего не скачивает сама — версия игры фиксируется при установке.
# Другие службы и боты на сервере она не трогает. Чужие настройки cloudflared не подхватывает.
#
# Установка или обновление игры (Debian/Ubuntu, root):
#   curl -fsSL https://raw.githubusercontent.com/mai-dudo/claude/ccr-0a5236da-x02y9y/scripts/tg-tunnel-server.sh -o /tmp/sky-road.sh
#   sudo bash /tmp/sky-road.sh            # токен спросит один раз (ввод не виден), или: sudo TELEGRAM_BOT_TOKEN=… bash /tmp/sky-road.sh
# Удалить всё: sudo bash /tmp/sky-road.sh --remove
set -euo pipefail

BRANCH=ccr-0a5236da-x02y9y
REPO=https://github.com/mai-dudo/claude
DIR=/opt/sky-road
ENVF=/etc/sky-road.env
UNIT=/etc/systemd/system/sky-road.service

need() { command -v "$1" >/dev/null 2>&1; }

remove() {
  systemctl disable --now sky-road >/dev/null 2>&1 || true
  rm -f "$UNIT" "$ENVF"
  rm -rf "$DIR"
  systemctl daemon-reload
  echo "Служба sky-road, игра в $DIR и токен в $ENVF удалены. cloudflared оставлен."
}

main() {
  [ "$(id -u)" = 0 ] || { echo "Запустите от root: sudo bash $0"; exit 1; }
  if [ "${1:-}" = --remove ]; then remove; return; fi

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
    chmod 755 /usr/local/bin/cloudflared
  fi
  CF=$(command -v cloudflared)
  echo "cloudflared: $("$CF" --version 2>&1 | head -1)"

  # версия игры фиксируется здесь; служба сама ничего не скачивает
  if [ -d "$DIR/.git" ]; then
    git -C "$DIR" fetch -q --depth 1 origin "$BRANCH" && git -C "$DIR" reset -q --hard FETCH_HEAD
  else
    git clone -q --depth 1 -b "$BRANCH" "$REPO" "$DIR"
  fi
  chmod -R a+rX "$DIR"
  echo "Игра: $DIR/game/sky-road, версия $(git -C "$DIR" rev-parse --short HEAD)"

  if [ ! -s "$ENVF" ]; then
    tok="${TELEGRAM_BOT_TOKEN:-}"
    if [ -z "$tok" ]; then read -rsp "Токен бота от @BotFather (не отображается): " tok </dev/tty; echo; fi
    [ -n "$tok" ] || { echo "Нужен токен бота."; exit 1; }
    ( umask 077; printf 'TELEGRAM_BOT_TOKEN=%s\nPORT=8790\nPYTHONUNBUFFERED=1\n' "$tok" > "$ENVF" )
  fi

  cat > "$UNIT" <<EOF
[Unit]
Description=Sky Road: Telegram Mini App через бесплатный туннель Cloudflare
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=$ENVF
Environment=HOME=/var/lib/sky-road
ExecStart=/usr/bin/python3 $DIR/scripts/tg-tunnel.py
Restart=always
RestartSec=30

# без root и без прав: временный пользователь, файлы только для чтения
DynamicUser=yes
StateDirectory=sky-road
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
SystemCallArchitectures=native
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
UMask=0077
MemoryMax=400M

[Install]
WantedBy=multi-user.target
EOF

  systemctl daemon-reload
  systemctl enable sky-road >/dev/null 2>&1
  since=$(date '+%Y-%m-%d %H:%M:%S')
  systemctl restart sky-road
  echo "Служба sky-road запущена, жду туннель (до 2 минут)…"
  for _ in $(seq 1 60); do
    if journalctl -u sky-road --since "$since" --no-pager 2>/dev/null | grep -qE "Готово:|не принял|не подключился"; then break; fi
    sleep 2
  done
  journalctl -u sky-road --since "$since" --no-pager -o cat 2>/dev/null | grep -E "Адрес туннеля|Готово|не принял|не подключился|cloudflared:|Нужен|Не нашёл" | tail -8
  echo
  echo "Закройте и заново откройте чат с ботом — кнопка «Играть» ведёт на игру."
  echo "Журнал: journalctl -u sky-road -f   Перезапуск (новый адрес): systemctl restart sky-road"
  echo "Обновить игру: снова запустить этот скрипт. Удалить: sudo bash $0 --remove"
}

main "$@"
