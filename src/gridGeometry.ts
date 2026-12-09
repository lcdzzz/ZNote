export const ROW_HEIGHT = 28
export const HEADER_HEIGHT = 29
export const GUTTER_WIDTH = 48

type Viewport = { top: number; left: number; width: number; height: number }

function columnAt(offsets: number[], left: number) {
  let low = 0
  let high = offsets.length - 2
  while (low < high) {
    const middle = Math.floor((low + high + 1) / 2)
    if (offsets[middle] <= left) low = middle
    else high = middle - 1
  }
  return low
}

export function getVisibleGrid(view: Viewport, rowCount: number, columnOffsets: number[]) {
  const columnCount = columnOffsets.length - 1
  const startRow = Math.max(0, Math.floor(view.top / ROW_HEIGHT) - 5)
  const endRow = Math.min(rowCount,
    Math.ceil((view.top + Math.max(ROW_HEIGHT, view.height - HEADER_HEIGHT)) / ROW_HEIGHT) + 6)
  const startCol = Math.max(0, columnAt(columnOffsets, view.left) - 2)
  const endCol = Math.min(columnCount,
    columnAt(columnOffsets, view.left + Math.max(GUTTER_WIDTH, view.width - GUTTER_WIDTH)) + 4)
  return { startRow, endRow, startCol, endCol }
}
