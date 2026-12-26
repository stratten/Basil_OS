import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ORB_SURFACE_TEXTURE_STRENGTH, createConstellationOrbMaterial, type ConstellationOrbMaterialOptions } from '../constellationOrbShader';

function options(overrides: Partial<ConstellationOrbMaterialOptions> = {}): ConstellationOrbMaterialOptions {
  return {
    baseColor: new THREE.Color(0x2f5fe0),
    accentColor: new THREE.Color(0x9fb8ff),
    glowColor: new THREE.Color(0x2f5fe0),
    glowIntensity: 0.14,
    causticStrength: 0.2,
    phaseOffset: 1.3,
    pulseSpeed: 0,
    opacity: 1,
    isLightTheme: false,
    coreColor: new THREE.Color(0xf2c230),
    coreMarkColor: new THREE.Color(0x222222),
    coreStrength: 0,
    ...overrides,
  };
}

describe('orb surface texture', () => {
  it('is on by default at the designed strength', () => {
    const material = createConstellationOrbMaterial(options());
    expect(ORB_SURFACE_TEXTURE_STRENGTH).toBe(1);
    expect(material.uniforms.uSurfaceTexture.value).toBe(ORB_SURFACE_TEXTURE_STRENGTH);
  });

  it('can be turned off or scaled per orb', () => {
    expect(createConstellationOrbMaterial(options({ surfaceTexture: 0 })).uniforms.uSurfaceTexture.value).toBe(0);
    expect(createConstellationOrbMaterial(options({ surfaceTexture: 0.5 })).uniforms.uSurfaceTexture.value).toBe(0.5);
  });

  it('is applied to the shell body only after the cheap bloom-pass return, and fades its fine detail by pixel footprint', () => {
    const shader = createConstellationOrbMaterial(options()).fragmentShader;
    const bloomReturn = shader.indexOf('if (uBloomGain < 1.0)');
    const textureUse = shader.indexOf('if (uSurfaceTexture > 0.0)');
    expect(bloomReturn).toBeGreaterThan(-1);
    expect(textureUse).toBeGreaterThan(bloomReturn);
    expect(shader).toContain('fwidth(surfaceDir)');
    expect(shader).toContain('mottleShown');
    expect(shader).toContain('grainShown');
  });
});

describe('orb bloom output across the opaque threshold', () => {
  it('scales the glow color by the gain only for an opaque orb, so it is continuous where the orb switches to blending', () => {
    const shader = createConstellationOrbMaterial(options()).fragmentShader;
    expect(shader).toContain('const float ORB_OPAQUE_FROM = 0.99;');
    expect(shader).toContain('float blended = 1.0 - step(ORB_OPAQUE_FROM, uOpacity);');
    expect(shader).toContain('mix(uBloomGain, 1.0, blended)');
  });

  it('uses the same 0.99 threshold as the material for opaque versus see-through', () => {
    expect(createConstellationOrbMaterial(options({ opacity: 0.99 })).transparent).toBe(false);
    expect(createConstellationOrbMaterial(options({ opacity: 0.98 })).transparent).toBe(true);
  });
});
