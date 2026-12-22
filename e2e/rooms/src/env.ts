// Where LiveKit is and with which throwaway keys. The defaults match lab/livekit/compose.yml seen from a container
// of its network (run-lab.sh); from the host use LK_WS_URL=ws://127.0.0.1:27880.
export const LK_WS_URL = process.env.LK_WS_URL ?? 'ws://livekit:7880';
export const LK_HTTP_URL = process.env.LK_HTTP_URL ?? LK_WS_URL.replace(/^ws/, 'http');
export const LK_KEY = process.env.LK_KEY ?? 'labkey';
export const LK_SECRET = process.env.LK_SECRET ?? 'lab-secret-0123456789-abcdefghijklmnop';
/** Port of the webhook sink, reachable as http://sink:9099/hook from the LiveKit container. */
export const SINK_PORT = Number(process.env.SINK_PORT ?? 9099);
