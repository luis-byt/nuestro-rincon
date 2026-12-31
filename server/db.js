import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
export const uploadsDir = path.join(dataDir, 'uploads');
export const whatsappDir = path.join(uploadsDir, 'whatsapp');

for (const dir of [dataDir, uploadsDir, whatsappDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

export const db = new DatabaseSync(path.join(dataDir, 'rincon.db'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#7c5cbf',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    type TEXT NOT NULL CHECK(type IN ('text', 'image', 'audio', 'video', 'file')),
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    filename TEXT,
    original_name TEXT,
    mimetype TEXT,
    size INTEGER NOT NULL DEFAULT 0,
    memory_date TEXT,
    tags TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS whatsapp_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    filename TEXT NOT NULL,
    label TEXT NOT NULL,
    message_count INTEGER NOT NULL DEFAULT 0,
    media_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS whatsapp_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    import_id INTEGER NOT NULL REFERENCES whatsapp_imports(id) ON DELETE CASCADE,
    message_date TEXT,
    author TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    media_memory_id INTEGER REFERENCES memories(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    attachment_filename TEXT,
    attachment_name TEXT,
    attachment_mime TEXT,
    attachment_size INTEGER NOT NULL DEFAULT 0,
    attachment_type TEXT
  );

  CREATE TABLE IF NOT EXISTS chat_reactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(message_id, user_id, emoji)
  );

  CREATE INDEX IF NOT EXISTS idx_memories_created ON memories(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_wa_messages_import ON whatsapp_messages(import_id, id);
  CREATE INDEX IF NOT EXISTS idx_chat_messages_id ON chat_messages(id DESC);
  CREATE INDEX IF NOT EXISTS idx_chat_reactions_message ON chat_reactions(message_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`);

// Migración suave para bases de datos creadas antes de los adjuntos del chat.
const chatColumns = new Set(db.prepare('PRAGMA table_info(chat_messages)').all().map((c) => c.name));
for (const [name, definition] of [
  ['attachment_filename', 'TEXT'],
  ['attachment_name', 'TEXT'],
  ['attachment_mime', 'TEXT'],
  ['attachment_size', 'INTEGER NOT NULL DEFAULT 0'],
  ['attachment_type', 'TEXT'],
]) {
  if (!chatColumns.has(name)) db.exec(`ALTER TABLE chat_messages ADD COLUMN ${name} ${definition}`);
}

export function now() {
  return new Date().toISOString();
}
