/**
 * Spreadsheet-style arrow keys for the billing grid. Up/Down keep the column and change
 * row; Left/Right move along the row once the caret is at that end of the value.
 */

const CELL = 'td input:not([disabled]), td button[id^="disc-input-"]';

const cellsOf = (row: Element) => Array.from(row.querySelectorAll<HTMLElement>(CELL));

function focusCell(el: HTMLElement) {
  el.focus();
  if (el instanceof HTMLInputElement) el.select();
}

interface GridKeyEvent {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  target: EventTarget;
  currentTarget: EventTarget & Element;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export function handleGridArrowKey(e: GridKeyEvent): void {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const vertical = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
  const horizontal = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
  if (!vertical && !horizontal) return;

  const from = e.target as HTMLElement;
  // The product search box keeps its own arrows: they walk the result list.
  if (!from.matches(CELL) || from.getAttribute("aria-haspopup") === "listbox") return;
  const cell = from.closest("td");
  const row = cell?.closest("tr");
  if (!cell || !row) return;

  let next: HTMLElement | undefined;
  if (horizontal) {
    if (from instanceof HTMLInputElement) {
      const { selectionStart: start, selectionEnd: end, value } = from;
      const allSelected = start === 0 && end === value.length;
      const atEdge = start === end && start === (horizontal < 0 ? 0 : value.length);
      if (!allSelected && !atEdge) return;
    }
    const cells = cellsOf(row);
    next = cells[cells.indexOf(from) + horizontal];
  } else {
    const rows = Array.from(e.currentTarget.querySelectorAll("tr"));
    const column = (cell as HTMLTableCellElement).cellIndex;
    for (let i = rows.indexOf(row) + vertical; i >= 0 && i < rows.length && !next; i += vertical) {
      next = cellsOf(rows[i]).find((el) => el.closest("td")?.cellIndex === column);
    }
    // Below the last line, with no box in this column: go to the product search.
    if (!next && vertical > 0) {
      next = e.currentTarget.querySelector<HTMLElement>('input[aria-haspopup="listbox"]') ?? undefined;
    }
  }

  // Swallowed even at the grid's edge, so an arrow never changes a quantity or rate.
  e.preventDefault();
  e.stopPropagation();
  if (next) focusCell(next);
}
