import test from 'node:test';
import assert from 'node:assert/strict';
import { PLANT_TYPES, ROCK_TYPES, WOOD_TYPES } from '../web/catalog.js';
import { decorAppearance } from '../web/model.js';
import { createDecorMesh, disposeDecor } from '../web/aquarium/decor.js';
import { createGlassTank } from '../web/aquarium/glass.js';
import { TANK } from '../web/aquarium/scene.js';

test('all 13 aquascape pieces keep a planted base and a single asset-free natural finish', () => {
  const categories = [
    { kind: 'plant', types: PLANT_TYPES },
    { kind: 'rock', types: ROCK_TYPES },
    { kind: 'wood', types: WOOD_TYPES }
  ];
  assert.equal(categories.reduce((sum, category) => sum + category.types.length, 0), 13);

  for (const { kind, types } of categories) {
    for (const type of types) {
      const appearance = decorAppearance(kind, type.id, 0x5eed1234);
      const group = createDecorMesh(appearance, { quality: 'low' });
      try {
        assert.equal(group.children.length, 1, `${kind}/${type.id} uses one mesh`);
        const mesh = group.children[0];
        mesh.geometry.computeBoundingBox();
        const bounds = mesh.geometry.boundingBox;
        assert.ok(Math.abs(bounds.min.y) < 1e-6, `${kind}/${type.id} still meets the sand at y=0`);
        assert.ok(mesh.material.vertexColors, `${kind}/${type.id} retains its layered surface colour`);
        assert.equal(mesh.material.metalness, 0, `${kind}/${type.id} stays organic rather than metallic`);
        assert.ok(mesh.material.roughness >= 0.6, `${kind}/${type.id} keeps a soft, natural highlight`);
        assert.equal(mesh.material.map, null, `${kind}/${type.id} adds no runtime texture`);
        assert.equal(mesh.material.normalMap, null, `${kind}/${type.id} adds no runtime normal asset`);
      } finally {
        disposeDecor(group);
      }
    }
  }
});

test('glass keeps crisp contents and unchanged dimensions as its day/night reflection softens', () => {
  const { group, panels, setNight } = createGlassTank(TANK);
  const pane = panels.find(panel => panel.name === 'front').material[4];
  const edge = panels.find(panel => panel.name === 'front').material[0];
  const bounds = group.children.map(mesh => mesh.geometry.parameters);
  const paneReflection = pane.envMapIntensity;
  const edgeOpacity = edge.opacity;

  assert.equal(pane.transmission, 0, 'contents stay crisp without another glass render pass');
  assert.equal(pane.map, null, 'the pane uses the existing local reflection only');
  assert.equal(pane.opacity, 0.055);
  assert.equal(edge.opacity, 0.39);
  assert.ok(panels.length === 5, 'the tank remains open at the top');

  setNight(1);
  assert.ok(pane.envMapIntensity < paneReflection);
  assert.ok(edge.opacity > edgeOpacity * 0.8, 'night keeps the cut-glass edge visible');
  assert.deepEqual(group.children.map(mesh => mesh.geometry.parameters), bounds);
  setNight(0);
  assert.equal(pane.envMapIntensity, paneReflection);
});
