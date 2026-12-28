/**
 * Pure, deterministic auto-grid layout engine for province troop placement.
 *
 * Design guarantees:
 * 1. Always snaps troops into a clean grid — zero manual drift offsets.
 * 2. Operates strictly in unscaled map coordinates (independent of CSS zoom).
 * 3. Deterministic troop ordering (faction order, then troop id) so moving a
 *    troop out and back or syncing over multiplayer always yields the exact
 *    same coordinates.
 * 4. Clamps both left/right and top/bottom edges so shifting left to keep +/-
 *    buttons visible never pushes a troop outside the left edge.
 */

export const FACTION_ORDER = [
  'caocao',
  'liubei',
  'liubiao',
  'zhangxiu',
  'yuanshu',
  'zhangyang',
  'lvbu'
];

export const BASE_LAYOUT = Object.freeze({
  tileSize: 110,
  gapX: 28,
  gapY: 12,
  btnOffsetX: 2,
  btnWidth: 24,
  btnOffsetY: 33,
  btnHeight: 44,
  margin: 6,
  overflowAllowed: 30
});

export function rectsOverlap(x1, y1, w1, h1, x2, y2, w2, h2) {
  return x1 < x2 + w2 && x1 + w1 > x2 && y1 < y2 + h2 && y1 + h1 > y2;
}

/**
 * Computes unscaled layout spacing constants for a given display scale.
 * Note: tile and button dimensions never change in map coordinates; only
 * spacing tightens slightly at smaller view scales.
 */
export function getLayoutConstants(displayScale = 1) {
  const s = Number.isFinite(displayScale) && displayScale > 0 ? displayScale : 1;
  const g = Math.pow(Math.min(1, s), 1.5);
  return {
    TS: BASE_LAYOUT.tileSize,
    GAP_X: Math.round(BASE_LAYOUT.gapX * g),
    GAP_Y: Math.round(BASE_LAYOUT.gapY * g),
    BTN_OFFSET_X: Math.round(BASE_LAYOUT.btnOffsetX * g),
    BTN_W: BASE_LAYOUT.btnWidth,
    BTN_OFFSET_Y: BASE_LAYOUT.btnOffsetY,
    BTN_H: BASE_LAYOUT.btnHeight,
    MARGIN: BASE_LAYOUT.margin,
    OVERFLOW_ALLOWED: BASE_LAYOUT.overflowAllowed
  };
}

/**
 * Deterministic troop ordering inside a province so layout never depends on
 * DOM append history or move sequence.
 */
export function sortTroopIds(troopIds, troopConfig) {
  const rank = new Map(FACTION_ORDER.map((f, idx) => [f, idx]));
  return [...troopIds].sort((a, b) => {
    const fa = troopConfig && troopConfig[a] ? troopConfig[a].faction : '';
    const fb = troopConfig && troopConfig[b] ? troopConfig[b].faction : '';
    const ra = rank.has(fa) ? rank.get(fa) : 99;
    const rb = rank.has(fb) ? rank.get(fb) : 99;
    if (ra !== rb) return ra - rb;
    return String(a).localeCompare(String(b));
  });
}

function clamp(val, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, val));
}

/**
 * Computes exact unscaled positions for all troops inside a province.
 *
 * Returns:
 *   {
 *     cols,
 *     rows,
 *     pieceScale,
 *     positions: [{ id, x, y, offX, offY, bx, by }]
 *   }
 */
export function computeRegionLayout({
  width,
  height,
  troopIds,
  troopConfig = null,
  forbidden = [],
  labelRect = null,
  constants = getLayoutConstants(1)
}) {
  const orderedIds = troopConfig ? sortTroopIds(troopIds, troopConfig) : [...troopIds].sort();
  const n = orderedIds.length;
  if (n === 0 || !(width > 0) || !(height > 0)) {
    return { cols: 1, rows: 0, pieceScale: 1, positions: [] };
  }

  const { TS: baseTS, GAP_X: baseGX, GAP_Y: baseGY, BTN_OFFSET_X, BTN_W, BTN_OFFSET_Y, BTN_H, MARGIN, OVERFLOW_ALLOWED } = constants;

  // Choose a grid scale so 5+ troops (or narrow provinces like 譙 300x400)
  // always fit strictly inside the province without spilling into neighbors.
  let bestCols = 1;
  let bestScale = n >= 4 ? 0.90 : 1.0;
  let bestFitScore = -Infinity;
  const availW = Math.max(40, width - MARGIN * 2);
  const availH = Math.max(40, height - MARGIN * 2);

  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const rawW = cols * (baseTS + BTN_OFFSET_X + BTN_W) + (cols - 1) * Math.max(6, Math.round(baseGX * 0.45));
    const rawH = rows * baseTS + (rows - 1) * baseGY;
    const fitScaleW = availW / rawW;
    const fitScaleH = availH / rawH;
    const s = Math.min(n >= 4 ? 0.90 : 1.0, fitScaleW, fitScaleH);
    const effective = Math.max(0.35, s);
    // Prefer larger scale first, then balanced grid
    const fitScore = effective * 1000 - Math.abs(cols - rows) * 10 - rows * 2;
    if (fitScore > bestFitScore) {
      bestFitScore = fitScore;
      bestCols = cols;
      bestScale = effective;
    }
  }

  const pieceScale = Number(bestScale.toFixed(3));
  const useTightFit = pieceScale < (n >= 4 ? 0.90 : 1.0) - 0.001 || n >= 5;
  const TS = useTightFit ? Math.floor(baseTS * pieceScale) : baseTS;
  const GAP_X = useTightFit ? Math.max(4, Math.floor(baseGX * pieceScale * 0.5)) : baseGX;
  const GAP_Y = useTightFit ? Math.max(4, Math.floor(baseGY * pieceScale)) : baseGY;
  const effBtnW = useTightFit ? Math.max(16, Math.floor(BTN_W * pieceScale)) : BTN_W;
  const effBtnH = useTightFit ? Math.max(28, Math.floor(BTN_H * pieceScale)) : BTN_H;
  const effBtnOffX = useTightFit ? Math.max(1, Math.floor(BTN_OFFSET_X * pieceScale)) : BTN_OFFSET_X;
  const effBtnOffY = useTightFit ? Math.max(4, Math.floor(BTN_OFFSET_Y * pieceScale)) : BTN_OFFSET_Y;

  let best = { score: -Infinity, cols: bestCols, startX: MARGIN, startY: MARGIN };

  const colCandidates = useTightFit ? [bestCols] : Array.from({ length: n }, (_, idx) => idx + 1);
  for (const cols of colCandidates) {
    const rows = Math.ceil(n / cols);
    const cellW = useTightFit ? (TS + effBtnOffX + effBtnW) : TS;
    const totalW = cols * cellW + (cols - 1) * GAP_X;
    const totalWBtn = useTightFit ? totalW : (totalW + effBtnOffX + effBtnW);
    const totalH = rows * TS + (rows - 1) * GAP_Y;

    const xCandidates = [
      MARGIN,
      Math.round((width - totalWBtn) / 2),
      width - totalWBtn - MARGIN,
      Math.round((width - totalW) / 2),
      width - totalW - MARGIN
    ];
    const yCandidates = [
      MARGIN,
      Math.round((height - totalH) / 2),
      height - totalH - MARGIN
    ];

    const xOpts = [...new Set(xCandidates)];
    const yOpts = [...new Set(yCandidates)];

    for (const sxRaw of xOpts) {
      const sx = Math.max(MARGIN, sxRaw);
      for (const syRaw of yOpts) {
        const sy = Math.max(MARGIN, syRaw);

        let score = 0;
        if (sx + totalWBtn <= width - MARGIN) score += 2000;
        if (sy + totalH <= height - MARGIN) score += 2000;
        score -= Math.max(0, (sx + totalWBtn) - width) * 6;
        score -= Math.max(0, (sy + totalH) - height) * 6;
        score -= rows * 5;
        score -= Math.abs(cols - rows) * 3;
        score -= Math.abs(sx - (width - totalWBtn) / 2) * 0.3;
        score -= Math.abs(sy - (height - totalH) / 2) * 0.3;

        for (let i = 0; i < n; i++) {
          const col = i % cols;
          const row = Math.floor(i / cols);
          const stepX = useTightFit ? (TS + effBtnOffX + effBtnW + GAP_X) : (TS + GAP_X);
          const x = sx + col * stepX;
          const y = sy + row * (TS + GAP_Y);
          const bx = x + TS + effBtnOffX;
          const by = y + effBtnOffY;

          for (const f of forbidden) {
            if (rectsOverlap(x, y, TS, TS, f.x, f.y, f.w, f.h)) score -= 8000;
            if (rectsOverlap(bx, by, BTN_W, BTN_H, f.x, f.y, f.w, f.h)) score -= 5000;
          }

          for (let j = 0; j < n; j++) {
            if (j === i) continue;
            const c2 = j % cols;
            const r2 = Math.floor(j / cols);
            const x2 = sx + c2 * (TS + GAP_X);
            const y2 = sy + r2 * (TS + GAP_Y);
            const bx2 = x2 + TS + BTN_OFFSET_X;
            const by2 = y2 + BTN_OFFSET_Y;
            if (rectsOverlap(bx, by, BTN_W, BTN_H, x2, y2, TS, TS)) score -= 12000;
            if (rectsOverlap(x, y, TS, TS, bx2, by2, BTN_W, BTN_H)) score -= 12000;
          }

          const over = Math.max(
            0,
            (x + TS) - width,
            -x,
            (y + TS) - height,
            -y
          );
          if (over > OVERFLOW_ALLOWED) score -= 5000;

          const overBtn = Math.max(0, (bx + BTN_W) - (width + 12));
          if (overBtn > 0) score -= overBtn * 20;

          if (labelRect) {
            if (rectsOverlap(x, y, TS, TS, labelRect.x, labelRect.y, labelRect.w, labelRect.h)) score -= 1000;
            if (rectsOverlap(bx, by, BTN_W, BTN_H, labelRect.x, labelRect.y, labelRect.w, labelRect.h)) score -= 600;
          }
        }

        if (score > best.score) {
          best = { score, cols, startX: sx, startY: sy };
        }
      }
    }
  }

  const { cols, startX, startY } = best;
  const rows = Math.ceil(n / cols);
  const stepX = useTightFit ? (TS + effBtnOffX + effBtnW + GAP_X) : (TS + GAP_X);
  const gridWBtn = useTightFit
    ? (cols * (TS + effBtnOffX + effBtnW) + (cols - 1) * GAP_X)
    : (cols * TS + (cols - 1) * GAP_X + effBtnOffX + effBtnW);
  const gridH = rows * TS + (rows - 1) * GAP_Y;

  // Clamp all four edges strictly so no troop overflows left, right, top, or bottom.
  const maxStartX = Math.max(MARGIN, width - MARGIN - gridWBtn);
  const maxStartY = Math.max(MARGIN, height - MARGIN - gridH);
  const clampedStartX = clamp(startX, MARGIN, maxStartX);
  const clampedStartY = clamp(startY, MARGIN, maxStartY);

  const positions = orderedIds.map((id, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = clampedStartX + col * stepX;
    const y = clampedStartY + row * (TS + GAP_Y);
    const offX = x + TS / 2 - width / 2;
    const offY = y + TS / 2 - height / 2;
    return {
      id,
      x,
      y,
      w: TS,
      h: TS,
      offX,
      offY,
      bx: x + TS + effBtnOffX,
      by: y + effBtnOffY
    };
  });

  return { cols, rows, pieceScale, positions };
}
