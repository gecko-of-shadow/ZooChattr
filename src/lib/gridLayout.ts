/** The views the bottom-left switch offers: 1 = Single, the rest are grids. */
export const VIEW_SIZES = [1, 2, 3, 4, 6, 9] as const;
export type ViewSize = (typeof VIEW_SIZES)[number];

/** Fixed packing per view: 2 side by side, 3 in a row, 2x2, 3x2, 3x3. */
const VIEW_GRID: Record<ViewSize, { columns: number; rows: number }> = {
  1: { columns: 1, rows: 1 },
  2: { columns: 2, rows: 1 },
  3: { columns: 3, rows: 1 },
  4: { columns: 2, rows: 2 },
  6: { columns: 3, rows: 2 },
  9: { columns: 3, rows: 3 },
};

/** Narrowest a pane in a fixed view gets before the view drops columns (and scrolls). */
export const VIEW_MIN_WIDTH = 220;
/** Shortest a pane gets before the grid scrolls. */
export const VIEW_MIN_HEIGHT = 140;
/** Narrowest pane that still holds the message box in its own name line. One chat alone has no line beside it to write over. */
const LINE_MIN_WIDTH = 270;
const LINE_MIN_WIDTH_ALONE = 560;
/** A pane this wide also has room for all six numbers of the view switch in its name line. */
const SWITCH_MIN_WIDTH = 600;
const SWITCH_MIN_WIDTH_ALONE = 740;
/** A wider pane shows the chat's name beside the message box in its line, not in the box. Beside the views it takes more. Also in index.css. */
const NAME_MIN_WIDTH = 640;
const NAME_MIN_WIDTH_FIRST = 864;

/**
 * The offered view for a saved slot count. Older files may hold 5, 7 or 8 (any 1–9 was allowed): those show as the
 * next bigger view, without rewriting what is saved.
 */
export function viewForSlots(slots: number): ViewSize {
  const n = Math.min(9, Math.max(1, Math.round(Number.isFinite(slots) ? slots : 4)));
  return VIEW_SIZES.find((v) => v >= n) ?? 9;
}

/** Columns a view has when the window is wide enough. */
export function viewColumns(view: ViewSize): number {
  return VIEW_GRID[view].columns;
}

/** Whether the name lines under the chats can hold the message box, the views and the gear in a window of this size. */
export function linesFit(view: ViewSize, width: number, height: number): boolean {
  const { columns, rows } = VIEW_GRID[view];
  return width / columns >= (view === 1 ? LINE_MIN_WIDTH_ALONE : LINE_MIN_WIDTH) && height / rows >= VIEW_MIN_HEIGHT;
}

/** Whether the first name line has room for all six view numbers. Narrower ones show only the current one until you point at it. */
export function wholeSwitchFits(view: ViewSize, width: number): boolean {
  return width / viewColumns(view) >= (view === 1 ? SWITCH_MIN_WIDTH_ALONE : SWITCH_MIN_WIDTH);
}

/** Whether pane `index` has room for the chat's name beside the message box. */
export function nameFits(view: ViewSize, width: number, index: number): boolean {
  const { columns, rows } = VIEW_GRID[view];
  return width / columns > (index === columns * (rows - 1) ? NAME_MIN_WIDTH_FIRST : NAME_MIN_WIDTH);
}

export interface ViewGridLayout {
  columns: number;
  rows: number;
  /** Row height in px; the grid scrolls when rows × height is taller than the area. */
  cellHeight: number;
}

/** The line above the chats that says the window has fewer columns than the view (px). */
const NOTE_HEIGHT = 32;

/**
 * Lay out a fixed view in the grid area. Panes fill the area exactly; a window too narrow for the view's columns
 * keeps every pane but uses fewer columns and scrolls, and a too-short one scrolls at {@link VIEW_MIN_HEIGHT}.
 */
export function layoutViewGrid(view: ViewSize, areaWidth: number, areaHeight: number): ViewGridLayout {
  const fixed = VIEW_GRID[view];
  const fit = Math.max(1, Math.floor(areaWidth / VIEW_MIN_WIDTH));
  const columns = Math.min(fixed.columns, fit);
  const rows = Math.ceil(view / columns);
  const fill = Math.floor((areaHeight - (columns < fixed.columns ? NOTE_HEIGHT : 0)) / fixed.rows);
  return { columns, rows, cellHeight: Math.max(VIEW_MIN_HEIGHT, fill) };
}
