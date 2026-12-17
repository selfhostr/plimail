// Runs in a worker thread (mail/thumbnails.ts), one job per thread: decodes a JPEG or PNG in pure JavaScript,
// scales it down to fit a square, turns it the way its EXIF orientation says and encodes a JPEG. The thread
// is terminated on a timeout, so a slow or hostile image costs at most that much of one core.
import { parentPort, workerData } from 'node:worker_threads';
import jpeg from 'jpeg-js';
import pngjs from 'pngjs';

export type ThumbnailJob = {
  bytes: Uint8Array;
  kind: 'jpeg' | 'png';
  /** Longest side of the result. */
  size: number;
  /** EXIF orientation, 1 to 8 (1: as stored). */
  orientation: number;
  maxPixels: number;
  quality: number;
  /** Keep only the centre square of the image: the result is `size` x `size` (or smaller, never upscaled). */
  square?: boolean;
};

type Rgba = { width: number; height: number; data: Uint8Array };

function decode(job: ThumbnailJob): Rgba {
  if (job.kind === 'jpeg') {
    const img = jpeg.decode(job.bytes, {
      useTArray: true,
      formatAsRGBA: true,
      maxResolutionInMP: job.maxPixels / 1_000_000,
      maxMemoryUsageInMB: Math.ceil((job.maxPixels * 4 * 2) / (1024 * 1024)),
    });
    return { width: img.width, height: img.height, data: img.data };
  }
  const png = pngjs.PNG.sync.read(Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength));
  if (png.width * png.height > job.maxPixels) throw new Error('too many pixels');
  return {
    width: png.width,
    height: png.height,
    data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.byteLength),
  };
}

/** Box average down to `w` x `h`, over white for transparent pixels; RGBA out, alpha 255. */
export function scale(src: Rgba, w: number, h: number): Rgba {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * src.height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * src.height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * src.width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * src.width) / w));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy++) {
        let i = (sy * src.width + x0) * 4;
        for (let sx = x0; sx < x1; sx++, i += 4) {
          const a = (src.data[i + 3] as number) / 255;
          r += (src.data[i] as number) * a + 255 * (1 - a);
          g += (src.data[i + 1] as number) * a + 255 * (1 - a);
          b += (src.data[i + 2] as number) * a + 255 * (1 - a);
          n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/** Applies an EXIF orientation (2 to 8) to the pixels. */
export function orient(src: Rgba, orientation: number): Rgba {
  if (orientation < 2 || orientation > 8) return src;
  const swap = orientation >= 5;
  const w = swap ? src.height : src.width;
  const h = swap ? src.width : src.height;
  const out = new Uint8Array(src.data.length);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      let dx = x;
      let dy = y;
      switch (orientation) {
        case 2:
          dx = src.width - 1 - x;
          break;
        case 3:
          dx = src.width - 1 - x;
          dy = src.height - 1 - y;
          break;
        case 4:
          dy = src.height - 1 - y;
          break;
        case 5:
          dx = y;
          dy = x;
          break;
        case 6:
          dx = src.height - 1 - y;
          dy = x;
          break;
        case 7:
          dx = src.height - 1 - y;
          dy = src.width - 1 - x;
          break;
        case 8:
          dx = y;
          dy = src.width - 1 - x;
          break;
      }
      const i = (y * src.width + x) * 4;
      out.set(src.data.subarray(i, i + 4), (dy * w + dx) * 4);
    }
  }
  return { width: w, height: h, data: out };
}

/** The centre square of an image. */
export function centreSquare(src: Rgba): Rgba {
  const side = Math.min(src.width, src.height);
  if (src.width === side && src.height === side) return src;
  const x0 = Math.floor((src.width - side) / 2);
  const y0 = Math.floor((src.height - side) / 2);
  const out = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    const from = ((y0 + y) * src.width + x0) * 4;
    out.set(src.data.subarray(from, from + side * 4), y * side * 4);
  }
  return { width: side, height: side, data: out };
}

export function thumbnail(job: ThumbnailJob): Uint8Array {
  // the centre square is the same whichever way the image is turned: cut before orienting
  const img = job.square ? centreSquare(decode(job)) : decode(job);
  const swap = job.orientation >= 5 && job.orientation <= 8;
  // fit the oriented image in size x size, never larger than it is
  const ow = swap ? img.height : img.width;
  const oh = swap ? img.width : img.height;
  const k = Math.min(1, job.size / Math.max(ow, oh));
  const tw = Math.max(1, Math.round(ow * k));
  const th = Math.max(1, Math.round(oh * k));
  const scaled = scale(img, swap ? th : tw, swap ? tw : th);
  const done = orient(scaled, job.orientation);
  const out = jpeg.encode({ width: done.width, height: done.height, data: done.data }, job.quality);
  // a copy: a small Buffer may share Node's pool, which must not be transferred
  return new Uint8Array(out.data);
}

if (parentPort && workerData === 'plimail-thumbnail') {
  const port = parentPort;
  port.once('message', (job: ThumbnailJob) => {
    try {
      const bytes = thumbnail(job);
      port.postMessage({ bytes }, [bytes.buffer as ArrayBuffer]);
    } catch (error) {
      port.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
  });
}
