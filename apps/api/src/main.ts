import { serve } from '@hono/node-server';
import { createPool, migrate } from '../../../packages/db/src/index.ts';
import { encryptStoredSecrets } from '../../../packages/db/src/secrets.ts';
import { createApp } from './app.ts';

const databaseUrl = process.env.DATABASE_URL ?? 'postgres://evenfall:evenfall@127.0.0.1:55432/evenfall';
const port = Number(process.env.PORT ?? 8080);
const pool = createPool(databaseUrl);
await migrate(pool);
await encryptStoredSecrets(pool);
const app = createApp({ pool, publicUrl: process.env.PUBLIC_URL });

const server = serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`evenfall api listening on http://localhost:${info.port}`);
});

function shutdown() {
  console.log('evenfall api shutting down');
  server.close(() => {
    pool.end().finally(() => process.exit(0));
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
