#!/usr/bin/env node
/**
 * 路线2（Blender → GLB → Three.js）资产校验器（纯 Node 内置模块，零第三方依赖）。
 *
 * 与旧 T08 规则（validate-glb.mjs：KTX2 / 512 贴图 / 5k 上限）不同，
 * 路线2 允许 PNG/JPEG 内嵌贴图与 Blender 直出 GLB，按 route2_blender_threejs_plan.md 的预算校验：
 *
 *   主角/载具（R04）：SK_Poppy ≤ 14,000 tris（高 ~1.35m，挂点 SK_Poppy_HandsMount）
 *                    SK_GoldenPuppy ≤ 8,000 tris（高 ~0.68m，挂点 SK_GoldenPuppy_MouthMount / TailPivot）
 *                    SM_Buggy ≤ 14,000 tris（长 2.8–3.2m、宽 1.8–2.0m、高 1.8–2.1m，车头朝 +Z，挂点 SM_Buggy_HeadlightMount）
 *   地标/植被/道具（R03）：Viaduct ≤ 12k、Train ≤ 14k、Lighthouse ≤ 6k、Cottage ≤ 10k、
 *                    CoasterTrack ≤ 14k、CoastalTree ≤ 3.5k、GrassClump ≤ 64、TrafficLight ≤ 4k、
 *                    StreetCrossing ≤ 5k、Apple/CollectibleApple ≤ 1.5k
 *   海岛（R02）：coastal_island 可见地形 ≤ 60k；COL_Terrain 8k–15k（R02 自检，本校验器仅提示）
 *   通用：禁止默认 Cube；hero 文件建议 < 6MB；hero 材质名 M_*；原点在脚底/轮底（minY≈0）。
 *
 * 用法：
 *   node tools/asset-pipeline/validate-route2-glb.mjs                 # 校验 apps/web-prototype/public/assets/models/*.glb
 *   node tools/asset-pipeline/validate-route2-glb.mjs a.glb b.glb --json report.json
 *   node tools/asset-pipeline/validate-route2-glb.mjs --quiet         # 只输出问题摘要
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export const HERO_SIZE_LIMIT_BYTES = 6 * 1024 * 1024;

export const ROUTE2_BUDGETS = {
  // ---- R04 heroes (hero=true 时额外校验根名/挂点/尺寸/原点/材质前缀) ----
  SK_Poppy: {
    label: '波比 Poppy', max: 14000, hero: true, minMaterials: 5,
    mounts: ['SK_Poppy_HandsMount'],
    bbox: { height: [1.30, 1.42] },
  },
  SK_GoldenPuppy: {
    label: '红领巾小金毛 GoldenPuppy', max: 8000, hero: true, minMaterials: 5,
    mounts: ['SK_GoldenPuppy_MouthMount', 'SK_GoldenPuppy_TailPivot'],
    bbox: { height: [0.64, 0.72] },
  },
  SM_Buggy: {
    label: '鸟山明风复古越野车 Buggy', max: 14000, hero: true, vehicle: true, minMaterials: 6,
    mounts: ['SM_Buggy_HeadlightMount'],
    bbox: { length: [2.8, 3.2], width: [1.78, 2.02], height: [1.8, 2.1] },
  },
  // ---- R03 landmarks / foliage / props ----
  SM_Viaduct: { label: '石拱高架桥', max: 12000 },
  SM_SteamTrain: { label: '蒸汽火车', max: 14000 },
  SM_Lighthouse: { label: '灯塔', max: 6000 },
  SM_Cottage: { label: '小屋', max: 10000 },
  SM_CoasterTrack: { label: '过山车轨道', max: 14000 },
  SM_CoastalTree: { label: '海岸树', max: 3500 },
  SM_GrassClump: { label: '草丛簇', max: 64 },
  SM_TrafficLight: { label: '红绿灯', max: 4000 },
  SM_StreetCrossing: { label: '斑马线', max: 5000 },
  SM_Apple: { label: '苹果道具（SM_Apple / SM_CollectibleApple 同一预算）', max: 1500 },
  SM_CollectibleApple: { label: '苹果道具（SM_CollectibleApple，与 SM_Apple 同预算 1.5k）', max: 1500 },
  SM_FpvMounts: { label: 'R07 FPV 草坡车把/过山车安全杆', max: 8000 },
  // ---- R02 island (special) ----
  coastal_island: { label: '海岸海岛地形', special: 'island', visibleMax: 60000, colMin: 8000, colMax: 15000 },
};

// --------------------------------------------------------------------------------------
// GLB 解析
// --------------------------------------------------------------------------------------
export function parseGlb(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new Error('parseGlb: buffer must be a Buffer');
  if (buffer.length < 20) throw new Error('GLB 文件过小');
  if (buffer.readUInt32LE(0) !== GLB_MAGIC) throw new Error('GLB magic 非 glTF（可能不是 GLB2.0 二进制）');
  const version = buffer.readUInt32LE(4);
  if (version !== 2) throw new Error(`不支持的 GLB 版本 ${version}`);
  const declaredLength = buffer.readUInt32LE(8);
  const end = Math.min(buffer.length, declaredLength || buffer.length);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= end) {
    const chunkLength = buffer.readUInt32LE(offset);
    const chunkType = buffer.readUInt32LE(offset + 4);
    const data = buffer.subarray(offset + 8, offset + 8 + chunkLength);
    offset += 8 + chunkLength;
    if (chunkType === CHUNK_JSON) {
      json = JSON.parse(data.toString('utf8').replace(/\u0000+$/g, '').trim());
    } else if (chunkType === CHUNK_BIN) {
      bin = data;
    }
  }
  if (!json) throw new Error('GLB 缺少 JSON chunk');
  return { json, bin };
}

// --------------------------------------------------------------------------------------
// 极简 mat4（column-major，与 glTF 一致）
// --------------------------------------------------------------------------------------
function identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function mul(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      let s = 0;
      for (let k = 0; k < 4; k += 1) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

function fromTRS(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const xy = x * y;
  const xz = x * z;
  const yz = y * z;
  const wx = w * x;
  const wy = w * y;
  const wz = w * z;
  return [
    (1 - 2 * (yy + zz)) * s[0], (2 * (xy + wz)) * s[0], (2 * (xz - wy)) * s[0], 0,
    (2 * (xy - wz)) * s[1], (1 - 2 * (xx + zz)) * s[1], (2 * (yz + wx)) * s[1], 0,
    (2 * (xz + wy)) * s[2], (2 * (yz - wx)) * s[2], (1 - 2 * (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

function nodeLocalMatrix(node) {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) return node.matrix.slice();
  return fromTRS(node.translation || [0, 0, 0], node.rotation || [0, 0, 0, 1], node.scale || [1, 1, 1]);
}

function transformPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

function accessorMinMax(json, bin, accIndex, componentType, type) {
  const acc = json.accessors?.[accIndex];
  if (!acc) return null;
  if (Array.isArray(acc.min) && Array.isArray(acc.max)) return { min: acc.min.slice(0, 3), max: acc.max.slice(0, 3) };
  // 兜底：从 BIN 读取（仅 float VEC3）
  if (componentType !== 5126 || type !== 'VEC3' || !bin || acc.bufferView === undefined) return null;
  const bv = json.bufferViews[acc.bufferView];
  const start = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = bv.byteStride || 12;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < acc.count; i += 1) {
    const o = start + i * stride;
    for (let k = 0; k < 3; k += 1) {
      const v = bin.readFloatLE(o + k * 4);
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

function meshTriangles(json, meshIdx) {
  const mesh = json.meshes?.[meshIdx];
  if (!mesh) return { tris: 0, primitives: 0 };
  let tris = 0;
  for (const prim of mesh.primitives || []) {
    const mode = prim.mode === undefined ? 4 : prim.mode;
    if (mode !== 4) continue; // 非三角形图元不计入三角预算
    if (prim.indices !== undefined) {
      tris += Math.floor((json.accessors?.[prim.indices]?.count || 0) / 3);
    } else if (prim.attributes?.POSITION !== undefined) {
      tris += Math.floor((json.accessors?.[prim.attributes.POSITION]?.count || 0) / 3);
    }
  }
  return { tris, primitives: (mesh.primitives || []).length };
}

// --------------------------------------------------------------------------------------
// 校验单文件
// --------------------------------------------------------------------------------------
export function validateGlbFile(filePath) {
  const baseName = path.basename(filePath).replace(/\.glb$/i, '');
  const spec = ROUTE2_BUDGETS[baseName];
  const issues = [];
  const add = (level, code, message) => issues.push({ level, code, message });
  const result = {
    file: filePath,
    name: baseName,
    label: spec?.label || baseName,
    bytes: 0,
    triangles: 0,
    uniqueTriangles: 0,
    nodeCount: 0,
    meshCount: 0,
    materialNames: [],
    images: [],
    pendingImages: 0,
    textureCount: 0,
    hasTextures: false,
    bbox: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] },
    roots: [],
    empties: [],
    mounts: {},
    hasDefaultCube: false,
    budget: spec?.max ?? null,
    hero: !!spec?.hero,
    status: 'ok',
    issues,
  };
  try {
    const buf = readFileSync(filePath);
    result.bytes = buf.length;
    const { json, bin } = parseGlb(buf);
    const nodes = json.nodes || [];
    const accessors = json.accessors || [];
    result.nodeCount = nodes.length;
    result.meshCount = (json.meshes || []).length;
    result.materialNames = (json.materials || []).map((m) => m.name || '(unnamed)');
    result.textureCount = (json.textures || []).length;
    result.images = (json.images || []).map((img, i) => {
      const bv = img.bufferView !== undefined ? json.bufferViews?.[img.bufferView] : undefined;
      return {
        name: img.name || `image_${i}`,
        mimeType: img.mimeType || 'unknown',
        bytes: bv ? bv.byteLength : (img.uri ? 0 : 0),
        embedded: img.bufferView !== undefined,
        width: img.width ?? null,
        height: img.height ?? null,
      };
    });
    result.pendingImages = result.images.filter((im) => !im.embedded && im.bytes === 0).length;
    result.hasTextures = result.textureCount > 0 && result.images.length > 0;

    // ---- 遍历场景（世界矩阵 + 三角计数 + 包围盒）----
    const childSet = new Set();
    for (const n of nodes) for (const c of n.children || []) childSet.add(c);
    const sceneRoots = (json.scenes?.[json.scene || 0]?.nodes) || [];
    const rootIndices = sceneRoots.length ? sceneRoots.slice() : nodes.map((_, i) => i).filter((i) => !childSet.has(i));
    result.roots = rootIndices.map((i) => nodes[i]?.name || `node_${i}`);

    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    let triangleTotal = 0;
    let colTris = 0;
    let visibleWithoutCol = 0;
    let meshNodeCount = 0;
    const useColSplit = spec?.special === 'island';

    const visit = (idx, parentM, chain) => {
      const node = nodes[idx];
      if (!node) return;
      const world = mul(parentM, nodeLocalMatrix(node));
      const name = node.name || `node_${idx}`;
      const chainNames = [...chain, name];
      const isCube = /^Cube(\.\d+)?$/.test(name) || (node.mesh !== undefined && json.meshes?.[node.mesh]?.name && /^Cube(\.\d+)?$/.test(json.meshes[node.mesh].name));
      if (isCube) result.hasDefaultCube = true;
      if (node.mesh !== undefined) {
        meshNodeCount += 1;
        const mesh = json.meshes[node.mesh];
        const meshName = mesh?.name || '';
        const { tris } = meshTriangles(json, node.mesh);
        triangleTotal += tris;
        if (useColSplit) {
          const isCol = /COL_Terrain/i.test(name) || /COL_Terrain/i.test(meshName);
          if (isCol) colTris += tris;
          else visibleWithoutCol += tris;
        }
        for (const prim of mesh?.primitives || []) {
          const posIdx = prim.attributes?.POSITION;
          if (posIdx === undefined) continue;
          const mm = accessorMinMax(json, bin, posIdx, accessors[posIdx]?.componentType, accessors[posIdx]?.type);
          if (!mm) continue;
          for (let c = 0; c < 8; c += 1) {
            const p = [c & 1 ? mm.max[0] : mm.min[0], c & 2 ? mm.max[1] : mm.min[1], c & 4 ? mm.max[2] : mm.min[2]];
            const w = transformPoint(world, p);
            for (let k = 0; k < 3; k += 1) {
              if (w[k] < lo[k]) lo[k] = w[k];
              if (w[k] > hi[k]) hi[k] = w[k];
            }
          }
        }
      } else {
        // Empty / 挂点
        result.empties.push(name);
        const isMount = /(_Mount|_Pivot)(_|$)/.test(name) || node.extras?.mount === 'true' || node.extras?.mount === true;
        if (isMount) {
          result.mounts[name] = {
            position: [world[12], world[13], world[14]].map((v) => Math.round(v * 10000) / 10000),
            chain: chainNames.join(' > '),
          };
        }
      }
      for (const c of node.children || []) visit(c, world, chainNames);
    };
    for (const r of rootIndices) visit(r, identity(), []);

    // unique mesh 三角总数（未实例化的 mesh 也计入，便于发现冗余数据）
    let uniqueTris = 0;
    for (let mi = 0; mi < (json.meshes || []).length; mi += 1) uniqueTris += meshTriangles(json, mi).tris;
    result.uniqueTriangles = uniqueTris;
    result.triangles = triangleTotal;
    result.meshNodeCount = meshNodeCount;
    if (lo[0] !== Infinity) {
      const r4 = (v) => Math.round(v * 10000) / 10000;
      result.bbox = {
        min: lo.map(r4),
        max: hi.map(r4),
        size: hi.map((v, k) => r4(v - lo[k])),
      };
    }

    // ---- 通用规则 ----
    if (result.meshCount === 0 || meshNodeCount === 0) add('error', 'E_NO_MESH', '文件中没有可渲染网格');
    if (result.hasDefaultCube) add('error', 'E_DEFAULT_CUBE', '发现默认 Cube 节点/网格（必须清理）');
    if (result.pendingImages > 0) add('warn', 'W_EXTERNAL_IMAGE', `${result.pendingImages} 张贴图未内嵌（无 bufferView）`);

    // ---- 预算 ----
    if (!spec) {
      add('warn', 'W_NO_BUDGET', `未在 ROUTE2_BUDGETS 登记 ${baseName}，仅输出统计不做预算判定`);
    } else if (spec.special === 'island') {
      // 可见地形 ≤ 60k；COL_Terrain 8k–15k 由 R02 自检，这里只提示
      // 若无法识别 COL_Terrain 节点，则按整文件 ≤ visibleMax + colMax 做宽松上限
      if (colTris > 0) {
        if (visibleWithoutCol > spec.visibleMax) {
          add('error', 'E_ISLAND_VISIBLE', `可见地形 ${visibleWithoutCol} tris > ${spec.visibleMax}（不含 COL_Terrain ${colTris}）`);
        }
        if (colTris < spec.colMin || colTris > spec.colMax) {
          add('warn', 'W_ISLAND_COL', `COL_Terrain ${colTris} tris 不在建议范围 ${spec.colMin}–${spec.colMax}（R02 自检项）`);
        }
        result.visibleTriangles = visibleWithoutCol;
        result.collisionTriangles = colTris;
      } else {
        if (triangleTotal > spec.visibleMax + spec.colMax) {
          add('error', 'E_ISLAND_TOTAL', `总三角 ${triangleTotal} > 可见 ${spec.visibleMax} + 碰撞 ${spec.colMax} 上限，且未找到 COL_Terrain 节点`);
        }
        add('info', 'I_ISLAND_COL', '未识别到 COL_Terrain 节点（可能由 R02 以其它方式组织），仅做总量宽松校验');
      }
    } else {
      if (triangleTotal > spec.max) add('error', 'E_BUDGET', `三角数 ${triangleTotal} > 预算 ${spec.max}`);
      if (uniqueTris > triangleTotal + 1) add('warn', 'W_UNUSED_MESH', `存在未被节点引用的网格数据（unique ${uniqueTris} > 实例合计 ${triangleTotal}）`);
    }

    // ---- Hero 专项 ----
    if (spec?.hero) {
      if (!result.roots.includes(baseName)) add('error', 'E_ROOT_NAME', `根节点应命名为 ${baseName}，实际根节点: ${result.roots.join(', ') || '(none)'}`);
      for (const m of spec.mounts || []) {
        if (!result.mounts[m]) add('error', 'E_MOUNT_MISSING', `缺少标准挂点 Empty: ${m}`);
      }
      if ((spec.minMaterials || 0) > 0 && result.materialNames.length < spec.minMaterials) {
        add('warn', 'W_MATERIALS', `材质槽仅 ${result.materialNames.length} 个（建议 ≥ ${spec.minMaterials} 个 PBR 材质）`);
      }
      const badMats = result.materialNames.filter((m) => !m.startsWith('M_'));
      if (badMats.length) add('error', 'E_MATERIAL_NAME', `hero 材质名必须以 M_ 开头: ${badMats.join(', ')}`);
      if (hasNaN(result.bbox.size)) {
        add('error', 'E_BBOX', '无法计算包围盒');
      } else {
        const b = result.bbox;
        if (Math.abs(b.min[1]) > 0.03) add('error', 'E_ORIGIN_Y', `脚底/轮底未对齐 y=0：minY=${b.min[1]}（Three Y-up）`);
        if (Math.abs((b.min[0] + b.max[0]) / 2) > 0.12) add('warn', 'W_ORIGIN_X', `左右未居中：X 中心=${((b.min[0] + b.max[0]) / 2).toFixed(3)}`);
        const dims = spec.bbox || {};
        const h = b.size[1];
        if (dims.height && (h < dims.height[0] || h > dims.height[1])) add('error', 'E_HEIGHT', `高度 ${h} 不在目标范围 ${dims.height[0]}–${dims.height[1]}m`);
        if (dims.length && (b.size[2] < dims.length[0] || b.size[2] > dims.length[1])) add('error', 'E_LENGTH', `车长(Three Z) ${b.size[2]} 不在目标范围 ${dims.length[0]}–${dims.length[1]}m`);
        if (dims.width && (b.size[0] < dims.width[0] || b.size[0] > dims.width[1])) add('error', 'E_WIDTH', `车宽(Three X) ${b.size[0]} 不在目标范围 ${dims.width[0]}–${dims.width[1]}m`);
      }
      if (buf.length > HERO_SIZE_LIMIT_BYTES) add('warn', 'W_SIZE', `文件 ${(buf.length / 1024 / 1024).toFixed(2)}MB 超过建议的 6MB`);
      if (!result.hasTextures) add('info', 'I_NO_TEX', 'hero 未内嵌贴图（使用多材质/纯色 PBR 槽，允许）');
    } else if (spec && spec.max && result.materialNames.length === 0 && result.meshCount > 0) {
      add('info', 'I_NO_MATERIAL', '未找到材质（Three 会用默认材质）');
    }
  } catch (err) {
    result.bytes = existsSync(filePath) ? readFileSync(filePath).length : 0;
    add('error', 'E_PARSE', `GLB 解析/校验失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  result.status = issues.some((i) => i.level === 'error') ? 'error' : (issues.some((i) => i.level === 'warn') ? 'warn' : 'ok');
  return result;
}

function hasNaN(arr) {
  return arr.some((v) => !Number.isFinite(v));
}

// --------------------------------------------------------------------------------------
// 批量扫描 + 表格输出 + CLI
// --------------------------------------------------------------------------------------
export function defaultModelsDir() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', 'apps', 'web-prototype', 'public', 'assets', 'models');
}

export function listGlbFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.glb')).sort().map((f) => path.join(dir, f));
}

export function formatReportLine(r) {
  const mb = (r.bytes / 1024 / 1024).toFixed(2);
  const tex = r.hasTextures ? `tex:${r.images.length}` : 'tex:no';
  const mats = r.materialNames.length ? r.materialNames.join(',') : '-';
  const shortMats = mats.length > 58 ? `${mats.slice(0, 55)}…` : mats;
  const bbox = r.bbox?.size ? `bbox ${r.bbox.size.map((v) => v.toFixed(2)).join('×')}` : 'bbox n/a';
  return [
    r.status.toUpperCase().padEnd(5),
    r.name.padEnd(18),
    `${mb}MB`.padStart(7),
    `${r.triangles}${r.budget ? `/${r.budget}` : ''} tris`.padEnd(16),
    `nodes:${r.nodeCount}`.padEnd(10),
    `mats:${r.materialNames.length}`.padEnd(7),
    tex.padEnd(8),
    bbox,
    `| ${shortMats}`,
  ].join(' ');
}

export function printValidationTable(results, { quiet = false } = {}) {
  if (!results.length) {
    console.log('  (没有找到 *.glb 文件)');
    return;
  }
  if (!quiet) {
    console.log('  状态  模型               大小    三角数            节点      材质    贴图     包围盒(Three XYZ)    | 材质名');
    console.log('  ' + '-'.repeat(140));
  }
  for (const r of results) {
    const line = '  ' + formatReportLine(r);
    if (quiet && r.status === 'ok') continue;
    console.log(line);
    for (const issue of r.issues) {
      if (quiet && issue.level === 'info') continue;
      console.log(`        [${issue.level}] ${issue.code}: ${issue.message}`);
    }
  }
}

async function mainCli(argv) {
  const args = argv.slice(2);
  let jsonOut = '';
  let quiet = false;
  const targets = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--json') { jsonOut = args[i + 1]; i += 1; } else if (args[i] === '--quiet') quiet = true; else if (args[i] === '--help' || args[i] === '-h') {
      console.log('用法: node tools/asset-pipeline/validate-route2-glb.mjs [dir|file.glb ...] [--json out.json] [--quiet]');
      return 0;
    } else if (!args[i].startsWith('--')) targets.push(path.resolve(args[i]));
  }
  const files = [];
  const list = targets.length ? targets : [defaultModelsDir()];
  for (const t of list) {
    if (!existsSync(t)) { console.log(`[validate-route2-glb] 跳过不存在的路径: ${t}`); continue; }
    const st = statSync(t);
    if (st.isDirectory()) files.push(...listGlbFiles(t));
    else if (t.toLowerCase().endsWith('.glb')) files.push(t);
  }
  const uniq = [...new Set(files)].sort();
  console.log(`[validate-route2-glb] 校验 ${uniq.length} 个 GLB（路线2 预算模式）`);
  const results = uniq.map((f) => validateGlbFile(f));
  printValidationTable(results, { quiet });
  const errors = results.reduce((n, r) => n + r.issues.filter((i) => i.level === 'error').length, 0);
  const warns = results.reduce((n, r) => n + r.issues.filter((i) => i.level === 'warn').length, 0);
  console.log(`[validate-route2-glb] 完成：${results.length} 个文件，${results.filter((r) => r.status === 'ok').length} 通过，${warns} 警告，${errors} 错误`);
  if (jsonOut) {
    writeFileSync(jsonOut, JSON.stringify({ date: new Date().toISOString(), results }, null, 2));
    console.log(`[validate-route2-glb] JSON → ${jsonOut}`);
  }
  return errors ? 1 : 0;
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  mainCli(process.argv).then((code) => { process.exitCode = code; }).catch((err) => {
    console.error('[validate-route2-glb] 未捕获错误:', err);
    process.exitCode = 1;
  });
}
