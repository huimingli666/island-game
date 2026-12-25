import { describe, expect, it, vi } from 'vitest';
import { Group } from 'three';
import { AssetLoader } from './AssetLoader';

describe('AssetLoader', () => {
  it('returns the loaded GLB scene when loading succeeds', async () => {
    const loader = new AssetLoader();
    const gltfScene = new Group();
    gltfScene.name = 'SM_IslandSlice_GLB';
    vi.spyOn(loader, 'loadGLB').mockResolvedValueOnce(gltfScene);
    const result = await loader.loadWithFallback('assets/IslandSlice.glb', () => {
      throw new Error('placeholder should not be used');
    });
    expect(result.source).toBe('glb');
    expect(result.object).toBe(gltfScene);
    expect(result.error).toBeUndefined();
    loader.dispose();
  });

  it('smoothly falls back to the whitebox placeholder when the GLB is missing', async () => {
    const loader = new AssetLoader();
    const placeholder = new Group();
    placeholder.name = 'IslandSlice';
    vi.spyOn(loader, 'loadGLB').mockRejectedValueOnce(new Error('404 Not Found'));
    const result = await loader.loadWithFallback('assets/missing.glb', () => placeholder);
    expect(result.source).toBe('placeholder');
    expect(result.object).toBe(placeholder);
    expect(result.error?.message).toBe('404 Not Found');
    loader.dispose();
  });

  it('normalizes non-Error rejections', async () => {
    const loader = new AssetLoader();
    vi.spyOn(loader, 'loadGLB').mockRejectedValueOnce('string failure');
    const result = await loader.loadWithFallback('assets/missing.glb', () => {
      const placeholder = new Group();
      placeholder.name = 'IslandSlice';
      return placeholder;
    });
    expect(result.source).toBe('placeholder');
    expect(result.error?.message).toBe('string failure');
    loader.dispose();
  });
});
