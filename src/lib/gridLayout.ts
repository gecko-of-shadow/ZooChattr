/** The views the bottom-left switch offers: 1 = Single, the rest are grids. */
export const VIEW_SIZES = [1, 2, 3, 4, 6, 9] as const;
export type ViewSize = (typeof VIEW_SIZES)[number];

/** Columns per view in a window with room for them: 2 side by side, 3 in a row, 2x2, 3x2, 3x3. */
const VIEW_COLUMNS: Record<ViewSize, number> = { 1: 1, 2: 2, 3: 3, 4: 2, 6: 3, 9: 3 };

/** A chat reads well from this size on: room for its name line with the message box, and for a few lines of chat above it. */
const GOOD_WIDTH = 270;
const GOOD_HEIGHT = 140;
/** A pane this wide also has room for all six numbers of the view switch in its name line. Alone in its row, the gear is there too. */
const SWITCH_MIN_WIDTH = 600;
const SWITCH_MIN_WIDTH_ALONE = 740;
/** A wider pane shows the chat's name beside the message box in its line, not in the box. Beside the views it takes more. Also in index.css. */
const NAME_MIN_WIDTH = 640;
const NAME_MIN_WIDTH_FIRST = 864;
/** In a window narrower than this, the message box covers the whole bottom line while you write. */
const NARROW_WINDOW = 720;

/**
 * The offered view for a saved slot count. Older files may hold 5, 7 or 8 (any 1–9 was allowed): those show as the
 * next bigger view, without rewriting what is saved.
 */
export function viewForSlots(slots: number): ViewSize {
  const n = Math.min(9, Math.max(1, Math.round(Number.isFinite(slots) ? slots : 4)));
  return VIEW_SIZES.find((v) => v >= n) ?? 9;
}

export interface ViewGridLayout {
  columns: number;
  rows: number;
  /** How many columns the last chat takes: the rest of its row. */
  lastSpan: number;
}

/** A view in this many columns. */
export function packView(view: ViewSize, columns: number): ViewGridLayout {
  const rows = Math.ceil(view / columns);
  return { columns, rows, lastSpan: columns * rows - view + 1 };
}

/**
 * How a view fills an area. Every chat is always in view: the rows share the height, and nothing scrolls. An area too
 * small for the view's own columns gets fewer of them, as long as that makes the smallest chat better to read.
 */
export function layoutViewGrid(view: ViewSize, width: number, height: number): ViewGridLayout {
  let best = packView(view, VIEW_COLUMNS[view]);
  const quality = ({ columns, rows }: ViewGridLayout) => Math.min(1, width / columns / GOOD_WIDTH, height / rows / GOOD_HEIGHT);
  for (let columns = best.columns - 1; columns > 0; columns--) {
    const next = packView(view, columns);
    if (quality(next) > quality(best)) best = next;
  }
  return best;
}

/** Width of pane `index`. */
function paneWidth({ columns, rows, lastSpan }: ViewGridLayout, width: number, index: number): number {
  const last = columns * rows - lastSpan;
  return (width / columns) * (index === last ? lastSpan : 1);
}

/** The pane at the left end of the bottom row: the views are in its line. */
export function firstOfBottomRow({ columns, rows }: ViewGridLayout): number {
  return columns * (rows - 1);
}

/** Whether the first name line has room for all six view numbers. Narrower ones show only the current one until you point at it. */
export function wholeSwitchFits(layout: ViewGridLayout, width: number): boolean {
  const own = paneWidth(layout, width, firstOfBottomRow(layout));
  return own >= (own === width ? SWITCH_MIN_WIDTH_ALONE : SWITCH_MIN_WIDTH);
}

/** Whether pane `index` has room for the chat's name beside the message box. */
export function nameFits(layout: ViewGridLayout, width: number, index: number): boolean {
  return paneWidth(layout, width, index) > (index === firstOfBottomRow(layout) ? NAME_MIN_WIDTH_FIRST : NAME_MIN_WIDTH);
}

export function isNarrow(width: number): boolean {
  return width < NARROW_WINDOW;
}
