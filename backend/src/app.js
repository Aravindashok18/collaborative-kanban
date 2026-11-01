import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.js';
import api from './routes/index.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          ...helmet.contentSecurityPolicy.getDefaultDirectives(),
          'connect-src': ["'self'", 'ws:', 'wss:'],
          'upgrade-insecure-requests': env.isProd ? [] : null,
        },
      },
    }),
  );
  if (env.clientOrigins.length) app.use(cors({ origin: env.clientOrigins, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use('/api', api);
  app.use('/api', notFoundHandler);

  // Single-origin deployment: the API also serves the built React app.
  const indexHtml = env.staticDir ? path.join(env.staticDir, 'index.html') : null;
  if (indexHtml && fs.existsSync(indexHtml)) {
    app.use(express.static(env.staticDir, { index: false, maxAge: env.isProd ? '1h' : 0 }));
    app.use((req, res, next) => {
      if (!['GET', 'HEAD'].includes(req.method) || req.path.startsWith('/socket.io')) return next();
      res.sendFile(path.resolve(indexHtml));
    });
  }

  app.use(errorHandler);
  return app;
}
