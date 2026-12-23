import test from 'node:test';
import assert from 'node:assert/strict';
import { FISH_TYPES } from '../web/catalog.js';
import { fishAppearance } from '../web/model.js';
import { createFishMesh, disposeFish } from '../web/aquarium/fish.js';
import { renderFishArtwork } from '../web/ui/fish-art.js';

function fixture(species, growth = 0.9, seed = 981) {
  return { id: 'pixel-art-fixture', species, growth, look: { seed, v: 1 } };
}

function filledCellCount(svg, color) {
  return [...svg.matchAll(new RegExp(`<path d="([^"]+)" fill="${color}"\\/>`, 'g'))]
    .reduce((sum, match) => sum + [...match[1].matchAll(/M/g)].length, 0);
}

test('all nine card fish use deterministic crisp voxel silhouettes with distinct bodies', () => {
  const bodyPaths = new Set();
  for (const type of FISH_TYPES) {
    const fish = Object.freeze(fixture(type.id));
    const svg = renderFishArtwork(fish);
    assert.equal(svg, renderFishArtwork(fish), `${type.id} stays deterministic`);
    assert.match(svg, /shape-rendering="crispEdges"/);
    assert.doesNotMatch(svg, /NaN|Infinity|<script|onload/);
    assert.match(svg, /M[-\d.]+ [-\d.]+h3\.6v3\.6h-3\.6Z/);
    bodyPaths.add([...svg.matchAll(/ d="([^"]+)"/g)][2][1]);
  }
  assert.equal(bodyPaths.size, FISH_TYPES.length);
});

test('every card fish keeps a small dark eye with a glint, at every stage', () => {
  for (const type of FISH_TYPES) for (const growth of [0.02, 0.4, 0.9]) {
    const svg = renderFishArtwork(fixture(type.id, growth)), cells = filledCellCount(svg, '#16201f');
    assert.ok(cells >= 1 && cells <= 4, `${type.id} ${growth}: ${cells} dark cells`);
    assert.match(svg, /fill="#fffdf3"/);
  }
});

test('the 3D eye is dark on both sides of the head and never wider than a third of it', () => {
  for (const type of FISH_TYPES) {
    const mesh = createFishMesh(type, fishAppearance(fixture(type.id, 0.9)), 0.9, 'high');
    try {
      const { position, color } = mesh.children[0].geometry.attributes, sides = { left: [], right: [] };
      for (let i = 0; i < position.count; i += 1) {
        if (position.getX(i) > 0.1 && color.getX(i) < 0.02 && color.getY(i) < 0.02 && color.getZ(i) < 0.02) sides[position.getZ(i) > 0 ? 'right' : 'left'].push(position.getX(i));
      }
      for (const side of Object.values(sides)) {
        assert.ok(side.length >= 4, `${type.id} has an eye on each side`);
        assert.ok(Math.max(...side) - Math.min(...side) < 0.17, `${type.id} keeps a small eye`);
      }
    } finally { disposeFish(mesh); }
  }
});

test('voxel shading and fin highlights stay rich without extra mesh materials', () => {
  for (const type of FISH_TYPES) {
    const fish = fixture(type.id, 0.02);
    const mesh = createFishMesh(type, fishAppearance(fish), fish.growth, 'high');
    try {
      const colors = mesh.children[0].geometry.attributes.color.array;
      const distinct = new Set();
      for (let i = 0; i < colors.length; i += 3) {
        distinct.add(`${Math.round(colors[i] * 100)},${Math.round(colors[i + 1] * 100)},${Math.round(colors[i + 2] * 100)}`);
      }
      assert.ok(distinct.size >= 16, `${type.id} has readable face and pattern contrast`);
      assert.equal(mesh.userData.materials.length, 2, `${type.id} keeps shared body/fin materials`);
      assert.ok(mesh.userData.geometries.length <= 5, `${type.id} keeps mesh count bounded`);
      assert.ok(mesh.userData.tailPivot && mesh.userData.pectoralL && mesh.userData.pectoralR);
    } finally {
      disposeFish(mesh);
    }
  }
});

