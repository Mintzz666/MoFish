import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, lstatSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
function ensureRealContainer(local) {
  let info;
  try { info = lstatSync(local); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    mkdirSync(local); // Parent is the known repository; never follow/create a symlink target.
    info = lstatSync(local);
  }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Build-test container must be a real directory');
}
function taskOutput(t) {
  const local = path.join(repo, '.local');
  ensureRealContainer(local);
  const root = mkdtempSync(path.join(local, 'asset-build-'));
  t.after(() => {
    // Only the exact directory just created by this test, never the shared dist.
    assert.equal(path.dirname(root), path.resolve(local));
    assert.match(path.basename(root), /^asset-build-[\w-]+$/);
    const container = lstatSync(local);
    assert.ok(container.isDirectory() && !container.isSymbolicLink(), 'refuse cleanup through a replaced container');
    rmSync(root, { recursive: true, force: true });
  });
  return { root, dist: path.join(root, 'dist') };
}
function build(dist) {
  return execFileSync(process.execPath, ['build.mjs'], {
    cwd: repo, stdio: 'pipe', env: { ...process.env, MOFISH_TEST_BUILD_DIR: dist }
  });
}

test('versioned shell excludes Three.js, pairs hashed entry/styles, and validates every published asset', t => {
  const { dist } = taskOutput(t);
  build(dist);
  const read = name => readFileSync(path.join(dist, name), 'utf8');
  const m = JSON.parse(read('asset-manifest.json'));
  const expectedVersion = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
  assert.match(expectedVersion, /^0\.3\.\d+$/);
  assert.equal(m.version, expectedVersion);
  assert.match(m.buildId, /^[a-f\d]{16}$/);
  assert.match(m.sourceSha, /^[a-f\d]{40}$/);
  assert.ok(read('index.html').includes(`src="${m.entry}"`));
  assert.ok(m.lazy.length > 0);
  assert.ok(m.lazy.every(name => !m.shell.includes(name)));
  let initial = '';
  for (const name of m.shell) {
    assert.ok(existsSync(path.join(dist, name)));
    if (name.endsWith('.js')) initial += read(name);
  }
  assert.ok(!initial.includes('WebGLRenderer'));
  assert.ok(m.lazy.some(name => read(name).includes('WebGLRenderer')));
  for (const [name, hash] of Object.entries(m.hashes)) {
    assert.equal(createHash('sha256').update(readFileSync(path.join(dist, name))).digest('hex'), hash, name);
  }
  // 安装到桌面或主屏幕要用的图标：清单和页面里提到的每一张都要真的发布，尺寸也要对得上。
  const icons = JSON.parse(read('manifest.webmanifest')).icons;
  const touchIcon = read('index.html').match(/rel="apple-touch-icon" href="([^"]+)"/)[1];
  assert.ok(icons.some(icon => icon.purpose === 'maskable'), 'Android needs a maskable icon');
  for (const icon of [...icons, { src: touchIcon, sizes: '180x180', type: 'image/png' }]) {
    const bytes = readFileSync(path.join(dist, icon.src));
    if (icon.type !== 'image/png') continue;
    assert.equal(bytes.subarray(1, 4).toString('latin1'), 'PNG', icon.src);
    assert.equal(bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20), icon.sizes, icon.src);
  }
  const sw = read('sw.js');
  assert.ok(sw.includes(m.buildId));
  assert.ok(!sw.includes('__MOFISH_ASSET_MANIFEST__'));
  assert.ok(!existsSync(path.join(dist, 'cloud/auth.js')));
});

test('isolated test builds refuse existing output, non-test targets and symlinked parents without deleting files', t => {
  const { root, dist } = taskOutput(t);
  mkdirSync(dist);
  const marker = path.join(dist, 'keep.txt');
  writeFileSync(marker, 'retain this existing output');
  assert.throws(() => build(dist), error => error.status === 1 && /EEXIST/.test(String(error.stderr)));
  assert.equal(readFileSync(marker, 'utf8'), 'retain this existing output');
  assert.throws(() => build(path.join(repo, 'dist')), error => error.status === 1 && /Test build output must be a fresh/.test(String(error.stderr)));
  const alias = path.join(root, 'alias');
  symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir'); // only this test-owned directory.
  assert.throws(() => ensureRealContainer(alias), /Build-test container must be a real/,
    'refuse symlink containers before mkdtemp or cleanup registration');
  assert.throws(() => build(path.join(alias, 'asset-build-nested', 'dist')),
    error => error.status === 1 && /Test build parent must be a real/.test(String(error.stderr)));
  assert.equal(readFileSync(marker, 'utf8'), 'retain this existing output');
});
