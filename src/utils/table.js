/**
 * Render an array of row objects into a clean ASCII table string.
 * columns: [{ key, label, align?: 'left'|'right', format?: (val, row) => string }]
 */
export function renderTable(columns, rows, emptyMessage = 'No matching stocks found.') {
  if (!rows || rows.length === 0) {
    return `  ${emptyMessage}`;
  }

  const formattedRows = rows.map((row) =>
    columns.map((col) => {
      const raw = row[col.key];
      const text = col.format ? col.format(raw, row) : String(raw ?? '-');
      return text;
    })
  );

  const widths = columns.map((col, idx) => {
    const maxData = formattedRows.reduce((max, r) => Math.max(max, r[idx].length), 0);
    return Math.max(col.label.length, maxData);
  });

  const makeBorder = (left, mid, right, fill = '-') =>
    left + widths.map((w) => fill.repeat(w + 2)).join(mid) + right;

  const padCell = (text, width, align = 'left') =>
    align === 'right' ? text.padStart(width, ' ') : text.padEnd(width, ' ');

  const headerLine =
    '| ' +
    columns.map((col, idx) => padCell(col.label, widths[idx], col.align)).join(' | ') +
    ' |';

  const top = makeBorder('+', '+', '+');
  const sep = makeBorder('+', '+', '+');
  const bottom = makeBorder('+', '+', '+');

  const bodyLines = formattedRows.map(
    (cells) =>
      '| ' +
      cells.map((cell, idx) => padCell(cell, widths[idx], columns[idx].align)).join(' | ') +
      ' |'
  );

  return [top, headerLine, sep, ...bodyLines, bottom].join('\n');
}

/**
 * Serialize rows to CSV for Excel/spreadsheet export.
 */
export function toCsv(columns, rows) {
  const escape = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.map((c) => escape(c.label)).join(',');
  const lines = rows.map((row) =>
    columns
      .map((c) => {
        const val = c.csvValue ? c.csvValue(row[c.key], row) : row[c.key];
        return escape(val);
      })
      .join(',')
  );
  return [header, ...lines].join('\n');
}

