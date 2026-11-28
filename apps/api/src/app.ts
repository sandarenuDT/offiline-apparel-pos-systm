import { Hono } from 'hono';
import { cors } from 'hono/cors';

export const app = new Hono();

app.use('/api/*', cors({ origin: process.env.CORS_ORIGIN ?? 'http://localhost:5173' }));

app.get('/api/health', (c) => c.json({ ok: true, time: new Date().toISOString() }));