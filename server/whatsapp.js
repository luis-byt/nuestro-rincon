import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import yauzl from 'yauzl';
import { db, now, uploadsDir, whatsappDir } from './db.js';

const EXT_TYPES = {
  jpg: ['image', 'image/jpeg'], jpeg: ['image', 'image/jpeg'], png: ['image', 'image/png'],
  gif: ['image', 'image/gif'], webp: ['image', 'image/webp'], bmp: ['image', 'image/bmp'],
  heic: ['image', 'image/heic'], heif: ['image', 'image/heif'], svg: ['image', 'image/svg+xml'],
  mp4: ['video', 'video/mp4'], mov: ['video', 'video/quicktime'], mkv: ['video', 'video/x-matroska'],
  avi: ['video', 'video/x-msvideo'], webm: ['video', 'video/webm'], '3gp': ['video', 'video/3gpp'],
  m4a: ['audio', 'audio/mp4'], mp3: ['audio', 'audio/mpeg'], ogg: ['audio', 'audio/ogg'],
  opus: ['audio', 'audio/opus'], wav: ['audio', 'audio/wav'], aac: ['audio', 'audio/aac'],
  amr: ['audio', 'audio/amr'], '3ga': ['audio', 'audio/3gpp'],
  pdf: ['file', 'application/pdf'], doc: ['file', 'application/msword'],
  docx: ['file', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xls: ['file', 'application/vnd.ms-excel'],
  xlsx: ['file', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ppt: ['file', 'application/vnd.ms-powerpoint'],
  pptx: ['file', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  txt: ['file', 'text/plain'], zip: ['file', 'application/zip'],
};

const MEDIA_PLACEHOLDER = /^<(?:Media|Image|Video|Audio|Voice message|Document|Sticker|GIF|Animaci[oó]n|Imagen|V[ií]deo|Documento|Mensaje de voz|Multimedia) omitted>$/i;
const LINE_START = /^\uFEFF?[\u200E\u200F]?\[(\d{1,2})\/(\d{1,2})\/(\d{2,4}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?\]\s*[\u200E\u200F]?\s*(.*)$/i;
const DASH_LINE_START = /^\uFEFF?[\u200E\u200F]?(\d{1,2})\/(\d{1,2})\/(\d{2,4}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?\s*-\s*(.*)$/i;
const LINE_ANY = [LINE_START, DASH_LINE_START];
const FILENAME_IN_TEXT = /([\w\-.\u00C0-\u024F ()]+?\.(?:jpg|jpeg|png|gif|webp|bmp|heic|heif|mp4|mov|mkv|avi|webm|3gp|m4a|mp3|ogg|opus|wav|aac|amr|3ga|pdf|doc|docx|xls|xlsx|ppt|pptx|txt|zip))/gi;

// Etiquetas con las que WhatsApp marca los mensajes propios en la exportación.
const SELF_AUTHOR_LABELS = new Set(['tu', 'you', 'yo', 'voce', 'vous', 'io']);

function normAuthorName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function authorNameMatches(rawNorm, accountNorm) {
  if (!rawNorm || !accountNorm) return false;
  if (rawNorm === accountNorm) return true;
  if (accountNorm.includes(' ')) {
    return rawNorm.startsWith(`${accountNorm} `) || rawNorm.endsWith(` ${accountNorm}`) || rawNorm.includes(` ${accountNorm} `);
  }
  return rawNorm.split(' ').includes(accountNorm);
}

/**
 * Traduce el autor tal como aparece en la exportación ("Tú", "You" o el
 * nombre del dueño) a la cuenta real de la app. "Tú" pertenece a quien
 * importó el chat; el resto se empareja por nombre (p. ej. "TANIA 💚💛" → Tania).
 */
export function resolveWhatsAppAuthor(rawAuthor, imp, users) {
  const raw = String(rawAuthor || '').trim();
  if (!raw) return null;
  const owner = imp?.user_id != null ? users.find((u) => u.id === imp.user_id) || null : null;
  const rawNorm = normAuthorName(raw);
  const ownerName = owner?.name || imp?.author_name || '';
  const ownerNorm = normAuthorName(ownerName);
  if (SELF_AUTHOR_LABELS.has(rawNorm) || authorNameMatches(rawNorm, ownerNorm)) {
    if (owner) return { id: owner.id, name: owner.name, color: owner.color || '' };
    return { id: imp?.user_id ?? null, name: ownerName || raw, color: '' };
  }
  for (const user of users) {
    if (owner && user.id === owner.id) continue;
    if (authorNameMatches(rawNorm, normAuthorName(user.name))) {
      return { id: user.id, name: user.name, color: user.color || '' };
    }
  }
  return { id: null, name: raw, color: '' };
}

/** Autores originales que corresponden a lo escrito en "Filtrar por nombre". */
export function matchingWhatsAppAuthors(authors, query, imp, users) {
  const want = normAuthorName(query);
  if (!want) return null;
  const matched = new Set();
  for (const author of authors) {
    const raw = String(author || '').trim();
    if (!raw) continue;
    const ident = resolveWhatsAppAuthor(raw, imp, users);
    const rawNorm = normAuthorName(raw);
    const labelNorm = normAuthorName(ident?.name || raw);
    const isOwner = imp?.user_id != null && ident?.id === imp.user_id;
    if (
      rawNorm === want ||
      labelNorm === want ||
      labelNorm.split(' ').includes(want) ||
      rawNorm.split(' ').includes(want) ||
      labelNorm.includes(want) ||
      (SELF_AUTHOR_LABELS.has(want) && isOwner)
    ) matched.add(raw);
  }
  return matched;
}

function safeName(name) {
  return String(name).replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120) || 'archivo';
}

function extOf(fileName) {
  return path.extname(fileName).replace(/^\./, '').toLowerCase();
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function parseLine(line) {
  let m = null;
  for (const re of LINE_ANY) {
    m = line.match(re);
    if (m) break;
  }
  if (!m) return null;
  let [, day, month, year, hour, minute, second, ampm, rest] = m;
  year = year.length === 2 ? `20${year}` : year;
  hour = Number(hour);
  if (ampm) {
    const isPM = /^p/i.test(ampm);
    if (hour === 12) hour = isPM ? 12 : 0;
    else if (isPM) hour += 12;
  }
  const date = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second || 0)}`;
  rest = rest.replace(/^[\u200E\u200F]+/, '');
  const authorMatch = rest.match(/^([^:\n]{1,80}):\s+(.*)$/);
  if (authorMatch) {
    return { date, author: authorMatch[1].trim(), body: authorMatch[2] };
  }
  return { date, author: '', body: rest };
}

async function processZip(source, onEntry) {
  return new Promise((resolve, reject) => {
    const open = typeof source === 'string'
      ? (cb) => yauzl.open(source, { lazyEntries: true, decodeStrings: true }, cb)
      : (cb) => yauzl.fromBuffer(source, { lazyEntries: true, decodeStrings: true }, cb);
    open((err, zip) => {
      if (err) return reject(err);
      let chain = Promise.resolve();
      let settled = false;

      const fail = (e) => {
        if (!settled) {
          settled = true;
          try { zip.close(); } catch {}
          reject(e);
        }
      };

      zip.on('entry', (entry) => {
        if (entry.fileName.endsWith('/')) {
          zip.readEntry();
          return;
        }
        chain = chain.then(async () => {
          const stream = await new Promise((res, rej) => zip.openReadStream(entry, (e, s) => e ? rej(e) : res(s)));
          await onEntry(entry, stream);
        }).then(() => zip.readEntry()).catch(fail);
      });
      zip.on('end', () => chain.then(() => { if (!settled) { settled = true; resolve(); } }, fail));
      zip.on('error', fail);
      zip.readEntry();
    });
  });
}

function streamToBuffer(stream) {
  return new Promise((resolve, reject) => {
    const parts = [];
    stream.on('data', (c) => parts.push(c));
    stream.on('end', () => resolve(Buffer.concat(parts)));
    stream.on('error', reject);
  });
}

function streamToFile(stream, dest) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest);
    stream.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    stream.pipe(out);
  });
}

/**
 * Importa un ZIP exportado por WhatsApp (Android o iOS, con o sin multimedia).
 * Devuelve un resumen con la cantidad de mensajes y archivos importados.
 */
export async function importWhatsAppZip(source, originalFilename, userId) {
  const importToken = crypto.randomBytes(8).toString('hex');
  const targetDir = path.join(whatsappDir, importToken);
  fs.mkdirSync(targetDir, { recursive: true });

  const textFiles = [];
  const mediaByName = new Map();
  let mediaCount = 0;
  let label = 'Chat de WhatsApp';

  try {
    let folderLabel = '';
    await processZip(source, async (entry, stream) => {
      const rawName = entry.fileName.replace(/\\/g, '/');
      const base = path.posix.basename(rawName);
      if (!base || base.startsWith('.') || rawName.includes('__MACOSX')) return;
      if (!folderLabel && /^whatsapp chat with /i.test(rawName.split('/')[0])) {
        folderLabel = rawName.split('/')[0];
      }

      const ext = extOf(base);
      const typeInfo = EXT_TYPES[ext];

      if (ext === 'txt' || (!typeInfo && /chat|whatsapp/i.test(base) && entry.uncompressedSize < 30_000_000)) {
        const text = (await streamToBuffer(stream)).toString('utf8');
        textFiles.push({ base, text });
        return;
      }

      if (!typeInfo) return;

      const storedName = `${crypto.randomBytes(6).toString('hex')}-${safeName(base)}`;
      const relative = path.posix.join('whatsapp', importToken, storedName);
      await streamToFile(stream, path.join(targetDir, storedName));

      const [type, mimetype] = typeInfo;
      const info = db.prepare(`
        INSERT INTO memories
          (user_id, type, title, body, filename, original_name, mimetype, size, memory_date, tags, created_at)
        VALUES (?, ?, ?, '', ?, ?, ?, ?, NULL, ?, ?)
      `).run(userId, type, '', relative, base, mimetype, entry.uncompressedSize, 'WhatsApp', now());

      const memoryId = Number(info.lastInsertRowid);
      mediaCount += 1;
      const key = base.toLowerCase();
      mediaByName.set(key, memoryId);
      mediaByName.set(key.replace(/\.[^.]+$/, ''), memoryId);
      if (rawName.toLowerCase() !== key) mediaByName.set(rawName.toLowerCase(), memoryId);
    });

    const chatFile = textFiles
      .map((f) => ({ ...f, hits: f.text.split(/\r?\n/).filter((line) => LINE_ANY.some((re) => re.test(line))).length }))
      .sort((a, b) => b.hits - a.hits)[0];

    if (!chatFile || chatFile.hits === 0) {
      throw new Error('No se encontró ningún chat válido en el ZIP. Exporta el chat desde WhatsApp (con o sin archivos multimedia) y vuelve a subir el .zip.');
    }

    const fallbackLabel = chatFile.base.replace(/\.txt$/i, '').replace(/^_chat$/i, '');
    label = (folderLabel || fallbackLabel || 'Chat de WhatsApp').slice(0, 120);

    const parsed = [];
    let current = null;
    for (const rawLine of chatFile.text.split(/\r?\n/)) {
      if (!rawLine.trim()) continue;
      const hit = parseLine(rawLine.replace(/\u00A0/g, ' '));
      if (hit) {
        current = hit;
        parsed.push(current);
      } else if (current) {
        current.body += `\n${rawLine.trimEnd()}`;
      }
    }

    const insertImport = db.prepare(`
      INSERT INTO whatsapp_imports (user_id, filename, label, message_count, media_count, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertMessage = db.prepare(`
      INSERT INTO whatsapp_messages (import_id, message_date, author, body, media_memory_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const updateMemory = db.prepare('UPDATE memories SET memory_date = ? WHERE id = ?');

    db.exec('BEGIN');
    try {
      const importInfo = insertImport.run(userId, originalFilename, label, parsed.length, mediaCount, now());
      const importId = Number(importInfo.lastInsertRowid);
      let linkedMedia = 0;

      for (const msg of parsed) {
        let mediaId = null;
        let body = msg.body.trim();

        if (!MEDIA_PLACEHOLDER.test(body)) {
          FILENAME_IN_TEXT.lastIndex = 0;
          let match;
          while ((match = FILENAME_IN_TEXT.exec(body)) !== null) {
            const candidate = match[1];
            const key = path.posix.basename(candidate.replace(/\\/g, '/')).toLowerCase();
            if (mediaByName.has(key)) {
              mediaId = mediaByName.get(key);
              break;
            }
            const noExt = key.replace(/\.[^.]+$/, '');
            if (mediaByName.has(noExt)) {
              mediaId = mediaByName.get(noExt);
              break;
            }
          }
        }

        // Conservamos los marcadores (<Media omitted>, etc.) para que la interfaz
        // los muestre como una tarjeta visual en lugar de una burbuja vacía.

        if (mediaId) {
          linkedMedia += 1;
          updateMemory.run(msg.date, mediaId);
        }
        insertMessage.run(importId, msg.date, msg.author, body, mediaId, now());
      }

      if (linkedMedia < mediaCount) {
        db.prepare('UPDATE whatsapp_imports SET media_count = ? WHERE id = ?').run(linkedMedia, importId);
      }
      db.exec('COMMIT');
      return { id: importId, label, messages: parsed.length, media: linkedMedia };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    fs.rmSync(targetDir, { recursive: true, force: true });
    db.prepare('DELETE FROM memories WHERE filename LIKE ?').run(`whatsapp/${importToken}/%`);
    throw err;
  }
}

export function deleteImport(importId) {
  const row = db.prepare('SELECT id FROM whatsapp_imports WHERE id = ?').get(importId);
  if (!row) return false;
  const medias = db.prepare(`
    SELECT m.filename FROM whatsapp_messages wm
    JOIN memories m ON m.id = wm.media_memory_id
    WHERE wm.import_id = ? AND m.filename LIKE 'whatsapp/%'
  `).all(importId);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM whatsapp_messages WHERE import_id = ?').run(importId);
    db.prepare('DELETE FROM whatsapp_imports WHERE id = ?').run(importId);
    for (const m of medias) {
      db.prepare('DELETE FROM memories WHERE filename = ?').run(m.filename);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  for (const m of medias) {
    const full = path.join(uploadsDir, m.filename);
    if (full.startsWith(whatsappDir)) {
      fs.rmSync(full, { force: true });
      const dir = path.dirname(full);
      if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    }
  }
  return true;
}
