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
