import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { startMqttBridge } from './mqttBridge.js';
import { router as apiRouter } from './routes.js';

export function createApp() {
  const app = express();

  const allowedOrigins = config.corsOrigin
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  app.use(
    cors({
      origin: allowedOrigins.includes('*')
        ? true
        : (origin, callback) => {
            if (!origin) return callback(null, true);
            const normalized = origin.replace(/\/+$/, '');
            if (allowedOrigins.includes(normalized)) {
              return callback(null, true);
            }
            return callback(new Error(`Origin ${origin} tidak diizinkan oleh CORS_ORIGIN`));
          },
    })
  );
  app.use(express.json());

  app.get('/', (_req, res) => {
    res.json({
      service: 'smart-doorbell-backend',
      status: 'running',
      endpoints: ['/api/health', '/api/logs', '/api/status', '/api/reply'],
    });
  });

  app.use('/api', apiRouter);

  app.use((err, _req, res, _next) => {
    console.error('[API ERROR]', err);
    res.status(500).json({ error: err.message || 'Internal Server Error' });
  });

  return app;
}

const isMainModule =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  startMqttBridge();
  const app = createApp();
  app.listen(config.port, '0.0.0.0', () => {
    console.log(`[HTTP] Smart Doorbell Backend berjalan di port ${config.port}`);
  });
}
