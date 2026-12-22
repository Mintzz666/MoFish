// Read-only presentation: no rewards, feeding quotas, history fabrication or save changes.
import { STAGES, stageOf } from '../model.js';
import { FISH_TYPE_BY_ID } from '../catalog.js';

const CHAPTERS = Object.freeze([
  '初见这片水。小小的尾巴，也有自己的节奏。',
  '开始自在巡游，轮廓和花纹也在一点点舒展。',
  '正慢慢长成自己的样子。不着急，再游一会儿。',
  '已经长大，陪伴还在继续。不必打卡，自在就好。'
]);

export function describeGrowthJournal(fish) {
  const growth = Number.isFinite(fish?.growth) ? Math.max(0, Math.min(1, fish.growth)) : 0;
  const stage = stageOf(growth);
  const type = FISH_TYPE_BY_ID[fish?.species] || FISH_TYPE_BY_ID.sunset;
  return {
    stageName: stage.name,
    percent: Math.round(growth * 100),
    personality: type.note,
    chapter: CHAPTERS[stage.index],
    milestones: STAGES.map((item, index) => ({
      key: item.key,
      name: item.name,
      state: index < stage.index ? 'complete' : index === stage.index ? 'current' : 'upcoming'
    }))
  };
}

export function renderGrowthJournal(doc, fish, note = '') {
  const info = describeGrowthJournal(fish);
  if (note) info.personality += ' · ' + note;
  for (const [id, text] of [['detail-personality', info.personality], ['detail-chapter', info.chapter]]) {
    const node = doc.getElementById(id);
    if (node && node.textContent !== text) node.textContent = text;
  }
  const track = doc.getElementById('detail-growth-track');
  if (track) {
    track.setAttribute('aria-valuenow', String(info.percent));
    track.setAttribute('aria-valuetext', `${info.percent}%，${info.stageName}`);
    track.setAttribute('aria-label', `${fish?.name || '小鱼'}的总体成长`);
  }
  const list = doc.getElementById('detail-stages');
  if (list) {
    for (const node of list.querySelectorAll('[data-stage]')) {
      const milestone = info.milestones.find(item => item.key === node.dataset.stage);
      if (!milestone) continue;
      node.dataset.state = milestone.state;
      node.setAttribute('aria-current', milestone.state === 'current' ? 'step' : 'false');
      const status = { complete: '已走过', current: '正在这里', upcoming: '还在前方' }[milestone.state];
      node.setAttribute('aria-label', `${milestone.name}，${status}`);
    }
  }
  return info;
}
