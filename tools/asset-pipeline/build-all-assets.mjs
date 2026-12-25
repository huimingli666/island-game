#!/usr/bin/env node
/**
 * 《光之积木岛》路线2 一键资产构建管线（pnpm run assets:build）
 *
 * 流程：
 *   1) R01 贴图缺失时自动执行 fetch-cc0-assets.mjs（已存在则跳过）。
 *   2) 依次运行 Blender 脚本（存在才跑；不存在则打印 “SKIP ... not found yet” 而不失败）：
 *        build_coastal_island.py（R02）、build_landmarks.py、build_foliage.py、build_props.py（R03）
 *        process_hero_models.py（R04，始终运行；raw_models/ 有用户 AI 模型则清洗，否则出精雕替身）
 *        build_fpv_mounts.py（R07，草坡车把/手套/仪表 + 过山车安全杆前景挂件）
 *   3) 用 validate-route2-glb.mjs 校验 apps/web-prototype/public/assets/models/*.glb 的路线2 预算，
 *      打印表格并写入 assets/asset_build_report.json。
 *   4) 打印 “assets:build OK” + 总耗时/总体积；任一步失败则非零退出。
 *
 * 失败判定（可靠捕获，不靠单一 exit code）：
 *   - 子进程 exit code 非 0 / 被信号终止 / spawn 失败；
 *   - Blender 以 `--background --python-exit-code 1 --python <script>` 启动，未捕获 Python 异常会直接返回 1；
 *   - 实时捕获子进程 stdout/stderr 并扫描“未加日志前缀”的 `Traceback (most recent call last):` + 异常行、
 *     或列首 `Error: `；带 `[R02]` 等前缀的子脚本诊断日志不会误报；
 *   - 每个步骤的关键产物（GLB）不存在也算失败；
 *   - hero 三件套缺失 / GLB 校验出现 error 均算失败。
 *
 * 用法（仓库根目录）：
 *   pnpm run assets:build
 *   node tools/asset-pipeline/build-all-assets.mjs [--validate-only] [--hero-only] [--help]
 *
 * 环境变量：
 *   BLENDER_BIN  Blender 可执行文件路径（默认 /Applications/Blender.app/Contents/MacOS/Blender，4.5.3 LTS）
 *   HERO_YAW     用户 AI 模型朝向修正，如 "SK_Poppy=180,SM_Buggy=90"（绕 Blender Z 轴，度）
 *
 * 说明：不依赖 gltf-transform（未安装/不联网安装不阻塞），hero 减面靠 Blender Triangulate + Decimate，
 *   做旧贴图为 512px PNG 内嵌。旧 T08 校验器 validate-glb.mjs 保持原样。
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateGlbFile, printValidationTable } from './validate-route2-glb.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const fromRoot = (p) => path.resolve(ROOT, p);

const MODELS_REL = 'apps/web-prototype/public/assets/models';
const MODELS_DIR = fromRoot(MODELS_REL);
const REPORT_PATH = fromRoot('assets/asset_build_report.json');
const HERO_SUMMARY_PATH = fromRoot('assets/blend/hero_build_summary.json');
const HERO_SCRIPT_REL = 'tools/blender/process_hero_models.py';
const BLENDER_BIN = process.env.BLENDER_BIN || '/Applications/Blender.app/Contents/MacOS/Blender';
const NODE_BIN = process.execPath;
const MAX_CAPTURE_CHARS = 12 * 1024 * 1024;

const R01_MARKERS = [
  { rel: 'apps/web-prototype/public/assets/textures/pbr_grass_albedo.jpg', label: '草地 PBR 贴图' },
  { rel: 'apps/web-prototype/public/assets/skybox/shinkai_sky.hdr', label: 'HDRI 天空盒' },
];

const HERO_FILES = ['SK_Poppy.glb', 'SK_GoldenPuppy.glb', 'SM_Buggy.glb'];
const modelRel = (name) => `${MODELS_REL}/${name}`;

// 可选：用户 AI 模型朝向与 glTF 约定（+Z 朝前）不一致时，用环境变量修正（绕 Blender Z 轴，度）：
//   HERO_YAW="SK_Poppy=180,SM_Buggy=90" pnpm run assets:build
const heroYawArgs = (process.env.HERO_YAW || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .flatMap((item) => ['--yaw', item]);

const BLENDER_STEPS = [
  {
    script: 'tools/blender/build_coastal_island.py',
    label: 'R02 海岸海岛地形',
    optional: true,
    args: [],
    expect: [{ label: 'coastal_island.glb', rels: [modelRel('coastal_island.glb')] }],
  },
  {
    script: 'tools/blender/build_landmarks.py',
    label: 'R03 地标（高架桥/火车/灯塔/小屋/过山车）',
    optional: true,
    args: [],
    expect: ['SM_Viaduct.glb', 'SM_SteamTrain.glb', 'SM_Lighthouse.glb', 'SM_Cottage.glb', 'SM_CoasterTrack.glb']
      .map((f) => ({ label: f, rels: [modelRel(f)] })),
  },
  {
    script: 'tools/blender/build_foliage.py',
    label: 'R03 植被（海岸树/草丛簇）',
    optional: true,
    args: [],
    expect: ['SM_CoastalTree.glb', 'SM_GrassClump.glb'].map((f) => ({ label: f, rels: [modelRel(f)] })),
  },
  {
    script: 'tools/blender/build_props.py',
    label: 'R03 道具（红绿灯/斑马线/苹果）',
    optional: true,
    args: [],
    expect: [
      { label: 'SM_TrafficLight.glb', rels: [modelRel('SM_TrafficLight.glb')] },
      { label: 'SM_StreetCrossing.glb', rels: [modelRel('SM_StreetCrossing.glb')] },
      { label: 'SM_Apple.glb 或 SM_CollectibleApple.glb', rels: [modelRel('SM_Apple.glb'), modelRel('SM_CollectibleApple.glb')] },
    ],
  },
  {
    script: 'tools/blender/build_fpv_mounts.py',
    label: 'R07 FPV 前景挂件（草坡车把/双手/仪表 + 过山车安全杆）',
    optional: true,
    args: [],
    expect: [{ label: 'SM_FpvMounts.glb', rels: [modelRel('SM_FpvMounts.glb')] }],
  },
  {
    script: HERO_SCRIPT_REL,
    label: 'R04 主角/载具（波比/小金毛/复古越野车）',
    optional: false,
    args: [
      '--raw-dir', 'raw_models',
      '--out-dir', MODELS_REL,
      '--blend', 'assets/blend/hero_models.blend',
      '--summary', 'assets/blend/hero_build_summary.json',
      ...heroYawArgs,
    ],
    expect: HERO_FILES.map((f) => ({ label: f, rels: [modelRel(f)] })),
  },
];

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log('用法: pnpm run assets:build  |  node tools/asset-pipeline/build-all-assets.mjs [--validate-only] [--hero-only]');
  console.log('  --validate-only  跳过 R01 拉取与 Blender 步骤，只校验现有 models/*.glb 并写报告');
  console.log('  --hero-only      只运行 R04 hero 步骤并只校验三个 hero GLB（R02/R03 由各自智能体负责时用于 R04 自验）');
  console.log('  BLENDER_BIN=/path/to/Blender 可覆盖 Blender 可执行文件；HERO_YAW="SK_Poppy=180" 修正用户模型朝向');
  process.exit(0);
}
const VALIDATE_ONLY = argv.includes('--validate-only');
const HERO_ONLY = argv.includes('--hero-only');

const failures = [];
const steps = [];
const notes = [];
const t0 = Date.now();

function log(section, message) {
  console.log(`[assets:build]${section ? ` [${section}]` : ''} ${message}`);
}

function stripAnsi(s) {
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

/**
 * 扫描子进程输出，识别“未加日志前缀”的 Python traceback / 异常行 / 列首 Error:。
 * 规则：仅当一行以 `Traceback (most recent call last):` 开头（允许前导空白），并在其后 200 行内
 * 出现列首异常行（`XxxError: ...` / `XxxException`）时判定为未捕获异常。
 * 子脚本自己的带前缀日志（如 `[R02] TEX STDERR: Traceback ...`、`[R03] ... RuntimeError ...`）不误报。
 */
export function analyzeChildOutput(text) {
  const clean = stripAnsi(text || '');
  const lines = clean.split(/\r?\n/);
  let tbStart = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*Traceback \(most recent call last\):/.test(line)) {
      tbStart = i;
      continue;
    }
    if (tbStart >= 0 && i - tbStart <= 200) {
      const m = /^([A-Za-z_][\w.]*(?:Error|Exception|Interrupt|Exit))(?::\s*(.*))?$/.exec(line);
      if (m) {
        return { traceback: true, exception: `${m[1]}${m[2] ? `: ${m[2]}` : ''}`, kind: 'traceback' };
      }
    }
    // 超过 200 行仍未遇到异常行，认为只是带前缀日志里的孤立文本
    if (tbStart >= 0 && i - tbStart > 200) tbStart = -1;
  }
  const errLine = lines.find((l) => /^Error: /.test(l));
  if (errLine) return { traceback: true, exception: errLine.slice(0, 240), kind: 'blender-error' };
  return { traceback: false, exception: null, kind: null };
}

async function runStep(label, command, commandArgs, extra = {}) {
  const started = Date.now();
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve({ label, command: [command, ...commandArgs].join(' '), ...extra, ...payload });
    };
    let child;
    try {
      child = spawn(command, commandArgs, {
        cwd: ROOT,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      finish({ ok: false, exitCode: null, signal: null, error: err?.message || String(err), durationMs: Date.now() - started, outputTail: '' });
      return;
    }
    const chunks = [];
    let captured = 0;
    const onData = (streamName) => (buf) => {
      const s = buf.toString('utf8');
      process[streamName].write(s);
      if (captured < MAX_CAPTURE_CHARS) {
        const part = s.length > MAX_CAPTURE_CHARS - captured ? s.slice(0, MAX_CAPTURE_CHARS - captured) : s;
        chunks.push(part);
        captured += part.length;
      }
    };
    child.stdout.on('data', onData('stdout'));
    child.stderr.on('data', onData('stderr'));
    child.on('error', (err) => {
      finish({ ok: false, exitCode: null, signal: null, error: `${err.code || ''} ${err.message || err}`.trim(), durationMs: Date.now() - started, outputTail: stripAnsi(chunks.join('')).slice(-2000) });
    });
    child.on('close', (code, signal) => {
      const output = chunks.join('');
      const analysis = analyzeChildOutput(output);
      const durationMs = Date.now() - started;
      const ok = code === 0 && !signal && !analysis.traceback;
      finish({
        ok,
        exitCode: code,
        signal: signal || null,
        error: null,
        traceback: analysis.traceback,
        exception: analysis.exception,
        exceptionKind: analysis.kind,
        durationMs,
        outputTail: ok ? '' : stripAnsi(output).slice(-2000),
      });
    });
  });
}

function missingExpected(def) {
  const missing = [];
  for (const exp of def.expect || []) {
    if (!exp.rels.some((rel) => existsSync(fromRoot(rel)))) missing.push(exp.label);
  }
  return missing;
}

async function main() {
  console.log('==================================================================================');
  console.log('  《光之积木岛》路线2 资产构建  ·  pnpm run assets:build');
  console.log(`  时间: ${new Date().toISOString()}  |  Node ${process.version}  |  cwd: ${ROOT}`);
  console.log(`  Blender: ${BLENDER_BIN}${existsSync(BLENDER_BIN) ? '' : '  (未找到！)'}${HERO_ONLY ? '  |  --hero-only' : ''}${VALIDATE_ONLY ? '  |  --validate-only' : ''}`);
  console.log('==================================================================================');

  // ---------------- 1) R01 贴图检查 ----------------
  const missingR01 = R01_MARKERS.filter((m) => !existsSync(fromRoot(m.rel)));
  const r01 = { markers: R01_MARKERS.map((m) => m.rel), missing: missingR01.map((m) => m.rel), fetched: false, skipped: false };
  if (VALIDATE_ONLY || HERO_ONLY) {
    r01.skipped = true;
    log('R01', `${HERO_ONLY ? '--hero-only' : '--validate-only'}：跳过贴图检查与拉取`);
  } else if (missingR01.length === 0) {
    r01.skipped = true;
    log('R01', `贴图已存在（${R01_MARKERS.length}/${R01_MARKERS.length}），跳过 fetch-cc0-assets.mjs`);
  } else {
    log('R01', `缺少 ${missingR01.map((m) => m.label).join('、')} → 运行 fetch-cc0-assets.mjs`);
    const fetchScript = fromRoot('tools/asset-pipeline/fetch-cc0-assets.mjs');
    if (!existsSync(fetchScript)) {
      failures.push('R01 缺少贴图且找不到 tools/asset-pipeline/fetch-cc0-assets.mjs');
      steps.push({ label: 'R01 拉取 PolyHaven CC0 贴图/HDRI', kind: 'fetch', ok: false, status: 'failed', exitCode: null, error: 'fetch-cc0-assets.mjs not found', durationMs: 0 });
    } else {
      const step = await runStep('R01 拉取 PolyHaven CC0 贴图/HDRI', NODE_BIN, ['tools/asset-pipeline/fetch-cc0-assets.mjs'], { kind: 'fetch', script: 'tools/asset-pipeline/fetch-cc0-assets.mjs', optional: true });
      step.status = step.ok ? 'ok' : 'failed';
      if (!step.ok && step.traceback) failures.push(`R01 fetch-cc0-assets.mjs 输出异常（${step.exception}）`);
      else if (!step.ok) failures.push(`R01 fetch-cc0-assets.mjs 失败（exit ${step.exitCode ?? 'error'}${step.error ? `, ${step.error}` : ''}）`);
      steps.push(step);
      r01.fetched = true;
      if (step.ok) log('R01', 'fetch-cc0-assets.mjs 完成');
    }
  }

  // ---------------- 2) Blender 脚本 ----------------
  const blenderAvailable = existsSync(BLENDER_BIN);
  const skippedOptional = [];
  if (VALIDATE_ONLY) {
    log('Blender', '--validate-only：跳过所有 Blender 步骤');
    notes.push('--validate-only 模式：未重新生成任何 GLB，仅校验现有文件。');
  } else {
    const defs = HERO_ONLY ? BLENDER_STEPS.filter((d) => !d.optional) : BLENDER_STEPS;
    if (HERO_ONLY) {
      log('Blender', '--hero-only：仅运行 R04 hero 步骤（跳过 R02/R03 可选步骤）');
      notes.push('--hero-only 模式：未运行 R02/R03 可选步骤，仅生成并校验三个 hero GLB；R02/R03 产物由各自智能体负责并在完整构建中校验。');
    }
    if (!blenderAvailable) {
      failures.push(`未找到 Blender 可执行文件: ${BLENDER_BIN}（可用 BLENDER_BIN 环境变量覆盖）`);
      log('Blender', `未找到 ${BLENDER_BIN}，跳过 Blender 步骤`);
      for (const def of defs) {
        steps.push({ label: def.label, kind: 'blender', script: def.script, status: 'failed', ok: false, exitCode: null, durationMs: 0, note: 'Blender 不可用' });
      }
    } else {
      for (const def of defs) {
        const scriptAbs = fromRoot(def.script);
        if (!existsSync(scriptAbs)) {
          if (def.optional) {
            log('Blender', `SKIP ${def.script} not found yet（可选步骤，另一智能体可能仍在生成）`);
            skippedOptional.push(def.script);
            steps.push({ label: def.label, kind: 'blender', script: def.script, status: 'skipped', ok: true, exitCode: null, durationMs: 0, note: 'script not found yet (optional)' });
            continue;
          }
          failures.push(`缺少必需脚本 ${def.script}`);
          log('Blender', `ERROR 必需脚本 ${def.script} 不存在`);
          steps.push({ label: def.label, kind: 'blender', script: def.script, status: 'failed', ok: false, exitCode: null, durationMs: 0, note: 'required script missing' });
          continue;
        }
        log('Blender', `▶ ${def.script}  —  ${def.label}`);
        // --python-exit-code 1：脚本内未捕获的 Python 异常让 Blender 直接以非 0 退出（不再假装成功）
        const blenderArgs = ['--background', '--python-exit-code', '1', '--python', scriptAbs];
        if (def.args.length) blenderArgs.push('--', ...def.args);
        const step = await runStep(def.label, BLENDER_BIN, blenderArgs, {
          kind: 'blender',
          script: def.script,
          optional: def.optional,
          blenderArgs: `--background --python-exit-code 1 --python ${def.script}${def.args.length ? ` -- ${def.args.join(' ')}` : ''}`,
        });
        step.missingOutputs = missingExpected(def);
        step.ok = step.ok && step.missingOutputs.length === 0;
        step.status = step.ok ? 'ok' : 'failed';
        if (!step.ok) {
          const parts = [];
          if (step.traceback) parts.push(`输出检测到未捕获异常（${step.exception || 'Traceback'}）`);
          if (step.exitCode !== 0 || step.signal) parts.push(`exit ${step.exitCode ?? 'null'}${step.signal ? ` signal ${step.signal}` : ''}${step.error ? ` ${step.error}` : ''}`);
          if (step.missingOutputs.length) parts.push(`关键产物缺失: ${step.missingOutputs.join(', ')}`);
          step.failureReason = parts.join('；');
          failures.push(`${def.script} 失败：${step.failureReason}`);
          log('Blender', `✘ ${def.script} 失败：${step.failureReason}`);
        } else {
          log('Blender', `✔ ${def.script} 完成（${(step.durationMs / 1000).toFixed(1)}s）`);
        }
        steps.push(step);
      }
      if (skippedOptional.length) {
        notes.push(`以下 R02/R03 Blender 脚本尚不存在，本次已 SKIP（不视为失败，脚本出现后自动纳入构建）：${skippedOptional.join(', ')}`);
      }
    }
  }

  // ---------------- hero 构建摘要（来源：替身 or 用户 AI 模型）----------------
  let heroSummary = null;
  if (existsSync(HERO_SUMMARY_PATH)) {
    try {
      heroSummary = JSON.parse(readFileSync(HERO_SUMMARY_PATH, 'utf8'));
    } catch (err) {
      notes.push(`hero_build_summary.json 读取失败：${err instanceof Error ? err.message : err}`);
    }
  }

  // ---------------- 3) 校验 models/*.glb ----------------
  console.log('\n[assets:build] [validate] 校验路线2 预算（validate-route2-glb.mjs）');
  let glbFiles = existsSync(MODELS_DIR)
    ? readdirSync(MODELS_DIR).filter((f) => f.toLowerCase().endsWith('.glb')).sort()
    : [];
  if (HERO_ONLY) glbFiles = glbFiles.filter((f) => HERO_FILES.includes(f));
  const validation = glbFiles.map((f) => validateGlbFile(path.join(MODELS_DIR, f)));

  // hero 必需文件是否存在
  for (const heroFile of HERO_FILES) {
    if (!existsSync(path.join(MODELS_DIR, heroFile))) {
      failures.push(`缺少 hero 产物 ${MODELS_REL}/${heroFile}`);
    }
  }
  printValidationTable(validation, { quiet: false });

  const errors = validation.reduce((n, r) => n + r.issues.filter((i) => i.level === 'error').length, 0);
  const warnings = validation.reduce((n, r) => n + r.issues.filter((i) => i.level === 'warn').length, 0);
  const info = validation.reduce((n, r) => n + r.issues.filter((i) => i.level === 'info').length, 0);
  for (const r of validation) {
    for (const issue of r.issues.filter((i) => i.level === 'error')) {
      failures.push(`校验失败 ${r.name}: ${issue.code} — ${issue.message}`);
    }
  }

  // 未登记预算的模型文件提示
  const unknown = validation.filter((r) => r.issues.some((i) => i.code === 'W_NO_BUDGET')).map((r) => r.name);
  if (unknown.length) notes.push(`以下 GLB 未在路线2 预算表登记（仅统计不判定）：${unknown.join(', ')}`);

  // ---------------- 4) 汇总报告 ----------------
  const totalBytes = validation.reduce((n, r) => n + r.bytes, 0);
  const totalTris = validation.reduce((n, r) => n + r.triangles, 0);
  const heroSources = heroSummary?.models?.map((m) => ({
    name: m.name,
    source: m.source,
    source_kind: m.source_kind,
    tris: m.tris,
    tris_budget: m.tris_budget,
    bytes: m.bytes,
    bbox_three: m.bbox_three?.size,
    mounts: m.mounts,
    materials: m.materials,
  })) || null;

  const fixedNotes = [
    'hero 清洗/减面/预算控制由 Blender 4.5.3 完成（Triangulate + Decimate Collapse，保持 UV/材质）；未安装也未依赖 gltf-transform / KTX2 / Meshopt，旧 T08 校验器 validate-glb.mjs 原样保留（KTX2/512/5k 规则不适用于路线2）。',
    'hero 做旧贴图为脚本内生成的 512px PNG 磨损贴图（已内嵌 GLB，无外部依赖）；其余部件为多材质 PBR 槽（无贴图）。',
    '坐标约定：Blender(x,y,z) → Three(x,z,-y)；正面/车头朝 Three +Z；原点在脚底/轮底 y=0。',
    'Blender 步骤以 --python-exit-code 1 启动，并扫描子进程输出（仅未加日志前缀的 Traceback/异常与列首 Error:）及关键产物是否存在来判定失败。',
  ];
  const allNotes = [...notes, ...fixedNotes];
  if (heroSummary?.models) {
    const standins = heroSummary.models.filter((m) => m.source_kind === 'blender-standin').map((m) => m.name);
    const raws = heroSummary.models.filter((m) => m.source_kind === 'user-ai-model').map((m) => m.name);
    allNotes.push(`本次 hero 模型来源：${standins.length ? `Blender 精雕替身 [${standins.join(', ')}]` : ''}${standins.length && raws.length ? '；' : ''}${raws.length ? `用户 AI 模型 [${raws.join(', ')}]` : ''}。把 raw_models/<同名>.glb 放入后重跑 pnpm run assets:build 即可热替换。`);
  }

  const durationMs = Date.now() - t0;
  const ok = failures.length === 0 && errors === 0;

  const report = {
    schema: 'route2-asset-build-report/1',
    date: new Date().toISOString(),
    project: '光之积木岛 · 路线2 Blender→Three.js 资产构建',
    command: `pnpm run assets:build${HERO_ONLY ? ' --hero-only' : ''}${VALIDATE_ONLY ? ' --validate-only' : ''}`,
    validateOnly: VALIDATE_ONLY,
    heroOnly: HERO_ONLY,
    durationMs,
    durationSec: Math.round(durationMs / 100) / 10,
    environment: {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      blenderBin: BLENDER_BIN,
      blenderAvailable,
      root: ROOT,
    },
    r01,
    steps,
    models: validation.map((r) => ({
      ...r,
      file: path.relative(ROOT, r.file),
      mounts: Object.fromEntries(Object.entries(r.mounts).map(([k, v]) => [k, v.position])),
    })),
    heroSummary: heroSummary ? { models: heroSources, seconds: heroSummary.seconds, date: heroSummary.date, blender: heroSummary.blender } : null,
    totals: {
      models: validation.length,
      totalBytes,
      totalMB: Math.round((totalBytes / 1024 / 1024) * 100) / 100,
      totalTriangles: totalTris,
      ok: validation.filter((r) => r.status === 'ok').length,
      warn: validation.filter((r) => r.status === 'warn').length,
      error: validation.filter((r) => r.status === 'error').length,
      warnings,
      errors,
      info,
      failures: failures.length,
    },
    status: ok ? 'ok' : 'failed',
    failures,
    notes: allNotes,
  };

  try {
    mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
    log('report', `→ ${path.relative(ROOT, REPORT_PATH)}`);
  } catch (err) {
    failures.push(`写入 asset_build_report.json 失败：${err instanceof Error ? err.message : err}`);
  }

  // ---------------- 5) 最终输出 ----------------
  const sec = (ms) => `${(ms / 1000).toFixed(1)}s`;
  const totalMB = (totalBytes / 1024 / 1024).toFixed(2);
  console.log('\n==================================================================================');
  if (ok) {
    console.log(`assets:build OK  ·  ${validation.length} 个 GLB  ·  整体积 ${totalMB} MB  ·  总三角 ${totalTris}  ·  总耗时 ${sec(durationMs)}`);
    console.log(`  hero 预算：SK_Poppy ≤14k / SK_GoldenPuppy ≤8k / SM_Buggy ≤14k  ·  报告：assets/asset_build_report.json`);
  } else {
    console.error(`assets:build FAILED  ·  ${failures.length} 项失败  ·  总耗时 ${sec(durationMs)}`);
    for (const f of failures) console.error(`  - ${f}`);
    console.error('  报告：assets/asset_build_report.json');
  }
  console.log('==================================================================================');
  return ok ? 0 : 1;
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().then((code) => { process.exitCode = code; }).catch((err) => {
    console.error('[assets:build] 未捕获错误:', err);
    process.exitCode = 1;
  });
}
