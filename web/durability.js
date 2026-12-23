// 这份存档能在浏览器里放多久？只回答「该怎么提醒」，不读也不改存档。
//
// 苹果设备的浏览器大约一周没打开网页，就可能清掉它的本机数据；添加到主屏幕后不受此限制，
// 但主屏幕版与浏览器各存各的，直接添加会看到一缸新鱼，所以必须提醒先导出或登录。
// 其它浏览器在空间紧张时也会清理，除非它答应「持久保存」。
export function isAppleBrowser({ userAgent = '', maxTouchPoints = 0 } = {}) {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  if (!/Macintosh/.test(userAgent)) return false;
  return maxTouchPoints > 1 || (/Safari\//.test(userAgent) && !/Chrome|Chromium|Edg|OPR|Firefox/.test(userAgent)); // iPad 会自称 Macintosh
}

/** request=true 时顺便请浏览器长期保留；部分浏览器会弹窗询问，所以只在用户打开存档面板时才请求。 */
export async function readDurability({ request = false, nav = globalThis.navigator, media = globalThis.matchMedia } = {}) {
  let persisted = false;
  try {
    persisted = Boolean(await nav?.storage?.persisted?.());
    if (!persisted && request) persisted = Boolean(await nav?.storage?.persist?.());
  } catch { /* 不支持或被拒绝都按「没有答应」处理 */ }
  let standalone = nav?.standalone === true;
  try { standalone ||= media?.('(display-mode: standalone)')?.matches === true; } catch { /* 旧浏览器 */ }
  const apple = isAppleBrowser(nav);
  return { persisted, apple, standalone, safe: standalone || (persisted && !apple) };
}

export function describeDurability({ cloud = false, persisted = false, apple = false, standalone = false } = {}) {
  if (cloud) return '云端也有一份。换设备登录同一个账号，就能接着养。';
  if (apple && !standalone) return '苹果设备的浏览器如果一周左右没打开 MoFish，可能会清掉网页里的存档。最省心的办法是登录账号；也可以先导出存档，把 MoFish 添加到主屏幕，再从主屏幕打开并导入。两边的鱼缸是分开保存的。';
  if (persisted || standalone) return '这台设备会长期保留这份存档。换设备或清理浏览器数据之前，记得先导出。';
  return '设备空间紧张时，浏览器可能会清理很久没打开的网页。想长久留住小鱼，可以登录账号，或隔段时间导出一份。';
}
