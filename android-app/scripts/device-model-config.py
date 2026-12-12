"""Copy one explicitly authorized desktop model config into the connected WebView.

Secrets stay in process memory and the device request, never stdout or temp files.
Requires an adb-forwarded WebView DevTools port and requirements-dev.txt.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
from urllib.parse import urlsplit

import httpx
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from dotenv import dotenv_values
from websockets.sync.client import connect

root = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser()
parser.add_argument('--list', action='store_true')
parser.add_argument('--config-id')
parser.add_argument('--cdp-port', type=int, default=9222)
args = parser.parse_args()
env = dotenv_values(root / 'backend' / '.env')
database_url = os.environ.get('DATABASE_URL') or env.get('DATABASE_URL') or 'sqlite+aiosqlite:///./data/novel_agent.db'
database = Path(database_url.removeprefix('sqlite+aiosqlite:///'))
if not database.is_absolute():
    database = root / 'backend' / database
master = os.environ.get('SECRET_KEY') or env.get('SECRET_KEY') or 'change-me-in-production'


def main():
    db = sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    rows = [dict(row) for row in db.execute('SELECT * FROM llm_configs ORDER BY is_active DESC, created_at')]
    db.close()
    if args.list:
        print(json.dumps([{'id': row['id'], 'provider': row['provider'], 'model': row['model_name'], 'active': bool(row['is_active'])} for row in rows], ensure_ascii=False))
        return
    selected = next((row for row in rows if row['id'] == args.config_id), None) if args.config_id else next((row for row in rows if row['is_active']), None)
    if not selected:
        raise RuntimeError('No matching enabled desktop model configuration')
    ciphertext = base64.urlsafe_b64decode(selected['api_key_encrypted'])
    key = hashlib.pbkdf2_hmac('sha256', master.encode(), ciphertext[:16], 480000, dklen=32)
    secret = AESGCM(key).decrypt(ciphertext[16:28], ciphertext[28:], None).decode()
    payload = {key: selected[key] for key in ('provider', 'base_url', 'model_name')}
    payload['api_key'] = secret
    payload['default_params'] = json.loads(selected['default_params']) if selected['default_params'] else None
    payload['rate_limit'] = json.loads(selected['rate_limit']) if selected['rate_limit'] else None
    endpoints = httpx.get(f'http://127.0.0.1:{args.cdp_port}/json/list', timeout=10).json()
    target = next(page for page in endpoints if page.get('type') == 'page' and page.get('url', '').startswith('http://127.0.0.1:'))
    remote = urlsplit(target['webSocketDebuggerUrl'])
    address = f'ws://127.0.0.1:{args.cdp_port}{remote.path}'
    expression = """(async () => {
      const incoming = %s;
      const list = await (await fetch('/api/v1/llm-configs')).json();
      const existing = list.data.find(c => c.provider === incoming.provider && c.model_name === incoming.model_name && c.base_url === incoming.base_url);
      const response = await fetch('/api/v1/llm-configs' + (existing ? '/' + existing.id : ''), {
        method: existing ? 'PUT' : 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(incoming)
      });
      if (!response.ok) return {ok: false, status: response.status};
      const config = await response.json();
      localStorage.setItem('nwa_active_llm_config_id', config.id);
      return {ok: true, id: config.id, provider: config.provider, model: config.model_name};
    })()""" % json.dumps(payload)
    with connect(address, max_size=2**22, open_timeout=10) as connection:
        connection.send(json.dumps({'id': 1, 'method': 'Runtime.evaluate', 'params': {'expression': expression, 'awaitPromise': True, 'returnByValue': True}}))
        while True:
            result = json.loads(connection.recv(timeout=30))
            if result.get('id') != 1:
                continue
            if result.get('error') or result.get('result', {}).get('exceptionDetails'):
                raise RuntimeError('Device configuration request failed; no secret was logged')
            outcome = result['result']['result'].get('value', {})
            if not outcome.get('ok'):
                raise RuntimeError(f'Device configuration HTTP status {outcome.get("status", "unknown")}')
            print(json.dumps(outcome, ensure_ascii=False))
            return


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Third-party exception strings can include request URLs or expressions.
        print(f'Model transfer did not complete ({type(error).__name__}). No credential details were logged.', file=sys.stderr)
        sys.exit(1)
