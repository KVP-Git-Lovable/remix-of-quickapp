/**
 * One CSV writer for every banner screen.
 *
 * Each screen had been about to grow its own, which is how two exports end up
 * quoting differently and one of them breaks the first time a title contains a
 * comma.
 */
export function downloadCsv(name: string, header: string[], rows: Array<Array<unknown>>) {
  const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const body = [header.map(cell).join(','), ...rows.map(r => r.map(cell).join(','))].join('\n');
  // The BOM keeps Excel from mangling anything that is not plain ASCII.
  const blob = new Blob(['﻿' + body], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
