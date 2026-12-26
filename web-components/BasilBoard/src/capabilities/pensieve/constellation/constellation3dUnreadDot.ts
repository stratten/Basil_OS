import type { ResolvedConstellationPalette } from './constellation3dVisuals';

/** Draws the blue dot of an agent task with an update not yet viewed, at the upper left of an orb whose center is (centerX, centerY) and whose radius on screen is `orbRadiusPx`. It sits on the surface, outside the glass, and is ringed in the background color so it stays legible over any orb. Matches the dot on the 2D map. */
export function drawUnreadDot(
  ctx: CanvasRenderingContext2D,
  palette: ResolvedConstellationPalette,
  centerX: number,
  centerY: number,
  orbRadiusPx: number,
  alpha: number,
): void {
  const dotRadius = Math.max(3.5, orbRadiusPx * 0.26);
  const x = centerX - orbRadiusPx * 0.72;
  const y = centerY - orbRadiusPx * 0.72;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
  ctx.fillStyle = `#${palette.secondaryColor.getHexString()}`;
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = `#${palette.bgColor.getHexString()}`;
  ctx.stroke();
  ctx.restore();
}
