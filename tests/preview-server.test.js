// 本地预览：默认只有本机能打开，而且只给得出它自己那个目录里的文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { startPreviewServer } from '../scripts/serve.mjs';

/** 原样发出路径。fetch 会先把 ../ 化简掉，测不到真正要防的写法。 */
const ask = (port, target) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: target }, (res) => { let body = ''; res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, body })); }).on('error', reject);
});

test('the preview answers only on this machine by default and never leaves its own folder', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mofish-preview-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [dir, text] of [['dist', 'the tank'], ['dist-private', 'not for the network']]) { mkdirSync(path.join(root, dir)); writeFileSync(path.join(root, dir, 'index.html'), text); }
  const server = await startPreviewServer({ dir: path.join(root, 'dist'), port: 0 });
  t.after(() => server.close());
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.deepEqual(await ask(server.port, '/'), { status: 200, body: 'the tank' });
  for (const target of ['/..%2fdist-private/index.html', '/%2e%2e%2fdist-private%2findex.html', '/..%5cdist-private%5cindex.html']) {
    const { status, body } = await ask(server.port, target);
    assert.ok(status >= 400 && !body.includes('not for the network'), `${target} → ${status}`);
  }
});
