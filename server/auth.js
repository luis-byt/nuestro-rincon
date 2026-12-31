import crypto from 'node:crypto';
import { db, now } from './db.js';

const COOKIE_NAME = 'rincon_session';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
// Morado, verde y amarillo primero (los colores de Luiso y Tania), luego variantes.
const PALETTE = ['#7c5cbf', '#3f9b6e', '#c9971c', '#9a6fc4', '#5aa79a', '#d08a3e'];

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(password, parts[1], expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function listUsers() {
  return db.prepare('SELECT id, name, color, created_at FROM users ORDER BY id').all();
}

export function createUser(name, password, color) {
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 40) throw new Error('El nombre debe tener entre 1 y 40 caracteres');
  if (typeof password !== 'string' || password.length < 6) throw new Error('La clave debe tener al menos 6 caracteres');
  const safeColor = /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : PALETTE[listUsers().length % PALETTE.length];
  db.prepare('INSERT INTO users (name, password_hash, color, created_at) VALUES (?, ?, ?, ?)')
    .run(cleanName, hashPassword(password), safeColor, now());
  return db.prepare('SELECT id, name, color, created_at FROM users WHERE name = ?').get(cleanName);
}

/**
 * Si no hay usuarios todavía, crea las cuentas desde variables de entorno.
 * Con SYNC_USER_PASSWORDS=1 también actualiza la clave (y el color) de las cuentas
 * que ya existen, para poder corregirlas desde el panel de hosting.
 */
export function bootstrapUsersFromEnv() {
  const existing = listUsers();
  const sync = ['1', 'true', 'yes', 'on'].includes(String(process.env.SYNC_USER_PASSWORDS || '').toLowerCase());
  if (existing.length > 0 && !sync) return;

  let envUsers = [];
  if (process.env.USERS_JSON) {
    try {
      const parsed = JSON.parse(process.env.USERS_JSON);
      if (Array.isArray(parsed)) envUsers = parsed;
    } catch (err) {
      console.error('USERS_JSON no es JSON válido:', err.message);
    }
  } else {
    for (const n of [1, 2]) {
      const name = process.env[`USER${n}_NAME`];
      const password = process.env[`USER${n}_PASSWORD`];
      if (name && password) envUsers.push({ name, password, color: process.env[`USER${n}_COLOR`] });
    }
  }

  for (const u of envUsers) {
    try {
      if (typeof u.password !== 'string' || u.password.length < 6) {
        throw new Error('La clave debe tener al menos 6 caracteres');
      }
      const name = String(u.name || '').trim();
      if (!name || name.length > 40) throw new Error('El nombre debe tener entre 1 y 40 caracteres');
      const found = existing.length ? db.prepare('SELECT id FROM users WHERE name = ?').get(name) : null;
      if (found) {
        const safeColor = /^#[0-9a-fA-F]{6}$/.test(u.color || '') ? u.color : null;
        if (safeColor) {
          db.prepare('UPDATE users SET password_hash = ?, color = ? WHERE id = ?')
            .run(hashPassword(u.password), safeColor, found.id);
        } else {
          db.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
            .run(hashPassword(u.password), found.id);
        }
        console.log(`Clave actualizada para ${name}`);
      } else {
        createUser(name, u.password, u.color);
        console.log(`Cuenta creada: ${name}`);
      }
    } catch (err) {
      console.error(`No se pudo guardar la cuenta ${u.name}: ${err.message}`);
    }
  }

  if (listUsers().length === 0) {
    console.warn('Aviso: no hay cuentas creadas. Ejecuta "npm run setup" o configura USER1_NAME/USER1_PASSWORD y USER2_NAME/USER2_PASSWORD.');
  }
}

function parseCookies(header) {
  const result = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(value);
  }
  return result;
}

export function createSession(res, req, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  db.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(token, userId, expiresAt, now());
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());

  const isHttps = req.secure || req.get('x-forwarded-proto') === 'https';
  const attrs = [
    `${COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_DAYS * 24 * 60 * 60}`,
    ...(isHttps ? ['Secure'] : []),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function destroySession(req, res) {
  const token = parseCookies(req.get('cookie'))[COOKIE_NAME];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  const isHttps = req.secure || req.get('x-forwarded-proto') === 'https';
  res.setHeader('Set-Cookie', [
    `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    ...(isHttps ? ['Secure'] : []),
  ].join('; '));
}

export function currentUser(req) {
  const token = parseCookies(req.get('cookie'))[COOKIE_NAME];
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.id, u.name, u.color, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `).get(token);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return { id: row.id, name: row.name, color: row.color };
}

export function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Sesión no iniciada' });
  req.user = user;
  next();
}

/** Protección básica contra CSRF en peticiones con Origin cross-site. */
export function checkOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  try {
    const host = req.get('x-forwarded-host') || req.get('host');
    if (new URL(origin).host !== host) return res.status(403).json({ error: 'Origen no permitido' });
  } catch {
    return res.status(403).json({ error: 'Origen no permitido' });
  }
  next();
}

/** Límite simple de intentos de acceso por IP. */
const attempts = new Map();
export function loginRateLimit(req, res, next) {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const nowMs = Date.now();
  const entry = attempts.get(key) || { count: 0, resetAt: nowMs + 15 * 60 * 1000 };
  if (entry.resetAt < nowMs) {
    entry.count = 0;
    entry.resetAt = nowMs + 15 * 60 * 1000;
  }
  if (entry.count >= 15) {
    return res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
  }
  entry.count += 1;
  attempts.set(key, entry);
  req.clearLoginAttempts = () => attempts.delete(key);
  next();
}
