// Fetches a file from the API and hands it to the browser as a download. The server names the file
// (Content-Disposition); `fallbackName` is used when it does not.
export class DownloadError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`download failed: ${status}`);
    this.status = status;
  }
}

export function fileNameFrom(header: string | null, fallback: string): string {
  const star = header?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (star) {
    try {
      return decodeURIComponent(star);
    } catch {
      /* fall through */
    }
  }
  const plain = header?.match(/filename="?([^";]+)"?/i)?.[1];
  return plain ?? fallback;
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function downloadFile(
  path: string,
  query: Record<string, string> | undefined,
  fallbackName: string,
): Promise<void> {
  const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
  const res = await fetch(path + qs, { credentials: 'same-origin' });
  if (!res.ok) throw new DownloadError(res.status);
  const blob = await res.blob();
  saveBlob(blob, fileNameFrom(res.headers.get('content-disposition'), fallbackName));
}
