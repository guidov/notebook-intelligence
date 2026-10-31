// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

export type NotebookCellType = 'code' | 'markdown' | 'raw';

/**
 * Where a cell added "to the end" goes: after the last cell, or in place of a
 * trailing blank code cell's position so that blank cell stays last, the way
 * a new notebook and a just-run last cell leave one.
 */
export function appendCellIndex(
  cells: ReadonlyArray<{ cell_type: string; source: unknown }>
): number {
  const last = cells[cells.length - 1];
  const endsWithBlank = last?.cell_type === 'code' && last.source === '';
  return endsWithBlank ? cells.length - 1 : cells.length;
}
