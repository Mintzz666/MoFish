// 时令：按本机日期与时间给水景一句应景的话。纯计算，不联网、不读位置、不写存档。
const DAY = 86400000;
const TERMS = ['春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑', '白露',
  '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至', '小寒', '大寒', '立春', '雨水', '惊蛰'];

/** 太阳视黄经（度），低精度公式误差约 0.02°，足以判断节气落在哪一天。 */
export function solarLongitude(ms) {
  const d = (ms - Date.UTC(2000, 0, 1, 12)) / DAY;
  const g = (357.529 + 0.98560028 * d) * Math.PI / 180;
  const l = 280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g);
  return ((l % 360) + 360) % 360;
}

/** 当前节气；first 表示今天正是交节的那一天。以当地这一天结束时为准。 */
export function solarTerm(date = new Date()) {
  const end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59).getTime();
  const index = Math.floor(solarLongitude(end) / 15);
  return { name: TERMS[index], first: Math.floor(solarLongitude(end - DAY) / 15) !== index };
}

const PERIODS = [
  { key: 'late', from: 0, name: '深夜' }, { key: 'dawn', from: 5, name: '清晨' }, { key: 'morning', from: 8, name: '上午' },
  { key: 'noon', from: 11, name: '正午' }, { key: 'afternoon', from: 13, name: '午后' }, { key: 'dusk', from: 17, name: '傍晚' },
  { key: 'evening', from: 19, name: '夜晚' }, { key: 'late', from: 23, name: '深夜' }
];
export function dayPeriod(date = new Date()) {
  const hour = date.getHours();
  return PERIODS.filter((p) => hour >= p.from).at(-1);
}

/** 「灯光跟随时间」：傍晚七点关灯，早上六点半亮起。 */
export function isLampOff(date = new Date()) {
  const h = date.getHours() + date.getMinutes() / 60;
  return h >= 19 || h < 6.5;
}

const LINES = {
  dawn: ['第一缕光刚落到沙面', '水草还挂着夜里的气泡', '小鱼醒得比你早一点'],
  morning: ['光很好，适合发一会儿呆', '水面亮晶晶的，看一眼再忙', '它们今天也精神得很'],
  noon: ['歇一歇，看它们游两圈', '光从正上方落下来', '午间的水最透亮'],
  afternoon: ['光斜斜地落进水里', '慢下来，跟着它们游一会儿', '下午的水有点暖'],
  dusk: ['天色收了，水里还亮着', '忙完了，来看看它们', '傍晚的光最软'],
  evening: ['今天辛苦了，歇会儿吧', '夜里的水格外安静', '它们也准备慢下来了'],
  late: ['夜深了，轻一点', '还没睡呀，陪你待一会儿', '水声很轻，早点休息']
};

/** 照片题字用的日期，例如「2026.12.22 · 冬至」。 */
export function dateStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} · ${solarTerm(date).name}`;
}

/** 标题与副标题。同一天同一时段固定，不会每次刷新都换一句。 */
export function sceneCaption(date = new Date()) {
  const term = solarTerm(date), period = dayPeriod(date);
  const lines = LINES[period.key];
  const day = Math.floor((date.getTime() - date.getTimezoneOffset() * 60000) / DAY);
  const line = lines[day % lines.length];
  return { title: `${term.name} · ${period.name}`, line: term.first ? `今日${term.name}，${line}` : line };
}
