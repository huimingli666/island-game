import { describe, expect, it } from 'vitest';
import {
  computeModelNormalization,
  getEnabledManifestEntries,
  type AssetManifest,
} from './RealAssetRegistry';

describe('RealAssetRegistry helpers', () => {
  it('normalizes model height and grounds minY to zero', () => {
    const result = computeModelNormalization(-0.5, 2.2, 1.35);
    expect(result.scale).toBeCloseTo(0.5, 5);
    expect(result.offsetY).toBeCloseTo(0.25, 5);
  });

  it('safely handles degenerate bounding boxes', () => {
    expect(computeModelNormalization(0, 0, 2)).toEqual({ scale: 1, offsetY: 0 });
    expect(computeModelNormalization(0, 2, 0)).toEqual({ scale: 1, offsetY: 0 });
  });

  it('filters only enabled manifest entries so default zero-asset mode triggers no 404s', () => {
    const manifest: AssetManifest = {
      version: 1,
      skybox: { enabled: false, url: 'assets/skybox/shinkai_sky.jpg' },
      textures: {
        grassAlbedo: { enabled: false, url: 'assets/textures/grass.jpg' },
        roadAlbedo: { enabled: true, url: 'assets/textures/road.jpg' },
      },
      models: [
        {
          id: 'poppy',
          targetNode: 'SK_Poppy',
          url: 'assets/models/SK_Poppy.glb',
          enabled: true,
          mode: 'replace',
          targetHeightM: 1.35,
        },
        {
          id: 'home',
          targetNode: 'SM_Home',
          url: 'assets/models/SM_Home.glb',
          enabled: false,
          mode: 'replace',
          targetHeightM: 5.2,
        },
      ],
    };

    const enabled = getEnabledManifestEntries(manifest);
    expect(enabled.skybox).toBeNull();
    expect(enabled.textures.map((t) => t.key)).toEqual(['roadAlbedo']);
    expect(enabled.models.map((m) => m.id)).toEqual(['poppy']);
  });
});
