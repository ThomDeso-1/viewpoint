import express, { Express } from 'express';
// Side-effect: patches the Router so a rejected promise from an async
// handler reaches the error handler instead of hanging the socket.
// Must be imported before any Router is created.
import 'express-async-errors';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import { getDb } from './db/db.js';
import { resolveDataDir } from './db/paths.js';
import { StorageService } from './receipts/storage.js';
import { cloudDir, previousCloudDir } from './receipts/cloud-folder.js';
import { authMiddleware, passwordFreeHostGuard, requireAuth } from './platform/auth.js';
import { apiNotFound, errorHandler } from './platform/http.js';
import { authRoutes } from './routes/auth.js';
import { receiptRoutes } from './routes/receipts.js';
import { settingsRoutes } from './routes/settings.js';
import { examsRoutes } from './routes/exams.js';
import { waveOAuthRoutes, waveCallbackRoutes } from './routes/wave-oauth.js';
import { microsoftRoutes, microsoftCallbackRoutes } from './routes/microsoft.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Builds the Express app (routes, middleware, static serving) without
 * starting the HTTP listener or the background pollers.
 * Used by both the production entrypoint (index.ts) and tests.
 */
export function createApp(): Express {
  const DATA_DIR = resolveDataDir();

  getDb(); // ensure schema is applied
  const storage = new StorageService(DATA_DIR);

  const app = express();

  // Lets req.secure reflect X-Forwarded-Proto from a reverse proxy
  // (deploy/Caddyfile, nginx), which is what decides whether the session
  // cookie is marked Secure. Limited to one hop: the proxy is on the same
  // host, and trusting further would let a client forge the header.
  //
  // Off unless TRUST_PROXY=1. With no proxy in front (the LAN
  // start-native case) a client that reaches the port directly could
  // otherwise forge X-Forwarded-For — which audit_log records — and
  // X-Forwarded-Proto. Set TRUST_PROXY=1 in the same place you set up
  // HTTPS (see docs/DEPLOYMENT.md).
  if (process.env.TRUST_PROXY === '1') {
    app.set('trust proxy', 1);
  }

  // No cors() middleware: the client is always same-origin — proxied
  // through Vite's dev server (client/vite.config.ts) locally, and
  // served from this same Express app in production.
  // Password-free mode only: refuse DNS-rebound and Funnel requests.
  app.use(passwordFreeHostGuard);

  app.use(express.json());
  app.use(cookieParser());

  // Behind auth: these are photographs of the user's receipts, and were
  // previously served to anyone who could reach the port. Same-origin
  // <img> requests carry the session cookie, so the client is unaffected.
  app.use('/images', requireAuth, express.static(path.join(DATA_DIR, 'Receipts')), (req, res, next) => {
    // Not local? It has been moved to the chosen cloud folder, or is on its
    // way out of the last one. Looked up per request: the choice can change.
    const folders = [cloudDir(), previousCloudDir()].filter((d): d is string => !!d);
    const tryFolder = (i: number): void => {
      if (i === folders.length) next();
      else express.static(folders[i])(req, res, () => tryFolder(i + 1));
    };
    tryFolder(0);
  });

  app.use('/api/auth', authRoutes());

  // Ahead of the auth gate: the OAuth provider redirects the browser here
  // from its own domain, and the sameSite=strict session cookie is not
  // sent on a cross-site navigation. Protected by its single-use `state`
  // parameter instead — see integrations/oauth/callback.ts.
  app.use('/api/wave', waveCallbackRoutes());
  app.use('/api/microsoft', microsoftCallbackRoutes());

  app.use('/api', authMiddleware);

  app.use('/api/receipts', receiptRoutes(storage));
  app.use('/api/settings', settingsRoutes());
  app.use('/api/exams', examsRoutes());
  app.use('/api/wave', waveOAuthRoutes());
  app.use('/api/microsoft', microsoftRoutes());

  // Unknown /api endpoint → JSON 404, not the SPA shell.
  app.use('/api', apiNotFound);

  const clientDist = path.join(__dirname, '..', 'client', 'dist');
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });

  // Terminal error handler — after every route.
  app.use(errorHandler);

  return app;
}
