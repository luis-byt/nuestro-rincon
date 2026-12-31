import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3210;
const BASE = `http://localhost:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rincon-test-'));

// ---- Minimal store-only ZIP writer ----
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0, 10); central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(0, 42 - 4 - 2); // offset low
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const chat = [
  '12/03/2024, 10:15:30 - Messages and calls are end-to-end encrypted.',
  '[12/03/2024, 10:16:02] Luiso: Hola amor ❤️',
  '[12/03/2024, 10:16:30] Tania: ¡Hola! Mira esta foto',
  '[12/03/2024, 10:16:31] Tania: IMG-20240312-WA0001.jpg (file attached)',
  '[12/03/2024, 10:17:00] Luiso: <Media omitted>',
  '[12/03/2024, 10:17:15] Tania: Nota de voz',
  '[12/03/2024, 10:17:16] Tania: PTT-20240312-WA0002.opus (file attached)',
  '[12/03/2024, 10:18:00] Luiso: Primera línea',
  'segunda línea del mismo mensaje',
  '[13/03/2024, 9:05:00] Tania: PDF-20240313-WA0003.pdf (file attached)',
  '[13/03/2024, 9:06:00] Luiso: https://example.com: algo importante',
].join('\r\n');

const zip = makeZip([
  { name: 'WhatsApp Chat with Amor/_chat.txt', data: Buffer.from(chat, 'utf8') },
  { name: 'WhatsApp Chat with Amor/IMG-20240312-WA0001.jpg', data: PNG },
  { name: 'WhatsApp Chat with Amor/PTT-20240312-WA0002.opus', data: Buffer.from('OggSfake-audio-data') },
  { name: 'WhatsApp Chat with Amor/PDF-20240313-WA0003.pdf', data: Buffer.from('%PDF-1.4 fake') },
]);

const env = {
  ...process.env,
  PORT: String(PORT),
  DATA_DIR: dataDir,
  USER1_NAME: 'Luiso', USER1_PASSWORD: 'luiso12345',
  USER2_NAME: 'Tania', USER2_PASSWORD: 'tania12345',
  NODE_ENV: 'test',
};
const server = spawn(process.execPath, ['server/index.js'], { cwd: APP_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });

let cookies = { luiso: '', tania: '' };
async function req(method, url, { cookie = '', body, form } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers, body: payload, redirect: 'manual' });
  const setCookie = res.headers.get('set-cookie');
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, cookie: setCookie ? setCookie.split(';')[0] : '', headers: res.headers, text };
}

function ok(cond, label) {
  if (!cond) { console.error('FALLO:', label); process.exitCode = 1; }
  else console.log('OK:', label);
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/me'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('El servidor no arrancó:\n' + serverLog);
}

try {
  await waitForServer();
  console.log('Servidor arrancado en', dataDir);

  // 1. /api/me sin sesión
  let r = await req('GET', '/api/me');
  ok(r.status === 200 && r.json.user === null && r.json.users.length === 2, 'GET /api/me devuelve 2 cuentas y sin sesión');
  const [luiso, tania] = r.json.users;
  ok(luiso.name === 'Luiso' && tania.name === 'Tania' && !('password_hash' in luiso), 'usuarios sin hash expuesto');

  // 2. Rutas privadas sin sesión
  r = await req('GET', '/api/memories');
  ok(r.status === 401, 'GET /api/memories sin sesión → 401');

  // 3. Login incorrecto y correcto
  r = await req('POST', '/api/login', { body: { userId: luiso.id, password: 'mal' } });
  ok(r.status === 401, 'login con clave incorrecta → 401');
  r = await req('POST', '/api/login', { body: { userId: luiso.id, password: 'luiso12345' } });
  ok(r.status === 200 && r.json.user.name === 'Luiso' && r.cookie.startsWith('rincon_session='), 'login Luiso correcto');
  cookies.luiso = r.cookie;
  r = await req('POST', '/api/login', { body: { userId: tania.id, password: 'tania12345' } });
  cookies.tania = r.cookie;
  ok(cookies.tania.startsWith('rincon_session='), 'login Tania correcto');

  // 4. Recuerdos de texto
  r = await req('POST', '/api/memories', { cookie: cookies.luiso, body: { title: 'Nuestro primer viaje', body: 'A la playa', tags: 'viaje, playa', memoryDate: '2023-07-15' } });
  ok(r.status === 201 && r.json.memory.type === 'text' && r.json.memory.author_name === 'Luiso', 'crear recuerdo de texto');
  const textId = r.json.memory.id;
  r = await req('PATCH', `/api/memories/${textId}`, { cookie: cookies.luiso, body: { title: 'Viaje editado' } });
  ok(r.status === 200 && r.json.memory.title === 'Viaje editado', 'editar recuerdo');

  // 5. Recuerdo con imagen
  const fd = new FormData();
  fd.set('title', 'Foto linda'); fd.set('type', 'image');
  fd.set('file', new File([PNG], 'foto.png', { type: 'image/png' }));
  r = await req('POST', '/api/memories', { cookie: cookies.tania, form: fd });
  ok(r.status === 201 && r.json.memory.type === 'image' && r.json.memory.media_url, 'crear recuerdo con imagen');
  const imgId = r.json.memory.id;
  const imgUrl = r.json.memory.media_url;
  let mediaRes = await fetch(BASE + imgUrl, { headers: { Cookie: cookies.tania } });
  ok(mediaRes.status === 200 && mediaRes.headers.get('content-type') === 'image/png', 'servir imagen autenticada');
  mediaRes = await fetch(BASE + imgUrl);
  ok(mediaRes.status === 401, 'imagen sin sesión → 401');

  // 6. Filtros y búsqueda
  r = await req('GET', '/api/memories?type=image', { cookie: cookies.luiso });
  ok(r.status === 200 && r.json.memories.length === 1 && r.json.memories[0].id === imgId, 'filtrar recuerdos por tipo');
  r = await req('GET', '/api/memories?q=playa', { cookie: cookies.luiso });
  ok(r.status === 200 && r.json.memories.length === 1 && r.json.memories[0].id === textId, 'buscar recuerdos');

  // 7. Archivo no permitido
  const bad = new FormData();
  bad.set('file', new File(['<script>alert(1)</script>'], 'x.html', { type: 'text/html' }));
  r = await req('POST', '/api/memories', { cookie: cookies.luiso, form: bad });
  ok(r.status === 400, 'rechazar archivo .html');

  // 8. Importar WhatsApp ZIP
  const zfd = new FormData();
  zfd.set('file', new File([zip], 'WhatsApp Chat - Amor.zip', { type: 'application/zip' }));
  r = await req('POST', '/api/whatsapp/import', { cookie: cookies.luiso, form: zfd });
  ok(r.status === 201 && r.json.import.messages === 10 && r.json.import.media === 3, `importar ZIP WhatsApp (${r.status}: ${JSON.stringify(r.json).slice(0, 200)})`);
  const importId = r.json.import.id;

  r = await req('GET', '/api/whatsapp/imports', { cookie: cookies.tania });
  ok(r.status === 200 && r.json.imports.length === 1 && r.json.imports[0].label === 'WhatsApp Chat with Amor', 'listar importaciones con nombre del chat');

  r = await req('GET', `/api/whatsapp/messages?importId=${importId}`, { cookie: cookies.tania });
  const msgs = r.json.messages;
  ok(msgs.length === 10, `listar 10 mensajes (${msgs.length})`);
  const multiline = msgs.find((m) => m.body.includes('segunda línea'));
  ok(multiline && multiline.body === 'Primera línea\nsegunda línea del mismo mensaje', 'mensaje multilínea unido');
  const imgMsg = msgs.find((m) => m.media?.type === 'image');
  ok(imgMsg && imgMsg.author === 'Tania' && imgMsg.media.url, 'adjunto de imagen vinculado');
  const pttMsg = msgs.find((m) => m.media?.type === 'audio');
  ok(pttMsg && pttMsg.media.type === 'audio', 'nota de voz vinculada como audio');
  const pdfMsg = msgs.find((m) => m.media?.type === 'file');
  ok(pdfMsg && pdfMsg.media.type === 'file', 'documento vinculado como archivo');
  const urlMsg = msgs.find((m) => m.body.startsWith('https://example.com'));
  ok(urlMsg && urlMsg.author === 'Luiso' && urlMsg.body === 'https://example.com: algo importante', 'URL con dos puntos no se confunde con autor');
  const sysMsg = msgs.find((m) => m.author === '');
  ok(Boolean(sysMsg) && sysMsg.body.includes('end-to-end'), 'mensaje de sistema sin autor');
  const placeholderMsg = msgs.find((m) => /Media omitted/i.test(m.body));
  ok(Boolean(placeholderMsg) && !placeholderMsg.media, 'conservar el marcador de multimedia omitida para mostrarlo con icono');
  r = await req('GET', `/api/whatsapp/messages?importId=${importId}&q=Hola`, { cookie: cookies.tania });
  ok(r.status === 200 && r.json.messages.length === 2, 'buscar mensajes de WhatsApp');
  const waImageRes = await fetch(BASE + imgMsg.media.url, { headers: { Cookie: cookies.tania } });
  ok(waImageRes.status === 200 && waImageRes.headers.get('content-type') === 'image/jpeg', 'servir imagen importada de WhatsApp');

  // 8b. Autores "Tú" / contacto con emojis → cuentas reales
  const chat2 = [
    '[14/03/2024, 9:00:00] Tú: Hola desde mi teléfono',
    '[14/03/2024, 9:01:00] TANIA 💚💛: Hola amor 💚',
    '[14/03/2024, 9:02:00] Tú: <imagen omitida>',
  ].join('\r\n');
  const zip2 = makeZip([{ name: 'WhatsApp Chat with Mi Amor/_chat.txt', data: Buffer.from(chat2, 'utf8') }]);
  const zfd2 = new FormData();
  zfd2.set('file', new File([zip2], 'WhatsApp Chat - Mi Amor 2.zip', { type: 'application/zip' }));
  r = await req('POST', '/api/whatsapp/import', { cookie: cookies.luiso, form: zfd2 });
  ok(r.status === 201 && r.json.import.messages === 3, 'importar ZIP con autores Tú y contacto');
  const importId2 = r.json.import.id;
  r = await req('GET', `/api/whatsapp/messages?importId=${importId2}`, { cookie: cookies.tania });
  const selfMsg = r.json.messages.find((m) => m.body === 'Hola desde mi teléfono');
  const otherMsg = r.json.messages.find((m) => m.body.startsWith('Hola amor'));
  ok(selfMsg && selfMsg.author === 'Luiso' && selfMsg.author_user_id === luiso.id && selfMsg.author_raw === 'Tú',
    'mensajes de "Tú" se asignan a la cuenta que importó');
  ok(otherMsg && otherMsg.author === 'Tania' && otherMsg.author_user_id === tania.id && otherMsg.author_color === tania.color,
    'contacto "TANIA 💚💛" se asigna a la cuenta Tania');
  r = await req('GET', `/api/whatsapp/messages?importId=${importId2}&author=Luiso`, { cookie: cookies.luiso });
  ok(r.status === 200 && r.json.messages.length === 2 && r.json.messages.every((m) => m.author === 'Luiso'),
    'filtrar por nombre de cuenta (Luiso) incluye los mensajes de "Tú"');
  r = await req('GET', `/api/whatsapp/messages?importId=${importId2}&author=Tania`, { cookie: cookies.luiso });
  ok(r.status === 200 && r.json.messages.length === 1 && r.json.messages[0].author === 'Tania',
    'filtrar por nombre de cuenta (Tania) encuentra al contacto con emojis');
  r = await req('GET', `/api/whatsapp/messages?importId=${importId2}&author=Tú`, { cookie: cookies.luiso });
  ok(r.status === 200 && r.json.messages.length === 2, 'filtrar por "Tú" también encuentra los mensajes propios');
  r = await req('DELETE', `/api/whatsapp/imports/${importId2}`, { cookie: cookies.luiso });
  ok(r.status === 200, 'eliminar importación de prueba de autores');

  // 9. Chat interno
  r = await req('POST', '/api/chat', { cookie: cookies.luiso, body: { body: '¿Cenamos juntos?' } });
  ok(r.status === 201 && r.json.message.author === 'Luiso', 'enviar mensaje de chat');
  const chatId = r.json.message.id;
  r = await req('GET', '/api/chat', { cookie: cookies.tania });
  ok(r.status === 200 && r.json.messages.some((m) => m.id === chatId && m.author === 'Luiso'), 'Tania recibe el mensaje en el historial');
  r = await req('POST', '/api/chat', { cookie: cookies.luiso, body: { body: '   ' } });
  ok(r.status === 400, 'rechazar mensaje vacío');

  // 9b. Adjuntos del chat interno
  const chatImgFd = new FormData();
  chatImgFd.set('body', 'Mira qué foto');
  chatImgFd.set('file', new File([PNG], 'foto chat.png', { type: 'image/png' }));
  r = await req('POST', '/api/chat', { cookie: cookies.luiso, form: chatImgFd });
  ok(r.status === 201 && r.json.message.attachment?.type === 'image' && r.json.message.attachment.name === 'foto chat.png', 'enviar foto por el chat');
  const chatImgUrl = r.json.message.attachment.url;
  let chatMediaRes = await fetch(BASE + chatImgUrl, { headers: { Cookie: cookies.tania } });
  ok(chatMediaRes.status === 200 && chatMediaRes.headers.get('content-type') === 'image/png', 'servir foto del chat con sesión');
  chatMediaRes = await fetch(BASE + chatImgUrl);
  ok(chatMediaRes.status === 401, 'foto del chat sin sesión → 401');

  const voiceFd = new FormData();
  voiceFd.set('file', new File([Buffer.from('OggSfake')], 'nota-de-voz.webm', { type: 'audio/webm' }));
  r = await req('POST', '/api/chat', { cookie: cookies.tania, form: voiceFd });
  ok(r.status === 201 && r.json.message.attachment?.type === 'audio' && r.json.message.body === '', 'enviar nota de voz sin texto');
  const audioRes = await fetch(BASE + r.json.message.attachment.url, { headers: { Cookie: cookies.luiso } });
  ok(audioRes.status === 200 && (audioRes.headers.get('content-type') || '').startsWith('audio/webm'), 'servir nota de voz del chat');

  const fileFd = new FormData();
  fileFd.set('body', 'Te paso el documento');
  fileFd.set('file', new File(['%PDF-1.4 fake'], 'documento.pdf', { type: 'application/pdf' }));
  r = await req('POST', '/api/chat', { cookie: cookies.luiso, form: fileFd });
  ok(r.status === 201 && r.json.message.attachment?.type === 'file', 'enviar archivo por el chat');
  const fileRes = await fetch(BASE + r.json.message.attachment.url, { headers: { Cookie: cookies.tania } });
  ok(fileRes.status === 200 && (fileRes.headers.get('content-disposition') || '').startsWith('attachment;'), 'archivo del chat se descarga como adjunto');

  const badChat = new FormData();
  badChat.set('file', new File(['<script>alert(1)</script>'], 'x.html', { type: 'text/html' }));
  r = await req('POST', '/api/chat', { cookie: cookies.luiso, form: badChat });
  ok(r.status === 400, 'rechazar .html en el chat');

  // 9c. Reacciones con emojis
  r = await req('POST', `/api/chat/${chatId}/reactions`, { cookie: cookies.tania, body: { emoji: '❤️' } });
  ok(r.status === 200 && r.json.reactions.length === 1 && r.json.reactions[0].count === 1 && r.json.reactions[0].user_ids[0] === tania.id, 'Tania reacciona con emoji');
  r = await req('GET', '/api/chat', { cookie: cookies.luiso });
  const reacted = r.json.messages.find((m) => m.id === chatId);
  ok(reacted && reacted.reactions[0]?.emoji === '❤️', 'la reacción aparece en el historial del chat');
  r = await req('POST', `/api/chat/${chatId}/reactions`, { cookie: cookies.luiso, body: { emoji: '😂' } });
  ok(r.json.reactions.length === 2, 'dos personas pueden reaccionar al mismo mensaje');
  r = await req('POST', `/api/chat/${chatId}/reactions`, { cookie: cookies.tania, body: { emoji: '❤️' } });
  ok(r.status === 200 && r.json.reactions.length === 1 && r.json.reactions[0].emoji === '😂', 'pulsar de nuevo quita la reacción');
  r = await req('POST', `/api/chat/${chatId}/reactions`, { cookie: cookies.tania, body: { emoji: '<script>' } });
  ok(r.status === 400, 'rechazar reacción no permitida');

  // 10. SSE
  const controller = new AbortController();
  const sseRes = await fetch(BASE + '/api/chat/stream', { headers: { Cookie: cookies.tania }, signal: controller.signal });
  ok(sseRes.status === 200 && (sseRes.headers.get('content-type') || '').includes('text/event-stream'), 'conectar SSE');
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let sseText = decoder.decode((await reader.read()).value);
  const liveMsg = await req('POST', '/api/chat', { cookie: cookies.luiso, body: { body: 'Mensaje en tiempo real' } });
  const readUntil = async (needle) => {
    const deadline = Date.now() + 3000;
    while (!sseText.includes(needle) && Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), new Promise((res) => setTimeout(() => res({ value: null }), 500))]);
      if (chunk.value) sseText += decoder.decode(chunk.value, { stream: true });
    }
    return sseText;
  };
  sseText = await readUntil('Mensaje en tiempo real');
  ok(sseText.includes('event: message') && sseText.includes('Mensaje en tiempo real'), 'SSE entrega el mensaje en tiempo real');
  await req('POST', `/api/chat/${liveMsg.json.message.id}/reactions`, { cookie: cookies.tania, body: { emoji: '🔥' } });
  sseText = await readUntil('event: reaction');
  ok(sseText.includes('event: reaction') && sseText.includes(`"message_id":${liveMsg.json.message.id}`) && sseText.includes('🔥'), 'SSE entrega la reacción en tiempo real');
  controller.abort();

  // 11. Limpieza: borrar importación y recuerdos
  r = await req('DELETE', `/api/whatsapp/imports/${importId}`, { cookie: cookies.luiso });
  ok(r.status === 200, 'eliminar importación de WhatsApp');
  r = await req('GET', `/api/whatsapp/messages?importId=${importId}`, { cookie: cookies.luiso });
  ok(r.json.messages.length === 0, 'mensajes eliminados en cascada');
  r = await req('GET', '/api/memories?q=IMG-20240312', { cookie: cookies.luiso });
  ok(r.json.memories.length === 0, 'media importada eliminada de recuerdos');
  r = await req('DELETE', `/api/memories/${imgId}`, { cookie: cookies.tania });
  ok(r.status === 200, 'eliminar recuerdo con imagen');
  r = await req('DELETE', `/api/memories/${textId}`, { cookie: cookies.tania });
  ok(r.status === 200, 'eliminar recuerdo de texto');

  // 12. Logout
  r = await req('POST', '/api/logout', { cookie: cookies.luiso });
  r = await req('GET', '/api/memories', { cookie: cookies.luiso });
  ok(r.status === 401, 'logout invalida la sesión');

  // 13. SPA fallback
  r = await req('GET', '/');
  ok(r.status === 200 && String(r.json).includes('Nuestro Rincón'), 'sirve index.html en /');
} catch (err) {
  console.error('ERROR EN PRUEBA:', err);
  process.exitCode = 1;
} finally {
  server.kill();
  await new Promise((r) => setTimeout(r, 300));
  if (process.exitCode) console.error('--- LOG SERVIDOR ---\n' + serverLog);
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(process.exitCode ? '\nHubo fallos.' : '\nTodas las pruebas pasaron ✨');
}
