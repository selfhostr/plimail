import * as contract from '@plimail/contract';
import { collectRoutes } from '../src/routes.ts';
import { HttpClient } from '../src/http.ts';
import { pathParams } from '../src/routes.ts';
import { readFileSync } from 'node:fs';
const http = new HttpClient('http://localhost:13190');
const login = await http.post('/api/auth/login', { username: 'contract-admin', password: 'contract-admin-password' });
if (login.status !== 200) throw new Error('login ' + login.status);
const acc = ((await http.get('/api/accounts')).body as { id: string }[])[0]!.id;
const msg = (((await http.get('/api/mail/messages', { query: { accountId: acc, folder: 'INBOX', limit: 5 } })).body as any).messages[0]).id;
const NO = '00000000-0000-4000-8000-000000000000';
const routes = new Map(collectRoutes(contract as Record<string, unknown>).flatMap((d) => d.routes).map((r) => [r.id, r]));
const subst = (v: any): any => typeof v === 'string' ? v.replace('$NO', NO).replace('$ACC', acc).replace('$MSG', msg) : Array.isArray(v) ? v.map(subst) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, subst(x)])) : v;
const cands: any[] = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
for (const c of cands) {
  const r = routes.get(c.id)!;
  let path = r.path; const p = subst(c.params ?? {}); for (const n of pathParams(r.path)) path = path.replace(`:${n}`, p[n] ?? NO);
  const res = await http.request(r.method, path, { json: subst(c.body), query: subst(c.query ?? {}) });
  console.log(c.id, c.want, '->', res.status, res.status === c.want ? 'OK' : 'MISS', JSON.stringify(res.body).slice(0, 110));
}
