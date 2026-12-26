import * as THREE from 'three';
import { entityNeedsAnswer, isPausedAgentTask, isRunningAgentTask, taskAwaitsUser, type ConstellationNode } from './constellationScene';
import { nodeStateRing } from './constellationNodeModel';
import { entityTypeColor } from './constellationTypePalette';
import {
  colorRelativeLuminance,
  computeWarmBaseWeight,
  createConstellationOrbMaterial,
} from './constellationOrbShader';
import type { ConstellationGeometrySet } from './constellation3dGeometry';
import { BLOOM_LAYER } from './constellation3dBloom';
import { applyDepthFade, type DepthFadeUniforms } from './constellation3dDepthFade';
import type { GraphRenderColor } from '../pensieveApi';

const DEFAULT_TONE_HEX: Record<ConstellationNode['tone'], string> = {
  hub: '#4a7de0',
  attention: '#e59a24',
  active: '#6483b8',
  context: '#2ea89c',
};

const FINISHED_SATURATION_SCALE = 0.35;
/** Checklist steps that do not need the user render as a slightly less saturated sphere with no ring; matches the SVG canvas. */
const IDLE_STEP_SATURATION_SCALE = 0.62;
const FINISHED_OPACITY_SCALE = 0.55;

function desaturateColor(color: THREE.Color, saturationScale: number): void {
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl);
  color.setHSL(hsl.h, hsl.s * saturationScale, hsl.l);
}

function resolveThemeColor(probe: HTMLElement, cssExpr: string, fallback: string): THREE.Color {
  try {
    probe.style.color = '';
    probe.style.color = cssExpr;
    const computed = getComputedStyle(probe).color.trim();
    if (computed) return new THREE.Color(computed);
  } catch {
    // Fallback to safe theme hex
  }
  return new THREE.Color(fallback);
}

function resolveThemeCssString(probe: HTMLElement, cssExpr: string, fallback: string): string {
  try {
    probe.style.color = '';
    probe.style.color = cssExpr;
    const computed = getComputedStyle(probe).color.trim();
    if (computed) return computed;
  } catch {
    // Fallback to safe theme string
  }
  return fallback;
}

function colorToRgba(color: THREE.Color, alpha: number): string {
  const srgb = { r: 0, g: 0, b: 0 };
  color.getRGB(srgb, THREE.SRGBColorSpace);
  const r = Math.round(Math.max(0, Math.min(1, srgb.r)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, srgb.g)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, srgb.b)) * 255);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface ResolvedConstellationPalette {
  bgColor: THREE.Color;
  isLightTheme: boolean;
  primaryColor: THREE.Color;
  secondaryColor: THREE.Color;
  warningColor: THREE.Color;
  processingAccent: THREE.Color;
  processingBase: THREE.Color;
  /** The gray a paused task wears in place of the running purple. */
  pausedColor: THREE.Color;
  ruleColorMap: Record<GraphRenderColor, THREE.Color>;
  labelBgFill: string;
  labelPinnedFill: string;
  labelTextFill: string;
  labelBorderStroke: string;
  labelActiveBorderStroke: string;
  labelFont: string;
  labelFontSizePx: number;
}

export function readConstellationPalette(probe: HTMLElement): ResolvedConstellationPalette {
  const bgColor = resolveThemeColor(probe, 'var(--background-primary)', '#0d1833');
  const isLightTheme = colorRelativeLuminance(bgColor) > 0.55;
  const primaryColor = resolveThemeColor(probe, 'var(--primary)', DEFAULT_TONE_HEX.hub);
  const secondaryColor = resolveThemeColor(probe, 'var(--secondary)', DEFAULT_TONE_HEX.active);
  const warningColor = resolveThemeColor(probe, 'var(--warning-base, var(--primary))', DEFAULT_TONE_HEX.attention);
  const dangerColor = resolveThemeColor(probe, 'var(--error-base)', '#e04848');
  const contextColor = resolveThemeColor(probe, 'var(--success-base, var(--secondary))', DEFAULT_TONE_HEX.context);
  const mutedColor = resolveThemeColor(probe, 'var(--text-secondary)', '#748299');
  const processingAccent = resolveThemeColor(probe, 'var(--processing-accent, var(--primary))', '#8fb6ff');
  const processingBase = resolveThemeColor(probe, 'var(--processing-base, var(--primary))', '#7c3aed');
  const labelTextFill = resolveThemeCssString(probe, 'var(--text-primary)', isLightTheme ? '#111827' : '#f3f6fc');
  const labelBorderStroke = resolveThemeCssString(
    probe,
    'var(--field-border)',
    colorToRgba(secondaryColor, 0.28),
  );
  const rootStyle = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null;
  const textScaleRaw = rootStyle?.getPropertyValue('--text-scale').trim() ?? '';
  const textScale = Number.isFinite(parseFloat(textScaleRaw)) && parseFloat(textScaleRaw) > 0 ? parseFloat(textScaleRaw) : 1;
  const fontFamilyMedium =
    rootStyle?.getPropertyValue('--font-family-medium').trim()
    || '-apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
  const labelFontSizePx = Math.max(10, Math.round(11 * textScale * 10) / 10);

  return {
    bgColor,
    isLightTheme,
    primaryColor,
    secondaryColor,
    warningColor,
    processingAccent,
    processingBase,
    pausedColor: mutedColor,
    ruleColorMap: {
      danger: dangerColor,
      warning: warningColor,
      success: contextColor,
      primary: primaryColor,
      secondary: secondaryColor,
      muted: mutedColor,
    },
    labelBgFill: colorToRgba(bgColor, 0.94),
    labelPinnedFill: colorToRgba(bgColor, 0.99),
    labelTextFill,
    labelBorderStroke,
    labelActiveBorderStroke: colorToRgba(primaryColor, 0.96),
    labelFont: `500 ${labelFontSizePx}px ${fontFamilyMedium}`,
    labelFontSizePx,
  };
}

export function spriteBlendingFor(palette: ResolvedConstellationPalette): THREE.Blending {
  return palette.isLightTheme ? THREE.NormalBlending : THREE.AdditiveBlending;
}

export interface OrbVisuals {
  baseColor: THREE.Color;
  glowColor: THREE.Color;
  accentColor: THREE.Color;
  glowIntensity: number;
  causticStrength: number;
  pulseSpeed: number;
  baseScale: number;
  baseOpacity: number;
  needsGlowSprite: boolean;
  baseGlowOpacity: number;
  glowScaleMult: number;
  needsWarningHalo: boolean;
  haloColor: THREE.Color;
  /** An agent task paused on the user wears a yellow core with an exclamation mark, drawn by the orb shader. */
  awaitsUser: boolean;
  coreColor: THREE.Color;
  coreMarkColor: THREE.Color;
}

export function computeOrbVisuals(
  node: ConstellationNode,
  palette: ResolvedConstellationPalette,
  options: { hasGlowTexture: boolean; prefersReducedMotion: boolean },
): OrbVisuals {
  const rs = node.renderStyle;
  const isPendingAgent = Boolean(node.pendingAgentAction);
  // A running agent task glows the purple of its status bubble.
  const isRunning = isRunningAgentTask(node);
  // A paused task keeps the running glow and halo, in gray.
  const isPaused = isPausedAgentTask(node);
  const isProcessing = isPendingAgent || isRunning || isPaused;
  const baseColor = rs?.color
    ? palette.ruleColorMap[rs.color].clone()
    : new THREE.Color(entityTypeColor(node.entityType));
  const effectiveGlowMode =
    rs?.glow && rs.glow !== 'none'
      ? rs.glow
      : (isProcessing ? 'soft' : 'none');
  const glowColor = isRunning && !rs?.color
    ? palette.processingBase.clone()
    : isPaused && !rs?.color
      ? palette.pausedColor.clone()
      : (isPendingAgent && !rs?.color ? palette.processingAccent.clone() : baseColor.clone());
  const accentColor = baseColor.clone().lerp(
    node.isFocal || isPendingAgent || isRunning ? palette.processingAccent : new THREE.Color(0xffffff),
    effectiveGlowMode !== 'none' ? 0.54 : 0.36,
  );
  const glowIntensity = effectiveGlowMode === 'pulse' ? 0.95 : effectiveGlowMode === 'soft' ? 0.72 : node.isFocal ? 0.6 : 0.14;
  const causticStrength = node.isFocal ? 0.62 : effectiveGlowMode !== 'none' ? 0.56 : node.tone === 'hub' ? 0.36 : 0.2;
  const pulseSpeed = !options.prefersReducedMotion
    ? (effectiveGlowMode === 'pulse' ? 1.9 : isProcessing ? 1.45 : 1.05)
    : 0;
  if (node.form === 'step' && !rs?.color) {
    for (const color of [baseColor, accentColor, glowColor]) desaturateColor(color, IDLE_STEP_SATURATION_SCALE);
  }
  if (node.isFinished) {
    for (const color of [baseColor, accentColor, glowColor]) desaturateColor(color, FINISHED_SATURATION_SCALE);
  }
  return {
    baseColor,
    glowColor,
    accentColor,
    glowIntensity,
    causticStrength,
    pulseSpeed,
    baseScale: Math.max(0.46, node.radius * 0.044),
    baseOpacity: (rs?.opacity ?? 1) * (node.isFinished ? FINISHED_OPACITY_SCALE : 1),
    needsGlowSprite: options.hasGlowTexture && (node.isFocal || effectiveGlowMode !== 'none'),
    baseGlowOpacity: effectiveGlowMode === 'pulse' ? 0.68 : effectiveGlowMode === 'soft' ? 0.52 : 0.44,
    glowScaleMult: effectiveGlowMode === 'pulse' ? 4.9 : 4.3,
    needsWarningHalo: isProcessing || (entityNeedsAnswer(node) && (!rs?.glow || rs.glow === 'none')),
    // An open question whose answer is staged but not sent wears a green ring in place of the amber needs-you ring.
    haloColor: isRunning && !rs?.color ? palette.processingBase : (isPaused && !rs?.color ? palette.pausedColor : isPendingAgent ? palette.primaryColor : (nodeStateRing(node) === 'staged' ? palette.ruleColorMap.success : palette.warningColor)),
    awaitsUser: taskAwaitsUser(node),
    coreColor: palette.warningColor.clone(),
    coreMarkColor: palette.bgColor.clone(),
  };
}

export interface NodeMeshEntry {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  targetPosition: THREE.Vector3;
  baseScale: number;
  baseOpacity: number;
  targetOpacity: number;
  targetScale: number;
  targetHighlightBoost: number;
  glowSprite: THREE.Sprite | null;
  /** A soft dark shadow behind the orb, drawn on light themes only, where it grounds the orb against a pale background. A child of the mesh, so it follows the orb's position and size. */
  shadow: THREE.Sprite | null;
  warningHalo: THREE.Mesh | null;
  baseGlowOpacity: number;
  pulseSpeed: number;
  phaseOffset: number;
  node: ConstellationNode;
  /** Colors the shader uniforms ease toward, so a state change recolors the orb instead of snapping. */
  targetBaseColor: THREE.Color;
  targetAccentColor: THREE.Color;
  targetGlowColor: THREE.Color;
  targetHaloColor: THREE.Color;
  /** Glow sprite fade (0 to 1) and its target; a sprite that is no longer needed fades out and is hidden rather than removed mid-frame. */
  glowMix: number;
  targetGlowMix: number;
  /** Needs-you ring opacity target; a ring that is no longer needed fades out and is hidden. */
  targetHaloOpacity: number;
  /** Yellow-core strength target (1 while an agent task waits on the user, else 0); the shader uniform eases toward it. */
  targetCore: number;
  /** Set once the node has left the scene; it fades and shrinks, then the canvas disposes it. */
  exiting: boolean;
}

const HALO_OPACITY = 0.85;
/** The shadow behind an orb on a light theme: how strong it is, how wide it spreads (as a multiple of the orb's radius), and how far down it is pushed, as a share of its own size. */
const SHADOW_OPACITY = 0.3;
const SHADOW_SPREAD = 3.3;
const SHADOW_DROP = 0.1;
const SHADOW_COLOR = 0x1c2236;
const COLOR_SETTLE_EPSILON = 0.004;

/** Long-lived engine resources a node mesh is built from and added to. */
export interface NodeMeshResources {
  threeScene: THREE.Scene;
  camera: THREE.Camera;
  geometry: ConstellationGeometrySet;
  glowTexture: THREE.Texture | null;
  /** The fade-by-distance values shared by every orb, glow and halo. Omitted, nothing fades. */
  depthFade?: DepthFadeUniforms;
}

function createGlowSprite(
  v: OrbVisuals,
  glowTexture: THREE.Texture,
  position: THREE.Vector3,
  palette: ResolvedConstellationPalette,
  depthFade?: DepthFadeUniforms,
): THREE.Sprite {
  const spriteMat = new THREE.SpriteMaterial({
    map: glowTexture,
    color: v.glowColor,
    transparent: true,
    opacity: v.baseGlowOpacity * v.baseOpacity,
    depthWrite: false,
    blending: spriteBlendingFor(palette),
  });
  if (depthFade) applyDepthFade(spriteMat, depthFade);
  const sprite = new THREE.Sprite(spriteMat);
  // Only things that glow are drawn into the bloom pass.
  sprite.layers.enable(BLOOM_LAYER);
  sprite.position.copy(position);
  sprite.scale.setScalar(v.baseScale * v.glowScaleMult);
  return sprite;
}

function createWarningHalo(v: OrbVisuals, position: THREE.Vector3, res: NodeMeshResources, opacity: number): THREE.Mesh {
  const haloMat = new THREE.MeshBasicMaterial({
    color: v.haloColor,
    side: THREE.DoubleSide,
    transparent: true,
    opacity,
  });
  if (res.depthFade) applyDepthFade(haloMat, res.depthFade);
  const halo = new THREE.Mesh(res.geometry.initialHaloGeometry, haloMat);
  halo.layers.enable(BLOOM_LAYER);
  halo.scale.setScalar(v.baseScale);
  halo.position.copy(position);
  halo.lookAt(res.camera.position);
  return halo;
}

function createShadowSprite(glowTexture: THREE.Texture, depthFade?: DepthFadeUniforms): THREE.Sprite {
  const material = new THREE.SpriteMaterial({
    map: glowTexture,
    color: SHADOW_COLOR,
    transparent: true,
    opacity: SHADOW_OPACITY,
    depthWrite: false,
  });
  if (depthFade) applyDepthFade(material, depthFade);
  const sprite = new THREE.Sprite(material);
  sprite.scale.setScalar(SHADOW_SPREAD);
  // The sprite's anchor sits above its middle, which pushes the shadow down the screen from the orb.
  sprite.center.set(0.5, 0.5 + SHADOW_DROP);
  return sprite;
}

function removeGlowSprite(entry: NodeMeshEntry, threeScene: THREE.Scene): void {
  if (!entry.glowSprite) return;
  threeScene.remove(entry.glowSprite);
  (entry.glowSprite.material as THREE.SpriteMaterial).dispose();
  entry.glowSprite = null;
}

function removeWarningHalo(entry: NodeMeshEntry, threeScene: THREE.Scene): void {
  if (!entry.warningHalo) return;
  threeScene.remove(entry.warningHalo);
  (entry.warningHalo.material as THREE.MeshBasicMaterial).dispose();
  entry.warningHalo = null;
}

/** Builds a node's sphere (or rounded box), optional glow sprite and needs-you halo, and adds them to the scene. */
export function createNodeMeshEntry(
  node: ConstellationNode,
  v: OrbVisuals,
  palette: ResolvedConstellationPalette,
  res: NodeMeshResources,
  options: { animateEntrance: boolean; phaseOffset: number },
): NodeMeshEntry {
  const { animateEntrance, phaseOffset } = options;
  const mat = createConstellationOrbMaterial({
    baseColor: v.baseColor,
    accentColor: v.accentColor,
    glowColor: v.glowColor,
    glowIntensity: v.glowIntensity,
    causticStrength: v.causticStrength,
    phaseOffset,
    pulseSpeed: v.pulseSpeed,
    opacity: animateEntrance ? 0.01 : v.baseOpacity,
    isLightTheme: palette.isLightTheme,
    initialTime: 3.2 + phaseOffset,
    coreColor: v.coreColor,
    coreMarkColor: v.coreMarkColor,
    coreStrength: v.awaitsUser && !animateEntrance ? 1 : 0,
    depthFade: res.depthFade,
  });
  const mesh = new THREE.Mesh(res.geometry.initialNodeGeometry(node.form), mat);
  mesh.scale.setScalar(animateEntrance ? v.baseScale * 0.25 : v.baseScale);
  mesh.position.set(node.x3d, node.y3d, node.z3d);
  mesh.userData = { nodeId: node.id };
  // The orb is drawn into the bloom pass too, so it glows like its edges and rings.
  mesh.layers.enable(BLOOM_LAYER);
  res.threeScene.add(mesh);

  let shadow: THREE.Sprite | null = null;
  if (res.glowTexture) {
    shadow = createShadowSprite(res.glowTexture, res.depthFade);
    shadow.visible = palette.isLightTheme;
    mesh.add(shadow);
  }

  let glowSprite: THREE.Sprite | null = null;
  if (v.needsGlowSprite && res.glowTexture) {
    glowSprite = createGlowSprite(v, res.glowTexture, mesh.position, palette, res.depthFade);
    res.threeScene.add(glowSprite);
  }

  let warningHalo: THREE.Mesh | null = null;
  if (v.needsWarningHalo) {
    warningHalo = createWarningHalo(v, mesh.position, res, animateEntrance ? 0 : HALO_OPACITY);
    res.threeScene.add(warningHalo);
  }

  return {
    mesh,
    mat,
    targetPosition: new THREE.Vector3(node.x3d, node.y3d, node.z3d),
    baseScale: v.baseScale,
    baseOpacity: v.baseOpacity,
    targetOpacity: v.baseOpacity,
    targetScale: v.baseScale,
    targetHighlightBoost: 0,
    glowSprite,
    shadow,
    warningHalo,
    baseGlowOpacity: v.baseGlowOpacity,
    pulseSpeed: v.pulseSpeed,
    phaseOffset,
    node,
    targetBaseColor: v.baseColor.clone(),
    targetAccentColor: v.accentColor.clone(),
    targetGlowColor: v.glowColor.clone(),
    targetHaloColor: v.haloColor.clone(),
    glowMix: 1,
    targetGlowMix: 1,
    targetHaloOpacity: v.needsWarningHalo ? HALO_OPACITY : 0,
    targetCore: v.awaitsUser ? 1 : 0,
    exiting: false,
  };
}

/** Starts a departed node's exit: it fades and shrinks in place, and `stepNodeMeshEntry` reports `exited` once it is gone. */
export function beginNodeMeshExit(entry: NodeMeshEntry): void {
  entry.exiting = true;
  entry.targetOpacity = 0;
  entry.targetScale = entry.baseScale * 0.25;
  entry.targetHighlightBoost = 0;
  entry.targetGlowMix = 0;
  entry.targetHaloOpacity = 0;
}

function copyColorsToUniforms(entry: NodeMeshEntry): void {
  (entry.mat.uniforms.uBaseColor.value as THREE.Color).copy(entry.targetBaseColor);
  (entry.mat.uniforms.uAccentColor.value as THREE.Color).copy(entry.targetAccentColor);
  (entry.mat.uniforms.uGlowColor.value as THREE.Color).copy(entry.targetGlowColor);
  entry.mat.uniforms.uWarmWeight.value = computeWarmBaseWeight(entry.targetBaseColor);
}

/** Eases `current` toward `target`; returns true while it is still moving. */
function easeColor(current: THREE.Color, target: THREE.Color, rate: number): boolean {
  const far = Math.abs(target.r - current.r) > COLOR_SETTLE_EPSILON
    || Math.abs(target.g - current.g) > COLOR_SETTLE_EPSILON
    || Math.abs(target.b - current.b) > COLOR_SETTLE_EPSILON;
  if (far) {
    current.lerp(target, rate);
    return true;
  }
  if (!current.equals(target)) current.copy(target);
  return false;
}

/** Applies fresh node data to an existing entry in place. A position only changes when `relocate` is set; the canvas sets it on every update, because the layout starts from the previous positions and so moves a node only as far as the data changed it, and the sphere glides there. */
export function updateNodeMeshEntry(
  entry: NodeMeshEntry,
  node: ConstellationNode,
  v: OrbVisuals,
  palette: ResolvedConstellationPalette,
  res: NodeMeshResources,
  options: { relocate: boolean; snap: boolean },
): void {
  entry.node = node;
  entry.baseScale = v.baseScale;
  entry.baseOpacity = v.baseOpacity;
  entry.baseGlowOpacity = v.baseGlowOpacity;
  entry.pulseSpeed = v.pulseSpeed;
  entry.exiting = false;
  entry.targetBaseColor.copy(v.baseColor);
  entry.targetAccentColor.copy(v.accentColor);
  entry.targetGlowColor.copy(v.glowColor);
  entry.targetHaloColor.copy(v.haloColor);
  entry.mat.uniforms.uGlowIntensity.value = v.glowIntensity;
  entry.mat.uniforms.uCausticStrength.value = v.causticStrength;
  entry.mat.uniforms.uPulseSpeed.value = v.pulseSpeed;
  entry.targetCore = v.awaitsUser ? 1 : 0;
  (entry.mat.uniforms.uCoreColor.value as THREE.Color).copy(v.coreColor);
  (entry.mat.uniforms.uCoreMarkColor.value as THREE.Color).copy(v.coreMarkColor);
  if (options.snap) {
    copyColorsToUniforms(entry);
    entry.mat.uniforms.uCoreStrength.value = entry.targetCore;
  }

  if (options.relocate) {
    entry.targetPosition.set(node.x3d, node.y3d, node.z3d);
    if (options.snap) {
      entry.mesh.position.copy(entry.targetPosition);
      entry.glowSprite?.position.copy(entry.mesh.position);
      entry.warningHalo?.position.copy(entry.mesh.position);
    }
  }

  if (v.needsGlowSprite && res.glowTexture) {
    if (!entry.glowSprite) {
      entry.glowSprite = createGlowSprite(v, res.glowTexture, entry.mesh.position, palette, res.depthFade);
      entry.glowMix = options.snap ? 1 : 0;
      (entry.glowSprite.material as THREE.SpriteMaterial).opacity *= entry.glowMix;
      res.threeScene.add(entry.glowSprite);
    } else {
      const sMat = entry.glowSprite.material as THREE.SpriteMaterial;
      if (options.snap) sMat.color.copy(v.glowColor);
      sMat.blending = spriteBlendingFor(palette);
      entry.glowSprite.scale.setScalar(v.baseScale * v.glowScaleMult);
      entry.glowSprite.visible = true;
    }
    entry.targetGlowMix = 1;
  } else {
    if (options.snap) {
      removeGlowSprite(entry, res.threeScene);
      entry.glowMix = 0;
    }
    entry.targetGlowMix = 0;
  }

  if (v.needsWarningHalo) {
    if (!entry.warningHalo) {
      entry.warningHalo = createWarningHalo(v, entry.mesh.position, res, options.snap ? HALO_OPACITY : 0);
      res.threeScene.add(entry.warningHalo);
    } else {
      if (options.snap) (entry.warningHalo.material as THREE.MeshBasicMaterial).color.copy(v.haloColor);
      entry.warningHalo.visible = true;
    }
    entry.warningHalo.scale.setScalar(v.baseScale);
    entry.targetHaloOpacity = HALO_OPACITY;
  } else {
    if (options.snap) removeWarningHalo(entry, res.threeScene);
    entry.targetHaloOpacity = 0;
  }
}

/** Re-tints an entry after a theme change without touching its geometry, position or animation state. */
export function applyNodeThemeColors(entry: NodeMeshEntry, v: OrbVisuals, palette: ResolvedConstellationPalette): void {
  entry.targetBaseColor.copy(v.baseColor);
  entry.targetAccentColor.copy(v.accentColor);
  entry.targetGlowColor.copy(v.glowColor);
  entry.targetHaloColor.copy(v.haloColor);
  copyColorsToUniforms(entry);
  (entry.mat.uniforms.uCoreColor.value as THREE.Color).copy(v.coreColor);
  (entry.mat.uniforms.uCoreMarkColor.value as THREE.Color).copy(v.coreMarkColor);
  entry.mat.uniforms.uIsLightTheme.value = palette.isLightTheme ? 1.0 : 0.0;
  if (entry.shadow) entry.shadow.visible = palette.isLightTheme;
  if (entry.glowSprite) {
    const sMat = entry.glowSprite.material as THREE.SpriteMaterial;
    sMat.color.copy(v.glowColor);
    sMat.blending = spriteBlendingFor(palette);
    sMat.needsUpdate = true;
  }
  if (entry.warningHalo) {
    (entry.warningHalo.material as THREE.MeshBasicMaterial).color.copy(v.haloColor);
  }
}

/** Eases one entry toward its target position, opacity, highlight and scale for a frame; `animating` stays true until every value has settled. */
export function stepNodeMeshEntry(
  entry: NodeMeshEntry,
  frame: { dtSec: number; fadeRate: number; posEase: number; isAnimated: boolean },
): { moved: boolean; animating: boolean; exited: boolean } {
  const { dtSec, fadeRate, posEase, isAnimated } = frame;
  let moved = false;
  let animating = false;

  const uBaseColor = entry.mat.uniforms.uBaseColor.value as THREE.Color;
  const uGlowColor = entry.mat.uniforms.uGlowColor.value as THREE.Color;
  const baseColorChanging = !uBaseColor.equals(entry.targetBaseColor);
  const glowColorChanging = !uGlowColor.equals(entry.targetGlowColor);
  const baseMoving = easeColor(uBaseColor, entry.targetBaseColor, fadeRate);
  const accentMoving = easeColor(entry.mat.uniforms.uAccentColor.value as THREE.Color, entry.targetAccentColor, fadeRate);
  const glowMoving = easeColor(uGlowColor, entry.targetGlowColor, fadeRate);
  if (baseColorChanging) entry.mat.uniforms.uWarmWeight.value = computeWarmBaseWeight(uBaseColor);
  if (baseMoving || accentMoving || glowMoving) animating = true;

  if (entry.mesh.position.distanceToSquared(entry.targetPosition) > 1e-4) {
    entry.mesh.position.lerp(entry.targetPosition, posEase);
    if (entry.mesh.position.distanceToSquared(entry.targetPosition) <= 1e-4) {
      entry.mesh.position.copy(entry.targetPosition);
    } else {
      animating = true;
    }
    entry.glowSprite?.position.copy(entry.mesh.position);
    entry.warningHalo?.position.copy(entry.mesh.position);
    moved = true;
  }

  const uOpacity = entry.mat.uniforms.uOpacity;
  let curOp = Number(uOpacity.value);
  const dOp = entry.targetOpacity - curOp;
  if (Math.abs(dOp) > 0.008) {
    curOp += dOp * fadeRate;
    uOpacity.value = curOp;
    animating = true;
  } else if (curOp !== entry.targetOpacity) {
    curOp = entry.targetOpacity;
    uOpacity.value = curOp;
  }
  const uCore = entry.mat.uniforms.uCoreStrength;
  const curCore = Number(uCore.value);
  const dCore = entry.targetCore - curCore;
  if (Math.abs(dCore) > 0.01) {
    uCore.value = curCore + dCore * fadeRate;
    animating = true;
  } else if (curCore !== entry.targetCore) {
    uCore.value = entry.targetCore;
  }

  if (entry.shadow) (entry.shadow.material as THREE.SpriteMaterial).opacity = SHADOW_OPACITY * curOp;

  const needsAlpha = curOp < 0.99;
  if (entry.mat.transparent !== needsAlpha) entry.mat.transparent = needsAlpha;

  const uBoost = entry.mat.uniforms.uHighlightBoost;
  const curBoost = Number(uBoost.value);
  const dBoost = entry.targetHighlightBoost - curBoost;
  if (Math.abs(dBoost) > 0.01) {
    uBoost.value = curBoost + dBoost * fadeRate;
    animating = true;
  } else if (curBoost !== entry.targetHighlightBoost) {
    uBoost.value = entry.targetHighlightBoost;
  }

  if (isAnimated) {
    entry.mat.uniforms.uTime.value = Number(entry.mat.uniforms.uTime.value) + dtSec;
  }

  const curScale = entry.mesh.scale.x;
  const dScale = entry.targetScale - curScale;
  if (Math.abs(dScale) > 0.004) {
    entry.mesh.scale.setScalar(curScale + dScale * fadeRate);
    animating = true;
    moved = true;
  } else if (curScale !== entry.targetScale) {
    entry.mesh.scale.setScalar(entry.targetScale);
    moved = true;
  }

  if (entry.glowSprite) {
    const dMix = entry.targetGlowMix - entry.glowMix;
    if (Math.abs(dMix) > 0.01) {
      entry.glowMix += dMix * fadeRate;
      animating = true;
    } else {
      entry.glowMix = entry.targetGlowMix;
    }
    const sMat = entry.glowSprite.material as THREE.SpriteMaterial;
    if (glowColorChanging) sMat.color.copy(uGlowColor);
    const t = Number(entry.mat.uniforms.uTime.value);
    const pulseFactor = isAnimated && entry.pulseSpeed > 0
      ? (0.82 + 0.18 * Math.sin(t * entry.pulseSpeed + entry.phaseOffset))
      : 1;
    sMat.opacity = entry.baseGlowOpacity * curOp * pulseFactor * entry.glowMix;
    entry.glowSprite.visible = entry.glowMix > 0;
  }

  if (entry.warningHalo) {
    const haloMat = entry.warningHalo.material as THREE.MeshBasicMaterial;
    if (easeColor(haloMat.color, entry.targetHaloColor, fadeRate)) animating = true;
    const dHalo = entry.targetHaloOpacity - haloMat.opacity;
    if (Math.abs(dHalo) > 0.01) {
      haloMat.opacity += dHalo * fadeRate;
      animating = true;
    } else {
      haloMat.opacity = entry.targetHaloOpacity;
    }
    entry.warningHalo.visible = haloMat.opacity > 0;
  }

  return { moved, animating, exited: entry.exiting && curOp <= 0.01 };
}

export function disposeNodeMeshEntry(entry: NodeMeshEntry, threeScene: THREE.Scene): void {
  if (entry.shadow) {
    entry.mesh.remove(entry.shadow);
    (entry.shadow.material as THREE.SpriteMaterial).dispose();
    entry.shadow = null;
  }
  threeScene.remove(entry.mesh);
  entry.mat.dispose();
  removeGlowSprite(entry, threeScene);
  removeWarningHalo(entry, threeScene);
}
