// 构建：把 web/ 原样复制到 dist/，并在配置了环境变量时把云端公开凭据写进 dist/config.js。
//
// 安全边界（构建期最后一道闸）：
// - 只接受 Supabase 项目 URL 与 anon / sb_publishable_ 公开 key；
// - 检测到 service_role JWT 或 sb_secret_ 前缀时直接让构建失败，避免管理密钥被打进前端；
// - 校验逻辑与运行时共用 web/cloud/config.js，不做两套判断。

import { cp, rm, mkdir, writeFile, readFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readCloudConfig, classifyKey } from './web/cloud/config.js';
import { build, transform } from 'esbuild';
import { loadEnvFile } from 'node:process';

try { loadEnvFile(new URL('./.env', import.meta.url)); }
catch (error) { if (error.code !== 'ENOENT') throw error; }

const url = (process.env.MOFISH_SUPABASE_URL || '').trim();
const anonKey = (process.env.MOFISH_SUPABASE_ANON_KEY || '').trim();

function configModule(values) {
  // 运行时配置：app.js 是打包产物，不能把 config.js 静态内联进去，否则部署时改配置无效。
  return `// 由 build.mjs 在构建时生成，请勿手工修改。
// 这里只允许出现项目 URL 与公开 key；service_role / secret 等管理密钥永不进入前端。
globalThis.__MOFISH_CONFIG__ = ${JSON.stringify(values, null, 2)};
`;
}

// 先校验，再动 dist/：配置有问题时直接失败，不能把上一次可用的产物删掉。
let resolved = null;
if (url || anonKey) {
  const keyKind = classifyKey(anonKey);
  if (keyKind === 'secret') {
    console.error('✖ 构建中止：MOFISH_SUPABASE_ANON_KEY 看起来是 service_role / secret key。');
    console.error('  这类密钥拥有绕过 RLS 的权限，绝不能出现在网页里。请改用 anon 或 sb_publishable_ key。');
    process.exit(1);
  }

  const config = readCloudConfig({ supabaseUrl: url, supabaseAnonKey: anonKey });
  if (config.mode === 'blocked') {
    console.error('✖ 构建中止：云端配置未通过校验。');
    for (const problem of config.problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  resolved = { config, keyKind };
}

// Tests get a fresh, project-local output so they cannot replace a running preview.
// Alternate output is deliberately not a general-purpose recursive-delete option.
const outputDir = path.resolve(process.env.MOFISH_TEST_BUILD_DIR || 'dist');
const displayDir = path.relative(process.cwd(), outputDir).split(path.sep).join('/');
const outputFile = name => path.join(outputDir, name);
if (process.env.MOFISH_TEST_BUILD_DIR) {
  if (!/^\.local\/(?:[\w.-]+\/)*asset-build-[\w-]+\/dist$/.test(displayDir)) {
    throw new Error('Test build output must be a fresh .local/.../asset-build-*/dist directory');
  }
  let parent = process.cwd();
  for (const part of displayDir.split('/').slice(0, -1)) {
    parent = path.join(parent, part);
    const info = await lstat(parent); // lstat never follows a parent symlink outside the project.
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Test build parent must be a real project-local directory');
  }
  await mkdir(outputDir); // EEXIST is intentional: never remove or replace alternate output.
} else {
  if (displayDir !== 'dist') throw new Error('Unexpected default build target');
  await rm(outputDir, { recursive: true, force: true });
  await mkdir(outputDir, { recursive: true });
}
// 只复制真正需要发布的静态文件；JS 由 esbuild 打包（含 three 与认证 SDK），不再暴露源码模块。
const STATIC_FILES = ['index.html', 'style.css', 'sharing.css', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'manifest.webmanifest', '_headers', 'sw.js', 'config.js', 'THIRD-PARTY-NOTICES.txt'];
for (const file of STATIC_FILES) {
  await cp(`web/${file}`, outputFile(file));
}
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim();
// Include content in the build identity, including uncommitted development previews.
const result = await build({
  entryPoints: ['web/app.js'],
  outdir: outputFile('assets'),
  entryNames: '[name]-[hash]',
  chunkNames: '[name]-[hash]',
  splitting: true,
  metafile: true,
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: ['es2022'],
  minify: true,
  legalComments: 'none',
  loader: { '.glsl': 'text' },
  define: { __MOFISH_VERSION__: JSON.stringify(pkg.version), __MOFISH_SOURCE_SHA__: JSON.stringify(sourceSha) }
});

if (resolved) {
  await writeFile(outputFile('config.js'), configModule({
    ...(process.env.MOFISH_PHASE === 'c' ? { phase: 'c' } : {}),
    supabaseUrl: resolved.config.url,
    supabaseAnonKey: resolved.config.anonKey
  }));
  console.log(`Built static aquarium in ${displayDir}/ · 云同步已启用（项目 ${resolved.config.projectRef || resolved.config.url}，key 类型 ${resolved.keyKind}）`);
  console.log('提示：公开 key 会出现在前端属预期行为，数据边界由数据库 RLS 保证。');
} else {
  console.log(`Built static aquarium in ${displayDir}/ · 未配置云同步（config.js 为空，游客模式）`);
  console.log('如需启用：设置 MOFISH_SUPABASE_URL 与 MOFISH_SUPABASE_ANON_KEY 后重新构建（见 docs/CLOUD-SETUP.md）。');
}

const outputs = result.metafile.outputs;
const entry = Object.keys(outputs).find(name => outputs[name].entryPoint === 'web/app.js');
const relative = name => path.relative(outputDir, path.resolve(name)).split(path.sep).join('/');
const initial = new Set();
function collect(name) {
  if (initial.has(name)) return;
  initial.add(name);
  for (const item of outputs[name]?.imports || []) if (item.kind !== 'dynamic-import') collect(item.path);
}
collect(entry);
let html = await readFile(outputFile('index.html'), 'utf8');
html = html.replace('src="app.js"', `src="${relative(entry)}"`);
const styles = [];
for (const name of ['style.css','sharing.css']) {
  const bytes = await readFile(outputFile(name));
  const parsed = await transform(bytes.toString(), {loader:'css',logLevel:'silent'});
  if (parsed.warnings.length) throw new Error(`${name}: ${parsed.warnings.map(w => w.text).join('; ')}`);
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0,12);
  const hashed = `assets/${name.replace('.css', '')}-${hash}.css`;
  await writeFile(outputFile(hashed), bytes);
  html = html.replace(`href="${name}"`, `href="${hashed}"`);
  styles.push(hashed);
}
await writeFile(outputFile('index.html'), html);
// A tiny compatibility entry; pages always reference the content-addressed entry.
await writeFile(outputFile('app.js'), `import './${relative(entry)}';\n`);
const shell = ['index.html','config.js','icon.svg','manifest.webmanifest',...styles,...[...initial].map(relative)];
const lazy = Object.keys(outputs).filter(name => !initial.has(name)).map(relative);
const hashes = Object.fromEntries(await Promise.all([...shell,...lazy].map(async name => [name,createHash('sha256').update(await readFile(outputFile(name))).digest('hex')])));
const swTemplate = await readFile('web/sw.js','utf8');
const buildId = createHash('sha256').update(JSON.stringify(hashes)).update(swTemplate).digest('hex').slice(0,16);
const manifest = {version:pkg.version,buildId,sourceSha,entry:relative(entry),shell,lazy,hashes};
await writeFile(outputFile('asset-manifest.json'), JSON.stringify(manifest,null,2)+'\n');
const sw = swTemplate.replace('__MOFISH_ASSET_MANIFEST__', JSON.stringify(manifest));
await writeFile(outputFile('sw.js'), sw);
console.log(`MoFish V${pkg.version} · build ${buildId} · initial ${initial.size} / lazy ${lazy.length} JavaScript files`);
