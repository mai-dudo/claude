#!/usr/bin/env python3
"""Бесплатный хостинг «Небесной трассы» для мини-приложения Telegram без аккаунтов.

Скрипт раздаёт папку игры с этого компьютера (или телефона с Termux), открывает к ней бесплатный
туннель Cloudflare (адрес вида https://что-то.trycloudflare.com, без регистрации) и сам ставит
кнопку «Играть» в боте на новый адрес. Адрес туннеля меняется при каждом запуске — поэтому кнопку
скрипт переставляет каждый раз сам. Игра доступна, пока скрипт работает.

Нужно: Python 3 и cloudflared (https://github.com/cloudflare/cloudflared/releases;
на Android в Termux: pkg install cloudflared). Токен бота берётся из переменной TELEGRAM_BOT_TOKEN
или спрашивается при запуске; в файлы он не записывается.

Запуск из корня репозитория:  python scripts/tg-tunnel.py
"""
import functools
import getpass
import http.server
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..', 'game', 'sky-road')
EMPTY_CONFIG = os.path.join(HERE, 'quick-tunnel.yml')
PORT = int(os.environ.get('PORT', '8790'))
BUTTON = os.environ.get('BUTTON_TEXT', 'Играть')
WAIT = int(os.environ.get('TUNNEL_WAIT', '90'))
STAMP = re.compile(r'^\d{4}-\d\d-\d\dT\S+\s+')

for ext, kind in (('.js', 'text/javascript'), ('.mjs', 'text/javascript'), ('.woff2', 'font/woff2'), ('.webmanifest', 'application/manifest+json')):
    mimetypes.add_type(kind, ext)


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        # свежие файлы после каждого git pull, без старых копий в кэше Telegram
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def log_message(self, *args):
        pass


def serve():
    server = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Handler, directory=ROOT))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def find_cloudflared():
    here = os.path.dirname(os.path.abspath(__file__))
    for name in ('cloudflared', 'cloudflared.exe'):
        for path in (os.path.join(here, name), os.path.join(here, '..', name)):
            if os.path.isfile(path):
                return path
    return shutil.which('cloudflared')


def telegram(token, method, payload):
    req = urllib.request.Request(f'https://api.telegram.org/bot{token}/{method}', data=json.dumps(payload).encode(),
                                 headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        return {'ok': False, 'error': f'{e.code} {e.read().decode(errors="replace")[:200]}'}


def wait_until_up(url, seconds=45):
    end = time.time() + seconds
    while time.time() < end:
        try:
            with urllib.request.urlopen(url + '/index.html', timeout=10) as r:
                if r.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(3)
    return False


def main():
    if not os.path.isfile(os.path.join(ROOT, 'index.html')):
        sys.exit(f'Не нашёл игру в {ROOT}. Запустите скрипт из репозитория.')
    exe = find_cloudflared()
    if not exe:
        sys.exit('Нужен cloudflared: скачайте его с https://github.com/cloudflare/cloudflared/releases '
                 'и положите рядом со скриптом (в Termux: pkg install cloudflared).')
    token = os.environ.get('TELEGRAM_BOT_TOKEN') or getpass.getpass('Токен бота (не отображается): ').strip()

    serve()
    print(f'Игра раздаётся на http://127.0.0.1:{PORT}/, открываю туннель Cloudflare…', flush=True)
    # токен бота туннелю не нужен — в окружение cloudflared его не передаём
    env = {k: v for k, v in os.environ.items() if k != 'TELEGRAM_BOT_TOKEN'}
    cmd = [exe, 'tunnel', '--no-autoupdate', '--url', f'http://127.0.0.1:{PORT}']
    if os.path.isfile(EMPTY_CONFIG):
        cmd[2:2] = ['--config', EMPTY_CONFIG]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1, env=env)
    ready = threading.Event()

    def watchdog():
        # нет связи с Cloudflare за WAIT секунд — выходим, служба перезапустится с новым адресом
        if not ready.wait(WAIT) and proc.poll() is None:
            print(f'Туннель не подключился к Cloudflare за {WAIT} с, перезапуск.', flush=True)
            proc.terminate()

    threading.Thread(target=watchdog, daemon=True).start()
    url = None
    seen = set()
    try:
        for line in proc.stdout:
            text = STAMP.sub('', line.strip())
            # в журнал — только суть ошибок cloudflared, каждую один раз
            if (text.startswith('ERR') and 'error=' in text or not STAMP.match(line)) and text and text not in seen:
                seen.add(text)
                print('cloudflared:', text[:300], flush=True)
            if not url:
                m = re.search(r'https://[a-z0-9-]+\.trycloudflare\.com', line)
                if m:
                    url = m.group(0)
                    print(f'Адрес туннеля: {url}', flush=True)
            elif not ready.is_set() and 'Registered tunnel connection' in line:
                ready.set()
                if not wait_until_up(url):
                    print('Туннель подключён, но с этого сервера адрес пока не открывается (DNS), кнопку всё равно ставлю.', flush=True)
                game = f'{url}/?tg=1'
                for attempt in range(3):
                    res = telegram(token, 'setChatMenuButton', {'menu_button': {'type': 'web_app', 'text': BUTTON, 'web_app': {'url': game}}})
                    if res.get('ok') or attempt == 2 or str(res.get('error', '')).startswith('401'):
                        break
                    time.sleep(5)
                if res.get('ok'):
                    print(f'Готово: кнопка «{BUTTON}» в боте ведёт на {game}', flush=True)
                    print('Закройте и заново откройте чат с ботом. Пока скрипт работает, игра доступна.', flush=True)
                else:
                    print('Telegram не принял кнопку:', res, flush=True)
    except KeyboardInterrupt:
        pass
    finally:
        proc.terminate()
        print('Туннель закрыт.', flush=True)
    sys.exit(0 if ready.is_set() else 1)


if __name__ == '__main__':
    main()
