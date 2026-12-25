#!/usr/bin/env node
/**
 * T02 内容校验脚本：
 * 1. 用 JSON Schema（draft 2020-12）校验 LearningNode v2 题库、全局调参 JSON 与 Golden 种子用例；
 * 2. 执行 Schema 无法表达的跨字段语义检查（占位符、档位候选数、降级顺序、种子与题库一致性）；
 * 3. 执行护栏检查（core 依赖 / tsconfig 不含 DOM、禁止 R3F/TresJS/统计广告 SDK）。
 *
 * 用法：pnpm --filter @island/content validate
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const contentDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(contentDir, '../..');
const schemasDir = path.join(contentDir, 'schemas');
const nodesDir = path.join(contentDir, 'nodes');
const configsDir = path.join(contentDir, 'config');
const goldenSeedPath = path.join(repoRoot, 'tests/golden/learning_seed.json');

const errors = [];
const fail = (message) => errors.push(message);

function readJson(filePath) {
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    fail(`无法读取 JSON：${path.relative(repoRoot, filePath)}（${error.message}）`);
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    fail(`JSON 语法错误：${path.relative(repoRoot, filePath)}（${error.message}）`);
    return undefined;
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
const formatErrors = (validate) =>
  (validate.errors ?? [])
    .map((e) => `${e.instancePath || '/'} ${e.message ?? 'schema error'}`)
    .join('; ');

function compileSchema(name) {
  const schemaPath = path.join(schemasDir, name);
  const schema = readJson(schemaPath);
  if (schema === undefined) return null;
  try {
    return ajv.compile(schema);
  } catch (error) {
    fail(`Schema 编译失败：${name}（${error.message}）`);
    return null;
  }
}

const nodeSchema = compileSchema('learning_node_v2.schema.json');
const goldenSchema = compileSchema('golden_seed.schema.json');
const configSchemas = {
  'camera.json': compileSchema('camera.schema.json'),
  'fpv_rig.json': compileSchema('fpv_rig.schema.json'),
  'quality_tiers.json': compileSchema('quality_tiers.schema.json'),
  'track_coaster.json': compileSchema('track_coaster.schema.json'),
  'safety_thresholds.json': compileSchema('safety_thresholds.schema.json'),
};

// ---------------------------------------------------------------------------
// 1. 题库 nodes/*.json
// ---------------------------------------------------------------------------
const nodes = new Map();
const componentCounts = { scanner: 0, drag_tray: 0, voice_capsule: 0 };
const placeholdersOf = (text) =>
  [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]);

if (!existsSync(nodesDir)) {
  fail('缺少 packages/content/nodes 目录');
} else {
  const nodeFiles = readdirSync(nodesDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  for (const file of nodeFiles) {
    const filePath = path.join(nodesDir, file);
    const node = readJson(filePath);
    if (node === undefined) continue;
    if (nodeSchema && !nodeSchema(node)) {
      fail(`题库 Schema 校验失败：nodes/${file} → ${formatErrors(nodeSchema)}`);
      continue;
    }
    if (nodes.has(node.nodeId)) {
      fail(`nodeId 重复：${node.nodeId}（${file}）`);
    }
    nodes.set(node.nodeId, node);
    componentCounts[node.uiComponent] += 1;

    if (node.hintLadder[0] !== 'glow_target' || node.hintLadder[1] !== 'dog_fetch_demo') {
      fail(`${node.nodeId}：hintLadder 必须为 ["glow_target", "dog_fetch_demo"]`);
    }
    if (node.uiComponent === 'drag_tray' && node.acceptKeywords[0] !== '{answer}') {
      fail(`${node.nodeId}：drag_tray 节点 acceptKeywords 应使用 ["{answer}"]`);
    }

    for (const tierKey of ['starter_6_7', 'advanced_8_10']) {
      const tier = node.tier[tierKey];
      const label = `${node.nodeId}.${tierKey}`;
      if (tier.fallbackChoices > 3) {
        fail(`${label}：fallbackChoices 不得超过 3`);
      }
      if (node.uiComponent !== 'drag_tray') {
        if (!tier.choices) {
          fail(`${label}：${node.uiComponent} 必须提供静态 choices`);
        } else if (tier.fallbackChoices > tier.choices.length) {
          fail(`${label}：fallbackChoices 大于 choices 数量`);
        }
      } else {
        if (!tier.mode) fail(`${label}：drag_tray 必须提供 mode`);
        if (!tier.paramRange) fail(`${label}：drag_tray 必须提供 paramRange`);
        if (tier.mode === 'make_change_from_50' && typeof tier.paidAmount !== 'number') {
          fail(`${label}：make_change_from_50 必须提供 paidAmount`);
        }
      }
      if (tier.paramRange) {
        for (const [name, range] of Object.entries(tier.paramRange)) {
          if (range.length !== 2 || range[0] > range[1]) {
            fail(`${label}：paramRange.${name} 必须为 [min, max] 且 min <= max`);
          }
        }
        if (tier.mode === 'make_change_from_50') {
          const priceMax = tier.paramRange.price?.[1];
          const qtyMax = tier.paramRange.qty?.[1];
          if (typeof priceMax === 'number' && typeof qtyMax === 'number' && priceMax * qtyMax > tier.paidAmount) {
            fail(`${label}：price 最大值 × qty 最大值超过 paidAmount，找零会为负数`);
          }
        }
      }
      const allowedPlaceholders = new Set([
        ...Object.keys(tier.paramRange ?? {}),
        ...(typeof tier.paidAmount === 'number' ? ['paidAmount'] : []),
        'answer',
      ]);
      for (const field of ['promptText', 'promptVoice']) {
        for (const token of placeholdersOf(tier[field])) {
          if (!allowedPlaceholders.has(token)) {
            fail(`${label}.${field} 使用了未定义占位符 {${token}}`);
          }
        }
      }
    }
    for (const keyword of node.acceptKeywords) {
      for (const token of placeholdersOf(keyword)) {
        if (token !== 'answer' && !Object.keys(node.tier.starter_6_7.paramRange ?? {}).includes(token)) {
          fail(`${node.nodeId}：acceptKeywords 使用了未定义占位符 {${token}}`);
        }
      }
    }
  }
}

if (componentCounts.scanner < 4) fail(`scanner 节点不足 4 条（当前 ${componentCounts.scanner}）`);
if (componentCounts.drag_tray < 4) fail(`drag_tray 节点不足 4 条（当前 ${componentCounts.drag_tray}）`);
if (componentCounts.voice_capsule < 2) {
  fail(`voice_capsule 节点不足 2 条（当前 ${componentCounts.voice_capsule}）`);
}

// ---------------------------------------------------------------------------
// 2. 全局调参 config/*.json
// ---------------------------------------------------------------------------
const expectedConfigFiles = Object.keys(configSchemas).sort();
for (const file of expectedConfigFiles) {
  const filePath = path.join(configsDir, file);
  const config = readJson(filePath);
  if (config === undefined) continue;
  const validate = configSchemas[file];
  if (validate && !validate(config)) {
    fail(`调参 Schema 校验失败：config/${file} → ${formatErrors(validate)}`);
    continue;
  }
  if (file === 'camera.json') {
    if (config.defaultFovDeg < config.fovMinDeg || config.defaultFovDeg > config.fovMaxDeg) {
      fail('camera.json：defaultFovDeg 必须落在 [fovMinDeg, fovMaxDeg] 内');
    }
    if (config.springArm.minDistanceM >= config.springArm.distanceM) {
      fail('camera.json：springArm.minDistanceM 必须小于 distanceM');
    }
  }
  if (file === 'fpv_rig.json') {
    if (config.maxRollDeg !== 8) fail('fpv_rig.json：maxRollDeg 必须为 8');
    if (config.defaultFovDeg < config.fovMinDeg || config.defaultFovDeg > config.fovMaxDeg) {
      fail('fpv_rig.json：defaultFovDeg 必须落在 [fovMinDeg, fovMaxDeg] 内');
    }
  }
  if (file === 'quality_tiers.json') {
    const expectedActions = ['dof.off', 'shadow.distance.half', 'pixelRatio.set', 'pixelRatio.set'];
    const actions = config.downgrade.steps.map((s) => s.action);
    if (JSON.stringify(actions) !== JSON.stringify(expectedActions)) {
      fail('quality_tiers.json：降级顺序必须为 dof.off → shadow.distance.half → pixelRatio 1.0 → pixelRatio 0.8');
    }
    const pixelSteps = config.downgrade.steps.filter((s) => s.action === 'pixelRatio.set');
    if (pixelSteps[0]?.value !== 1.0 || pixelSteps[1]?.value !== 0.8) {
      fail('quality_tiers.json：pixelRatio 降级值必须依次为 1.0、0.8');
    }
  }
  if (file === 'track_coaster.json') {
    for (const index of config.stationStopIndices) {
      if (index >= config.points.length) {
        fail(`track_coaster.json：stationStopIndices 含越界下标 ${index}`);
      }
    }
  }
  if (file === 'safety_thresholds.json') {
    const { safeMax, buoyMax, warnMax } = config.waterDepthM;
    if (!(safeMax < buoyMax && buoyMax < warnMax)) {
      fail('safety_thresholds.json：水深阈值必须严格递增（0.6 < 0.9 < 1.3）');
    }
    if (config.speedMultiplier.S2_Warn !== 0.55) {
      fail('safety_thresholds.json：S2_Warn 移速系数必须为 0.55');
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Golden 种子用例
// ---------------------------------------------------------------------------
let goldenCaseCount = 0;
const golden = readJson(goldenSeedPath);
if (golden !== undefined) {
  if (goldenSchema && !goldenSchema(golden)) {
    fail(`Golden 种子 Schema 校验失败：${formatErrors(goldenSchema)}`);
  } else {
    const caseIds = new Set();
    for (const testCase of golden.cases) {
      goldenCaseCount += 1;
      if (caseIds.has(testCase.caseId)) {
        fail(`Golden 种子 caseId 重复：${testCase.caseId}`);
      }
      caseIds.add(testCase.caseId);
      const node = nodes.get(testCase.question.nodeId);
      if (!node) {
        fail(`Golden 种子 ${testCase.caseId} 引用了不存在的 nodeId：${testCase.question.nodeId}`);
        continue;
      }
      const tier = node.tier[testCase.question.tier];
      if (!tier) {
        fail(`Golden 种子 ${testCase.caseId} 使用了无效档位`);
        continue;
      }
      if (testCase.question.fuzzyThreshold !== node.fuzzyThreshold) {
        fail(`Golden 种子 ${testCase.caseId}：fuzzyThreshold 与题库节点不一致`);
      }
      if (JSON.stringify(testCase.question.acceptKeywords) !== JSON.stringify(node.acceptKeywords)) {
        fail(`Golden 种子 ${testCase.caseId}：acceptKeywords 与题库节点不一致`);
      }
      if (testCase.question.promptVoiceKey !== tier.promptVoice) {
        fail(`Golden 种子 ${testCase.caseId}：promptVoiceKey 与题库节点不一致`);
      }
      if (testCase.question.uiComponent !== node.uiComponent) {
        fail(`Golden 种子 ${testCase.caseId}：uiComponent 与题库节点不一致`);
      }
      if (testCase.question.promptText !== tier.promptText) {
        fail(`Golden 种子 ${testCase.caseId}：promptText 与题库节点不一致`);
      }
      if (testCase.operation === 'submitAnswer' && testCase.expected.correct === true) {
        if (JSON.stringify(testCase.expected.reward) !== JSON.stringify(node.reward)) {
          fail(`Golden 种子 ${testCase.caseId}：命中奖励与题库节点 reward 不一致`);
        }
      }
      if (testCase.operation === 'submitAnswer' && testCase.expected.correct === false) {
        if (testCase.expected.reward !== null) {
          fail(`Golden 种子 ${testCase.caseId}：未命中时 reward 必须为 null（零扣分）`);
        }
        if (testCase.expected.hint !== 'glow_target' && testCase.expected.hint !== 'dog_fetch_demo') {
          fail(`Golden 种子 ${testCase.caseId}：未命中时必须给出阶梯提示`);
        }
      }
    }
  }
}
if (goldenCaseCount < 8) fail(`Golden 种子用例不足 8 条（当前 ${goldenCaseCount}）`);

// ---------------------------------------------------------------------------
// 4. 护栏：依赖与 tsconfig
// ---------------------------------------------------------------------------
const forbiddenDependencyPatterns = [
  /^three$/,
  /^vue$/,
  /^@dimforge\//,
  /^@react-three\//,
  /^@tresjs\//,
  /^react-three-fiber$/,
  /^mixpanel$/,
  /^@amplitude\//,
  /^@sentry\//,
  /^firebase$/,
  /^gtag$/,
];

const corePackagePath = path.join(repoRoot, 'packages/core/package.json');
const corePackage = readJson(corePackagePath);
if (corePackage !== undefined) {
  const dependencyNames = Object.keys(corePackage.dependencies ?? {});
  for (const name of dependencyNames) {
    if (forbiddenDependencyPatterns.some((pattern) => pattern.test(name))) {
      fail(`packages/core/package.json 的 dependencies 含禁止依赖：${name}`);
    }
  }
}

const coreTsconfig = readJson(path.join(repoRoot, 'packages/core/tsconfig.json'));
if (coreTsconfig !== undefined) {
  const libs = (coreTsconfig.compilerOptions?.lib ?? []).map((lib) => String(lib).toLowerCase());
  if (libs.some((lib) => lib.startsWith('dom'))) {
    fail('packages/core/tsconfig.json 不得包含 DOM lib');
  }
}

const webPackage = readJson(path.join(repoRoot, 'apps/web-prototype/package.json'));
if (webPackage !== undefined) {
  const allDeps = {
    ...(webPackage.dependencies ?? {}),
    ...(webPackage.devDependencies ?? {}),
  };
  // T09 / TDD V1.1：Web 原型使用原生 Three.js + Rapier WASM + Vue；core 仍严格禁止游戏引擎依赖。
  const webAllowedDependencies = new Set([
    'three',
    'vue',
    '@dimforge/rapier3d-compat',
  ]);
  for (const name of Object.keys(allDeps)) {
    if (
      forbiddenDependencyPatterns.some((pattern) => pattern.test(name)) &&
      !webAllowedDependencies.has(name)
    ) {
      fail(`apps/web-prototype/package.json 含禁止依赖：${name}`);
    }
  }
}

// ---------------------------------------------------------------------------
// 汇总输出
// ---------------------------------------------------------------------------
if (errors.length > 0) {
  console.error(`[content] 校验失败，共 ${errors.length} 个问题：`);
  for (const message of errors) console.error(`  - ${message}`);
  process.exit(1);
}

console.log(
  `[content] 校验通过：nodes=${nodes.size}（scanner=${componentCounts.scanner}, ` +
    `drag_tray=${componentCounts.drag_tray}, voice_capsule=${componentCounts.voice_capsule}）, ` +
    `configs=${expectedConfigFiles.length}, goldenCases=${goldenCaseCount}, guardrails=ok`,
);
