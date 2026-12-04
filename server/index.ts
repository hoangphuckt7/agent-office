import { serve } from '@hono/node-server';
import { join } from 'node:path';
import { createApp } from './app.js';
import { createDatabase } from './db.js';
import { OfficeRunner } from './runner.js';
import { TelegramBridge } from './telegram.js';

const PORT = Number(process.env.PORT ?? 3456);
const DB_PATH = process.env.DB_PATH ?? join(process.cwd(), 'data', 'office.db');

const db = createDatabase(DB_PATH);
const runner = new OfficeRunner(db);
const telegram = new TelegramBridge(db, runner);
const app = createApp(db, runner, telegram);

serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' }, (info) => {
  console.log(`Agent Office đang chạy tại http://127.0.0.1:${info.port}`);
  console.log(`SQLite DB: ${DB_PATH}`);
  runner.tick();
  telegram.start();
});
