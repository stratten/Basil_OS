import type { ResolvedConstellationPalette } from './constellation3dVisuals';

const PILL_HEIGHT_PX = 17;
const ICON_SLOT_PX = 17;
const TEXT_PADDING_PX = 7;
/** How much of the orb's diameter the badge may fill. */
const FIT_FRACTION = 0.8;
/** A very close zoom must not blow the badge up past what the orb can show crisply. */
const MAX_SCALE = 8;

/** Draws the clock and countdown of a task with a scheduled follow-up, centered on (centerX, centerY) and sized from the orb, which is `orbDiameterPx` wide, so it grows and shrinks with the orb as the camera moves. Matches the badge on the 2D map. */
export function drawFollowUpBadge(
  ctx: CanvasRenderingContext2D,
  palette: ResolvedConstellationPalette,
  centerX: number,
  centerY: number,
  text: string,
  alpha: number,
  orbDiameterPx: number,
): void {
  const textWidth = ctx.measureText(text).width;
  const width = Math.ceil(ICON_SLOT_PX + textWidth + TEXT_PADDING_PX);
  const scale = Math.min(MAX_SCALE, (orbDiameterPx * FIT_FRACTION) / width);
  const x = 0;
  const y = PILL_HEIGHT_PX / 2;
  const top = y - PILL_HEIGHT_PX;
  const radius = PILL_HEIGHT_PX / 2;
  const midY = top + radius;

  ctx.save();
  // The pill spans -PILL_HEIGHT_PX / 2 to +PILL_HEIGHT_PX / 2 around y = 0, so moving the origin to the left edge at the orb's vertical center centers it.
  ctx.translate(centerX - (width * scale) / 2, centerY);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.moveTo(x + radius, top);
  ctx.lineTo(x + width - radius, top);
  ctx.arc(x + width - radius, midY, radius, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + radius, y);
  ctx.arc(x + radius, midY, radius, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.closePath();
  ctx.fillStyle = palette.labelPinnedFill;
  ctx.fill();
  ctx.strokeStyle = palette.labelActiveBorderStroke;
  ctx.lineWidth = 1;
  ctx.stroke();

  const clockX = x + ICON_SLOT_PX / 2 + 1;
  ctx.lineWidth = 1.3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.arc(clockX, midY, 4.6, 0, Math.PI * 2);
  ctx.moveTo(clockX, midY - 2.6);
  ctx.lineTo(clockX, midY);
  ctx.lineTo(clockX + 2.2, midY + 1.4);
  ctx.stroke();

  ctx.fillStyle = palette.labelTextFill;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + ICON_SLOT_PX, midY + 0.5);
  ctx.restore();
}

/** A low-opacity glass lens over an orb, drawn after what is embedded in it so those marks read as inside the orb: a soft highlight at the upper left, a darker rim at the lower right, and a faint specular streak. Matches the lens on the 2D map. */
export function drawGlassDome(ctx: CanvasRenderingContext2D, centerX: number, centerY: number, radiusPx: number, alpha: number): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(centerX, centerY, radiusPx, 0, Math.PI * 2);
  ctx.clip();
  const lens = ctx.createRadialGradient(centerX - radiusPx * 0.24, centerY - radiusPx * 0.4, 0, centerX, centerY, radiusPx * 1.05);
  lens.addColorStop(0, 'rgba(255, 255, 255, 0.32)');
  lens.addColorStop(0.4, 'rgba(255, 255, 255, 0.06)');
  lens.addColorStop(0.76, 'rgba(0, 0, 0, 0)');
  lens.addColorStop(1, 'rgba(0, 0, 0, 0.24)');
  ctx.fillStyle = lens;
  ctx.fillRect(centerX - radiusPx, centerY - radiusPx, radiusPx * 2, radiusPx * 2);
  ctx.beginPath();
  ctx.ellipse(centerX - radiusPx * 0.3, centerY - radiusPx * 0.46, radiusPx * 0.4, radiusPx * 0.17, (-30 * Math.PI) / 180, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
  ctx.fill();
  ctx.restore();
}
