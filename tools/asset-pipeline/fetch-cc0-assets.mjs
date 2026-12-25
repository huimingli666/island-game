#!/usr/bin/env node
/**
 * R01 · PolyHaven CC0 真实 HDRI / PBR 自动拉取（可重复执行、带缓存与完整性校验）
 *
 * 用法：node tools/asset-pipeline/fetch-cc0-assets.mjs [--force]
 *
 * 产出：
 *   assets/raw_cc0/hdri/kloofendal_48d_partly_cloudy_puresky_4k.hdr   （Blender 参考渲染光源 / 原始缓存）
 *   apps/web-prototype/public/assets/skybox/shinkai_sky.hdr            （运行时 2K HDR，≤ 6MB）
 *   assets/raw_cc0/{set}/{set}_{albedo,normal_gl,rough}_2k.jpg        （Blender 原始缓存）
 *   apps/web-prototype/public/assets/textures/pbr_{set}_{albedo,normal,rough}.jpg （运行时 1K，≤ 1024px）
 *   assets/raw_cc0/LICENSES.md
 *
 * 来源：PolyHaven 公共 API https://api.polyhaven.com/files/{id}（全部 CC0 可商用）。
 * 若网络受限：保留 assets/raw_cc0 缓存即可离线重跑；脚本会打印具体缺失 URL 并以非零退出，绝不伪造纯色图。
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..', '..');
const RAW_DIR = join(ROOT, 'assets', 'raw_cc0');
const PUBLIC_ASSETS = join(ROOT, 'apps', 'web-prototype', 'public', 'assets');
const FORCE = process.argv.includes('--force');

const HDRI = {
  id: 'kloofendal_48d_partly_cloudy_puresky',
  title: 'Kloofendal 48d Partly Cloudy (Pure Sky)',
  rawResolution: '4k',
  runtimeResolution: '2k',
  rawFile: 'kloofendal_48d_partly_cloudy_puresky_4k.hdr',
  runtimeFile: 'shinkai_sky.hdr',
  maxRuntimeBytes: 6 * 1024 * 1024,
};

// 6 套 PBR：草甸 / 车辙泥土小径 / 海岸峭壁岩石 / 跨海石桥砌石 / 暖陶瓦 / 沙滩
const PBR_SETS = [
  { set: 'grass', id: 'leafy_grass', title: 'Leafy Grass' },
  { set: 'dirt', id: 'muddy_tracks', title: 'Muddy Tracks' },
  { set: 'rock', id: 'coast_land_rocks_01', title: 'Coast Land Rocks 01' },
  { set: 'stone', id: 'rustic_stone_wall', title: 'Rustic Stone Wall' },
  { set: 'roof', id: 'clay_roof_tiles_02', title: 'Clay Roof Tiles 02' },
  { set: 'sand', id: 'coast_sand_01', title: 'Coast Sand 01' },
];

const CHANNELS = [
  { apiKey: 'Diffuse', runtime: 'albedo', raw: 'albedo' },
  { apiKey: 'nor_gl', runtime: 'normal', raw: 'normal_gl' },
  { apiKey: 'Rough', runtime: 'rough', raw: 'rough' },
];

const failures = [];
const licenses = [];

function log(message) {
  process.stdout.write(`[fetch-cc0] ${message}\n`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson(url) {
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'island-game-asset-pipeline/2.0 (CC0 asset fetch)' },
        signal: AbortSignal.timeout(45_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt < 4) await sleep(attempt * 800);
    }
  }
  throw new Error(`GET ${url} failed: ${lastError?.message ?? lastError}`);
}

async function isValidFile(path, kind, minBytes) {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size < minBytes) return false;
    const handle = await readFile(path, { encoding: null });
    if (kind === 'hdr') {
      return handle.subarray(0, 11).toString('ascii').startsWith('#?RADIANCE');
    }
    if (kind === 'jpg') {
      return handle[0] === 0xff && handle[1] === 0xd8 && handle[2] === 0xff;
    }
    return false;
  } catch {
    return false;
  }
}

async function downloadTo(url, target, kind, minBytes = 1024) {
  const target_abs = target;
  if (!FORCE && (await isValidFile(target_abs, kind, minBytes))) {
    log(`cache hit  ${target_abs.replace(`${ROOT}/`, '')}`);
    return true;
  }
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'island-game-asset-pipeline/2.0 (CC0 asset fetch)' },
        signal: AbortSignal.timeout(180_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      const headerOk =
        kind === 'hdr'
          ? buffer.subarray(0, 11).toString('ascii').startsWith('#?RADIANCE')
          : buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
      if (!headerOk || buffer.length < minBytes) {
        throw new Error(`invalid ${kind} payload (${buffer.length} bytes)`);
      }
      await mkdir(dirname(target_abs), { recursive: true });
      await writeFile(target_abs, buffer);
      const md5 = createHash('md5').update(buffer).digest('hex');
      log(`downloaded ${target_abs.replace(`${ROOT}/`, '')}  ${(buffer.length / 1024 / 1024).toFixed(2)}MB  md5=${md5}`);
      return true;
    } catch (error) {
      lastError = error;
      if (attempt < 4) await sleep(attempt * 1000);
    }
  }
  failures.push({ url, target: target_abs, error: lastError?.message ?? String(lastError) });
  log(`FAILED ${url} -> ${lastError?.message ?? lastError}`);
  return false;
}

async function fetchHdri() {
  const files = await fetchJson(`https://api.polyhaven.com/files/${HDRI.id}`);
  const hdriRoot = files?.hdri;
  if (!hdriRoot) throw new Error(`HDRI map missing for ${HDRI.id}`);
  const rawInfo = hdriRoot[HDRI.rawResolution]?.hdr;
  const runtimeInfo = hdriRoot[HDRI.runtimeResolution]?.hdr;
  if (!rawInfo?.url || !runtimeInfo?.url) throw new Error('HDRI resolution URL missing');
  const rawTarget = join(RAW_DIR, 'hdri', HDRI.rawFile);
  const runtimeTarget = join(PUBLIC_ASSETS, 'skybox', HDRI.runtimeFile);
  await downloadTo(rawInfo.url, rawTarget, 'hdr', 1024 * 1024);
  await downloadTo(runtimeInfo.url, runtimeTarget, 'hdr', 1024 * 1024);
  try {
    const runtimeSize = (await stat(runtimeTarget)).size;
    if (runtimeSize > HDRI.maxRuntimeBytes) {
      log(`WARN runtime HDRI ${runtimeSize} bytes exceeds ${HDRI.maxRuntimeBytes}`);
    }
  } catch {
    // failure already recorded
  }
  licenses.push({
    kind: 'HDRI',
    title: HDRI.title,
    id: HDRI.id,
    url: `https://polyhaven.com/a/${HDRI.id}`,
    files: `${rawInfo.url} (4K raw) + ${runtimeInfo.url} (2K runtime)`,
    license: 'CC0 1.0 Universal (PolyHaven)',
  });
}

async function fetchTextureSet(entry) {
  const files = await fetchJson(`https://api.polyhaven.com/files/${entry.id}`);
  for (const channel of CHANNELS) {
    const group = files?.[channel.apiKey];
    const rawInfo = group?.['2k']?.jpg;
    const runtimeInfo = group?.['1k']?.jpg;
    if (!rawInfo?.url || !runtimeInfo?.url) {
      failures.push({
        url: `https://api.polyhaven.com/files/${entry.id}`,
        target: `${entry.set}:${channel.apiKey}`,
        error: 'channel 2k/1k JPG missing',
      });
      continue;
    }
    const rawTarget = join(RAW_DIR, entry.set, `${entry.set}_${channel.raw}_2k.jpg`);
    const runtimeTarget = join(PUBLIC_ASSETS, 'textures', `pbr_${entry.set}_${channel.runtime}.jpg`);
    const okRaw = await downloadTo(rawInfo.url, rawTarget, 'jpg', 4096);
    const okRuntime = await downloadTo(runtimeInfo.url, runtimeTarget, 'jpg', 4096);
    if (okRaw && okRuntime) {
      // 运行时贴图直接使用 PolyHaven 1K（1024px）优化 JPG；raw 保存 2K 原图供 Blender 使用。
      const runtimeBody = await readFile(runtimeTarget);
      if (runtimeBody.length > 2.5 * 1024 * 1024) {
        log(`WARN runtime texture ${runtimeTarget} is ${(runtimeBody.length / 1024 / 1024).toFixed(2)}MB`);
      }
    }
  }
  licenses.push({
    kind: 'PBR',
    title: entry.title,
    id: entry.id,
    url: `https://polyhaven.com/a/${entry.id}`,
    files: 'Diffuse + nor_gl + Rough (2K raw / 1K runtime JPG)',
    license: 'CC0 1.0 Universal (PolyHaven)',
  });
}

async function writeLicenses() {
  const lines = [
    '# PolyHaven CC0 资产来源与许可证',
    '',
    `> 自动生成：${new Date().toISOString()}（tools/asset-pipeline/fetch-cc0-assets.mjs）`,
    '> 所有资源来自 PolyHaven，许可为 CC0 1.0 Universal（可商用、无需署名）。',
    '',
    '| 类型 | 资源 | PolyHaven 页面 | 下载文件 | 许可证 |',
    '|---|---|---|---|---|',
    ...licenses.map((item) => `| ${item.kind} | ${item.title} (\`${item.id}\`) | ${item.url} | ${item.files} | ${item.license} |`),
    '',
    '## 运行时映射',
    '',
    `- 天空环境：\`apps/web-prototype/public/assets/skybox/${HDRI.runtimeFile}\`（${HDRI.id} 2K HDR）`,
    '- PBR：`apps/web-prototype/public/assets/textures/pbr_{grass,dirt,rock,stone,roof,sand}_{albedo,normal,rough}.jpg`（1K JPG）',
    '- Blender 原始缓存：`assets/raw_cc0/`（2K JPG + 4K HDR）',
    '',
  ];
  await mkdir(RAW_DIR, { recursive: true });
  await writeFile(join(RAW_DIR, 'LICENSES.md'), lines.join('\n'), 'utf8');
}

async function main() {
  log(`root=${ROOT}`);
  await mkdir(join(RAW_DIR, 'hdri'), { recursive: true });
  await mkdir(join(PUBLIC_ASSETS, 'skybox'), { recursive: true });
  await mkdir(join(PUBLIC_ASSETS, 'textures'), { recursive: true });
  try {
    await fetchHdri();
  } catch (error) {
    failures.push({
      url: `https://api.polyhaven.com/files/${HDRI.id}`,
      target: HDRI.runtimeFile,
      error: error?.message ?? String(error),
    });
    log(`FAILED HDRI: ${error?.message ?? error}`);
  }
  for (const set of PBR_SETS) {
    try {
      await fetchTextureSet(set);
    } catch (error) {
      failures.push({
        url: `https://api.polyhaven.com/files/${set.id}`,
        target: set.set,
        error: error?.message ?? String(error),
      });
      log(`FAILED PBR ${set.set}: ${error?.message ?? error}`);
    }
  }
  await writeLicenses();
  const runtimeHdri = join(PUBLIC_ASSETS, 'skybox', HDRI.runtimeFile);
  const hdriOk = await isValidFile(runtimeHdri, 'hdr', 1024 * 1024);
  if (!hdriOk && !failures.some((item) => item.target === HDRI.runtimeFile)) {
    failures.push({ url: runtimeHdri, target: HDRI.runtimeFile, error: 'rv=missing or invalid HDRI (<1MB)' });
  }
  if (failures.length > 0) {
    log(`完成但有 ${failures.length} 项缺失：`);
    for (const item of failures) log(`  - ${item.target}: ${item.url} (${item.error})`);
    process.exitCode = 1;
    return;
  }
  log('全部 CC0 HDRI + 6 套 PBR（albedo/normal/rough）已就绪，LICENSES.md 已写入。');
}

main().catch((error) => {
  console.error('[fetch-cc0] fatal', error);
  process.exitCode = 1;
});
