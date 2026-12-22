import * as THREE from 'three';
import type { ConstellationNode } from './constellationScene';
import { drawFollowUpBadge, drawGlassDome } from './constellation3dFollowUpBadge';
import type { ResolvedConstellationPalette } from './constellation3dVisuals';
import { followUpBadgeText } from './constellationFollowUp';

function truncateLabel(text: string, maxLen = 22): string {
  const clean = text.trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}…`;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export interface ConstellationLabelFrame {
  nodes: ConstellationNode[];
  camera: THREE.Camera;
  viewportW: number;
  viewportH: number;
  selectedId: string | null;
  hoveredId: string | null;
  dtSec: number;
  palette: ResolvedConstellationPalette;
  /** Live mesh for a node, so labels track glides and highlight scaling; falls back to the node's layout position. */
  objectFor: (nodeId: string) => THREE.Object3D | undefined;
}

export interface ConstellationLabelLayer {
  syncSize: (viewportW: number, viewportH: number, pixelRatio: number) => void;
  rebuildMetrics: (nodes: ConstellationNode[], palette: ResolvedConstellationPalette) => void;
  forget: (nodeId: string) => void;
  /** Draws one frame of labels and returns true while any label is still fading. */
  render: (frame: ConstellationLabelFrame) => boolean;
}

/** Labels are drawn on a 2D canvas over the WebGL view so text stays crisp and overlap culling stays cheap. */
export function createConstellationLabelLayer(
  canvas: HTMLCanvasElement | null,
  prefersReducedMotion: boolean,
): ConstellationLabelLayer {
  const ctx = canvas?.getContext('2d') ?? null;
  const metricsCache = new Map<string, { text: string; pillW: number }>();
  const alphaState = new Map<string, number>();
  const centerVec = new THREE.Vector3();
  const topVec = new THREE.Vector3();
  const cameraUp = new THREE.Vector3();

  const measure = (node: ConstellationNode, palette: ResolvedConstellationPalette) => {
    if (!ctx) return { text: '', pillW: 0 };
    ctx.font = palette.labelFont;
    const text = truncateLabel(node.displayName, node.isFocal ? 26 : 18);
    const metrics = { text, pillW: Math.max(44, Math.ceil(ctx.measureText(text).width) + 14) };
    metricsCache.set(node.id, metrics);
    return metrics;
  };

  return {
    syncSize(viewportW, viewportH, pixelRatio) {
      if (!canvas || !ctx) return;
      const targetW = Math.max(1, Math.round(viewportW * pixelRatio));
      const targetH = Math.max(1, Math.round(viewportH * pixelRatio));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    },

    rebuildMetrics(nodes, palette) {
      metricsCache.clear();
      if (!ctx) return;
      for (const node of nodes) measure(node, palette);
    },

    forget(nodeId) {
      alphaState.delete(nodeId);
      metricsCache.delete(nodeId);
    },

    render(frame) {
      if (!ctx) return false;
      const { camera, palette, viewportW: w, viewportH: h } = frame;
      ctx.clearRect(0, 0, w, h);

      cameraUp.set(0, 1, 0).applyQuaternion(camera.quaternion).normalize();

      const pillH = Math.round(palette.labelFontSizePx * 1.3 + 6);
      const pillRadius = 6;
      const candidates: Array<{
        node: ConstellationNode;
        text: string;
        x: number;
        y: number;
        ndcZ: number;
        priority: number;
        boxW: number;
        isSelected: boolean;
        isHovered: boolean;
        isBasePinned: boolean;
      }> = [];

      const badges: Array<{ x: number; y: number; diameterPx: number; dueMs: number; ndcZ: number }> = [];

      for (const node of frame.nodes) {
        const object = frame.objectFor(node.id);
        const px = object ? object.position.x : node.x3d;
        const py = object ? object.position.y : node.y3d;
        const pz = object ? object.position.z : node.z3d;
        const radiusWorld = object ? object.scale.x : Math.max(0.46, node.radius * 0.044);

        centerVec.set(px, py, pz).project(camera);
        if (centerVec.z < -1 || centerVec.z > 1) {
          alphaState.set(node.id, 0);
          continue;
        }
        const cx = (centerVec.x * 0.5 + 0.5) * w;
        const cy = (-centerVec.y * 0.5 + 0.5) * h;
        if (cx < -64 || cx > w + 64 || cy < -28 || cy > h + 40) {
          alphaState.set(node.id, 0);
          continue;
        }

        topVec
          .set(px + cameraUp.x * radiusWorld, py + cameraUp.y * radiusWorld, pz + cameraUp.z * radiusWorld)
          .project(camera);
        const topY = (-topVec.y * 0.5 + 0.5) * h;
        const screenRadiusPx = Math.max(6, Math.min(72, Math.abs(cy - topY)));
        const anchorY = cy - screenRadiusPx - 6;

        if (node.nextFollowUpMs != null) {
          badges.push({
            x: cx,
            y: cy,
            diameterPx: screenRadiusPx * 2,
            dueMs: node.nextFollowUpMs,
            ndcZ: centerVec.z,
          });
        }

        const metrics = metricsCache.get(node.id) ?? measure(node, palette);

        const isSelected = node.id === frame.selectedId;
        const isHovered = node.id === frame.hoveredId;
        const isBasePinned = isSelected || node.isFocal;
        const priority =
          (isSelected ? 3000 : 0)
          + (node.isFocal ? 2000 : 0)
          + (node.tone === 'hub' ? 500 : 0)
          + node.degree * 12
          - centerVec.z * 250;

        candidates.push({
          node,
          text: metrics.text,
          x: cx,
          y: anchorY,
          ndcZ: centerVec.z,
          priority,
          boxW: metrics.pillW,
          isSelected,
          isHovered,
          isBasePinned,
        });
      }

      candidates.sort((a, b) => b.priority - a.priority);
      const placed: Array<{ l: number; r: number; t: number; b: number }> = [];
      const drawQueue: Array<{
        item: (typeof candidates)[number];
        alpha: number;
        zOrder: number;
      }> = [];

      const alphaEase = prefersReducedMotion ? 1 : (1 - Math.exp(-16 * Math.max(frame.dtSec, 0.016)));
      let anyLabelFading = false;

      for (const item of candidates) {
        const { node, x, y, ndcZ, boxW, isSelected, isHovered, isBasePinned } = item;
        const l = x - boxW * 0.5 - 4;
        const r = x + boxW * 0.5 + 4;
        const t = y - pillH - 4;
        const b = y + 4;

        let overlaps = false;
        if (!isBasePinned && !isHovered) {
          for (let i = 0; i < placed.length; i += 1) {
            const box = placed[i];
            if (l < box.r && r > box.l && t < box.b && b > box.t) {
              overlaps = true;
              break;
            }
          }
        }
        if (!overlaps && (!isHovered || isBasePinned)) {
          placed.push({ l, r, t, b });
        }

        const depthAlpha = Math.max(0.5, Math.min(1, 1.18 - Math.max(0, ndcZ) * 0.6));
        const targetAlpha = overlaps ? 0 : (isSelected || isHovered || node.isFocal ? 1 : depthAlpha);
        const prevAlpha = alphaState.get(node.id);
        let nextAlpha = prevAlpha === undefined ? targetAlpha : prevAlpha + (targetAlpha - prevAlpha) * alphaEase;
        if (Math.abs(targetAlpha - nextAlpha) <= 0.015) {
          nextAlpha = targetAlpha;
        } else {
          anyLabelFading = true;
        }
        alphaState.set(node.id, nextAlpha);

        if (nextAlpha <= 0.02) continue;
        const zOrder = isHovered ? 3 : isBasePinned ? 2 : 1;
        drawQueue.push({ item, alpha: nextAlpha, zOrder });
      }

      // Draw regular labels back-to-front first, then focal/selected, then hovered on top.
      drawQueue.sort((a, b) => a.zOrder - b.zOrder || b.item.ndcZ - a.item.ndcZ);

      ctx.font = palette.labelFont;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 1;

      for (let i = 0; i < drawQueue.length; i += 1) {
        const { item, alpha } = drawQueue[i];
        const left = item.x - item.boxW * 0.5;
        const top = item.y - pillH;
        const isEmphasized = item.isBasePinned || item.isHovered;

        ctx.globalAlpha = alpha;
        drawRoundedRectPath(ctx, left, top, item.boxW, pillH, pillRadius);
        ctx.fillStyle = isEmphasized ? palette.labelPinnedFill : palette.labelBgFill;
        ctx.fill();
        ctx.strokeStyle = isEmphasized ? palette.labelActiveBorderStroke : palette.labelBorderStroke;
        ctx.stroke();

        ctx.fillStyle = palette.labelTextFill;
        ctx.fillText(item.text, item.x, top + pillH * 0.5 + 0.5);
      }

      // Follow-up clocks sit in the middle of their orbs and are drawn last, back to front, so they stay readable above the labels.
      badges.sort((a, b) => b.ndcZ - a.ndcZ);
      const nowMs = Date.now();
      for (const badge of badges) {
        const badgeAlpha = Math.max(0.6, Math.min(1, 1.18 - Math.max(0, badge.ndcZ) * 0.6));
        drawFollowUpBadge(ctx, palette, badge.x, badge.y, followUpBadgeText(badge.dueMs, nowMs), badgeAlpha, badge.diameterPx);
        drawGlassDome(ctx, badge.x, badge.y, badge.diameterPx / 2, badgeAlpha);
      }

      ctx.globalAlpha = 1;
      return anyLabelFading;
    },
  };
}
