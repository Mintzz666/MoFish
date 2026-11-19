import test from 'node:test';
import assert from 'node:assert/strict';
import { describeGrowthJournal, renderGrowthJournal } from '../web/ui/growth-journal.js';
import { STAGES } from '../web/model.js';
import { FISH_TYPES } from '../web/catalog.js';

for (const [growth, index] of [[0, 0], [0.149999, 0], [0.15, 1], [0.399999, 1], [0.4, 2], [0.699999, 2], [0.7, 3], [1, 3]]) {
  test(`growth journal reflects the existing stage threshold at ${growth}`, () => {
    const fish = { id: 'fish', species: 'mint', growth, meals: 7, name: '小青' };
    const before = JSON.stringify(fish);
    const info = describeGrowthJournal(fish);
    assert.equal(info.stageName, STAGES[index].name);
    assert.equal(info.percent, Math.round(growth * 100));
    assert.deepEqual(info.milestones.map(item => item.state), STAGES.map((_, i) => i < index ? 'complete' : i === index ? 'current' : 'upcoming'));
    assert.equal(info.milestones.filter(item => item.state === 'current').length, 1);
    assert.equal(JSON.stringify(fish), before, 'presentation must not grant growth or invent history');
    assert.ok(info.chapter.length > 8);
  });
}

test('all species use their existing catalog personality without adding save fields', () => {
  for (const type of FISH_TYPES) {
    const fish = Object.freeze({ species: type.id, growth: 0.5 });
    assert.equal(describeGrowthJournal(fish).personality, type.note);
  }
  const fallback = describeGrowthJournal({ species: '<invalid>', growth: NaN });
  assert.equal(fallback.personality, FISH_TYPES[0].note);
  assert.equal(fallback.percent, 0);
  assert.equal(describeGrowthJournal({ growth: 2 }).percent, 100);
  assert.equal(describeGrowthJournal({ growth: -1 }).percent, 0);
});

class Node {
  constructor(stage) { this.dataset = { stage }; this.attributes = {}; this.textContent = ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
}

test('journal renders truthful accessible milestones and progress, then updates on fish selection', () => {
  const items = STAGES.map(stage => new Node(stage.key));
  const list = { querySelectorAll: () => items };
  const nodes = new Map(['detail-personality', 'detail-chapter', 'detail-growth-track'].map(id => [id, new Node()]));
  nodes.set('detail-stages', list);
  const doc = { getElementById: id => nodes.get(id) || null };
  const fish = Object.freeze({ name: '<小鱼>', growth: 0.4, species: 'moon' });
  renderGrowthJournal(doc, fish);
  assert.equal(items[2].attributes['aria-current'], 'step');
  assert.equal(items[0].attributes['aria-current'], 'false');
  assert.match(items[2].attributes['aria-label'], /亚成年期，正在这里/);
  assert.match(items[3].attributes['aria-label'], /还在前方/);
  const track = nodes.get('detail-growth-track');
  assert.equal(track.attributes['aria-valuenow'], '40');
  assert.equal(track.attributes['aria-valuetext'], '40%，亚成年期');
  assert.equal(track.attributes['aria-label'], '<小鱼>的总体成长', 'fish names are assigned as text attributes, not markup');
  assert.equal(nodes.get('detail-personality').textContent, FISH_TYPES.find(type => type.id === 'moon').note);
  renderGrowthJournal(doc, { name: '团团', species: 'puff', growth: 0 });
  assert.equal(items[0].attributes['aria-current'], 'step');
  assert.equal(items[2].dataset.state, 'upcoming', 'old fish stage must not remain selected');
  assert.equal(track.attributes['aria-valuenow'], '0');
  renderGrowthJournal(doc, { name: '团团', species: 'puff', growth: 1 });
  assert.equal(items[3].attributes['aria-current'], 'step');
  assert.match(nodes.get('detail-chapter').textContent, /不必打卡/);
});

test('journal presentation tolerates missing optional nodes without creating or replacing DOM', () => {
  assert.doesNotThrow(() => renderGrowthJournal({ getElementById: () => null }, { growth: 0.1 }));
});
