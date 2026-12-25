/**
 * 天空 IBL 环境贴图：
 * 使用 Three.js 内置 PMREMGenerator 从程序化天空场景生成轻量环境贴图，
 * 赋给 scene.environment 以激活 ToonPbrMaterial 的烤漆高光与环境反射（不引入外部 HDR / 网络资源）。
 */

import {
  BackSide,
  Color,
  Mesh,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  type ColorRepresentation,
  type Texture,
  type WebGLRenderer,
} from 'three';

export interface SkyEnvironmentOptions {
  topColor?: ColorRepresentation;
  midColor?: ColorRepresentation;
  horizonColor?: ColorRepresentation;
  bottomColor?: ColorRepresentation;
  sunColor?: ColorRepresentation;
  sunDirection?: readonly [number, number, number];
}

export interface SkyEnvironment {
  texture: Texture;
  dispose(): void;
}

const ENV_VERTEX_SHADER = /* glsl */ `
varying vec3 vDirection;

void main() {
  vDirection = normalize( mat3( modelMatrix ) * position );
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;

const ENV_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uTopColor;
uniform vec3 uMidColor;
uniform vec3 uHorizonColor;
uniform vec3 uBottomColor;
uniform vec3 uSunColor;
uniform vec3 uSunDirection;

varying vec3 vDirection;

void main() {
  vec3 dir = normalize( vDirection );
  float up = max( dir.y, 0.0 );
  vec3 color = mix( uHorizonColor, uMidColor, smoothstep( 0.0, 0.30, up ) );
  color = mix( color, uTopColor, smoothstep( 0.24, 0.86, up ) );
  // 下半球：草地/沙滩的柔和绿色反弹光
  color = mix( color, uBottomColor, smoothstep( 0.0, -0.42, dir.y ) );
  vec3 sunDir = normalize( uSunDirection );
  float sunDot = max( dot( dir, sunDir ), 0.0 );
  float halo = pow( sunDot, 6.0 ) * 0.20 + pow( sunDot, 32.0 ) * 0.45 + pow( sunDot, 200.0 ) * 1.1;
  color += uSunColor * halo;
  gl_FragColor = vec4( color, 1.0 );
}
`;

export function createSkyEnvironment(
  renderer: WebGLRenderer,
  options: SkyEnvironmentOptions = {},
): SkyEnvironment {
  const scene = new Scene();
  const geometry = new SphereGeometry(40, 32, 16);
  const material = new ShaderMaterial({
    name: 'M_SkyEnvironment',
    uniforms: {
      uTopColor: { value: new Color(options.topColor ?? 0x1f78e8) },
      uMidColor: { value: new Color(options.midColor ?? 0x64b5f6) },
      uHorizonColor: { value: new Color(options.horizonColor ?? 0xcdeaff) },
      uBottomColor: { value: new Color(options.bottomColor ?? 0x8fca86) },
      uSunColor: { value: new Color(options.sunColor ?? 0xfff1c9) },
      uSunDirection: {
        value: new Vector3(...(options.sunDirection ?? [0.56, 0.66, -0.5])),
      },
    },
    vertexShader: ENV_VERTEX_SHADER,
    fragmentShader: ENV_FRAGMENT_SHADER,
    side: BackSide,
    depthWrite: false,
    toneMapped: false,
  });
  const dome = new Mesh(geometry, material);
  dome.name = 'SM_SkyEnvironmentDome';
  scene.add(dome);

  const generator = new PMREMGenerator(renderer);
  let renderTarget: ReturnType<PMREMGenerator['fromScene']> | null = null;
  try {
    generator.compileCubemapShader();
    renderTarget = generator.fromScene(scene, 0.035, 0.1, 120);
  } finally {
    generator.dispose();
    geometry.dispose();
    material.dispose();
    scene.clear();
  }
  if (!renderTarget) {
    throw new Error('createSkyEnvironment: PMREMGenerator.fromScene failed');
  }
  const target = renderTarget;
  let disposed = false;
  return {
    texture: target.texture,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      target.dispose();
    },
  };
}

