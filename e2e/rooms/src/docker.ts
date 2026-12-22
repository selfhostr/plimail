import { request } from 'node:http';

/** Talks to the Docker Engine over its socket (mounted by run-stack.sh): restart, stop and start the stack's containers. */
function engine(method: string, path: string): Promise<number> {
  return new Promise((ok, fail) => {
    const req = request({ socketPath: '/var/run/docker.sock', method, path }, (res) => {
      res.resume();
      res.on('end', () => ok(res.statusCode ?? 0));
    });
    req.on('error', fail);
    req.end();
  });
}

function getJson(path: string): Promise<unknown> {
  return new Promise((ok, fail) => {
    const req = request({ socketPath: '/var/run/docker.sock', method: 'GET', path }, (res) => {
      let body = '';
      res.on('data', (c) => {
        body += c;
      });
      res.on('end', () => ok(JSON.parse(body)));
    });
    req.on('error', fail);
    req.end();
  });
}

/** Memory in use by a container, in MB, without the page cache (what `docker stats` shows). */
export async function memoryMB(c: string): Promise<number> {
  const s = (await getJson(`/containers/${c}/stats?stream=false&one-shot=true`)) as {
    memory_stats: { usage: number; stats?: { inactive_file?: number; cache?: number } };
  };
  const cache = s.memory_stats.stats?.inactive_file ?? s.memory_stats.stats?.cache ?? 0;
  return Math.round(((s.memory_stats.usage - cache) / 1024 / 1024) * 10) / 10;
}

const name = (env: string) => {
  const n = process.env[env];
  if (!n) throw new Error(`${env} is not set: run through run-stack.sh`);
  return n;
};
export const LIVEKIT = () => name('LK_CONTAINER');
export const PLIMAIL = () => name('PLIMAIL_CONTAINER');

export const restart = (c: string) => engine('POST', `/containers/${c}/restart?t=1`);
export const stop = (c: string) => engine('POST', `/containers/${c}/stop?t=1`);
export const start = (c: string) => engine('POST', `/containers/${c}/start`);
