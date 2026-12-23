// 成长足迹：把「长大了」这件事记下来。只写真实发生过的变化，只存本机，不进入存档或云端。
import { STAGES, ageDays, stageOf } from './model.js';

export const FOOTPRINTS_KEY = 'mofish.footprints';
const KEEP = 80; // 最多记住多少条鱼，超出时丢掉最久没更新的
const DAYS = [7, 30, 50, 100, 200, 365];

function read(storage) {
  try {
    const value = JSON.parse(storage?.getItem(FOOTPRINTS_KEY) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/**
 * 对比每条鱼上次与这次的阶段。首次见到的鱼只登记、不庆祝，
 * 所以升级到新版本、换设备或导入旧档时，不会把以前的成长当成刚刚发生。
 */
export function createFootprints(storage, now = () => Date.now()) {
  let book = read(storage);
  const save = () => {
    const ids = Object.keys(book);
    if (ids.length > KEEP) {
      ids.sort((a, b) => (book[a].seen || 0) - (book[b].seen || 0)).slice(0, ids.length - KEEP).forEach((id) => { delete book[id]; });
    }
    try { storage?.setItem(FOOTPRINTS_KEY, JSON.stringify(book)); return true; } catch { return false; }
  };
  return {
    /** 返回这次新长大的鱼：[{ fish, stage }]。 */
    observe(fishList) {
      const grown = [];
      let changed = false;
      for (const fish of fishList) {
        const stage = stageOf(fish.growth);
        const entry = book[fish.id];
        if (!entry || !Number.isInteger(entry.stage)) { book[fish.id] = { stage: stage.index, at: {}, seen: now() }; changed = true; continue; }
        if (stage.index > entry.stage) {
          entry.at = { ...entry.at, [stage.key]: now() };
          grown.push({ fish, stage });
          entry.stage = stage.index; entry.seen = now(); changed = true;
        } else if (stage.index < entry.stage) { // 采用了更早的云端存档或导入旧档：跟着回退，不庆祝也不留错误日期
          for (const later of STAGES.slice(stage.index + 1)) delete entry.at?.[later.key];
          entry.stage = stage.index; entry.seen = now(); changed = true;
        }
      }
      if (changed) save();
      return grown;
    },
    /** 某条鱼进入各阶段的日期；没有亲眼见到的留空，不推测。 */
    datesOf(id) { return { ...(book[id]?.at || {}) }; }
  };
}

/** 今天是不是某条鱼来到鱼缸的纪念日。 */
export function anniversaries(fishList, now = Date.now()) {
  return fishList
    .map((fish) => ({ fish, day: Math.floor(ageDays(fish.born, now)) + 1 }))
    .filter(({ day }) => DAYS.includes(day) || (day > 365 && day % 365 === 0));
}

const BOND = [
  { min: 0, text: '还有点认生，先远远看着你。' },
  { min: 4, text: '开始记得你了，偶尔会游近一点。' },
  { min: 15, text: '和你熟起来了，会到玻璃前看看你。' },
  { min: 40, text: '认得你了，你一来它就想凑过来。' },
  { min: 100, text: '老朋友了，你在的时候它最自在。' }
];
/** 亲近程度只由真实吃到的口数推导；与它游到玻璃前的频率一致，不是另一套数值。 */
export function describeBond(meals) {
  const n = Number.isFinite(meals) ? meals : 0;
  return BOND.filter((b) => n >= b.min).at(-1).text;
}
