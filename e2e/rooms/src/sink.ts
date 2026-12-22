import { createServer, type Server } from 'node:http';
import { type WebhookEvent, WebhookReceiver } from 'livekit-server-sdk';
import { LK_KEY, LK_SECRET, SINK_PORT } from './env.ts';

/** Stands in for the API: receives the LiveKit webhooks and checks their signature the way the API does. */
export type Sink = { events: WebhookEvent[]; rejected: number; close: () => Promise<void> };

export async function startSink(): Promise<Sink> {
  const receiver = new WebhookReceiver(LK_KEY, LK_SECRET);
  const sink: Sink = { events: [], rejected: 0, close: async () => {} };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      try {
        sink.events.push(
          await receiver.receive(Buffer.concat(chunks).toString('utf8'), req.headers.authorization),
        );
        res.writeHead(200).end('ok');
      } catch {
        sink.rejected += 1;
        res.writeHead(401).end();
      }
    });
  });
  await new Promise<void>((ok) => server.listen(SINK_PORT, '0.0.0.0', ok));
  sink.close = () => new Promise((ok) => server.close(() => ok()));
  return sink;
}
