import { createPool, migrate } from '../../../packages/db/src/index.ts';
import { encryptStoredSecrets } from '../../../packages/db/src/secrets.ts';
import { createWorker } from './worker.ts';

const databaseUrl = process.env.DATABASE_URL ?? 'postgres://evenfall:evenfall@127.0.0.1:55432/evenfall';
const pool = createPool(databaseUrl);
await migrate(pool);
await encryptStoredSecrets(pool);
const worker = createWorker({ pool, log: (line) => console.log(`[worker] ${line}`) });
const controller = new AbortController();

console.log('evenfall worker started');
process.on('SIGINT', () => controller.abort());
process.on('SIGTERM', () => controller.abort());

await worker.runLoop(controller.signal);
console.log('evenfall worker stopped');
await pool.end();
