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

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'game', 'sky-road')
PORT = int(os.environ.get('PORT', '8790'))
BUTTON = os.environ.get('BUTTON_TEXT', 'Играть')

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


def wait_until_up(url, seconds=int(os.environ.get('TUNNEL_WAIT', '60'))):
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
    print(f'Игра раздаётся на http://127.0.0.1:{PORT}/, открываю туннель Cloudflare…')
    proc = subprocess.Popen([exe, 'tunnel', '--no-autoupdate', '--url', f'http://127.0.0.1:{PORT}'],
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    url = None
    try:
        for line in proc.stdout:
            if not url:
                m = re.search(r'https://[a-z0-9-]+\.trycloudflare\.com', line)
                if m:
                    url = m.group(0)
                    print(f'Адрес туннеля: {url}', flush=True)
                    if not wait_until_up(url):
                        print('Туннель пока не отвечает, кнопку всё равно ставлю — откроется через минуту.')
                    game = f'{url}/?tg=1'
                    res = telegram(token, 'setChatMenuButton', {'menu_button': {'type': 'web_app', 'text': BUTTON, 'web_app': {'url': game}}})
                    if res.get('ok'):
                        print(f'Готово: кнопка «{BUTTON}» в боте ведёт на {game}', flush=True)
                        print('Закройте и заново откройте чат с ботом. Не закрывайте это окно — пока скрипт работает, игра доступна.')
                    else:
                        print('Telegram не принял кнопку:', res)
            elif 'ERR' in line and 'Unauthorized' in line:
                print(line.strip())
    except KeyboardInterrupt:
        pass
    finally:
        proc.terminate()
        print('Туннель закрыт.')


if __name__ == '__main__':
    main()
