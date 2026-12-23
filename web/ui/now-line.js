// 「此刻」：把水里真正在发生的事写成一句话。只读渲染器报告的状态，不虚构、不奖励、不写存档。
import { DECOR_KINDS } from '../catalog.js';

const nameOf = (spot) => DECOR_KINDS[spot.kind]?.types.find((t) => t.id === spot.type)?.name || DECOR_KINDS[spot.kind]?.name || '造景';

/** 单条鱼此刻的描述与「值得说」的程度；没什么特别时返回 null。 */
export function describeMoment(moment, fishById, { night = false } = {}) {
  const fish = fishById.get(moment.id);
  if (!fish) return null;
  const { name, species } = fish;
  const say = (weight, text) => ({ id: moment.id, key: `${moment.id}:${moment.mood}:${moment.spot?.type || moment.buddyId || ''}`, weight, text });
  if (moment.mood === 'chase') return say(6, `${name}发现吃的了`);
  if (moment.mood === 'glance' && moment.settled) return say(8, `${name}游到玻璃前，正看着你`);
  if (moment.mood === 'follow' && moment.settled) {
    const buddy = fishById.get(moment.buddyId);
    return buddy ? say(5, `${name}跟在${buddy.name}身后游`) : null;
  }
  if (moment.mood === 'rest' && moment.settled) {
    if (night) return say(4, moment.spot ? `${name}挨着${nameOf(moment.spot)}睡着了` : `${name}停在水底，睡着了`);
    return say(4, moment.spot ? `${name}靠着${nameOf(moment.spot)}歇一会儿` : `${name}停下来歇一会儿`);
  }
  if (moment.mood === 'graze' && moment.settled && moment.spot) {
    return say(5, species === 'whisker' ? `${name}在${nameOf(moment.spot)}边翻找着什么` : `${name}在轻轻啄${nameOf(moment.spot)}`);
  }
  if (moment.mood === 'cruise') {
    if (night && species === 'whisker') return say(3, `别的鱼慢下来了，${name}还在巡夜`);
    if (moment.speed > 0.62) return say(3, `${name}一口气横穿了整个水面`);
    if (moment.height > 0.68) return say(2, `${name}贴着水面散步`);
    if (moment.height < 0.24) return say(2, `${name}贴着沙面巡游`);
    return say(1, night ? `${name}在月光里静静游着` : `${name}正在水里四处逛逛`);
  }
  return null;
}

/** 从所有鱼里挑一句：优先少见的事，避免连着说同一条鱼或同一件事。 */
export function pickMoment(moments, fishList, { night = false, recent = [], random = Math.random } = {}) {
  const fishById = new Map(fishList.map((fish) => [fish.id, fish]));
  const lines = moments.map((m) => describeMoment(m, fishById, { night })).filter(Boolean)
    .map((line) => ({
      ...line,
      score: line.weight + random() * 1.5 - (recent.includes(line.key) ? 6 : 0) - (recent.at(-1)?.startsWith(`${line.id}:`) ? 1.5 : 0)
    }));
  lines.sort((a, b) => b.score - a.score);
  return lines[0] || null;
}

/** 每隔几秒轻轻换一句；画面不可见或正忙别的时不更新。 */
export function createNowLine({ node, getMoments, getFish, getNight, isQuiet, intervalMs = 7000, setTimer = setInterval, clearTimer = clearInterval }) {
  const recent = [];
  let current = '';
  function tick() {
    if (isQuiet?.()) return current;
    const line = pickMoment(getMoments() || [], getFish(), { night: getNight(), recent });
    const text = line?.text || (getNight() ? '水里很安静' : '小鱼们自在地游着');
    if (line) { recent.push(line.key); if (recent.length > 5) recent.shift(); }
    if (text !== current) {
      current = text;
      node.textContent = text;
      // 重新触发一次淡入；用户开启「减少动态效果」时由样式关闭
      node.classList?.remove('is-new'); void node.offsetWidth; node.classList?.add('is-new');
    }
    return current;
  }
  const timer = setTimer(tick, intervalMs);
  return { tick, stop: () => clearTimer(timer), get text() { return current; } };
}
