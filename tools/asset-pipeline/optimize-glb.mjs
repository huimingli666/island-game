#!/usr/bin/env node
/**
 * T08 GLB 压缩封装：调用 gltf-transform（Meshopt 几何压缩 + KTX2/Basis 贴图压缩），
 * 优化后自动执行 validate-glb.mjs 校验。
 *
 * 用法：
 *   node tools/asset-pipeline/optimize-glb.mjs <input.glb> <output.glb> [--require-meshopt] [--dry-run]
 *
 * 依赖：项目或全局安装 @gltf-transform/cli（`pnpm add -D @gltf-transform/cli` 或 `npm i -g @gltf-transform/cli`）。
 * 若未安装，本脚本会给出明确安装提示并以退出码 2 结束。
 */

import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const validatorPath = path.join(__dirname, 'validate-glb.mjs');

function printUsage() {
  console.log(
    [
      '用法：',
      '  node tools/asset-pipeline/optimize-glb.mjs <input.glb> <output.glb> [--require-meshopt] [--dry-run]',
      '',
      '流程：gltf-transform optimize <in> <out> --compress meshopt --texture-compress ktx2',
      '      → node tools/asset-pipeline/validate-glb.mjs <out>',
    ].join('\n'),
  );
}

function resolveGltfTransformCommand() {
  const localBin = path.join(repoRoot, 'node_modules', '.bin', 'gltf-transform');
  const localBinWin = `${localBin}.cmd`;
  if (existsSync(localBin)) return { command: localBin, prefixArgs: [] };
  if (process.platform === 'win32' && existsSync(localBinWin)) {
    return { command: localBinWin, prefixArgs: [] };
  }
  // 交给 pnpm / npx 解析；若确实未安装，执行时会返回非 0。
  return { command: 'npx', prefixArgs: ['--no-install', 'gltf-transform'] };
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h') || argv.length === 0) {
    printUsage();
    return argv.length === 0 ? 1 : 0;
  }
  const flags = argv.filter((arg) => arg.startsWith('--'));
  const positional = argv.filter((arg) => !arg.startsWith('--'));
  if (positional.length !== 2) {
    console.error('需要且仅需要 <input.glb> <output.glb> 两个路径参数');
    printUsage();
    return 1;
  }
  const [inputPath, outputPath] = positional.map((value) => path.resolve(value));
  if (!existsSync(inputPath)) {
    console.error(`输入文件不存在：${inputPath}`);
    return 1;
  }
  const outputDir = path.dirname(outputPath);
  if (!existsSync(outputDir)) mkdirSync(outputDir, { recursive: true });

  const { command, prefixArgs } = resolveGltfTransformCommand();
  const optimizeArgs = [
    ...prefixArgs,
    'optimize',
    inputPath,
    outputPath,
    '--compress',
    'meshopt',
    '--texture-compress',
    'ktx2',
  ];

  if (flags.includes('--dry-run')) {
    console.log(`[optimize-glb] ${command} ${optimizeArgs.join(' ')}`);
    return 0;
  }

  console.log(`[optimize-glb] 执行：${command} ${optimizeArgs.join(' ')}`);
  const optimizeResult = spawnSync(command, optimizeArgs, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (optimizeResult.error || optimizeResult.status !== 0) {
    console.error(
      '[optimize-glb] gltf-transform 调用失败。请确认已安装 @gltf-transform/cli（pnpm add -D @gltf-transform/cli）。',
    );
    return optimizeResult.status ?? 2;
  }
  if (!existsSync(outputPath)) {
    console.error(`[optimize-glb] 未生成输出文件：${outputPath}`);
    return 1;
  }

  const validateArgs = [validatorPath, outputPath];
  if (flags.includes('--require-meshopt')) validateArgs.push('--require-meshopt');
  console.log(`[optimize-glb] 校验输出：node ${validateArgs.join(' ')}`);
  const validateResult = spawnSync(process.execPath, validateArgs, {
    cwd: repoRoot,
    stdio: 'inherit',
  });
  return validateResult.status ?? 1;
}

process.exitCode = main(process.argv.slice(2));
