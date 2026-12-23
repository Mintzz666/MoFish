import test from 'node:test';
import assert from 'node:assert/strict';
import { rendererArgs, usesGpu } from './helpers/chrome-renderer.mjs';

const angle = (args) => args.find((arg) => arg.startsWith('--use-angle='));

test('browser tests render on the CPU unless this machine opts in', () => {
  for (const [env, platform] of [[{}, 'win32'], [{}, 'darwin'], [{}, 'linux'], [{ MOFISH_TEST_RENDERER: 'gpu' }, 'darwin'],
    [{ MOFISH_TEST_RENDERER: 'gpu' }, 'linux'], [{ MOFISH_TEST_RENDERER: 'cpu' }, 'win32'], [{ MOFISH_TEST_RENDERER: '1' }, 'win32']]) {
    assert.equal(usesGpu({ env, platform }), false, `${platform} ${JSON.stringify(env)}`);
    assert.equal(angle(rendererArgs({ env, platform })), '--use-angle=swiftshader');
  }
  assert.ok(rendererArgs({ env: {}, platform: 'linux', disableGpu: true }).includes('--disable-gpu'));
});

test('a Windows machine that opts in draws on its graphics card', () => {
  const args = rendererArgs({ env: { MOFISH_TEST_RENDERER: 'gpu' }, platform: 'win32', disableGpu: true });
  assert.equal(angle(args), '--use-angle=d3d11');
  assert.ok(!args.includes('--disable-gpu') && !args.some((arg) => /swiftshader/.test(arg)));
});
