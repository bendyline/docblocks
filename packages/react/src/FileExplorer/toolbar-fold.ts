/**
 * How many of the files toolbar's actions fold into its More menu.
 *
 * Every action button is the same size, the More button included, so what
 * the row needs at each fold follows from a few measurements of what is
 * already on screen: nothing has to be rendered at a trial size first, and
 * the answer does not depend on how many are folded now.
 */

export interface ToolbarFoldMetrics {
  /** The room the actions row may take, in CSS pixels. */
  readonly available: number;
  /** The width every action button shares, the More button's too. */
  readonly button: number;
  /** The gap between the row's items. */
  readonly gap: number;
  /** The total outer width of the items that never fold (sorting, divider). */
  readonly fixedWidth: number;
  /** How many items never fold. */
  readonly fixedCount: number;
  /** How many actions could fold. */
  readonly count: number;
}

/** The actions row's width with `folded` of its actions in the More menu. */
export function actionsRowWidth(metrics: ToolbarFoldMetrics, folded: number): number {
  const buttons = metrics.count - folded + (folded > 0 ? 1 : 0);
  const items = metrics.fixedCount + buttons;
  return metrics.fixedWidth + buttons * metrics.button + Math.max(0, items - 1) * metrics.gap;
}

/** Sub-pixel rounding the measurements may carry. */
const TOLERANCE = 0.5;

/**
 * The fewest actions to fold for the row to fit. One is never folded on its
 * own: the More button would take exactly the room it gave up. When even
 * folding all of them is not enough, all of them fold.
 */
export function foldedActionCount(metrics: ToolbarFoldMetrics): number {
  const candidates = [0];
  for (let folded = 2; folded <= metrics.count; folded++) candidates.push(folded);
  for (const folded of candidates) {
    if (actionsRowWidth(metrics, folded) <= metrics.available + TOLERANCE) return folded;
  }
  return candidates[candidates.length - 1]!;
}
