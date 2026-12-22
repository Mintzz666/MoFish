// Offline guest copy for opening directly from Finder. No .env, deployment
// configuration, saved state or application server is used by this build.
import { build } from 'esbuild';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = name => readFile(new URL(name, root), 'utf8');
const {version} = JSON.parse(await read('package.json'));
const result = await build({
  absWorkingDir: fileURLToPath(root), entryPoints: ['web/app.js'],
  bundle: true, write: false, format: 'esm', platform: 'browser',
  legalComments: 'inline', minify: true, target: 'es2022',
  define: {__MOFISH_VERSION__:JSON.stringify(version), __MOFISH_SOURCE_SHA__:JSON.stringify('offline')}
});
if(result.outputFiles.length!==1)throw Error('Unexpected external bundles');
const head = await read('web/index.html');
const css = await read('web/sharing.css')+'\n'+await read('web/style.css');
const icon = Buffer.from(await read('web/icon.svg')).toString('base64');
const credits = (await read('web/THIRD-PARTY-NOTICES.txt')).replaceAll('&','&amp;').replaceAll('<','&lt;');
const html = head
  .replace(/<link rel="stylesheet" href="sharing.css">[\s\S]*?<\/head>/,
    () => '<link rel="icon" href="data:image/svg+xml;base64,'+icon+'"><style>'+css+'</style></head>')
  .replace('class="brand" href="./"', 'class="brand" href="#aquarium"')
  .replace('id="account-button"', 'id="account-button" hidden')
  .replace('本地保存 · 可选云同步', '本机体验版 · 可离线打开')
  .replace('<script src="config.js"></script>', () => '<template id="notices">'+credits+'</template>')
  .replace('<script type="module" src="app.js"></script>', () =>
    '<script type="module">globalThis.__MOFISH_CONFIG__={};\n'+result.outputFiles[0].text+'\n</script>');
if (/<script[^>]*\bsrc=|<link rel="stylesheet"/.test(html) || html.match(/<\/script>/gi)?.length!==1)
  throw Error('Portable output still has external assets or unexpected scripts');
const directory = new URL('.local/', root);
await mkdir(directory, { recursive:true });
const dest = new URL('MoFish.html', directory);
const temp = new URL('MoFish-'+process.pid+'.tmp', directory);
await writeFile(temp, html, { flag:'wx' });
await rename(temp, dest);
console.log('MoFish '+version+' · portable offline copy · '+Buffer.byteLength(html)+' bytes');
