import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { db, now, dataDir, uploadsDir, whatsappDir } from './db.js';
import {
  bootstrapUsersFromEnv,
  checkOrigin,
  createSession,
  currentUser,
  destroySession,
  listUsers,
  loginRateLimit,
  requireAuth,
  verifyPassword,
} from './auth.js';
import {
  deleteImport,
  importWhatsAppZip,
  matchingWhatsAppAuthors,
  resolveWhatsAppAuthor,
} from './whatsapp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(dataDir, 'tmp');
const chatDir = path.join(uploadsDir, 'chat');
fs.mkdirSync(tmpDir, { recursive: true });
fs.mkdirSync(chatDir, { recursive: true });

bootstrapUsersFromEnv();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(checkOrigin);
app.use(express.json({ limit: '1mb' }));

const ALLOWED_EXT = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'heif',
  'mp4', 'mov', 'mkv', 'avi', 'webm', '3gp',
  'm4a', 'mp3', 'ogg', 'opus', 'wav', 'aac', 'amr', '3ga',
  'pdf', 'txt', 'csv', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'zip', 'rar', '7z',
]);
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'heif']);
const VIDEO_EXT = new Set(['mp4', 'mov', 'mkv', 'avi', 'webm', '3gp']);
const AUDIO_EXT = new Set(['m4a', 'mp3', 'ogg', 'opus', 'wav', 'aac', 'amr', '3ga']);

function extOf(name) {
  return path.extname(String(name || '')).replace(/^\./, '').toLowerCase();
}

function typeForFile(file) {
  const ext = extOf(file.originalname);
  const mime = file.mimetype || '';
  // El MIME manda: una nota de voz grabada como audio/webm debe ser audio, no vídeo.
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (VIDEO_EXT.has(ext)) return 'video';
  return 'file';
}

function safeFilename(original) {
  const ext = extOf(original);
  return `${crypto.randomBytes(12).toString('hex')}${ext ? `.${ext}` : ''}`;
}

function insideUploads(filename) {
  if (!filename) return null;
  const full = path.resolve(uploadsDir, filename);
  return full.startsWith(uploadsDir + path.sep) ? full : null;
}

const MAX_MB = Number(process.env.MAX_UPLOAD_MB || 150);
const uploadMemory = multer({
  storage: multer.diskStorage({
    destination: tmpDir,
    filename: (_req, _file, cb) => cb(null, `${crypto.randomBytes(12).toString('hex')}.upload`),
  }),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 1 },
});
const uploadDisk = multer({
  storage: multer.diskStorage({
    destination: tmpDir,
    filename: (_req, _file, cb) => cb(null, `${crypto.randomBytes(12).toString('hex')}.zip`),
  }),
  limits: { fileSize: 1024 * 1024 * 1024, files: 1 },
});
const uploadChat = multer({
  storage: multer.diskStorage({
    destination: tmpDir,
    filename: (_req, _file, cb) => cb(null, `${crypto.randomBytes(12).toString('hex')}.upload`),
  }),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 1 },
});

const publicDir = path.join(root, 'public');
app.use(express.static(publicDir, { index: false }));

// ---------- Auth ----------
app.get('/api/me', (req, res) => {
  res.json({ user: currentUser(req), users: listUsers() });
});

app.post('/api/login', loginRateLimit, (req, res) => {
  const { userId, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(userId));
  if (!user || typeof password !== 'string' || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Nombre o clave incorrectos' });
  }
  req.clearLoginAttempts?.();
  createSession(res, req, user.id);
  res.json({ user: { id: user.id, name: user.name, color: user.color } });
});

app.post('/api/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

// ---------- Rutas privadas ----------
app.use('/api', requireAuth);

function decorateMemory(row) {
  if (!row) return null;
  return {
    ...row,
    author_name: row.author_name || null,
    media_url: row.filename ? `/api/media/${row.id}` : null,
  };
}

app.get('/api/media/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM memories WHERE id = ?').get(Number(req.params.id));
  const full = insideUploads(row?.filename);
  if (!full || !fs.existsSync(full)) return res.status(404).json({ error: 'Archivo no encontrado' });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  if (row.mimetype === 'application/octet-stream' || ['pdf', 'txt'].includes(extOf(row.original_name))) {
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(row.original_name || '')}`);
  }
  res.type(row.mimetype || 'application/octet-stream');
  res.sendFile(full);
});

// ---------- Recuerdos ----------
app.get('/api/memories', (req, res) => {
  const { type = '', q = '', year = '' } = req.query;
  const where = [];
  const params = [];
  if (type && ['text', 'image', 'audio', 'video', 'file'].includes(String(type))) {
    where.push('m.type = ?');
    params.push(String(type));
  }
  if (q) {
    where.push('(m.title LIKE ? OR m.body LIKE ? OR m.tags LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  if (year && /^\d{4}$/.test(String(year))) {
    where.push('COALESCE(m.memory_date, m.created_at) LIKE ?');
    params.push(`${year}%`);
  }
  const sql = `
    SELECT m.*, u.name AS author_name
    FROM memories m LEFT JOIN users u ON u.id = m.user_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY COALESCE(m.memory_date, m.created_at) DESC, m.id DESC
    LIMIT 1000
  `;
  res.json({ memories: db.prepare(sql).all(...params).map(decorateMemory) });
});

app.post('/api/memories', uploadMemory.single('file'), (req, res) => {
  const file = req.file;
  const cleanup = () => { if (file?.path) fs.rmSync(file.path, { force: true }); };

  const providedType = String(req.body.type || '');
  const type = file
    ? typeForFile(file)
    : (providedType && ['text', 'image', 'audio', 'video', 'file'].includes(providedType) ? providedType : 'text');

  if (file && !ALLOWED_EXT.has(extOf(file.originalname))) {
    cleanup();
    return res.status(400).json({ error: 'Tipo de archivo no admitido' });
  }
  const title = String(req.body.title || '').trim().slice(0, 160);
  const body = String(req.body.body || '').trim().slice(0, 20000);
  const tags = String(req.body.tags || '').trim().slice(0, 300);
  const memoryDate = String(req.body.memoryDate || '').trim().slice(0, 30) || null;

  if (!file && !title && !body) {
    cleanup();
    return res.status(400).json({ error: 'Escribe algo o adjunta un archivo' });
  }

  let filename = null;
  if (file) {
    filename = safeFilename(file.originalname);
    fs.renameSync(file.path, insideUploads(filename));
  }

  const info = db.prepare(`
    INSERT INTO memories
      (user_id, type, title, body, filename, original_name, mimetype, size, memory_date, tags, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    req.user.id, type, title, body, filename,
    file?.originalname || null,
    file?.mimetype || null,
    file?.size || 0,
    memoryDate, tags, now(),
  );
  const created = db.prepare(`
    SELECT m.*, u.name AS author_name FROM memories m
    LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ?
  `).get(info.lastInsertRowid);
  res.status(201).json({ memory: decorateMemory(created) });
});

app.patch('/api/memories/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Recuerdo no encontrado' });
  const title = req.body.title !== undefined ? String(req.body.title).trim().slice(0, 160) : row.title;
  const body = req.body.body !== undefined ? String(req.body.body).trim().slice(0, 20000) : row.body;
  const tags = req.body.tags !== undefined ? String(req.body.tags).trim().slice(0, 300) : row.tags;
  const memoryDate = req.body.memoryDate !== undefined
    ? (String(req.body.memoryDate || '').trim().slice(0, 30) || null)
    : row.memory_date;
  db.prepare('UPDATE memories SET title = ?, body = ?, tags = ?, memory_date = ? WHERE id = ?')
    .run(title, body, tags, memoryDate, id);
  const updated = db.prepare(`
    SELECT m.*, u.name AS author_name FROM memories m
    LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ?
  `).get(id);
  res.json({ memory: decorateMemory(updated) });
});

app.delete('/api/memories/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Recuerdo no encontrado' });
  const full = insideUploads(row.filename);
  db.prepare('DELETE FROM memories WHERE id = ?').run(id);
  if (full && fs.existsSync(full)) fs.rmSync(full, { force: true });
  res.json({ ok: true });
});

// ---------- WhatsApp ----------
app.get('/api/whatsapp/imports', (_req, res) => {
  const imports = db.prepare(`
    SELECT i.*, u.name AS author_name FROM whatsapp_imports i
    LEFT JOIN users u ON u.id = i.user_id ORDER BY i.id DESC
  `).all();
  res.json({ imports });
});

app.post('/api/whatsapp/import', uploadDisk.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Sube un archivo .zip' });
  const zipPath = req.file.path;
  try {
    const result = await importWhatsAppZip(zipPath, req.file.originalname, req.user.id);
    res.status(201).json({ import: result });
  } catch (err) {
    console.error('Error importando WhatsApp:', err);
    res.status(400).json({ error: err.message || 'No se pudo importar el ZIP' });
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
});

app.delete('/api/whatsapp/imports/:id', (req, res) => {
  const ok = deleteImport(Number(req.params.id));
  if (!ok) return res.status(404).json({ error: 'Importación no encontrada' });
  res.json({ ok: true });
});

app.get('/api/whatsapp/messages', (req, res) => {
  const { importId = '', q = '', author = '', before = '', limit = '80' } = req.query;
  const take = Math.min(Math.max(Number(limit) || 80, 1), 200);
  const where = [];
  const params = [];
  const users = db.prepare('SELECT id, name, color FROM users ORDER BY id').all();
  let imp = null;
  if (importId) {
    imp = db.prepare(`
      SELECT i.*, u.name AS author_name FROM whatsapp_imports i
      LEFT JOIN users u ON u.id = i.user_id WHERE i.id = ?
    `).get(Number(importId)) || null;
    where.push('wm.import_id = ?'); params.push(Number(importId));
  }
  if (q) { where.push('wm.body LIKE ?'); params.push(`%${q}%`); }
  if (author) {
    if (imp) {
      const distinct = db.prepare('SELECT DISTINCT author FROM whatsapp_messages WHERE import_id = ?').all(Number(importId));
      const matched = matchingWhatsAppAuthors(distinct.map((row) => row.author), String(author), imp, users);
      if (!matched || matched.size === 0) return res.json({ messages: [] });
      where.push(`wm.author IN (${[...matched].map(() => '?').join(', ')})`);
      params.push(...matched);
    } else {
      where.push('wm.author = ?'); params.push(String(author));
    }
  }
  if (before) { where.push('wm.id < ?'); params.push(Number(before)); }

  const sql = `
    SELECT wm.*, m.type AS media_type, m.title AS media_title,
           m.mimetype AS media_mimetype, m.original_name AS media_original_name,
           m.size AS media_size
    FROM whatsapp_messages wm
    LEFT JOIN memories m ON m.id = wm.media_memory_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY wm.id DESC LIMIT ?
  `;
  const rows = db.prepare(sql).all(...params, take).reverse();
  res.json({ messages: rows.map((r) => {
    const ident = imp
      ? resolveWhatsAppAuthor(r.author, imp, users)
      : (r.author ? { id: null, name: r.author, color: '' } : null);
    return {
      id: r.id,
      import_id: r.import_id,
      message_date: r.message_date,
      author: ident ? ident.name : '',
      author_user_id: ident ? ident.id : null,
      author_color: ident ? (ident.color || '') : '',
      author_raw: r.author,
      body: r.body,
      media: r.media_memory_id ? {
        id: r.media_memory_id,
        type: r.media_type,
        title: r.media_title,
        mimetype: r.media_mimetype,
        original_name: r.media_original_name,
        size: r.media_size || 0,
        url: `/api/media/${r.media_memory_id}`,
      } : null,
    };
  }) });
});

// ---------- Chat interno ----------
const sseClients = new Set();
const CHAT_EMOJIS = ['❤️', '😂', '😍', '🥰', '😘', '🥹', '😮', '👍', '👏', '🔥', '🙏', '😢'];

function reactionsFor(messageIds) {
  const map = new Map();
  if (!messageIds.length) return map;
  const placeholders = messageIds.map(() => '?').join(', ');
  const rows = db.prepare(`
    SELECT message_id, user_id, emoji FROM chat_reactions
    WHERE message_id IN (${placeholders}) ORDER BY id
  `).all(...messageIds);
  for (const row of rows) {
    if (!map.has(row.message_id)) map.set(row.message_id, []);
    const list = map.get(row.message_id);
    let item = list.find((r) => r.emoji === row.emoji);
    if (!item) {
      item = { emoji: row.emoji, count: 0, user_ids: [] };
      list.push(item);
    }
    item.count += 1;
    item.user_ids.push(row.user_id);
  }
  return map;
}

function serializeChatMessage(row, reactions = []) {
  return {
    id: row.id,
    user_id: row.user_id,
    author: row.author,
    color: row.color,
    body: row.body || '',
    created_at: row.created_at,
    attachment: row.attachment_filename ? {
      url: `/api/chat/${row.id}/attachment`,
      name: row.attachment_name || 'Archivo',
      mime: row.attachment_mime || 'application/octet-stream',
      size: row.attachment_size || 0,
      type: row.attachment_type || 'file',
    } : null,
    reactions: reactions.map((r) => ({ emoji: r.emoji, count: r.count, user_ids: [...r.user_ids] })),
  };
}

function chatMessageById(id) {
  return db.prepare(`
    SELECT c.*, u.name AS author, u.color FROM chat_messages c
    JOIN users u ON u.id = c.user_id WHERE c.id = ?
  `).get(id);
}

function serializeChatRows(rows) {
  const reactions = reactionsFor(rows.map((r) => r.id));
  return rows.map((row) => serializeChatMessage(row, reactions.get(row.id) || []));
}

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

app.get('/api/chat', (req, res) => {
  const take = Math.min(Math.max(Number(req.query.limit) || 60, 1), 200);
  const before = Number(req.query.before) || 0;
  const rows = before
    ? db.prepare(`
        SELECT c.*, u.name AS author, u.color FROM chat_messages c
        JOIN users u ON u.id = c.user_id
        WHERE c.id < ? ORDER BY c.id DESC LIMIT ?
      `).all(before, take).reverse()
    : db.prepare(`
        SELECT c.*, u.name AS author, u.color FROM chat_messages c
        JOIN users u ON u.id = c.user_id
        ORDER BY c.id DESC LIMIT ?
      `).all(take).reverse();
  res.json({ messages: serializeChatRows(rows) });
});

app.post('/api/chat', uploadChat.single('file'), (req, res) => {
  const file = req.file;
  const cleanupTemp = () => { if (file?.path) fs.rmSync(file.path, { force: true }); };
  const body = String(req.body?.body || '').trim();

  if (body.length > 4000) {
    cleanupTemp();
    return res.status(400).json({ error: 'Mensaje demasiado largo (máx. 4000 caracteres)' });
  }
  if (!body && !file) {
    cleanupTemp();
    return res.status(400).json({ error: 'Escribe un mensaje o adjunta un archivo' });
  }

  let attachment = null;
  if (file) {
    if (!ALLOWED_EXT.has(extOf(file.originalname))) {
      cleanupTemp();
      return res.status(400).json({ error: 'Tipo de archivo no admitido' });
    }
    const type = typeForFile(file);
    const mime = String(file.mimetype || '');
    let storedMime = 'application/octet-stream';
    if (type === 'file') {
      if (mime && !/^(text\/html|image\/svg\+xml|application\/xhtml)/i.test(mime)) storedMime = mime;
    } else if (mime.startsWith(`${type}/`)) {
      storedMime = mime;
    }
    const relative = `chat/${safeFilename(file.originalname)}`;
    fs.renameSync(file.path, insideUploads(relative));
    attachment = {
      filename: relative,
      name: String(file.originalname || 'Archivo').slice(0, 255),
      mime: storedMime,
      size: file.size || 0,
      type,
    };
  }

  try {
    const info = db.prepare(`
      INSERT INTO chat_messages
        (user_id, body, created_at, attachment_filename, attachment_name, attachment_mime, attachment_size, attachment_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      req.user.id, body, now(),
      attachment?.filename || null,
      attachment?.name || null,
      attachment?.mime || null,
      attachment?.size || 0,
      attachment?.type || null,
    );
    const message = serializeChatMessage(chatMessageById(info.lastInsertRowid), []);
    broadcast('message', message);
    res.status(201).json({ message });
  } catch (err) {
    console.error('Error guardando mensaje de chat:', err);
    cleanupTemp();
    if (attachment?.filename) fs.rmSync(insideUploads(attachment.filename), { force: true });
    res.status(500).json({ error: 'No se pudo enviar el mensaje' });
  }
});

app.get('/api/chat/:id/attachment', (req, res) => {
  const row = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(Number(req.params.id));
  const full = insideUploads(row?.attachment_filename);
  if (!full || !fs.existsSync(full)) return res.status(404).json({ error: 'Archivo no encontrado' });
  const inline = ['image', 'audio', 'video'].includes(row.attachment_type)
    && String(row.attachment_mime || '').startsWith(`${row.attachment_type}/`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.attachment_name || 'archivo')}`,
  );
  res.type(row.attachment_mime || 'application/octet-stream');
  res.sendFile(full);
});

app.post('/api/chat/:id/reactions', (req, res) => {
  const messageId = Number(req.params.id);
  const emoji = String(req.body?.emoji || '');
  if (!CHAT_EMOJIS.includes(emoji)) return res.status(400).json({ error: 'Reacción no válida' });
  const message = db.prepare('SELECT id FROM chat_messages WHERE id = ?').get(messageId);
  if (!message) return res.status(404).json({ error: 'Mensaje no encontrado' });

  const existing = db.prepare(
    'SELECT id FROM chat_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?',
  ).get(messageId, req.user.id, emoji);
  if (existing) {
    db.prepare('DELETE FROM chat_reactions WHERE id = ?').run(existing.id);
  } else {
    db.prepare('INSERT INTO chat_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)')
      .run(messageId, req.user.id, emoji, now());
  }
  const reactions = reactionsFor([messageId]).get(messageId) || [];
  broadcast('reaction', { message_id: messageId, reactions });
  res.json({ message_id: messageId, reactions });
});

app.get('/api/chat/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(': conectado\n\n');
  sseClients.add(res);
  const ping = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(ping); sseClients.delete(res); }
  }, 25000);
  req.on('close', () => {
    clearInterval(ping);
    sseClients.delete(res);
  });
});

// ---------- Errores y SPA ----------
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? `El archivo supera el límite de ${MAX_MB} MB`
      : 'Error al subir el archivo';
    return res.status(400).json({ error: message });
  }
  console.error(err);
  res.status(500).json({ error: 'Error inesperado del servidor' });
});

app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

const port = Number(process.env.PORT || 3000);
app.listen(port, process.env.HOST || '0.0.0.0', () => {
  console.log(`Nuestro Rincón escuchando en http://localhost:${port}`);
});
