// The time a request may take to arrive whole. Node has one figure for the whole server (`requestTimeout`, 300 s), and a
// backup of 2 GB takes longer on an ordinary line. So the server's own check is off and the same one is made here, for
// each request, where a route can lift it once it knows who sends (routes/adminBackup.ts); that route then has to watch
// that something keeps coming. The time for the headers (`headersTimeout`, 60 s) stays with Node.
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

export const REQUEST_TIMEOUT_MS = 300_000;

const running = new WeakMap<IncomingMessage, NodeJS.Timeout>();

/** What Node does when `requestTimeout` passes: 408 if nothing was answered yet, and the connection is cut. */
function cut(req: IncomingMessage, res: ServerResponse): void {
  const { socket } = req;
  if (req.complete || socket.destroyed) return;
  if (socket.writable && !res.headersSent)
    socket.write('HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n');
  socket.destroy();
}

export function limitRequestTime(server: Server, ms = REQUEST_TIMEOUT_MS): void {
  server.requestTimeout = 0;
  server.prependListener('request', (req: IncomingMessage, res: ServerResponse) => {
    // Without a body it is already there, once Node has read what came with the headers.
    setImmediate(() => {
      if (req.complete || running.has(req) || lifted.has(req)) return;
      const timer = setTimeout(() => cut(req, res), ms);
      timer.unref();
      running.set(req, timer);
      const over = () => {
        // An answer given before the end of the body does not end the request: its sender still holds the connection.
        if (req.complete || req.socket.destroyed) clearTimeout(timer);
      };
      req.once('end', over);
      res.once('close', over);
    });
  });
}

const lifted = new WeakSet<IncomingMessage>();

/** This request may take as long as it needs. Its route cuts off a sender that sends nothing. */
export function liftRequestTime(req: IncomingMessage | undefined): void {
  if (!req) return;
  lifted.add(req);
  clearTimeout(running.get(req));
}
