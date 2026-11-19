import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const app = fs.readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const showUpdate = app.slice(app.indexOf('function showUpdate() {'), app.indexOf("if ('serviceWorker' in navigator) {", app.indexOf('function showUpdate() {')));
const controllerChange = app.match(/navigator\.serviceWorker\.addEventListener\('controllerchange', \(\) => \{([\s\S]*?)\n  \}\);/)[1];
function fixture({ controller = null, waiting = null, requested = false } = {}) {
  const nodes = { 'update-banner': { hidden: true }, 'update-copy': { textContent: '' } };
  const context = vm.createContext({
    $: id => nodes[id], navigator: { serviceWorker: { controller } },
    serviceWorkerRegistration: { waiting }, updateAvailable: false,
    updateRequested: requested, reports: 0, reloads: 0,
    reportBuild: () => { context.reports += 1; },
    location: { reload: () => { context.reloads += 1; } }
  });
  vm.runInContext(showUpdate + '\nfunction onControllerChange(){' + controllerChange + '\n}', context);
  return { context, nodes, show: () => vm.runInContext('showUpdate()', context), change: () => vm.runInContext('onControllerChange()', context) };
}

test('first install with a transient waiting worker is not advertised as an available update', () => {
  const f = fixture({ waiting: { state: 'installed' } });
  f.show();
  assert.equal(f.context.updateAvailable, false);
  assert.equal(f.nodes['update-banner'].hidden, true);
});

test('an existing controlled page still offers a real waiting update', () => {
  const f = fixture({ controller: {}, waiting: { state: 'installed' } });
  f.show();
  assert.equal(f.context.updateAvailable, true);
  assert.equal(f.nodes['update-banner'].hidden, false);
  assert.match(f.nodes['update-copy'].textContent, /当前改动保存后/);
});

test('activation reconciles a stale update banner without automatically reloading an old tab', () => {
  const f = fixture({ controller: {}, waiting: { state: 'installed' } });
  f.show();
  f.context.serviceWorkerRegistration.waiting = null;
  f.change();
  assert.equal(f.context.updateAvailable, false);
  assert.equal(f.nodes['update-banner'].hidden, true);
  assert.equal(f.context.reports, 1);
  assert.equal(f.context.reloads, 0);
});

test('an explicitly requested update still reloads after controller change', () => {
  const f = fixture({ controller: {}, requested: true });
  f.change();
  assert.equal(f.context.reports, 1);
  assert.equal(f.context.reloads, 1);
});
