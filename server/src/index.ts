import express from 'express';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { getDb } from './db.js';
import { expireWriteResults } from './middleware/tracking-write.js';
import api from './routes/index.js';
import { deliverPhotoMail } from './routes/photos.js';
import { recoverPhotoRequests } from './photo-usage.js';
import { photoProvider } from './photo-provider.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || '3457');

// Ensure data directory exists
const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const app = express();

// Both Apache virtual hosts forward to this API over loopback.
app.set('trust proxy', 'loopback');

const allowedOrigins = new Set([
  'https://fareloch.app',
  'https://www.fareloch.app',
  'https://macros.stephens.page',
  'https://localhost',
  'capacitor://localhost',
  'http://localhost',
  'http://localhost:5173',
]);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin) && !req.path.startsWith('/api/photo-admin/')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(cookieParser());

// Rate limiting
const authLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: { error: 'Too many requests, try again later' },
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  message: { error: 'Too many requests, try again later' },
});

app.post('/api/tokens', authLimiter);
app.use('/api/auth/login', authLimiter);
app.use('/api/photo-admin/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/forgot-password', authLimiter);
app.use('/api/auth/resend-verification', authLimiter);
app.use('/api', apiLimiter);

app.use('/api', api);

// Initialize database
recoverPhotoRequests(getDb(), photoProvider());
void deliverPhotoMail();
setInterval(deliverPhotoMail, 60_000).unref();
expireWriteResults();
setInterval(expireWriteResults, 60 * 60 * 1000).unref();

app.listen(PORT, () => {
  console.log(`Fareloch API running on port ${PORT}`);
});
