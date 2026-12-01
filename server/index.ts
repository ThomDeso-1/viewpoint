import dotenv from 'dotenv';
import path from 'path';

// Must run before anything reads process.env. ENV_FILE lets the demo
// runner keep its configuration in demo-data/.env instead of the real
// one — env-config.ts writes to the same path, so reads and writes stay
// on the same file.
dotenv.config({ path: process.env.ENV_FILE || undefined });
import { createApp } from './app.js';
import { startPolling } from './receipts/extract-queue.js';
import { StorageService } from './receipts/storage.js';
import { startPolling as startExamsPolling } from './exams/queue.js';
import { warnIfDemoMode } from './platform/endpoints.js';
import { assertSafeForPhi } from './platform/phi-guard.js';
import { databaseInfo, getDb } from './db/db.js';
import { resolveBackupDir, resolveDataDir } from './db/paths.js';
import { startBackupSchedule } from './db/backup.js';
import { verifyEncryptionKey } from './platform/crypto.js';
import { isPasswordFree, listenHost } from './platform/auth.js';

const PORT = parseInt(process.env.PORT || '3000', 10);
const DATA_DIR = resolveDataDir();

const app = createApp();

// Won't serve health card numbers over plain HTTP unless told to. Runs
// after createApp() so the schema exists to count patients against.
assertSafeForPhi();

// Refuses to boot if DATA_ENCRYPTION_KEY is missing or isn't the key this
// database was encrypted with, rather than minting a new one and leaving
// every encrypted value unreadable (see crypto.ts).
verifyEncryptionKey();

const HOST = listenHost();

app.listen(PORT, HOST, () => {
  warnIfDemoMode();
  console.log(`Viewpoint server running on http://${HOST}:${PORT}`);
  if (isPasswordFree()) {
    console.log('  Password-free mode: no login; reachable only from this Mac and over Tailscale');
  }
  console.log(`  Data directory: ${path.resolve(DATA_DIR)}`);
  if (databaseInfo().createdNow) {
    console.warn(
      `  ⚠ Created a NEW, empty database at ${databaseInfo().path}.\n` +
        `    If this install already had data, the server is pointed at the wrong DATA_DIR —\n` +
        `    your existing database has not been touched; fix DATA_DIR in .env and restart.`,
    );
  }

  startBackupSchedule(getDb());
  console.log(`  Daily database snapshots → ${resolveBackupDir()}`);

  // Both pollers are started here rather than inside createApp() so that
  // tests, which build the app directly, never spawn background timers.
  // Same DATA_DIR as createApp()'s instance — StorageService is only a
  // root path, so two of them over one folder agree.
  startPolling(new StorageService(DATA_DIR));
  console.log('  Receipt extract queue polling started');

  startExamsPolling();
  console.log('  Exam queue polling started');
});
