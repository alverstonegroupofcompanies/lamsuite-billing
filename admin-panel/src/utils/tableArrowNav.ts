/**
 * Arrow keys walk the rows of any table, on every screen.
 *
 * Up/Down move a highlighted row, Page Up/Down jump ten, Home/End go to the ends and
 * Enter opens the row. From a search box, Down steps into the list and Up from the
 * first row steps back. It runs after the screen's own key handlers, so a table that
 * already uses these keys (the billing grid, the bills list) is left alone.
 *
 *   data-row-nav="off"   on a table or above it: no row walking
 *   data-row-open        on the control Enter should press in a row
 *
 * admin-panel/src/utils/tableArrowNav.ts is a copy of this file; a test keeps them equal.
 */

const KEYS = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "Enter"];
const PAGE = 10;
const ACTIVE = "data-row-active";

const DIALOGS = "[data-modal-layer], [role='dialog'], [aria-modal='true'], .fixed.inset-0";
/** Widgets that steer themselves with the arrows. */
const OWN_KEYS = "[role='menu'], [role='listbox'], [role='grid'], [role='tablist'], [role='radiogroup']";

function isShown(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if ((node as HTMLElement).hidden) return false;
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

/** Lines of data: not the "nothing found" or group banner that spans the table. */
function rowsOf(table: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(table.tBodies)
    .flatMap((body) => Array.from(body.rows))
    .filter((row) => (row.cells.length > 1 || row.cells[0]?.colSpan === 1) && isShown(row));
}

const isWalkable = (table: HTMLTableElement) =>
  !table.closest("[data-row-nav='off']") && isShown(table) && rowsOf(table).length > 0;

/** The dialog on top, or the whole page: a table behind a dialog never moves. */
function topLayer(): ParentNode {
  const open = Array.from(document.querySelectorAll(DIALOGS)).filter(isShown);
  return open.length ? open[open.length - 1] : document;
}

const isSearchBox = (el: Element) =>
  el instanceof HTMLInputElement &&
  (el.type === "text" || el.type === "search") &&
  !el.closest("table") &&
  !el.matches("[role='combobox'], [aria-haspopup], [aria-autocomplete], [aria-expanded], [list]");

function activate(row: HTMLTableRowElement) {
  row.closest("table")!.querySelectorAll(`[${ACTIVE}]`).forEach((r) => r.removeAttribute(ACTIVE));
  row.setAttribute(ACTIVE, "");
}

function focusRow(row: HTMLTableRowElement) {
  activate(row);
  if (!row.hasAttribute("tabindex")) row.tabIndex = -1;
  row.focus({ preventScroll: true });
  row.scrollIntoView?.({ block: "nearest" });
}

/** Where Up from the first row goes back to. */
let cameFrom: HTMLElement | null = null;

function openRow(row: HTMLTableRowElement) {
  const control =
    row.querySelector<HTMLElement>("[data-row-open]") ??
    Array.from(row.querySelectorAll<HTMLElement>("button, a")).find((el) =>
      /\b(view|open|edit|details?)\b/i.test(`${el.title} ${el.getAttribute("aria-label") ?? ""} ${el.textContent}`),
    );
  // Never a guess at another button: it may be Delete. A clickable row takes the click itself.
  (control ?? row).click();
}

export function handleRowKey(event: KeyboardEvent): void {
  const { key } = event;
  if (event.defaultPrevented || !KEYS.includes(key)) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
  const target = event.target instanceof HTMLElement ? event.target : document.body;

  const onRow = target instanceof HTMLTableRowElement;
  if (key === "Enter") {
    if (onRow && target.hasAttribute(ACTIVE) && !event.repeat) {
      event.preventDefault();
      openRow(target);
    }
    return;
  }

  if (target.closest(OWN_KEYS)) return;
  const fromSearch = isSearchBox(target);
  // Boxes keep their own arrows; only a search box hands Down on to its list.
  if (fromSearch && key !== "ArrowDown") return;
  if (!fromSearch && (target.matches("input:not([type='checkbox']), textarea, select") || target.isContentEditable)) return;

  const layer = topLayer();
  const own = target.closest("table");
  const table =
    own && isWalkable(own) ? own : Array.from(layer.querySelectorAll("table")).find(isWalkable);
  if (!table || (layer !== document && !layer.contains(table))) return;

  const rows = rowsOf(table);
  const marked = rows.findIndex((row) => row.hasAttribute(ACTIVE));
  const within = rows.indexOf(target.closest("tr") as HTMLTableRowElement);
  const current = within >= 0 ? within : fromSearch ? -1 : marked;

  if (key === "ArrowUp" && current <= 0 && onRow && cameFrom?.isConnected) {
    event.preventDefault();
    cameFrom.focus();
    return;
  }

  const last = rows.length - 1;
  const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: PAGE, PageUp: -PAGE };
  const next =
    key === "Home" ? 0 : key === "End" ? last : current < 0 ? 0 : Math.max(0, Math.min(last, current + step[key]));

  event.preventDefault();
  if (fromSearch) cameFrom = target;
  focusRow(rows[next]);
}

/** A clicked or typed-into row is where the arrows carry on from. */
function markClicked(event: Event) {
  const row = (event.target as Element | null)?.closest?.("tbody tr") as HTMLTableRowElement | null;
  const table = row?.closest("table");
  if (row && table && !table.closest("[data-row-nav='off']") && rowsOf(table).includes(row)) activate(row);
}

const STYLE = `
tr[${ACTIVE}] > td { background-color: var(--accent-soft, var(--color-accent-soft, #eaf0fd)); }
tr[${ACTIVE}] > td:first-child { box-shadow: inset 3px 0 0 var(--accent, var(--color-accent, #1d4ed8)); }
tr[${ACTIVE}] { outline: none; scroll-margin-top: 3rem; scroll-margin-bottom: 3rem; }
`;

/** Mount once per app. Returns the uninstaller. */
export function installTableArrowNav(): () => void {
  const style = document.createElement("style");
  style.textContent = STYLE;
  document.head.appendChild(style);

  // Screens listen on window too. Joining the queue as the key arrives puts this last.
  const queue = () => window.addEventListener("keydown", handleRowKey, { once: true });
  window.addEventListener("keydown", queue, true);
  document.addEventListener("click", markClicked, true);
  document.addEventListener("focusin", markClicked, true);
  return () => {
    window.removeEventListener("keydown", queue, true);
    window.removeEventListener("keydown", handleRowKey);
    document.removeEventListener("click", markClicked, true);
    document.removeEventListener("focusin", markClicked, true);
    style.remove();
  };
}
