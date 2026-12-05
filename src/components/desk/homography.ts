import type { Point2D, ScreenCorners } from './types';

function solveLinear8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = r;
      }
    }

    if (maxVal < 1e-12) {
      return null;
    }

    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c++) {
      M[col][c] /= pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Solve the 2D projective homography mapping unit square [0,1]x[0,1]
 * to (tl, tr, br, bl) and return a projective sampler (u, v) -> [x, y].
 */
export function createHomographySampler(
  corners: ScreenCorners
): (u: number, v: number) => Point2D {
  const srcPts: Point2D[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1]
  ];
  const dstPts: Point2D[] = [corners.tl, corners.tr, corners.br, corners.bl];

  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const [x, y] = srcPts[i];
    const [X, Y] = dstPts[i];
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]);
    b.push(X);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]);
    b.push(Y);
  }

  const h = solveLinear8(A, b);
  if (!h) {
    return (u: number, v: number) => {
      const topX = corners.tl[0] + (corners.tr[0] - corners.tl[0]) * u;
      const topY = corners.tl[1] + (corners.tr[1] - corners.tl[1]) * u;
      const botX = corners.bl[0] + (corners.br[0] - corners.bl[0]) * u;
      const botY = corners.bl[1] + (corners.br[1] - corners.bl[1]) * u;
      return [topX + (botX - topX) * v, topY + (botY - topY) * v];
    };
  }

  const [h0, h1, h2, h3, h4, h5, h6, h7] = h;
  return (u: number, v: number) => {
    const w = h6 * u + h7 * v + 1;
    if (Math.abs(w) < 1e-12) return [corners.tl[0], corners.tl[1]];
    return [(h0 * u + h1 * v + h2) / w, (h3 * u + h4 * v + h5) / w];
  };
}

/**
 * Sample a horizontal strip [v0, v1] inside a projective screen quad.
 */
export function computeSliceCorners(
  sample: (u: number, v: number) => Point2D,
  v0: number,
  v1: number
): ScreenCorners {
  return {
    tl: sample(0, v0),
    tr: sample(1, v0),
    br: sample(1, v1),
    bl: sample(0, v1)
  };
}

/**
 * Compute the least-squares best-fit 2D affine matrix(...) at 1.000x unit scale
 * so Blink rasterizes vectors cleanly without GPU bitmap downscaling.
 */
export function computeBestFitAffine(corners: ScreenCorners): {
  width: number;
  height: number;
  matrix: string;
} {
  const { tl, tr, br, bl } = corners;
  const eu: Point2D = [
    (tr[0] - tl[0] + (br[0] - bl[0])) / 2,
    (tr[1] - tl[1] + (br[1] - bl[1])) / 2
  ];
  const ev: Point2D = [
    (bl[0] - tl[0] + (br[0] - tr[0])) / 2,
    (bl[1] - tl[1] + (br[1] - tr[1])) / 2
  ];
  const center: Point2D = [
    (tl[0] + tr[0] + br[0] + bl[0]) / 4,
    (tl[1] + tr[1] + br[1] + bl[1]) / 4
  ];
  const origin: Point2D = [
    center[0] - 0.5 * eu[0] - 0.5 * ev[0],
    center[1] - 0.5 * eu[1] - 0.5 * ev[1]
  ];

  const width = Math.max(1, Math.hypot(eu[0], eu[1]));
  const height = Math.max(1, Math.hypot(ev[0], ev[1]));

  const a = eu[0] / width;
  const b = eu[1] / width;
  const c = ev[0] / height;
  const d = ev[1] / height;

  const lin = (v: number) => (Math.abs(v) < 1e-9 ? '0' : v.toFixed(6));
  const trn = (v: number) => (Math.abs(v) < 1e-6 ? '0' : v.toFixed(2));

  return {
    width,
    height,
    matrix: `matrix(${lin(a)}, ${lin(b)}, ${lin(c)}, ${lin(d)}, ${trn(origin[0])}, ${trn(origin[1])})`
  };
}
