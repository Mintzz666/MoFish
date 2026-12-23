// Offline guest copy for opening directly from Finder. No .env, deployment
// configuration, saved state or application server is used by this build.
import { build } from 'esbuild';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = name => readFile(new URL(name, root), 'utf8');
/** 换掉页面里的一处。页面改了结构而这里没跟上时直接停下，不产出坏的离线版。 */
function swap(text, from, to) {
  if (!text.includes(from)) throw Error('Page no longer contains: ' + from);
  return text.replace(from, () => to);
}
const {version} = JSON.parse(await read('package.json'));
const result = await build({
  absWorkingDir: fileURLToPath(root), entryPoints: ['web/app.js'],
  bundle: true, write: false, format: 'esm', platform: 'browser',
  legalComments: 'inline', minify: true, target: 'es2022',
  define: {__MOFISH_VERSION__:JSON.stringify(version), __MOFISH_SOURCE_SHA__:JSON.stringify('offline')}
});
if(result.outputFiles.length!==1)throw Error('Unexpected external bundles');
const css = await read('web/style.css')+'\n'+await read('web/sharing.css');
const icon = Buffer.from(await read('web/icon.svg')).toString('base64');
const credits = (await read('web/THIRD-PARTY-NOTICES.txt')).replaceAll('&','&amp;').replaceAll('<','&lt;');
// 图标、清单和样式都改成写在页面里；离线版没有账号入口。
let html = (await read('web/index.html')).replace(/<link rel="(?:icon|apple-touch-icon|manifest|stylesheet)"[^>]*>\n?/g, '');
html = swap(html, '</head>', '<link rel="icon" href="data:image/svg+xml;base64,'+icon+'">\n<style>'+css+'</style>\n</head>');
html = swap(html, 'id="account-button"', 'id="account-button" hidden');
html = swap(html, '<script src="config.js"></script>', '<template id="notices">'+credits+'</template>');
html = swap(html, '<script type="module" src="app.js"></script>',
  '<script type="module">globalThis.__MOFISH_CONFIG__={};\n'+result.outputFiles[0].text+'\n</script>');
const page = html.slice(0, html.indexOf('<script type="module">'));
if (/<(?:script|link|img)\b[^>]*\b(?:src|href)="(?!data:|#)/.test(page) || html.match(/<\/script>/gi)?.length!==1)
  throw Error('Portable output still has external assets or unexpected scripts');
const directory = new URL('.local/', root);
await mkdir(directory, { recursive:true });
const dest = new URL('MoFish.html', directory);
const temp = new URL('MoFish-'+process.pid+'.tmp', directory);
await writeFile(temp, html, { flag:'wx' });
await rename(temp, dest);
console.log('MoFish '+version+' · portable offline copy · '+Buffer.byteLength(html)+' bytes');
