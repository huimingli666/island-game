#!/usr/bin/env node
/**
 * T08 资产校验工具（纯 Node 内置模块，无第三方依赖）：
 * 解析 .glb / .gltf（JSON + 仅用于读取 KTX2 头的二进制切片），按 TDD V1.1 第 6 章校验：
 *   - 网格节点命名：静态 SM_ / 蒙皮 SK_；材质 M_；贴图 T_；
 *   - 面数预算：波比（Poppy）≤ 14k、小金毛（GoldenPuppy）≤ 8k、常规道具 ≤ 5k tris；
 *   - 贴图：必须为 KTX2（禁止 PNG/JPEG 遗留），尺寸为 2 的幂次，常规 ≤ 1024、主角图集 ≤ 2048；
 *   - 纹理必须使用 KHR_texture_basisu 扩展；
 *   - 可选 --require-meshopt：要求启用 EXT_meshopt_compression。
 *
 * 用法：
 *   node tools/asset-pipeline/validate-glb.mjs <file.glb> [...]
 *   node tools/asset-pipeline/validate-glb.mjs --self-test
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const JSON_CHUNK_TYPE = 0x4e4f534a;
const BIN_CHUNK_TYPE = 0x004e4942;
const KTX2_IDENTIFIER = Buffer.from([
  0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export const LIMITS = {
  triangles: {
    poppy: 14000,
    goldenPuppy: 8000,
    regular: 5000,
  },
  textureDimension: {
    regular: 1024,
    hero: 2048,
  },
};

const MESH_NODE_PATTERN = /^(SM_|SK_)/;
const MATERIAL_NAME_PATTERN = /^M_/;
const IMAGE_NAME_PATTERN = /^T_/;
const HERO_IMAGE_PATTERN = /Poppy|GoldenPuppy|Puppy/i;

function isPowerOfTwo(value) {
  return Number.isInteger(value) && value > 0 && (value & (value - 1)) === 0;
}

function classifyTriangleBudget(name) {
  if (/GoldenPuppy|Puppy/i.test(name)) {
    return { label: 'GoldenPuppy', limit: LIMITS.triangles.goldenPuppy };
  }
  if (/Poppy/i.test(name)) {
    return { label: 'Poppy', limit: LIMITS.triangles.poppy };
  }
  return { label: 'regular', limit: LIMITS.triangles.regular };
}

function classifyTextureLimit(name) {
  return HERO_IMAGE_PATTERN.test(name)
    ? { label: 'hero', limit: LIMITS.textureDimension.hero }
    : { label: 'regular', limit: LIMITS.textureDimension.regular };
}

/** 解析 GLB 二进制，返回 { json, bin }；格式非法时抛错。 */
export function parseGlb(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('parseGlb: buffer must be a Buffer');
  }
  if (buffer.length < 20) {
    throw new Error('parseGlb: file too small to be a GLB');
  }
  if (buffer.readUInt32LE(0) !== GLB_MAGIC) {
    throw new Error('parseGlb: invalid magic (expected glTF)');
  }
  const version = buffer.readUInt32LE(4);
  if (version !== GLB_VERSION) {
    throw new Error(`parseGlb: unsupported GLB version ${version}`);
  }
  const declaredLength = buffer.readUInt32LE(8);
  if (declaredLength > buffer.length) {
    throw new Error('parseGlb: truncated GLB (declared length exceeds file)');
  }
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= declaredLength) {
    const chunkLength = buffer.readUInt32LE(offset);
    const chunkType = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkLength;
    if (chunkEnd > declaredLength) {
      throw new Error('parseGlb: chunk exceeds declared GLB length');
    }
    const chunk = buffer.subarray(chunkStart, chunkEnd);
    if (chunkType === JSON_CHUNK_TYPE) {
      json = JSON.parse(chunk.toString('utf8').replace(/\0+$/u, ''));
    } else if (chunkType === BIN_CHUNK_TYPE) {
      bin = chunk;
    }
    offset = chunkEnd;
  }
  if (!json) {
    throw new Error('parseGlb: missing JSON chunk');
  }
  return { json, bin };
}

/** 从文件加载文档：支持 .glb 与 .gltf。 */
export function loadDocument(filePath) {
  const buffer = readFileSync(filePath);
  const isGlb =
    buffer.length >= 4 && buffer.readUInt32LE(0) === GLB_MAGIC;
  if (isGlb) {
    const { json, bin } = parseGlb(buffer);
    return { json, bin, baseDir: path.dirname(filePath) };
  }
  return {
    json: JSON.parse(buffer.toString('utf8')),
    bin: null,
    baseDir: path.dirname(filePath),
  };
}

function readKtx2Dimensions(bytes) {
  if (!bytes || bytes.length < 28) return null;
  if (!bytes.subarray(0, 12).equals(KTX2_IDENTIFIER)) return null;
  const width = bytes.readUInt32LE(20);
  const height = bytes.readUInt32LE(24);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function resolveImageBytes(image, bin, document) {
  if (!image || typeof image !== 'object') return null;
  if (typeof image.bufferView === 'number') {
    const bufferView = document.json.bufferViews?.[image.bufferView];
    if (!bufferView) return null;
    const bufferIndex = bufferView.buffer ?? 0;
    const byteOffset = bufferView.byteOffset ?? 0;
    const byteLength = bufferView.byteLength ?? 0;
    if (bufferIndex === 0 && bin) {
      return bin.subarray(byteOffset, byteOffset + byteLength);
    }
    const bufferDef = document.json.buffers?.[bufferIndex];
    if (bufferDef && typeof bufferDef.uri === 'string' && !bufferDef.uri.startsWith('data:')) {
      const bufferPath = path.resolve(document.baseDir, decodeURIComponent(bufferDef.uri));
      if (existsSync(bufferPath)) {
        const full = readFileSync(bufferPath);
        return full.subarray(byteOffset, byteOffset + byteLength);
      }
    }
    return null;
  }
  if (typeof image.uri === 'string') {
    if (image.uri.startsWith('data:')) {
      const comma = image.uri.indexOf(',');
      if (comma < 0) return null;
      return Buffer.from(image.uri.slice(comma + 1), 'base64');
    }
    const imagePath = path.resolve(document.baseDir, decodeURIComponent(image.uri));
    if (!existsSync(imagePath)) return null;
    return readFileSync(imagePath);
  }
  return null;
}

function meshTriangleCount(document, meshIndex) {
  const mesh = document.json.meshes?.[meshIndex];
  if (!mesh || !Array.isArray(mesh.primitives)) return 0;
  let triangles = 0;
  for (const primitive of mesh.primitives) {
    const accessorIndex =
      typeof primitive.indices === 'number'
        ? primitive.indices
        : primitive.attributes?.POSITION;
    const accessor =
      typeof accessorIndex === 'number' ? document.json.accessors?.[accessorIndex] : undefined;
    const elementCount = typeof accessor?.count === 'number' ? accessor.count : 0;
    triangles += Math.floor(elementCount / 3);
  }
  return triangles;
}

function meshIsSkinned(document, node, meshIndex) {
  if (typeof node.skin === 'number') return true;
  const mesh = document.json.meshes?.[meshIndex];
  if (!mesh || !Array.isArray(mesh.primitives)) return false;
  return mesh.primitives.some(
    (primitive) =>
      primitive.attributes && Object.prototype.hasOwnProperty.call(primitive.attributes, 'JOINTS_0'),
  );
}

/**
 * 校验已解析的 glTF 文档。
 * @param {object} document { json, bin, baseDir }
 * @param {{ requireMeshopt?: boolean, baseDir?: string }} options
 */
export function validateDocument(document, options = {}) {
  const normalized = {
    json: document.json,
    bin: document.bin ?? null,
    baseDir: document.baseDir ?? options.baseDir ?? process.cwd(),
  };
  const { json } = normalized;
  const violations = [];
  const stats = {
    nodes: 0,
    meshNodes: 0,
    materials: 0,
    images: 0,
    textures: 0,
    totalTriangles: 0,
  };

  const add = (code, message) => {
    violations.push({ code, message });
  };

  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    add('invalid_document', 'glTF 文档必须是 JSON 对象');
    return { valid: false, violations, stats };
  }

  const extensionsUsed = Array.isArray(json.extensionsUsed) ? json.extensionsUsed : [];

  // ---------------- nodes & meshes ----------------
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  stats.nodes = nodes.length;
  if (nodes.length === 0) {
    add('missing_nodes', 'glTF 至少需要一个节点');
  }
  nodes.forEach((node, nodeIndex) => {
    if (!node || typeof node !== 'object') {
      add('invalid_node', `nodes[${nodeIndex}] 必须是对象`);
      return;
    }
    const name = typeof node.name === 'string' ? node.name : '';
    if (typeof node.mesh === 'number') {
      stats.meshNodes += 1;
      if (!MESH_NODE_PATTERN.test(name)) {
        add(
          'node_naming',
          `网格节点 #${nodeIndex}（${name || '<未命名>'}）必须以 SM_（静态）或 SK_（角色/蒙皮）开头`,
        );
      }
      const skinned = meshIsSkinned(normalized, node, node.mesh);
      if (MESH_NODE_PATTERN.test(name)) {
        if (skinned && !name.startsWith('SK_')) {
          add('node_skinned_prefix', `蒙皮节点 "${name}" 必须使用 SK_ 前缀`);
        }
        if (!skinned && !name.startsWith('SM_')) {
          add('node_static_prefix', `静态网格节点 "${name}" 必须使用 SM_ 前缀`);
        }
      }
      const triangles = meshTriangleCount(normalized, node.mesh);
      stats.totalTriangles += triangles;
      const budget = classifyTriangleBudget(name);
      if (triangles > budget.limit) {
        add(
          'triangle_budget',
          `节点 "${name || `<节点 #${nodeIndex}>`}" 面数 ${triangles} 超过 ${budget.label} 上限 ${budget.limit} tris`,
        );
      }
    }
  });

  // ---------------- materials ----------------
  const materials = Array.isArray(json.materials) ? json.materials : [];
  stats.materials = materials.length;
  materials.forEach((material, index) => {
    const name = typeof material?.name === 'string' ? material.name : '';
    if (!MATERIAL_NAME_PATTERN.test(name)) {
      add('material_naming', `材质 #${index}（${name || '<未命名>'}）必须以 M_ 开头`);
    }
  });

  // ---------------- textures & images ----------------
  const textures = Array.isArray(json.textures) ? json.textures : [];
  const images = Array.isArray(json.images) ? json.images : [];
  stats.textures = textures.length;
  stats.images = images.length;

  if (textures.length > 0 && !extensionsUsed.includes('KHR_texture_basisu')) {
    add('missing_basisu_extension', '存在纹理但 extensionsUsed 未声明 KHR_texture_basisu');
  }
  textures.forEach((texture, index) => {
    const source = texture?.extensions?.KHR_texture_basisu?.source;
    if (typeof source !== 'number') {
      add(
        'texture_not_ktx2',
        `纹理 #${index} 必须通过 KHR_texture_basisu 引用 KTX2/BasisU 图像`,
      );
    }
  });

  images.forEach((image, index) => {
    const name = typeof image?.name === 'string' ? image.name : '';
    if (!IMAGE_NAME_PATTERN.test(name)) {
      add('image_naming', `图像 #${index}（${name || '<未命名>'}）必须以 T_ 开头`);
    }
    const mimeType = image?.mimeType;
    if (mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/webp') {
      add(
        'uncompressed_texture',
        `图像 "${name || `#${index}`}" 为未压缩 ${mimeType}，必须替换为 KTX2（Basis Universal）`,
      );
    } else if (mimeType !== 'image/ktx2') {
      add(
        'texture_mime',
        `图像 "${name || `#${index}`}" 的 mimeType 必须为 image/ktx2（实际：${mimeType ?? '未声明'}）`,
      );
    }

    const bytes = resolveImageBytes(image, normalized.bin, normalized);
    const dimensions = readKtx2Dimensions(bytes);
    if (!dimensions) {
      add(
        'texture_unreadable',
        `无法从图像 "${name || `#${index}`}" 读取 KTX2 头（文件缺失或不是有效 KTX2）`,
      );
      return;
    }
    if (!isPowerOfTwo(dimensions.width) || !isPowerOfTwo(dimensions.height)) {
      add(
        'texture_power_of_two',
        `图像 "${name || `#${index}`}" 尺寸 ${dimensions.width}×${dimensions.height} 不是 2 的幂次`,
      );
    }
    const limit = classifyTextureLimit(name);
    if (dimensions.width > limit.limit || dimensions.height > limit.limit) {
      add(
        'texture_size',
        `图像 "${name || `#${index}`}" 尺寸 ${dimensions.width}×${dimensions.height} 超过 ${limit.label} 上限 ${limit.limit}px`,
      );
    }
  });

  // ---------------- optional meshopt ----------------
  if (options.requireMeshopt) {
    const required = Array.isArray(json.extensionsRequired) ? json.extensionsRequired : [];
    if (
      !extensionsUsed.includes('EXT_meshopt_compression') &&
      !required.includes('EXT_meshopt_compression')
    ) {
      add('missing_meshopt', '缺少 EXT_meshopt_compression（请使用 optimize-glb.mjs --compress meshopt）');
    }
  }

  return { valid: violations.length === 0, violations, stats };
}

/** 校验单个文件。 */
export function validateFile(filePath, options = {}) {
  let document;
  try {
    document = loadDocument(filePath);
  } catch (error) {
    return {
      valid: false,
      violations: [
        {
          code: 'parse_error',
          message: `解析失败：${error instanceof Error ? error.message : String(error)}`,
        },
      ],
      stats: { nodes: 0, meshNodes: 0, materials: 0, images: 0, textures: 0, totalTriangles: 0 },
    };
  }
  return validateDocument(document, options);
}

// ---------------------------------------------------------------------------
// self-test fixtures
// ---------------------------------------------------------------------------

function createKtx2Header(width, height) {
  const header = Buffer.alloc(48);
  KTX2_IDENTIFIER.copy(header, 0);
  header.writeUInt32LE(width, 20);
  header.writeUInt32LE(height, 24);
  return header;
}

function buildGlb(json, bin) {
  const jsonChunk = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPaddedLength = Math.ceil(jsonChunk.length / 4) * 4;
  const jsonPadding = jsonPaddedLength - jsonChunk.length;
  const binChunk = bin ?? Buffer.alloc(0);
  const binPaddedLength = Math.ceil(binChunk.length / 4) * 4;
  const binPadding = binPaddedLength - binChunk.length;
  const totalLength = 12 + 8 + jsonPaddedLength + 8 + binPaddedLength;
  const buffer = Buffer.alloc(totalLength);
  buffer.writeUInt32LE(GLB_MAGIC, 0);
  buffer.writeUInt32LE(GLB_VERSION, 4);
  buffer.writeUInt32LE(totalLength, 8);
  buffer.writeUInt32LE(jsonPaddedLength, 12);
  buffer.writeUInt32LE(JSON_CHUNK_TYPE, 16);
  jsonChunk.copy(buffer, 20);
  buffer.fill(0x20, 20 + jsonChunk.length, 20 + jsonPaddedLength);
  const binHeaderOffset = 20 + jsonPaddedLength;
  buffer.writeUInt32LE(binPaddedLength, binHeaderOffset);
  buffer.writeUInt32LE(BIN_CHUNK_TYPE, binHeaderOffset + 4);
  binChunk.copy(buffer, binHeaderOffset + 8);
  void jsonPadding;
  if (binPadding > 0) {
    buffer.fill(0, binHeaderOffset + 8 + binChunk.length, binHeaderOffset + 8 + binPaddedLength);
  }
  return buffer;
}

function createValidFixture(options = {}) {
  const textureWidth = options.textureWidth ?? 512;
  const textureHeight = options.textureHeight ?? 512;
  const imageName = options.imageName ?? 'T_TestProp_Albedo';
  const materialName = options.materialName ?? 'M_Paint';
  const nodeName = options.nodeName ?? 'SM_TestProp';
  const imageMimeType = options.imageMimeType ?? 'image/ktx2';
  const useBasisu = options.useBasisu ?? true;

  const bin = createKtx2Header(textureWidth, textureHeight);
  const json = {
    asset: { version: '2.0', generator: 'validate-glb self-test' },
    extensionsUsed: useBasisu ? ['KHR_texture_basisu'] : [],
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [
      { name: nodeName, mesh: 0 },
      { name: 'SK_Poppy', mesh: 1 },
    ],
    meshes: [
      {
        name: nodeName,
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }],
      },
      {
        name: 'SK_Poppy',
        primitives: [
          { attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 4 }, indices: 3, material: 0 },
        ],
      },
    ],
    accessors: [
      { componentType: 5126, count: 8, type: 'VEC3' },
      { componentType: 5123, count: 36, type: 'SCALAR' }, // 12 tris
      { componentType: 5121, count: 8, type: 'VEC4' },
      { componentType: 5123, count: 36, type: 'SCALAR' }, // 12 tris
      { componentType: 5126, count: 8, type: 'VEC4' },
    ],
    materials: [{ name: materialName }],
    textures: [
      useBasisu
        ? { name: 'T_TestProp_Albedo', extensions: { KHR_texture_basisu: { source: 0 } } }
        : { name: 'T_TestProp_Albedo', source: 0 },
    ],
    images: [
      {
        name: imageName,
        mimeType: imageMimeType,
        bufferView: 0,
      },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    buffers: [{ byteLength: bin.length }],
  };
  return { json, bin };
}

function addMeshNode(document, { name, triangles, skinned = false }) {
  const indexAccessor = document.json.accessors.push({
    componentType: 5123,
    count: triangles * 3,
    type: 'SCALAR',
  }) - 1;
  const meshIndex = document.json.meshes.push({
    name,
    primitives: [
      {
        attributes: skinned
          ? { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 4 }
          : { POSITION: 0 },
        indices: indexAccessor,
        material: 0,
      },
    ],
  }) - 1;
  const nodeIndex = document.json.nodes.push({ name, mesh: meshIndex }) - 1;
  document.json.scenes[0].nodes.push(nodeIndex);
  return nodeIndex;
}

function expectViolation(result, code, fragment, label) {
  const hit = result.violations.find(
    (violation) =>
      violation.code === code && (fragment === undefined || violation.message.includes(fragment)),
  );
  if (!hit) {
    throw new Error(
      `[${label}] 预期违规 ${code}${fragment ? `（包含 "${fragment}"）` : ''} 未出现；实际：${JSON.stringify(
        result.violations,
      )}`,
    );
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(`self-test 断言失败：${message}`);
}

function validDocumentFromFixture(fixture) {
  return { json: fixture.json, bin: fixture.bin, baseDir: process.cwd() };
}

export function runSelfTest() {
  const checks = [];
  const run = (name, fn) => {
    fn();
    checks.push(name);
  };

  run('valid fixture passes (GLB + file pipeline)', () => {
    const fixture = createValidFixture();
    const glb = buildGlb(fixture.json, fixture.bin);
    const parsed = parseGlb(glb);
    const result = validateDocument(validDocumentFromFixture(parsed));
    assert(result.valid, `合法样例被误判：${JSON.stringify(result.violations)}`);
    assert(result.stats.totalTriangles === 24, '合法样例总面数应为 24');
    assert(result.stats.nodes === 2, '合法样例节点数应为 2');

    const dir = mkdtempSync(path.join(tmpdir(), 'island-validate-'));
    try {
      const file = path.join(dir, 'valid.glb');
      writeFileSync(file, glb);
      const fileResult = validateFile(file);
      assert(fileResult.valid, '文件级校验应通过');
      const badFile = path.join(dir, 'bad.glb');
      writeFileSync(badFile, glb.subarray(0, 8));
      const badResult = validateFile(badFile);
      assert(!badResult.valid, '截断 GLB 应失败');
      assert(badResult.violations.some((v) => v.code === 'parse_error'), '应报告 parse_error');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  run('rejects missing SM_/SK_/M_/T_ naming prefixes', () => {
    const fixture = createValidFixture({
      nodeName: 'Cube',
      materialName: 'Paint',
      imageName: 'Albedo',
    });
    const result = validateDocument(validDocumentFromFixture(fixture));
    assert(!result.valid, '非法命名应校验失败');
    expectViolation(result, 'node_naming', 'Cube', 'node naming');
    expectViolation(result, 'material_naming', 'Paint', 'material naming');
    expectViolation(result, 'image_naming', 'Albedo', 'image naming');
  });

  run('rejects wrong skinned / static node prefix', () => {
    const fixture = createValidFixture();
    fixture.json.nodes[1].name = 'SM_PoppyNotSkinnedPrefix';
    const result = validateDocument(validDocumentFromFixture(fixture));
    expectViolation(result, 'node_skinned_prefix', 'SM_PoppyNotSkinnedPrefix', 'skinned prefix');

    const fixture2 = createValidFixture();
    fixture2.json.nodes[0].name = 'SK_TestProp';
    const result2 = validateDocument(validDocumentFromFixture(fixture2));
    expectViolation(result2, 'node_static_prefix', 'SK_TestProp', 'static prefix');
  });

  run('rejects triangle budgets for Poppy / GoldenPuppy / regular props', () => {
    const poppy = createValidFixture();
    addMeshNode(poppy, { name: 'SK_Poppy_Heavy', triangles: 15000, skinned: true });
    expectViolation(
      validateDocument(validDocumentFromFixture(poppy)),
      'triangle_budget',
      'SK_Poppy_Heavy',
      'Poppy budget',
    );

    const poppyOk = createValidFixture();
    addMeshNode(poppyOk, { name: 'SK_Poppy_Fine', triangles: 14000, skinned: true });
    const poppyOkResult = validateDocument(validDocumentFromFixture(poppyOk));
    assert(
      !poppyOkResult.violations.some((v) => v.code === 'triangle_budget'),
      'Poppy 14k 应恰好通过',
    );

    const puppy = createValidFixture();
    addMeshNode(puppy, { name: 'SK_GoldenPuppy', triangles: 9000, skinned: true });
    expectViolation(
      validateDocument(validDocumentFromFixture(puppy)),
      'triangle_budget',
      'SK_GoldenPuppy',
      'Puppy budget',
    );

    const prop = createValidFixture();
    addMeshNode(prop, { name: 'SM_HeavyProp', triangles: 6000 });
    expectViolation(
      validateDocument(validDocumentFromFixture(prop)),
      'triangle_budget',
      'SM_HeavyProp',
      'regular budget',
    );
  });

  run('rejects uncompressed PNG/JPEG and textures without KHR_texture_basisu', () => {
    const fixture = createValidFixture({
      imageMimeType: 'image/png',
      useBasisu: false,
    });
    // PNG 图像没有有效 KTX2 头，因此应同时被未压缩纹理与纹理格式规则拦截
    const result = validateDocument(validDocumentFromFixture(fixture));
    expectViolation(result, 'uncompressed_texture', 'image/png', 'png texture');
    expectViolation(result, 'texture_not_ktx2', undefined, 'basisu extension');
    expectViolation(result, 'missing_basisu_extension', undefined, 'extensionsUsed');
  });

  run('rejects oversize / non-power-of-two textures and allows hero 2048', () => {
    const regularTooBig = createValidFixture({ textureWidth: 2048, textureHeight: 2048 });
    expectViolation(
      validateDocument(validDocumentFromFixture(regularTooBig)),
      'texture_size',
      '2048×2048',
      'regular texture limit',
    );

    const heroOk = createValidFixture({
      imageName: 'T_Poppy_Atlas',
      textureWidth: 2048,
      textureHeight: 2048,
    });
    assert(
      validateDocument(validDocumentFromFixture(heroOk)).valid,
      '主角 2048 图集应通过',
    );

    const heroTooBig = createValidFixture({
      imageName: 'T_GoldenPuppy_Atlas',
      textureWidth: 4096,
      textureHeight: 2048,
    });
    expectViolation(
      validateDocument(validDocumentFromFixture(heroTooBig)),
      'texture_size',
      '4096×2048',
      'hero texture limit',
    );

    const nonPower = createValidFixture({ textureWidth: 768, textureHeight: 512 });
    expectViolation(
      validateDocument(validDocumentFromFixture(nonPower)),
      'texture_power_of_two',
      '768×512',
      'power of two',
    );
  });

  run('optional meshopt requirement and malformed GLB handling', () => {
    const fixture = createValidFixture();
    const result = validateDocument(validDocumentFromFixture(fixture), {
      requireMeshopt: true,
    });
    expectViolation(result, 'missing_meshopt', undefined, 'meshopt requirement');

    let threw = false;
    try {
      parseGlb(Buffer.from('not a glb file at all, definitely too short'));
    } catch {
      threw = true;
    }
    assert(threw, '非法 GLB 头应抛错');

    const badVersion = buildGlb(fixture.json, fixture.bin);
    badVersion.writeUInt32LE(3, 4);
    let threwVersion = false;
    try {
      parseGlb(badVersion);
    } catch {
      threwVersion = true;
    }
    assert(threwVersion, '不支持的 GLB version 应抛错');
  });

  return checks;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function printUsage() {
  console.log(
    [
      '用法：',
      '  node tools/asset-pipeline/validate-glb.mjs <file.glb|file.gltf> [...] [--require-meshopt]',
      '  node tools/asset-pipeline/validate-glb.mjs --self-test',
      '',
      '规则：SM_/SK_ 节点命名、M_ 材质、T_ 贴图、KTX2/BasisU、2 的幂次尺寸、面数预算。',
    ].join('\n'),
  );
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    printUsage();
    return 0;
  }
  if (argv.includes('--self-test')) {
    try {
      const checks = runSelfTest();
      console.log(`[validate-glb] self-test passed (${checks.length} groups):`);
      for (const name of checks) console.log(`  ✓ ${name}`);
      return 0;
    } catch (error) {
      console.error(`[validate-glb] self-test FAILED: ${error instanceof Error ? error.message : error}`);
      return 1;
    }
  }

  const requireMeshopt = argv.includes('--require-meshopt');
  const jsonOutput = argv.includes('--json');
  const files = argv.filter((arg) => !arg.startsWith('--'));
  if (files.length === 0) {
    printUsage();
    return 1;
  }

  let allValid = true;
  const reports = [];
  for (const file of files) {
    const result = validateFile(file, { requireMeshopt });
    allValid = allValid && result.valid;
    reports.push({ file, ...result });
    if (!jsonOutput) {
      if (result.valid) {
        console.log(
          `✓ ${file} — nodes=${result.stats.nodes}, meshNodes=${result.stats.meshNodes}, ` +
            `triangles=${result.stats.totalTriangles}, images=${result.stats.images}, textures=${result.stats.textures}`,
        );
      } else {
        console.error(`✗ ${file} — ${result.violations.length} 个问题：`);
        for (const violation of result.violations) {
          console.error(`  - [${violation.code}] ${violation.message}`);
        }
      }
    }
  }
  if (jsonOutput) {
    console.log(JSON.stringify(reports, null, 2));
  }
  return allValid ? 0 : 1;
}

const isEntryPoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntryPoint) {
  process.exitCode = main(process.argv.slice(2));
}
