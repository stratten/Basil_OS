import * as THREE from 'three';
import { BLOOM_LAYER } from './constellation3dBloom';
import { DEPTH_FADE_GLSL_FUNCTION, type DepthFadeUniforms } from './constellation3dDepthFade';
import { FLARE_FLOATS_PER_END } from './constellation3dEdgeGeometry';

/** How many steps the shader takes through a cone along each pixel's ray. The cone is tiny and its edge is soft, so this is far more than enough. */
const RAY_STEPS = 28;
/** How much brighter the cone is at its base than the filament it narrows into, and how quickly it eases down to the filament's brightness along its length. */
const BASE_GAIN = 2.4;
const GAIN_FADE_POWER = 1.0;
/** How quickly the cone narrows: its radius a fraction t of the way along is its base radius times (1 - t^BASE_FLARE_EXPONENT) to this power, a concave curve like a trumpet bell. */
const NARROWING_POWER = 1.5;
/** How sharply the cone flares out at its base. Below 1, the cone's flank leaves the surface almost flat and curves up into the filament, like something pulled out of the surface, instead of meeting it at a fixed angle. */
const BASE_FLARE_EXPONENT = 0.7;
/** The share of the cone's length, measured from its base, over which the cone dissolves into the orb's surface instead of ending in a visible edge. */
const BASE_BLEND_SHARE = 0.55;

/** The cone's shape is worked out for every pixel it covers instead of being built from triangles, so its outline and its curvature are exact at any zoom and there are no flat facets to see. A camera-facing card is drawn around each cone and the fragment shader finds where the pixel's ray first meets the cone's surface, shades that point as a solid round body, and softens the outline by how close the ray passed to the surface. Where the cone meets an orb, the depth of that point is written so the orb hides the part of the cone that is behind it. */
const VERTEX_SHADER = /* glsl */ `
  attribute vec3 aBase;
  attribute vec3 aAxis;
  attribute vec2 aShape;
  attribute vec4 aColor;
  varying vec3 vWorld;
  varying vec3 vBase;
  varying vec3 vAxis;
  varying vec2 vShape;
  varying vec4 vColor;
  varying float vDepthFade;
  ${DEPTH_FADE_GLSL_FUNCTION}
  void main() {
    float baseRadius = aShape.x;
    float coneLength = aShape.y;
    if (baseRadius <= 0.0 || coneLength <= 0.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    // A sphere around the cone's middle that holds all of it, including the short stretch below the surface.
    vec3 center = aBase + aAxis * (coneLength * 0.5 - baseRadius * 0.06);
    float bound = coneLength * 0.5 + baseRadius * 1.5;
    // A few pixels of margin, so the cone's narrow end, which is never thinner than a pixel, stays inside the card however far away it is.
    bound += length(cameraPosition - center) * 0.006;
    vec3 cameraRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 cameraUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    float distanceToCamera = length(cameraPosition - center);
    // Seen in perspective, the sphere's outline on a card through its middle is a little larger than the sphere.
    float grow = min(distanceToCamera / sqrt(max(distanceToCamera * distanceToCamera - bound * bound, 0.0001 * distanceToCamera * distanceToCamera)), 4.0);
    vec3 world = center + (cameraRight * position.x + cameraUp * position.y) * bound * grow;
    vWorld = world;
    vBase = aBase;
    vAxis = aAxis;
    vShape = aShape;
    vColor = aColor;
    vDepthFade = 1.0 - depthFadeAmount(-(viewMatrix * vec4(center, 1.0)).z);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform mat4 projectionMatrix;
  uniform float uOpacity;
  varying vec3 vWorld;
  varying vec3 vBase;
  varying vec3 vAxis;
  varying vec2 vShape;
  varying vec4 vColor;
  varying float vDepthFade;

  const int STEPS = ${RAY_STEPS};
  const float BASE_GAIN = ${BASE_GAIN.toFixed(3)};
  const float GAIN_FADE_POWER = ${GAIN_FADE_POWER.toFixed(3)};
  const float NARROWING_POWER = ${NARROWING_POWER.toFixed(3)};
  const float BASE_FLARE_EXPONENT = ${BASE_FLARE_EXPONENT.toFixed(3)};
  const float BASE_BLEND_SHARE = ${BASE_BLEND_SHARE.toFixed(3)};
  // How far below the surface the body continues, as a share of the base radius, so no gap shows where a curved surface falls away from the cone's base.
  const float BELOW_SURFACE = 0.12;

  float coneRadius(float s, float baseRadius, float coneLength) {
    if (s < 0.0) return baseRadius;
    float t = clamp(s / coneLength, 0.0, 1.0);
    return baseRadius * pow(max(1.0 - pow(t, BASE_FLARE_EXPONENT), 0.0), NARROWING_POWER);
  }

  // How far a point (measured from the cone's base) is outside the cone's surface: negative inside. The cone is never narrower than a pixel, so its tip stays as visible as the filament it continues.
  float surfaceGap(vec3 point, float baseRadius, float coneLength, float pixelWorld) {
    float s = dot(point, vAxis);
    float radius = max(coneRadius(s, baseRadius, coneLength), pixelWorld * 0.5);
    return length(point - s * vAxis) - radius;
  }

  void main() {
    float baseRadius = vShape.x;
    float coneLength = vShape.y;
    // How big a pixel is on the card, in scene units.
    float pixelWorld = length(dFdx(vWorld));
    vec3 rayDirection = normalize(vWorld - cameraPosition);
    vec3 origin = cameraPosition - vBase;
    float originAlong = dot(origin, vAxis);
    float directionAlong = dot(rayDirection, vAxis);
    vec3 originAcross = origin - originAlong * vAxis;
    vec3 directionAcross = rayDirection - directionAlong * vAxis;

    // The stretch of the ray inside a cylinder around the cone, and inside the cone's length.
    float reach = max(baseRadius * 1.25, pixelWorld * 1.5);
    float a = dot(directionAcross, directionAcross);
    float b = dot(originAcross, directionAcross);
    float c = dot(originAcross, originAcross) - reach * reach;
    float tNear = 0.0;
    float tFar = 1e9;
    if (a > 1e-9) {
      float discriminant = b * b - a * c;
      if (discriminant < 0.0) discard;
      float root = sqrt(discriminant);
      tNear = max(tNear, (-b - root) / a);
      tFar = min(tFar, (-b + root) / a);
    } else if (c > 0.0) {
      discard;
    }
    float alongMin = -BELOW_SURFACE * baseRadius;
    if (abs(directionAlong) > 1e-7) {
      float ta = (alongMin - originAlong) / directionAlong;
      float tb = (coneLength - originAlong) / directionAlong;
      tNear = max(tNear, min(ta, tb));
      tFar = min(tFar, max(ta, tb));
    } else if (originAlong < alongMin || originAlong > coneLength) {
      discard;
    }
    if (tFar <= tNear) discard;

    // Where the ray first enters the cone: step along it to find the first point inside, then narrow in on the surface.
    float hitT = -1.0;
    float previousT = tNear;
    if (surfaceGap(origin + rayDirection * tNear, baseRadius, coneLength, pixelWorld) <= 0.0) {
      hitT = tNear;
    } else {
      for (int i = 1; i <= STEPS; i++) {
        float t = tNear + (tFar - tNear) * float(i) / float(STEPS);
        if (surfaceGap(origin + rayDirection * t, baseRadius, coneLength, pixelWorld) <= 0.0) {
          float low = previousT;
          float high = t;
          for (int k = 0; k < 8; k++) {
            float middle = 0.5 * (low + high);
            if (surfaceGap(origin + rayDirection * middle, baseRadius, coneLength, pixelWorld) <= 0.0) high = middle;
            else low = middle;
          }
          hitT = high;
          break;
        }
        previousT = t;
      }
    }

    // How far the ray passes from the cone at its closest. That decides how much of the pixel the cone covers, so the outline is smooth, and it finds the narrow end of the cone, which the steps above can step over.
    float closestT = a > 1e-9 ? clamp(-b / a, tNear, tFar) : (hitT >= 0.0 ? hitT : tNear);
    float closestGap = surfaceGap(origin + rayDirection * closestT, baseRadius, coneLength, pixelWorld);
    if (hitT < 0.0) {
      if (closestGap >= pixelWorld) discard;
      hitT = closestT;
    }
    float cover = clamp(0.5 - min(closestGap, surfaceGap(origin + rayDirection * hitT, baseRadius, coneLength, pixelWorld)) / (2.0 * pixelWorld), 0.0, 1.0);

    // Shade the surface where the ray meets it, so the cone reads as a solid round body: brightest where it faces the viewer and a little darker toward its sides.
    vec3 point = origin + rayDirection * hitT;
    float along = dot(point, vAxis);
    vec3 across = point - along * vAxis;
    float acrossLength = length(across);
    vec3 outward = acrossLength > 1e-7 ? across / acrossLength : normalize(cross(vAxis, abs(vAxis.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
    // The radius's slope along the axis; it is very steep at the base, where the flank is nearly flat against the surface.
    float along01 = clamp(along / coneLength, 0.002, 1.0);
    float flare = pow(along01, BASE_FLARE_EXPONENT);
    float slope = along < 0.0 ? 0.0 : -NARROWING_POWER * baseRadius * pow(max(1.0 - flare, 0.0), NARROWING_POWER - 1.0) * BASE_FLARE_EXPONENT * pow(along01, BASE_FLARE_EXPONENT - 1.0) / coneLength;
    vec3 normal = normalize(outward - slope * vAxis);
    float facing = clamp(dot(normal, -rayDirection), 0.0, 1.0);
    float shade = 0.3 + 0.7 * facing;
    float easing = along < 0.0 ? 1.0 : pow(max(1.0 - along / coneLength, 0.0), GAIN_FADE_POWER);
    float gain = 1.0 + (BASE_GAIN - 1.0) * easing;

    // The short stretch below the surface only closes any gap, so it fades out rather than showing as a flat band.
    float belowFade = along < 0.0 ? smoothstep(alongMin, 0.0, along) : 1.0;
    // Where the ray would reach the surface if the cone were not in the way. If that is within the cone's footprint, the cone is seen against the orb's surface and its base thins out into it, so it grows out of the orb rather than sitting on it. Otherwise the base is seen against the empty background at the orb's edge, and it stays solid so the cone visibly touches the orb.
    float overSurface = 0.0;
    if (directionAlong < -1e-4) {
      vec3 landing = point - rayDirection * (along / directionAlong);
      vec3 landingAcross = landing - dot(landing, vAxis) * vAxis;
      overSurface = 1.0 - smoothstep(baseRadius, baseRadius * 1.8, length(landingAcross));
    }
    float baseBlend = mix(1.0, smoothstep(0.0, BASE_BLEND_SHARE, max(along, 0.0) / coneLength), overSurface);
    float alpha = clamp(gain * shade * cover * belowFade * baseBlend * vColor.a, 0.0, 1.0) * uOpacity * vDepthFade;
    if (alpha < 0.003) discard;

    vec4 clip = projectionMatrix * viewMatrix * vec4(cameraPosition + rayDirection * hitT, 1.0);
    gl_FragDepth = clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 1.0);
    gl_FragColor = vec4(vColor.rgb, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** The smooth cones where edges meet orbs, drawn as one instanced mesh for a whole batch of edges. Each edge owns two consecutive cones: the one at its first orb, then the one at its second. */
export interface EdgeFlare {
  /** Replaces the mesh with one for `edgeCount` edges whose cones are described by `cones` (`FLARE_FLOATS_PER_EDGE` numbers per edge); with no edges it removes the mesh. */
  rebuild: (edgeCount: number, cones: number[], blending: THREE.Blending, opacity: number) => void;
  /** The numbers describing the cones, for moving them in place, or undefined when there is no mesh. Flag it `needsUpdate` after writing. */
  coneBuffer: () => THREE.InterleavedBuffer | undefined;
  setEdgeAlpha: (edgeIndex: number, alpha: number) => void;
  setEndColor: (edgeIndex: number, end: number, r: number, g: number, b: number) => void;
  /** Call after a run of `setEdgeAlpha` or `setEndColor` calls. */
  commitColors: () => void;
  setOpacity: (opacity: number) => void;
  setBlending: (blending: THREE.Blending) => void;
  dispose: () => void;
}

export function createEdgeFlare(threeScene: THREE.Scene, depthFade?: DepthFadeUniforms): EdgeFlare {
  let mesh: THREE.Mesh | null = null;
  let material: THREE.ShaderMaterial | null = null;
  let coneData: THREE.InterleavedBuffer | undefined;

  const colorAttribute = () => mesh?.geometry.getAttribute('aColor') as THREE.InstancedBufferAttribute | undefined;

  const dispose = () => {
    if (!mesh) return;
    threeScene.remove(mesh);
    mesh.geometry.dispose();
    material?.dispose();
    mesh = null;
    material = null;
    coneData = undefined;
  };

  return {
    rebuild(edgeCount, cones, blending, opacity) {
      dispose();
      if (edgeCount === 0) return;
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
      geometry.setIndex([0, 1, 2, 2, 1, 3]);
      coneData = new THREE.InstancedInterleavedBuffer(new Float32Array(cones), FLARE_FLOATS_PER_END, 1);
      coneData.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('aBase', new THREE.InterleavedBufferAttribute(coneData, 3, 0));
      geometry.setAttribute('aAxis', new THREE.InterleavedBufferAttribute(coneData, 3, 3));
      geometry.setAttribute('aShape', new THREE.InterleavedBufferAttribute(coneData, 2, 6));
      geometry.setAttribute('aColor', new THREE.InstancedBufferAttribute(new Float32Array(edgeCount * 2 * 4).fill(1), 4));
      geometry.instanceCount = edgeCount * 2;
      material = new THREE.ShaderMaterial({
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
        uniforms: {
          uOpacity: { value: opacity },
          uDepthFocus: depthFade?.uDepthFocus ?? { value: 1e9 },
          uDepthFadeRange: depthFade?.uDepthFadeRange ?? { value: 1 },
          uDepthFadeStrength: depthFade?.uDepthFadeStrength ?? { value: 0 },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending,
      });
      mesh = new THREE.Mesh(geometry, material);
      mesh.layers.enable(BLOOM_LAYER);
      // The cones move every time an orb does, and a bounding volume is computed once, so the mesh is never culled by one.
      mesh.frustumCulled = false;
      threeScene.add(mesh);
    },
    coneBuffer() {
      return coneData;
    },
    setEdgeAlpha(edgeIndex, alpha) {
      const attribute = colorAttribute();
      if (!attribute) return;
      const arr = attribute.array as Float32Array;
      arr[(edgeIndex * 2) * 4 + 3] = alpha;
      arr[(edgeIndex * 2 + 1) * 4 + 3] = alpha;
    },
    setEndColor(edgeIndex, end, r, g, b) {
      const attribute = colorAttribute();
      if (!attribute) return;
      const arr = attribute.array as Float32Array;
      const at = (edgeIndex * 2 + end) * 4;
      arr[at] = r;
      arr[at + 1] = g;
      arr[at + 2] = b;
    },
    commitColors() {
      const attribute = colorAttribute();
      if (attribute) attribute.needsUpdate = true;
    },
    setOpacity(opacity) {
      if (material) material.uniforms.uOpacity.value = opacity;
    },
    setBlending(blending) {
      if (material && material.blending !== blending) {
        material.blending = blending;
        material.needsUpdate = true;
      }
    },
    dispose,
  };
}
