import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/** The camera layer holding what glows: the orbs, glow sprites, needs-you halos, the selection glow and the edges. Everything else stays on layer 0 only, so it is drawn in the normal pass and never blooms. */
export const BLOOM_LAYER = 1;

/**
 * How strongly the orbs themselves feed the bloom while it is drawn. The orb shader multiplies its output by this, and it is 1 for every normal frame. The orbs are drawn into the bloom with this gain below 1 because the bloom is then spread back over them as well as around them, so a full-strength orb would blow out its own surface. It is lower on a light canvas, where the same spread darkens the orb instead of lighting it.
 */
export const orbBloomGain = { value: 1 };
const DARK_ORB_BLOOM_GAIN = 0.28;
const LIGHT_ORB_BLOOM_GAIN = 0.2;

/** Blur levels, each half the size of the one before. The first is half the pane. */
const BLOOM_LEVELS = 4;
/** How much each level adds to the result: the tight levels give the glow its body, the wide ones its reach. */
const LEVEL_WEIGHTS = [1.0, 0.75, 0.5, 0.3];
/** Overall brightness of the bloom added over the normal image. */
const BLOOM_STRENGTH = 0.32;
/** Overall strength of the tint spread over a light canvas, which has no room to add light to. */
const LIGHT_BLOOM_STRENGTH = 0.6;
/** Stretches the blur taps apart, widening every level. 1 is a plain blur. */
const BLUR_SPREAD = 1.4;

const FULLSCREEN_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const COPY_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tDiffuse;
  varying vec2 vUv;
  void main() {
    gl_FragColor = texture2D(tDiffuse, vUv);
  }
`;

/** A five-tap Gaussian along one axis, using the hardware's linear filtering to read two texels per tap. */
const BLUR_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform vec2 uDirection;
  varying vec2 vUv;
  void main() {
    vec2 offsetNear = uDirection * 1.3846153846;
    vec2 offsetFar = uDirection * 3.2307692308;
    vec4 color = texture2D(tDiffuse, vUv) * 0.2270270270;
    color += (texture2D(tDiffuse, vUv + offsetNear) + texture2D(tDiffuse, vUv - offsetNear)) * 0.3162162162;
    color += (texture2D(tDiffuse, vUv + offsetFar) + texture2D(tDiffuse, vUv - offsetFar)) * 0.0702702703;
    gl_FragColor = color;
  }
`;

/** Adds every blurred level over what is already on screen. The result goes through the renderer's own tone mapping and color conversion, like everything else drawn to the screen. */
const COMPOSITE_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tBlur0;
  uniform sampler2D tBlur1;
  uniform sampler2D tBlur2;
  uniform sampler2D tBlur3;
  uniform vec4 uWeights;
  uniform float uStrength;
  varying vec2 vUv;
  void main() {
    vec3 bloom = texture2D(tBlur0, vUv).rgb * uWeights.x
      + texture2D(tBlur1, vUv).rgb * uWeights.y
      + texture2D(tBlur2, vUv).rgb * uWeights.z
      + texture2D(tBlur3, vUv).rgb * uWeights.w;
    gl_FragColor = vec4(bloom * uStrength, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Spreads the glow over a light canvas. Light added to a pale background would clip to white and show nothing, so this works the other way round: each blurred level darkens the frame in every channel the glow's color does not carry, so a blue glow leaves a soft blue haze. It multiplies the frame, so it needs no tone mapping or color conversion of its own. */
const LIGHT_COMPOSITE_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tBlur0;
  uniform sampler2D tBlur1;
  uniform sampler2D tBlur2;
  uniform sampler2D tBlur3;
  uniform vec4 uWeights;
  uniform float uStrength;
  varying vec2 vUv;
  void main() {
    vec4 sum = texture2D(tBlur0, vUv) * uWeights.x
      + texture2D(tBlur1, vUv) * uWeights.y
      + texture2D(tBlur2, vUv) * uWeights.z
      + texture2D(tBlur3, vUv) * uWeights.w;
    vec3 darkening = vec3(sum.a) - sum.rgb;
    gl_FragColor = vec4(clamp(vec3(1.0) - darkening * uStrength, 0.0, 1.0), 1.0);
  }
`;

export interface ConstellationBloom {
  /** Draws the bloom of everything on the bloom layer over the frame `renderer` has just drawn to the screen. On a light canvas it tints the frame with the glow's color instead of adding light. */
  render: (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, onLightCanvas?: boolean) => void;
  dispose: () => void;
}

interface BloomLevel {
  width: number;
  height: number;
  /** Holds the level's image, blurred in place. The first level is also what the glowing objects are drawn into. */
  image: THREE.WebGLRenderTarget;
  /** Scratch for the first of the two blur passes. */
  scratch: THREE.WebGLRenderTarget;
}

function createTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    generateMipmaps: false,
  });
}

/** The bloom for the glowing parts of the map: they are drawn alone into a half-size image, blurred at four widths, and added over the normal frame. The normal frame itself is not touched, so turning bloom off returns exactly the picture without it. */
export function createConstellationBloom(): ConstellationBloom {
  let levels: BloomLevel[] = [];
  let bufferWidth = 0;
  let bufferHeight = 0;

  const copyMaterial = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERTEX_SHADER,
    fragmentShader: COPY_FRAGMENT_SHADER,
    uniforms: { tDiffuse: { value: null as THREE.Texture | null } },
    depthTest: false,
    depthWrite: false,
  });
  const blurMaterial = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERTEX_SHADER,
    fragmentShader: BLUR_FRAGMENT_SHADER,
    uniforms: {
      tDiffuse: { value: null as THREE.Texture | null },
      uDirection: { value: new THREE.Vector2() },
    },
    depthTest: false,
    depthWrite: false,
  });
  const compositeMaterial = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERTEX_SHADER,
    fragmentShader: COMPOSITE_FRAGMENT_SHADER,
    uniforms: {
      tBlur0: { value: null as THREE.Texture | null },
      tBlur1: { value: null as THREE.Texture | null },
      tBlur2: { value: null as THREE.Texture | null },
      tBlur3: { value: null as THREE.Texture | null },
      uWeights: { value: new THREE.Vector4(...(LEVEL_WEIGHTS as [number, number, number, number])) },
      uStrength: { value: BLOOM_STRENGTH },
    },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
  });
  const lightCompositeMaterial = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERTEX_SHADER,
    fragmentShader: LIGHT_COMPOSITE_FRAGMENT_SHADER,
    uniforms: {
      tBlur0: { value: null as THREE.Texture | null },
      tBlur1: { value: null as THREE.Texture | null },
      tBlur2: { value: null as THREE.Texture | null },
      tBlur3: { value: null as THREE.Texture | null },
      uWeights: { value: new THREE.Vector4(...(LEVEL_WEIGHTS as [number, number, number, number])) },
      uStrength: { value: LIGHT_BLOOM_STRENGTH },
    },
    transparent: true,
    blending: THREE.MultiplyBlending,
    premultipliedAlpha: true,
    depthTest: false,
    depthWrite: false,
  });
  const quad = new FullScreenQuad(copyMaterial);

  const disposeLevels = () => {
    for (const level of levels) {
      level.image.dispose();
      level.scratch.dispose();
    }
    levels = [];
  };

  const ensureLevels = (width: number, height: number) => {
    if (levels.length === BLOOM_LEVELS && bufferWidth === width && bufferHeight === height) return;
    disposeLevels();
    bufferWidth = width;
    bufferHeight = height;
    for (let i = 0; i < BLOOM_LEVELS; i += 1) {
      const levelWidth = Math.max(2, Math.floor(width / 2 ** (i + 1)));
      const levelHeight = Math.max(2, Math.floor(height / 2 ** (i + 1)));
      levels.push({
        width: levelWidth,
        height: levelHeight,
        image: createTarget(levelWidth, levelHeight),
        scratch: createTarget(levelWidth, levelHeight),
      });
    }
  };

  const drawQuad = (renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) => {
    quad.material = material;
    renderer.setRenderTarget(target);
    quad.render(renderer);
  };

  const size = new THREE.Vector2();
  const previousClearColor = new THREE.Color();

  return {
    render(renderer, scene, camera, onLightCanvas = false) {
      renderer.getDrawingBufferSize(size);
      const width = Math.floor(size.x);
      const height = Math.floor(size.y);
      if (width < 4 || height < 4) return;
      ensureLevels(width, height);

      const previousTarget = renderer.getRenderTarget();
      const previousAlpha = renderer.getClearAlpha();
      const previousAutoClear = renderer.autoClear;
      const previousBackground = scene.background;
      const previousLayers = camera.layers.mask;
      renderer.getClearColor(previousClearColor);

      // Draw only what glows, on black with no backdrop, into the first level.
      scene.background = null;
      camera.layers.set(BLOOM_LAYER);
      renderer.autoClear = true;
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(levels[0].image);
      orbBloomGain.value = onLightCanvas ? LIGHT_ORB_BLOOM_GAIN : DARK_ORB_BLOOM_GAIN;
      try {
        renderer.render(scene, camera);
      } finally {
        orbBloomGain.value = 1;
      }
      camera.layers.mask = previousLayers;
      scene.background = previousBackground;

      // Each level is a half-size copy of the one before, then every level is blurred along both axes.
      for (let i = 1; i < levels.length; i += 1) {
        copyMaterial.uniforms.tDiffuse.value = levels[i - 1].image.texture;
        drawQuad(renderer, copyMaterial, levels[i].image);
      }
      for (const level of levels) {
        blurMaterial.uniforms.tDiffuse.value = level.image.texture;
        blurMaterial.uniforms.uDirection.value.set(BLUR_SPREAD / level.width, 0);
        drawQuad(renderer, blurMaterial, level.scratch);
        blurMaterial.uniforms.tDiffuse.value = level.scratch.texture;
        blurMaterial.uniforms.uDirection.value.set(0, BLUR_SPREAD / level.height);
        drawQuad(renderer, blurMaterial, level.image);
      }

      // Add the blurred levels over the frame already on screen, or on a light canvas tint it with them.
      const composite = onLightCanvas ? lightCompositeMaterial : compositeMaterial;
      composite.uniforms.tBlur0.value = levels[0].image.texture;
      composite.uniforms.tBlur1.value = levels[1].image.texture;
      composite.uniforms.tBlur2.value = levels[2].image.texture;
      composite.uniforms.tBlur3.value = levels[3].image.texture;
      renderer.autoClear = false;
      drawQuad(renderer, composite, previousTarget);

      renderer.setRenderTarget(previousTarget);
      renderer.setClearColor(previousClearColor, previousAlpha);
      renderer.autoClear = previousAutoClear;
    },

    dispose() {
      disposeLevels();
      quad.dispose();
      copyMaterial.dispose();
      blurMaterial.dispose();
      compositeMaterial.dispose();
      lightCompositeMaterial.dispose();
    },
  };
}
