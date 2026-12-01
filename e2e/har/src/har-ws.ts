import fs from 'node:fs';

export type WsFrame = { direction: 'send' | 'receive'; time: number; binary: boolean; data: string };

type HarEntry = { startedDateTime: string; [key: string]: unknown };
type Har = { log: { entries: HarEntry[]; [key: string]: unknown } };

/**
 * Playwright's HAR leaves WebSocket traffic out. Add one entry per socket, with the frames in the
 * `_webSocketMessages` field Chrome DevTools uses for the same purpose.
 */
export function addWebSocketsToHar(
  harPath: string,
  sockets: { url: string; openedAt: number; frames: WsFrame[] }[],
): void {
  const har = JSON.parse(fs.readFileSync(harPath, 'utf8')) as Har;
  for (const s of sockets) {
    har.log.entries.push({
      startedDateTime: new Date(s.openedAt).toISOString(),
      time: 0,
      request: {
        method: 'GET',
        url: s.url,
        httpVersion: 'HTTP/1.1',
        headers: [],
        queryString: [],
        cookies: [],
        headersSize: -1,
        bodySize: 0,
      },
      response: {
        status: 101,
        statusText: 'Switching Protocols',
        httpVersion: 'HTTP/1.1',
        headers: [],
        cookies: [],
        content: { size: 0, mimeType: 'x-unknown' },
        redirectURL: '',
        headersSize: -1,
        bodySize: 0,
      },
      cache: {},
      timings: { send: 0, wait: 0, receive: 0 },
      _resourceType: 'websocket',
      _webSocketMessages: s.frames.map((f) => ({
        type: f.direction,
        time: f.time / 1000,
        opcode: f.binary ? 2 : 1,
        data: f.data,
      })),
    });
  }
  har.log.entries.sort((a, b) => a.startedDateTime.localeCompare(b.startedDateTime));
  fs.writeFileSync(harPath, JSON.stringify(har, null, 2));
}
