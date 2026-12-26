/** The shape of a to-do orb: a cube with this half-width, its corners rounded to this radius, drawn at the orb's scale. Everything else is a sphere of radius 1. */
export const TODO_BOX_HALF_EXTENT = 0.81;
export const TODO_CORNER_RADIUS = 0.36;

const BOX_SURFACE_ITERATIONS = 16;

/** How far from the center of a rounded cube its surface is, along the unit direction (dx, dy, dz), for a cube of unit scale. A rounded cube is every point within the corner radius of a smaller cube, so the surface is where the distance to that smaller cube reaches the corner radius; that distance only grows going outward, so bisecting along the ray finds it. */
export function roundedBoxSurfaceDistance(dx: number, dy: number, dz: number): number {
  const inner = TODO_BOX_HALF_EXTENT - TODO_CORNER_RADIUS;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  const az = Math.abs(dz);
  let near = 0;
  let far = TODO_BOX_HALF_EXTENT * Math.sqrt(3);
  for (let i = 0; i < BOX_SURFACE_ITERATIONS; i += 1) {
    const mid = (near + far) * 0.5;
    const ox = Math.max(ax * mid - inner, 0);
    const oy = Math.max(ay * mid - inner, 0);
    const oz = Math.max(az * mid - inner, 0);
    if (Math.hypot(ox, oy, oz) < TODO_CORNER_RADIUS) near = mid;
    else far = mid;
  }
  return (near + far) * 0.5;
}

/** How far from its center an orb's drawn surface is along the unit direction (dx, dy, dz), in scene units: the orb's current scale times the distance for its shape. */
export function orbSurfaceDistance(form: string, scale: number, dx: number, dy: number, dz: number): number {
  return form === 'todo' ? scale * roundedBoxSurfaceDistance(dx, dy, dz) : scale;
}
