import encodeQR from 'qr';

export interface QrShape {
  size: number;
  path: string;
}

/** The code as one SVG path on a `size` by `size` grid, quiet zone included. */
export function qrShape(text: string): QrShape {
  const rows = encodeQR(text, 'raw', { ecc: 'low', border: 4 });
  let path = '';
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x += 1;
        continue;
      }
      let end = x;
      while (row[end]) end += 1;
      path += `M${x} ${y}h${end - x}v1h${x - end}z`;
      x = end;
    }
  });
  return { size: rows.length, path };
}
