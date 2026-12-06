/** Menu geometry shared by the top-bar title menu and the sidebar thread menu. Free of React and the DOM. */

export type Box = { left: number; top: number; right: number; bottom: number };

/**
 * Where a submenu goes, in viewport coordinates: right of its trigger row, flipped to the left when it would leave
 * the window, and clamped so it always stays fully visible (never under the edge or a scrollbar).
 */
export function submenuPosition(anchor: Box, size: { width: number; height: number }, viewport: { width: number; height: number }, gap = 4, margin = 8) {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)));
  let left = anchor.right + gap;
  if (left + size.width > viewport.width - margin) left = anchor.left - gap - size.width;
  return {
    left: Math.round(clamp(left, margin, viewport.width - margin - size.width)),
    top: Math.round(clamp(anchor.top - 4, margin, viewport.height - margin - size.height)),
  };
}
