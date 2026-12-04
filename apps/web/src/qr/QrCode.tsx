import { useEffect, useState } from 'react';
import s from './Qr.module.css';

type Matrix = { size: number; data: ArrayLike<number> };

/** One path of horizontal runs: a few hundred rectangles merged, not thousands. */
function pathOf({ size, data }: Matrix): string {
  let d = '';
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!data[y * size + x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < size && data[y * size + x]) x++;
      d += `M${start} ${y}h${x - start}v1h-${x - start}z`;
    }
  }
  return d;
}

/**
 * A QR code drawn as SVG, black on white whatever the theme (scanners need that contrast). The generator
 * (`qrcode`, MIT) loads when the first code is shown, not with the app.
 */
export function QrCode({ value, label, size = 208 }: { value: string; label: string; size?: number }) {
  const [matrix, setMatrix] = useState<Matrix | null>(null);
  useEffect(() => {
    let live = true;
    setMatrix(null);
    void import('qrcode').then((mod) => {
      if (live) setMatrix(mod.create(value, { errorCorrectionLevel: 'M' }).modules);
    });
    return () => {
      live = false;
    };
  }, [value]);
  const quiet = 3;
  return (
    <div className={s.qr} style={{ width: size, height: size }} data-payload={value}>
      {matrix && (
        <svg
          role="img"
          aria-label={label}
          viewBox={`${-quiet} ${-quiet} ${matrix.size + 2 * quiet} ${matrix.size + 2 * quiet}`}
          shapeRendering="crispEdges"
        >
          <rect
            x={-quiet}
            y={-quiet}
            width={matrix.size + 2 * quiet}
            height={matrix.size + 2 * quiet}
            fill="#fff"
          />
          <path d={pathOf(matrix)} fill="#000" />
        </svg>
      )}
    </div>
  );
}

/** Seconds left until `deadline` (a `Date.now()` value), ticking four times a second. */
export function useSecondsLeft(deadline: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [deadline]);
  return deadline === null ? 0 : Math.max(0, Math.ceil((deadline - now) / 1000));
}
