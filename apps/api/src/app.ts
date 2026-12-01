import { Hono } from 'hono';
import { mountStatic } from './static.ts';

export const app = new Hono();

app.get('/api/health', (c) => c.json({ status: 'ok' }));
mountStatic(app);
