export const GRID = 20;

/** Round to the grid, half away from zero (250 -> 260, -250 -> -260). */
export const snap = <T>(v: T): T => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return v;
  const r = Math.sign(v) * Math.round(Math.abs(v) / GRID) * GRID;
  return (r === 0 ? 0 : r) as T;
};
