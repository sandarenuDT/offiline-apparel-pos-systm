import { serve } from '@hono/node-server';
import { app } from './app.js';
import { pool } from './db/client.js';
import { env } from './env.js';

const server = serve({ fetch: app.fetch, port: env.PORT });
console.log(`API running on http://localhost:${env.PORT}`);

const shutdown = () => {
  console.log('Shutting down...');
  server.close(() => pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
