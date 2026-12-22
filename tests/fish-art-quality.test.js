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

test('juvenile cards keep a larger high-contrast eye on narrow fish', () => {
  const juvenile = renderFishArtwork(fixture('mint', 0.02));
  const adult = renderFishArtwork(fixture('mint', 0.9));
  assert.ok(filledCellCount(juvenile, '#10191e') >= 2);
  assert.ok(filledCellCount(juvenile, '#10191e') > filledCellCount(adult, '#10191e'));
  assert.match(juvenile, /fill="#fffdf3"/);
});

test('juvenile 3D fish retain a wider dark eye cluster on a slender body', () => {
  const type = FISH_TYPES.find(item => item.id === 'mint');
  const base = fishAppearance(fixture('mint', 0.9));
  const adultAppearance = { ...base, props: { ...base.props, head: 1, fin: 1, eye: 1 } };
  const juvenileAppearance = { ...base, props: { ...base.props, head: 1, fin: 1, eye: 1.25 } };
  const countDarkHeadVertices = mesh => {
    const { position, color } = mesh.children[0].geometry.attributes;
    let count = 0;
    for (let i = 0; i < position.count; i += 1) {
      const x = position.getX(i), y = position.getY(i);
      if (x > 0.1 && x < 0.44 && Math.abs(y) < 0.18 && color.getX(i) < 0.02 && color.getY(i) < 0.02 && color.getZ(i) < 0.025) count += 1;
    }
    return count;
  };
  const adult = createFishMesh(type, adultAppearance, 0.9, 'high');
  const juvenile = createFishMesh(type, juvenileAppearance, 0.02, 'high');
  try {
    assert.ok(countDarkHeadVertices(juvenile) > countDarkHeadVertices(adult));
  } finally {
    disposeFish(adult);
    disposeFish(juvenile);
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

