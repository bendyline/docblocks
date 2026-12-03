/**
 * How the details row lays out its fields: on one line while they fit, and
 * otherwise as an aligned form (labels in a column, their controls in the
 * next), two pairs to a row while those fit and one pair to a row after.
 *
 * Every field is a label then its control, and both keep their natural width
 * in all three layouts, so what each layout needs follows from the same
 * measurements whichever one is showing: the choice never depends on itself,
 * and it cannot flicker between two.
 */

import { useLayoutEffect, useState, type RefObject } from 'react';

export type FieldLayout = 'row' | 'pairs' | 'single';

export interface FieldWidth {
  readonly label: number;
  readonly control: number;
}

export interface FieldGaps {
  /** Between a label and its control on one line. */
  readonly inner: number;
  /** Between fields on one line, and between the two pairs of a form row. */
  readonly outer: number;
  /** Between the form's label and control columns. */
  readonly column: number;
}

/** Sub-pixel rounding the measurements may carry. */
const TOLERANCE = 0.5;

/** One line's width: every field, plus anything after them (Hide). */
export function rowWidth(
  fields: readonly FieldWidth[],
  trailing: readonly number[],
  gaps: FieldGaps,
) {
  const items = fields.length + trailing.length;
  return (
    fields.reduce((sum, field) => sum + field.label + gaps.inner + field.control, 0) +
    trailing.reduce((sum, width) => sum + width, 0) +
    Math.max(0, items - 1) * gaps.outer
  );
}

/** Two pairs to a row: fields alternate between the left and right pair. */
export function pairsWidth(fields: readonly FieldWidth[], gaps: FieldGaps) {
  const column = (start: number) => {
    const own = fields.filter((_, index) => index % 2 === start);
    return {
      label: Math.max(0, ...own.map((field) => field.label)),
      control: Math.max(0, ...own.map((field) => field.control)),
    };
  };
  const left = column(0);
  const right = column(1);
  return (
    left.label + gaps.column + left.control + gaps.outer + right.label + gaps.column + right.control
  );
}

export function chooseFieldLayout(
  fields: readonly FieldWidth[],
  trailing: readonly number[],
  gaps: FieldGaps,
  available: number,
): FieldLayout {
  if (rowWidth(fields, trailing, gaps) <= available + TOLERANCE) return 'row';
  if (fields.length > 1 && pairsWidth(fields, gaps) <= available + TOLERANCE) return 'pairs';
  return 'single';
}

function cssPixels(element: Element, property: string): number {
  const value = Number.parseFloat(getComputedStyle(element).getPropertyValue(property));
  return Number.isFinite(value) ? value : 0;
}

/**
 * The layout for the fields inside `ref`: its `.db-properties-field` children
 * (each a `.db-properties-label` and one control) and any other children
 * after them. `key` changes whenever which fields show changes.
 */
export function useFieldLayout(ref: RefObject<HTMLElement>, key: string): FieldLayout {
  const [layout, setLayout] = useState<FieldLayout>('row');

  useLayoutEffect(() => {
    const container = ref.current;
    if (!container) return undefined;
    const controls = () =>
      [...container.querySelectorAll<HTMLElement>(':scope > .db-properties-field')].map(
        (field) => ({
          label: field.querySelector('.db-properties-label'),
          control: field.querySelector('input, select'),
        }),
      );
    const measure = () => {
      const available = container.getBoundingClientRect().width;
      // Not laid out (a hidden pane, unit tests): leave the layout alone.
      if (available <= 0) return;
      const fields = controls().map(({ label, control }) => ({
        label: label?.getBoundingClientRect().width ?? 0,
        control: control?.getBoundingClientRect().width ?? 0,
      }));
      const trailing = [...container.children]
        .filter((child) => !child.classList.contains('db-properties-field'))
        .filter((child) => getComputedStyle(child).display !== 'none')
        .map((child) => child.getBoundingClientRect().width);
      const gaps = {
        inner: cssPixels(container, '--db-properties-inner-gap'),
        outer: cssPixels(container, '--db-properties-outer-gap'),
        column: cssPixels(container, '--db-properties-column-gap'),
      };
      setLayout(chooseFieldLayout(fields, trailing, gaps, available));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    // The row resizing, or a control (a touch pointer's larger controls, a
    // list renamed in the List menu).
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    for (const { control } of controls()) if (control) observer.observe(control);
    return () => observer.disconnect();
  }, [key, ref]);

  return layout;
}
