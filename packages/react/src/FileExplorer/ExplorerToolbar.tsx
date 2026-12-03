/**
 * ExplorerToolbar — the files toolbar's single row: what leads it (the host's
 * workspace controls, or the workspace's name), then the file actions.
 *
 * The row never breaks in two. The stylesheet folds the workspace picker to
 * its glyph in a narrow sidebar; where the actions still do not fit beside
 * what leads them, the least-used ones fold into a More menu at the row's
 * end. Its own component so re-measuring on every resize re-renders this row
 * and not the tree below it.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MoreIcon } from '../icons.js';
import { fitWithinClippingAncestor } from '../components/fitWithinClip.js';
import { useMenuKeyboard } from '../components/useMenuKeyboard.js';
import { foldedActionCount } from './toolbar-fold.js';

export interface ExplorerToolbarAction {
  /** Stable across renders; also on the button as `data-explorer-action`. */
  readonly id: string;
  /** The button's accessible name, and the More menu item's text by default. */
  readonly label: string;
  /** The button's tooltip, when it says more than the label. */
  readonly title?: string;
  /** The More menu item's text, when it differs from the label. */
  readonly menuLabel?: string;
  readonly icon: ReactNode;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
  /** Lower folds into the More menu first. */
  readonly foldOrder: number;
}

export interface ExplorerToolbarProps {
  readonly className: string;
  /** Leads the row: the host's workspace controls, or the workspace's name. */
  readonly start: ReactNode;
  /** The actions row's items that never fold (sorting and its divider). */
  readonly fixed: ReactNode;
  readonly actions: readonly ExplorerToolbarAction[];
}

const MORE_LABEL = 'More file actions';

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function outerWidth(element: Element): number {
  const style = getComputedStyle(element);
  return element.getBoundingClientRect().width + px(style.marginLeft) + px(style.marginRight);
}

/** What an element insists on: its width if it cannot shrink, else its minimum. */
function insistedWidth(element: Element): number {
  const style = getComputedStyle(element);
  if (style.display === 'none') return 0;
  return px(style.flexShrink) > 0 ? px(style.minWidth) : element.getBoundingClientRect().width;
}

/**
 * The room what leads the row needs. Something that can shrink (a workspace
 * name cut short, the picker while it shows the name) gives way to the
 * actions; only what cannot (the folded picker, the settings button) counts.
 * The workspace controls are themselves allowed to shrink, past their own
 * buttons, so it is those buttons that are asked.
 */
function leadingWidth(element: Element): number {
  const style = getComputedStyle(element);
  if (style.display === 'none') return 0;
  const children = [...element.children].filter(
    (child) => getComputedStyle(child).display !== 'none',
  );
  const content =
    children.length === 0
      ? insistedWidth(element)
      : children.reduce((sum, child) => sum + insistedWidth(child), 0) +
        (children.length - 1) * px(style.columnGap);
  return content + px(style.marginLeft) + px(style.marginRight);
}

export function ExplorerToolbar({ className, start, fixed, actions }: ExplorerToolbarProps) {
  const toolbarRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const { menuRef, triggerRef, handleMenuKeyDown, handleTriggerKeyDown, closeMenu } =
    useMenuKeyboard(menuOpen, setMenuOpen);

  const count = actions.length;
  const measure = useCallback(() => {
    const toolbar = toolbarRef.current;
    const row = rowRef.current;
    if (!toolbar || !row) return;
    const box = toolbar.getBoundingClientRect();
    // A hidden drawer, or no layout at all (unit tests): nothing to fit.
    if (box.width <= 0) return;
    const button = row.querySelector('.db-explorer-btn')?.getBoundingClientRect().width ?? 0;
    if (button <= 0) return;

    const toolbarStyle = getComputedStyle(toolbar);
    let available =
      box.width -
      px(toolbarStyle.paddingLeft) -
      px(toolbarStyle.paddingRight) -
      px(toolbarStyle.borderLeftWidth) -
      px(toolbarStyle.borderRightWidth);
    for (const child of toolbar.children) {
      if (child !== row) available -= leadingWidth(child);
    }

    let fixedWidth = 0;
    let fixedCount = 0;
    for (const child of row.children) {
      if (child === moreRef.current || child.hasAttribute('data-explorer-action')) continue;
      if (getComputedStyle(child).display === 'none') continue;
      fixedWidth += outerWidth(child);
      fixedCount += 1;
    }

    setFolded(
      foldedActionCount({
        available,
        button,
        gap: px(getComputedStyle(row).columnGap),
        fixedWidth,
        fixedCount,
        count,
      }),
    );
  }, [count]);

  // Measured before paint whenever the actions change, then again whenever
  // the toolbar resizes (the sidebar dragged, the drawer opened), what leads
  // it changes size, or the buttons do (a touch pointer's larger targets).
  const actionKey = actions.map((action) => action.id).join(' ');
  useLayoutEffect(() => {
    measure();
  }, [actionKey, measure]);

  useEffect(() => {
    const toolbar = toolbarRef.current;
    const row = rowRef.current;
    if (!toolbar || !row || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => measure());
    observer.observe(toolbar);
    for (const child of toolbar.children) if (child !== row) observer.observe(child);
    const button = row.querySelector('.db-explorer-btn');
    if (button) observer.observe(button);
    return () => observer.disconnect();
  }, [actionKey, measure]);

  const foldedIds = new Set(
    [...actions]
      .sort((a, b) => a.foldOrder - b.foldOrder)
      .slice(0, folded)
      .map((action) => action.id),
  );
  const menuActions = actions.filter((action) => foldedIds.has(action.id));
  const showMenu = menuOpen && menuActions.length > 0;

  // A wider sidebar can unfold everything while the menu is open.
  useEffect(() => {
    if (menuOpen && menuActions.length === 0) setMenuOpen(false);
  }, [menuActions.length, menuOpen]);

  useEffect(() => {
    if (!showMenu) return undefined;
    const handleOutsideClick = (event: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) closeMenu(false);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [closeMenu, showMenu]);

  // Hung from the row's end; kept inside the sidebar rather than clipped.
  useLayoutEffect(() => {
    if (showMenu && menuRef.current) fitWithinClippingAncestor(menuRef.current);
  }, [menuRef, showMenu]);

  return (
    <div ref={toolbarRef} className={className}>
      {start}
      <div ref={rowRef} className="db-explorer-actions">
        {fixed}
        {actions
          .filter((action) => !foldedIds.has(action.id))
          .map((action) => (
            <button
              key={action.id}
              type="button"
              className="db-explorer-btn"
              data-explorer-action={action.id}
              disabled={action.disabled}
              onClick={action.onSelect}
              title={action.title ?? action.label}
              aria-label={action.label}
            >
              {action.icon}
            </button>
          ))}
        {menuActions.length > 0 && (
          <div ref={moreRef} className="db-explorer-more">
            <button
              ref={triggerRef}
              type="button"
              className="db-explorer-btn"
              onClick={() => setMenuOpen(!menuOpen)}
              onKeyDown={handleTriggerKeyDown}
              title={MORE_LABEL}
              aria-label={MORE_LABEL}
              aria-haspopup="menu"
              aria-expanded={showMenu}
            >
              <MoreIcon />
            </button>
            {showMenu && (
              <div
                ref={menuRef}
                className="db-explorer-more-menu"
                role="menu"
                aria-label={MORE_LABEL}
                onKeyDown={handleMenuKeyDown}
              >
                {menuActions.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="db-explorer-more-item"
                    disabled={action.disabled}
                    onClick={() => {
                      closeMenu(true);
                      action.onSelect();
                    }}
                  >
                    {action.icon}
                    <span>{action.menuLabel ?? action.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
