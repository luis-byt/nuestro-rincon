const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  user: null,
  users: [],
  selectedUserId: null,
  memories: [],
  filterType: '',
  search: '',
  newType: 'text',
  editingId: null,
  imports: [],
  activeImportId: null,
  waBefore: null,
  chatBefore: null,
  chatStream: null,
  chatFile: null,
  chatPreviewUrl: null,
  chatSending: false,
  reactMessageId: null,
  recorder: null,
  recStream: null,
  recChunks: [],
  recTimer: null,
  recAutoStop: null,
  recStartedAt: 0,
  recCancel: false,
  recStarting: false,
};

async function api(url, options = {}) {
  const opts = { credentials: 'same-origin', ...options };
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Algo salió mal');
  return data;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
}

function fmtTime(iso) {
  return String(iso || '').slice(11, 16);
}

function fmtDay(iso) {
  return String(iso || '').slice(0, 10);
}

function avatar(name, color) {
  return `<span class="avatar-dot" style="background:${esc(color || '#7c5cbf')}">${esc((name || '?')[0].toUpperCase())}</span>`;
}

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

// ---------- Acceso ----------
function renderAccountPicker() {
  const picker = $('#account-picker');
  picker.innerHTML = state.users.map((u) => `
    <button type="button" class="account-btn" data-uid="${u.id}">
      ${avatar(u.name, u.color)}
      <span><strong>${esc(u.name)}</strong><br><small class="muted">Entrar con mi clave</small></span>
    </button>
  `).join('');
  picker.hidden = state.users.length === 0;
  $('#setup-hint').hidden = state.users.length > 0;
  $('#login-form').hidden = true;

  $$('.account-btn', picker).forEach((btn) => btn.addEventListener('click', () => {
    state.selectedUserId = Number(btn.dataset.uid);
    const user = state.users.find((u) => u.id === state.selectedUserId);
    $('#selected-name').textContent = user.name;
    $('#password').value = '';
    $('#login-error').textContent = '';
    picker.hidden = true;
    $('#login-form').hidden = false;
    $('#password').focus();
  }));
}

$('#change-account').addEventListener('click', () => {
  $('#login-form').hidden = true;
  $('#account-picker').hidden = false;
  $('#password').value = '';
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    const { user } = await api('/api/login', {
      method: 'POST',
      body: { userId: state.selectedUserId, password: $('#password').value },
    });
    $('#password').value = '';
    enterApp(user);
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

$('#logout-btn').addEventListener('click', async () => {
  stopChatRecording(true);
  clearChatAttachment();
  hideEmojiPicker();
  try { await api('/api/logout', { method: 'POST' }); } catch {}
  state.chatStream?.close();
  state.chatStream = null;
  state.user = null;
  $('#app').hidden = true;
  $('#login').hidden = false;
  const { users } = await api('/api/me');
  state.users = users;
  renderAccountPicker();
});

function enterApp(user) {
  state.user = user;
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#user-badge').innerHTML = `${avatar(user.name, user.color)} <span>${esc(user.name)}</span>`;
  applyTabMode($('.tab.active')?.dataset.tab || 'memories');
  loadMemories();
  loadImports();
  loadChat(true);
  connectChatStream();
}

// ---------- Pestañas ----------
function applyTabMode(tabName) {
  $('#app').classList.toggle('chat-mode', tabName === 'chat');
  $('#app').classList.toggle('wa-mode', tabName === 'whatsapp');
}

$$('.tab').forEach((tab) => tab.addEventListener('click', () => {
  $$('.tab').forEach((t) => t.classList.toggle('active', t === tab));
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab.dataset.tab}`));
  const tabName = tab.dataset.tab;
  applyTabMode(tabName);
  hideEmojiPicker();
  if (tabName === 'chat') scrollToBottom($('#chat-messages'));
  if (tabName === 'whatsapp') scrollToBottom($('#wa-messages'));
}));

function scrollToBottom(el) {
  requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
}

// ---------- Recuerdos ----------
async function loadMemories() {
  const params = new URLSearchParams();
  if (state.filterType) params.set('type', state.filterType);
  if (state.search) params.set('q', state.search);
  try {
    const { memories } = await api(`/api/memories?${params}`);
    state.memories = memories;
    renderMemories();
  } catch (err) { toast(err.message); }
}

function mediaMarkup(m) {
  if (!m.media_url) return '';
  if (m.type === 'image') {
    return `<div class="memory-media"><img src="${esc(m.media_url)}" alt="${esc(m.title || m.original_name || '')}"
      data-view-src="${esc(m.media_url)}" data-view-type="image" data-view-title="${esc(m.title || m.original_name || '')}"></div>`;
  }
  if (m.type === 'video') {
    return `<div class="memory-media"><video controls preload="metadata" src="${esc(m.media_url)}"></video></div>`;
  }
  if (m.type === 'audio') {
    return `<div class="memory-media"><audio controls preload="metadata" src="${esc(m.media_url)}"></audio></div>`;
  }
  return `<a class="memory-file" href="${esc(m.media_url)}" target="_blank">▤ ${esc(m.original_name || 'Descargar archivo')}</a>`;
}

function renderMemories() {
  const grid = $('#memory-grid');
  grid.innerHTML = state.memories.map((m) => {
    const showTitle = m.title && m.title !== m.original_name;
    const hasContent = showTitle || m.body || m.tags;
    return `
    <article class="memory-card" data-id="${m.id}">
      ${mediaMarkup(m)}
      ${hasContent ? `<div class="memory-content">
        ${showTitle ? `<h3>${esc(m.title)}</h3>` : ''}
        ${m.body ? `<div class="memory-text">${esc(m.body)}</div>` : ''}
        ${m.tags ? `<div class="tags">${esc(m.tags).split(',').map((t) => `#${t.trim()}`).join(' ')}</div>` : ''}
      </div>` : ''}
      <div class="memory-meta">
        <span>${esc(fmtDate(m.memory_date || m.created_at))}${m.author_name ? ` · ${esc(m.author_name)}` : ''}</span>
        <span class="memory-actions">
          <button class="icon-btn" data-action="edit" title="Editar">✎</button>
          <button class="icon-btn" data-action="delete" title="Eliminar">🗑</button>
        </span>
      </div>
    </article>
  `;
  }).join('');
  $('#memory-empty').hidden = state.memories.length > 0;
}

$('#memory-search').addEventListener('input', debounce((e) => {
  state.search = e.target.value.trim();
  loadMemories();
}, 250));

$$('#memory-filters .chip').forEach((chip) => chip.addEventListener('click', () => {
  $$('#memory-filters .chip').forEach((c) => c.classList.toggle('active', c === chip));
  state.filterType = chip.dataset.type;
  loadMemories();
}));

const memoryDialog = $('#memory-dialog');
const memoryForm = $('#memory-form');

function setNewType(type) {
  state.newType = type;
  $$('#memory-type-picker .chip').forEach((c) => c.classList.toggle('active', c.dataset.newType === type));
  $('#memory-file-wrap').hidden = type === 'text';
  $('#memory-file').required = false;
}

function openMemoryDialog(memory = null) {
  memoryForm.reset();
  $('#memory-error').textContent = '';
  state.editingId = memory?.id || null;
  $('#memory-dialog-title').textContent = memory ? 'Editar recuerdo' : 'Nuevo recuerdo';
  $('#memory-type-picker').hidden = Boolean(memory);
  $('#memory-file-wrap').hidden = true;
  if (memory) {
    $('#memory-title').value = memory.title || '';
    $('#memory-body').value = memory.body || '';
    $('#memory-tags').value = memory.tags || '';
    $('#memory-date').value = (memory.memory_date || '').slice(0, 10);
  } else {
    setNewType('text');
  }
  memoryDialog.showModal();
}

$('#new-memory-btn').addEventListener('click', () => openMemoryDialog());
$('#memory-cancel').addEventListener('click', () => memoryDialog.close());
$$('#memory-type-picker .chip').forEach((chip) => chip.addEventListener('click', () => setNewType(chip.dataset.newType)));

memoryForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#memory-error').textContent = '';
  const btn = $('button[type="submit"]', memoryForm);
  btn.disabled = true;
  try {
    const payload = {
      title: $('#memory-title').value.trim(),
      body: $('#memory-body').value.trim(),
      tags: $('#memory-tags').value.trim(),
      memoryDate: $('#memory-date').value,
    };
    if (state.editingId) {
      await api(`/api/memories/${state.editingId}`, { method: 'PATCH', body: payload });
      toast('Recuerdo actualizado');
    } else {
      const fd = new FormData();
      fd.set('type', state.newType);
      for (const [k, v] of Object.entries(payload)) fd.set(k, v);
      const file = $('#memory-file').files[0];
      if (file && state.newType !== 'text') fd.set('file', file);
      await api('/api/memories', { method: 'POST', body: fd });
      toast('Recuerdo guardado ♡');
    }
    memoryDialog.close();
    loadMemories();
  } catch (err) {
    $('#memory-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('#memory-grid').addEventListener('click', async (e) => {
  const view = e.target.closest('[data-view-src]');
  if (view) return openViewer(view.dataset.viewSrc, view.dataset.viewType, view.dataset.viewTitle);

  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const id = Number(btn.closest('.memory-card').dataset.id);
  const memory = state.memories.find((m) => m.id === id);
  if (!memory) return;

  if (btn.dataset.action === 'edit') return openMemoryDialog(memory);
  if (btn.dataset.action === 'delete') {
    if (!confirm('¿Eliminar este recuerdo? No se podrá recuperar.')) return;
    try {
      await api(`/api/memories/${id}`, { method: 'DELETE' });
      toast('Recuerdo eliminado');
      loadMemories();
    } catch (err) { toast(err.message); }
  }
});

const viewer = $('#viewer');
function openViewer(src, type, title = '') {
  const content = $('#viewer-content');
  content.innerHTML = type === 'image'
    ? `<img src="${esc(src)}" alt="${esc(title)}">`
    : `<video controls autoplay src="${esc(src)}"></video>`;
  const link = document.createElement('a');
  link.href = src;
  link.target = '_blank';
  link.textContent = 'Abrir archivo original ↗';
  link.style.display = 'inline-block';
  link.style.marginTop = '10px';
  content.appendChild(link);
  viewer.showModal();
}
$('#viewer-close').addEventListener('click', () => viewer.close());
viewer.addEventListener('click', (e) => { if (e.target === viewer) viewer.close(); });

// ---------- WhatsApp ----------
const dropzone = $('#wa-dropzone');

function pickWaFile(file) {
  if (!file) return;
  if (!/\.zip$/i.test(file.name)) return toast('Selecciona un archivo .zip');
  importZip(file);
}

$('#wa-file').addEventListener('change', (e) => {
  pickWaFile(e.target.files[0]);
  e.target.value = '';
});
dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  pickWaFile(e.dataTransfer.files[0]);
});

async function importZip(file) {
  const status = $('#wa-status');
  status.textContent = 'Importando chat y archivos multimedia... esto puede tardar un momento';
  const fd = new FormData();
  fd.set('file', file);
  try {
    const { import: result } = await api('/api/whatsapp/import', { method: 'POST', body: fd });
    status.textContent = '';
    toast(`Chat importado: ${result.messages} mensajes y ${result.media} archivos`);
    state.activeImportId = result.id;
    await loadImports();
  } catch (err) {
    status.textContent = '';
    toast(err.message);
  }
}

async function loadImports() {
  try {
    const { imports } = await api('/api/whatsapp/imports');
    state.imports = imports;
    const hasImports = imports.length > 0;
    $('#wa-upload-card').hidden = hasImports;
    $('#wa-imports-wrap').hidden = !hasImports;
    if (!hasImports) {
      state.activeImportId = null;
      state.waBefore = null;
      $('#wa-imports').innerHTML = '';
      $('#wa-messages').innerHTML = '';
      $('#wa-more').hidden = true;
      $('#wa-search').value = '';
      $('#wa-author').value = '';
      $('#wa-status').textContent = '';
      return;
    }
    if (!imports.some((i) => i.id === state.activeImportId)) {
      state.activeImportId = imports[0]?.id || null;
    }
    $('#wa-imports').innerHTML = imports.map((i) => `
      <div class="import-pill ${i.id === state.activeImportId ? 'active' : ''}" data-id="${i.id}">
        <span>💬 ${esc(i.label)}</span>
        <small>${i.message_count} mensajes · ${i.media_count} archivos</small>
        <button class="icon-btn" data-delete="${i.id}" title="Eliminar importación" aria-label="Eliminar importación ${esc(i.label)}">✕</button>
      </div>
    `).join('');
    if (state.activeImportId) await loadWaMessages(true);
  } catch (err) { toast(err.message); }
}

$('#wa-imports').addEventListener('click', async (e) => {
  const del = e.target.closest('[data-delete]');
  if (del) {
    e.stopPropagation();
    if (!confirm('¿Eliminar esta importación y todos sus mensajes y archivos?')) return;
    try {
      await api(`/api/whatsapp/imports/${del.dataset.delete}`, { method: 'DELETE' });
      toast('Importación eliminada');
      loadImports();
    } catch (err) { toast(err.message); }
    return;
  }
  const pill = e.target.closest('.import-pill');
  if (!pill) return;
  state.activeImportId = Number(pill.dataset.id);
  $$('.import-pill').forEach((p) => p.classList.toggle('active', p === pill));
  loadWaMessages(true);
});

$('#wa-search').addEventListener('input', debounce(() => loadWaMessages(true), 250));
$('#wa-author').addEventListener('input', debounce(() => loadWaMessages(true), 250));
$('#wa-more').addEventListener('click', () => loadWaMessages(false));

function mediaBubbleMarkup(media) {
  if (!media) return '';
  return chatAttachmentMarkup({
    type: media.type,
    url: media.url,
    name: media.original_name || media.title || 'Archivo',
    size: media.size || 0,
  });
}

// Marcadores de multimedia que WhatsApp deja en el texto cuando el archivo no
// viene en la exportación (p. ej. "<imagen omitida>" o "<Media omitted>").
const WA_OMIT_RE = /<\s*(?:imagen|image|photo|foto|v[ií]deo|video|audio|mensaje de voz|nota de voz|voice message|sticker|figurita|documento|document|archivo|file|gif|animaci[oó]n|multimedia|media|mensaje de [aá]lbum|album message)\s+(?:omitid[oa]s?|omitted)\s*>|<\s*mensaje de [aá]lbum\s*>/gi;
const WA_OMIT_ICONS = {
  image: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10" r="1.5"/><path d="m21 15-5-5L5 19"/></svg>',
  video: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="m16 10 5-3v10l-5-3z"/></svg>',
  voice: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><path d="M12 18v3"/></svg>',
  audio: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4"/><path d="M8 7v10"/><path d="M12 4v16"/><path d="M16 7v10"/><path d="M20 10v4"/></svg>',
  sticker: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.2a4.6 4.6 0 0 0 7 0"/><circle cx="9" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1" fill="currentColor" stroke="none"/></svg>',
  album: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="14" height="12" rx="2.5"/><path d="m21 15-3.5-3.5-2.5 2.5"/><circle cx="11" cy="11" r="1" fill="currentColor" stroke="none"/><path d="M3 16V5.5A2.5 2.5 0 0 1 5.5 3H16"/></svg>',
  gif: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z" fill="currentColor" stroke="none"/></svg>',
  file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6"/><path d="M9 17h4"/></svg>',
  media: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m10 8.5 5 3.5-5 3.5z" fill="currentColor" stroke="none"/></svg>',
};
const WA_OMIT_LABELS = {
  image: 'Imagen omitida',
  video: 'Vídeo omitido',
  voice: 'Nota de voz omitida',
  audio: 'Audio omitido',
  sticker: 'Sticker omitido',
  album: 'Álbum omitido',
  gif: 'GIF omitido',
  file: 'Documento omitido',
  media: 'Multimedia omitida',
};

function waOmittedKind(token) {
  const t = token.toLowerCase();
  if (t.includes('album') || t.includes('álbum')) return 'album';
  if (t.includes('sticker') || t.includes('figurita')) return 'sticker';
  if (t.includes('voz') || t.includes('voice')) return 'voice';
  if (t.includes('audio')) return 'audio';
  if (t.includes('video') || t.includes('vídeo')) return 'video';
  if (t.includes('imagen') || t.includes('image') || t.includes('photo') || t.includes('foto')) return 'image';
  if (t.includes('gif') || t.includes('animaci')) return 'gif';
  if (t.includes('documento') || t.includes('document') || t.includes('archivo') || t.includes('file')) return 'file';
  return 'media';
}

function waOmittedMarkup(token) {
  const kind = waOmittedKind(token);
  const label = WA_OMIT_LABELS[kind];
  const detail = 'No vino en la exportación';
  return `<div class="wa-omitted wa-omitted-${kind}" role="note" aria-label="${esc(label)}. ${esc(detail)}.">
    <span class="wa-omitted-icon" aria-hidden="true">${WA_OMIT_ICONS[kind]}</span>
    <span class="wa-omitted-text"><strong>${esc(label)}</strong><small>${esc(detail)}</small></span>
  </div>`;
}

function waBodyMarkup(body) {
  let text = String(body || '');
  let forwarded = false;
  const fwd = text.match(/^\s*\[Reenviado\]\s*/i);
  if (fwd) { forwarded = true; text = text.slice(fwd[0].length); }
  const parts = [];
  let last = 0;
  WA_OMIT_RE.lastIndex = 0;
  let match;
  while ((match = WA_OMIT_RE.exec(text)) !== null) {
    const before = text.slice(last, match.index).trim();
    if (before) parts.push(`<div class="msg-body">${esc(before)}</div>`);
    parts.push(waOmittedMarkup(match[0]));
    last = match.index + match[0].length;
  }
  const rest = text.slice(last).trim();
  if (rest) parts.push(`<div class="msg-body">${esc(rest)}</div>`);
  if (!forwarded && parts.length === 0) return '';
  return (forwarded ? '<span class="msg-forwarded">↪ Reenviado</span>' : '') + parts.join('');
}

async function loadWaMessages(reset) {
  if (!state.activeImportId) return;
  const params = new URLSearchParams({ importId: state.activeImportId, limit: 80 });
  const q = $('#wa-search').value.trim();
  const author = $('#wa-author').value.trim();
  if (q) params.set('q', q);
  if (author) params.set('author', author);
  if (!reset && state.waBefore) params.set('before', state.waBefore);

  try {
    const { messages } = await api(`/api/whatsapp/messages?${params}`);
    const log = $('#wa-messages');
    const prevHeight = log.scrollHeight;
    if (reset) { log.innerHTML = ''; state.waBefore = null; }
    let lastDay = null;
    const html = messages.map((m) => {
      const day = fmtDay(m.message_date);
      const sep = day !== lastDay ? `<div class="day-sep"><span>${esc(fmtDate(day))}</span></div>` : '';
      lastDay = day;
      if (!m.author && !m.body && !m.media) return '';
      if (!m.author) return `${sep}<div class="system-msg">${esc(m.body)}</div>`;
      const mine = m.author_user_id != null
        ? m.author_user_id === state.user.id
        : m.author === state.user.name;
      const authorColor = m.author_color
        || state.users.find((u) => u.name === m.author)?.color
        || '';
      return `${sep}
        <div class="msg-row ${mine ? 'mine' : 'theirs'}">
          <span class="msg-author" style="color:${esc(authorColor)}">${esc(m.author)}</span>
          <div class="msg-bubble">
            ${waBodyMarkup(m.body)}
            ${mediaBubbleMarkup(m.media)}
            <span class="msg-time">${esc(fmtTime(m.message_date))}</span>
          </div>
        </div>`;
    }).join('');
    if (reset && !html.trim()) {
      log.innerHTML = `<p class="empty-state wa-no-results">${q || author
        ? 'No hay mensajes que coincidan con la búsqueda.'
        : 'Este chat no tiene mensajes para mostrar.'}</p>`;
    } else {
      log.insertAdjacentHTML('afterbegin', html);
      if (reset) scrollToBottom(log);
      else log.scrollTop += log.scrollHeight - prevHeight;
    }
    state.waBefore = messages.length ? messages[0].id : state.waBefore;
    $('#wa-more').hidden = messages.length < 80 || Boolean(q) || Boolean(author);
  } catch (err) { toast(err.message); }
}

$('#wa-messages').addEventListener('click', (e) => {
  const view = e.target.closest('[data-view-src]');
  if (view) openViewer(view.dataset.viewSrc, view.dataset.viewType, view.dataset.viewTitle);
});

// ---------- Chat interno ----------
const CHAT_EMOJIS = ['❤️', '😂', '😍', '🥰', '😘', '🥹', '😮', '👍', '👏', '🔥', '🙏', '😢'];
const chatLog = $('#chat-messages');
const chatInput = $('#chat-input');
const chatSendBtn = $('#chat-send-btn');
const chatFileInput = $('#chat-file');
const chatAttachBtn = $('#chat-attach-btn');
const chatMicBtn = $('#chat-mic-btn');
const chatPreview = $('#chat-attachment-preview');
const chatRecording = $('#chat-recording');
const emojiPicker = $('#emoji-picker');
const seenChatIds = new Set();
let reactionBusy = false;

emojiPicker.innerHTML = CHAT_EMOJIS.map((emoji) => `
  <button type="button" role="menuitem" data-pick-emoji="${esc(emoji)}" aria-label="Reaccionar con ${esc(emoji)}">${esc(emoji)}</button>
`).join('');

function fmtClock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '').slice(11, 16);
  return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

function localDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '').slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1).replace('.', ',')} ${units[i]}`;
}

function fileExtensionLabel(name) {
  const parts = String(name || '').split('.');
  if (parts.length < 2) return 'Archivo';
  return parts.pop().toUpperCase().slice(0, 6) || 'Archivo';
}

function chatAttachmentMarkup(a) {
  if (!a) return '';
  const name = esc(a.name || 'Archivo');
  if (a.type === 'image') {
    return `<div class="chat-attachment chat-image"><img src="${esc(a.url)}" alt="${name}" loading="lazy"
      data-view-src="${esc(a.url)}" data-view-type="image" data-view-title="${name}"></div>`;
  }
  if (a.type === 'audio') {
    const label = /^(nota-de-voz|ptt-|aud-)/i.test(a.name || '') ? 'Nota de voz' : (a.name || 'Audio');
    return `<div class="chat-attachment chat-audio">
      <div class="chat-audio-label">🎙 ${esc(label)}</div>
      <audio controls preload="metadata" src="${esc(a.url)}"></audio>
    </div>`;
  }
  if (a.type === 'video') {
    return `<div class="chat-attachment chat-video"><video controls preload="metadata" src="${esc(a.url)}"></video></div>`;
  }
  return `<a class="chat-attachment chat-file-card" href="${esc(a.url)}" download="${name}" title="Descargar ${name}">
    <span class="chat-file-icon" aria-hidden="true">▤</span>
    <span class="chat-file-info"><strong>${name}</strong><small>${esc(fileExtensionLabel(a.name))} · ${esc(fmtBytes(a.size))}</small></span>
    <span class="chat-file-dl" aria-hidden="true">↓</span>
  </a>`;
}

function reactionsMarkup(reactions) {
  return (reactions || []).map((r) => {
    const mine = (r.user_ids || []).includes(state.user?.id);
    const label = `${r.emoji} ${r.count}`;
    return `<button type="button" class="reaction-pill${mine ? ' mine' : ''}" data-reaction-toggle
      data-emoji="${esc(r.emoji)}" aria-pressed="${mine}" aria-label="Reacción ${esc(label)}${mine ? ', la tuya' : ''}"
      title="${mine ? 'Quitar tu reacción' : 'Reaccionar con ' + esc(r.emoji)}">${esc(r.emoji)}<span class="reaction-count">${r.count}</span></button>`;
  }).join('');
}

function chatBubbleMarkup(m) {
  const mine = m.user_id === state.user.id;
  return `<div class="msg-row ${mine ? 'mine' : 'theirs'}" data-message-id="${m.id}" data-day="${esc(localDay(m.created_at))}">
    <span class="msg-author" style="color:${esc(m.color || '')}">${esc(m.author)}</span>
    <div class="msg-line">
      <div class="msg-bubble">
        ${m.body ? `<div class="msg-body">${esc(m.body)}</div>` : ''}
        ${chatAttachmentMarkup(m.attachment)}
        <span class="msg-time">${esc(fmtClock(m.created_at))}</span>
      </div>
      <button type="button" class="react-open-btn" data-react-open title="Reaccionar" aria-label="Reaccionar a este mensaje" aria-haspopup="menu" aria-expanded="false">☺</button>
    </div>
    <div class="msg-reactions" data-reactions>${reactionsMarkup(m.reactions)}</div>
  </div>`;
}

function renderChatMessages(messages) {
  let lastDay = null;
  return messages.map((m) => {
    const day = localDay(m.created_at);
    const sep = day !== lastDay ? `<div class="day-sep"><span>${esc(fmtDate(day))}</span></div>` : '';
    lastDay = day;
    return sep + chatBubbleMarkup(m);
  }).join('');
}

function applyChatReactions(messageId, reactions) {
  const row = chatLog.querySelector(`.msg-row[data-message-id="${Number(messageId)}"]`);
  if (!row) return;
  const box = row.querySelector('[data-reactions]');
  if (box) box.innerHTML = reactionsMarkup(reactions);
}

function hideEmojiPicker() {
  if (emojiPicker.hidden) return;
  emojiPicker.hidden = true;
  state.reactMessageId = null;
  chatLog.querySelector('.react-open-btn[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
}

function openEmojiPicker(btn) {
  const row = btn.closest('.msg-row');
  if (!row) return;
  const id = Number(row.dataset.messageId);
  if (state.reactMessageId === id && !emojiPicker.hidden) {
    hideEmojiPicker();
    return;
  }
  chatLog.querySelector('.react-open-btn[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
  state.reactMessageId = id;
  emojiPicker.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  const rect = btn.getBoundingClientRect();
  const pw = emojiPicker.offsetWidth;
  const ph = emojiPicker.offsetHeight;
  const margin = 8;
  let left = rect.left + rect.width / 2 - pw / 2;
  left = Math.min(Math.max(margin, left), window.innerWidth - pw - margin);
  let top = rect.top - ph - 8;
  if (top < margin) top = rect.bottom + 8;
  if (top + ph > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - ph - margin);
  emojiPicker.style.left = `${Math.round(left)}px`;
  emojiPicker.style.top = `${Math.round(top)}px`;
}

async function toggleChatReaction(messageId, emoji) {
  if (reactionBusy) return;
  reactionBusy = true;
  try {
    const { reactions } = await api(`/api/chat/${messageId}/reactions`, { method: 'POST', body: { emoji } });
    applyChatReactions(messageId, reactions);
  } catch (err) {
    toast(err.message);
  } finally {
    reactionBusy = false;
  }
}

emojiPicker.addEventListener('click', (e) => {
  const pick = e.target.closest('[data-pick-emoji]');
  if (!pick || !state.reactMessageId) return;
  const messageId = state.reactMessageId;
  hideEmojiPicker();
  toggleChatReaction(messageId, pick.dataset.pickEmoji);
});

document.addEventListener('click', (e) => {
  if (emojiPicker.hidden) return;
  if (e.target.closest('#emoji-picker') || e.target.closest('[data-react-open]')) return;
  hideEmojiPicker();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideEmojiPicker(); });
chatLog.addEventListener('scroll', hideEmojiPicker, { passive: true });
window.addEventListener('resize', hideEmojiPicker);

chatLog.addEventListener('click', (e) => {
  const view = e.target.closest('[data-view-src]');
  if (view) {
    hideEmojiPicker();
    openViewer(view.dataset.viewSrc, view.dataset.viewType, view.dataset.viewTitle);
    return;
  }
  const open = e.target.closest('[data-react-open]');
  if (open) {
    openEmojiPicker(open);
    return;
  }
  const pill = e.target.closest('[data-reaction-toggle]');
  if (pill) {
    const row = pill.closest('.msg-row');
    if (row) toggleChatReaction(Number(row.dataset.messageId), pill.dataset.emoji);
  }
});

$('#chat-more').addEventListener('click', () => loadChat(false));

async function loadChat(reset) {
  const params = new URLSearchParams({ limit: 60 });
  if (!reset && state.chatBefore) params.set('before', state.chatBefore);
  try {
    if (reset) {
      chatLog.innerHTML = '';
      state.chatBefore = null;
      seenChatIds.clear();
      hideEmojiPicker();
    }
    const { messages } = await api(`/api/chat?${params}`);
    const fresh = messages.filter((m) => !seenChatIds.has(m.id));
    fresh.forEach((m) => seenChatIds.add(m.id));
    // Insertamos al principio: si mientras cargaba llegó algo por SSE, se queda al final.
    chatLog.insertAdjacentHTML('afterbegin', renderChatMessages(fresh));
    if (reset) scrollToBottom(chatLog);
    state.chatBefore = messages.length ? messages[0].id : state.chatBefore;
    $('#chat-more').hidden = messages.length < 60;
  } catch (err) { toast(err.message); }
}

function appendChatMessage(m) {
  if (seenChatIds.has(m.id)) return;
  seenChatIds.add(m.id);
  const nearBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 140;
  const lastRow = chatLog.lastElementChild?.classList.contains('msg-row') ? chatLog.lastElementChild : null;
  const day = localDay(m.created_at);
  let html = '';
  if (!lastRow || lastRow.dataset.day !== day) {
    html += `<div class="day-sep"><span>${esc(fmtDate(day))}</span></div>`;
  }
  html += chatBubbleMarkup(m);
  chatLog.insertAdjacentHTML('beforeend', html);
  if (nearBottom || m.user_id === state.user.id) scrollToBottom(chatLog);
}

function connectChatStream() {
  state.chatStream?.close();
  const es = new EventSource('/api/chat/stream');
  es.addEventListener('message', (e) => {
    try { appendChatMessage(JSON.parse(e.data)); } catch {}
  });
  es.addEventListener('reaction', (e) => {
    try {
      const data = JSON.parse(e.data);
      applyChatReactions(data.message_id, data.reactions);
    } catch {}
  });
  state.chatStream = es;
}

// ---------- Composer, adjuntos y notas de voz ----------
function autoGrowChatInput() {
  chatInput.style.height = 'auto';
  const height = Math.min(chatInput.scrollHeight, 132);
  chatInput.style.height = `${height}px`;
  chatInput.style.overflowY = chatInput.scrollHeight > 132 ? 'auto' : 'hidden';
}

function updateChatComposer() {
  const busyRecording = Boolean(state.recorder || state.recStarting);
  chatAttachBtn.disabled = busyRecording;
  chatMicBtn.disabled = Boolean(state.recStarting);
  chatMicBtn.classList.toggle('recording', Boolean(state.recorder));
  chatMicBtn.title = state.recorder ? 'Detener grabación' : 'Grabar nota de voz';
  chatMicBtn.setAttribute('aria-label', chatMicBtn.title);
  chatSendBtn.disabled = busyRecording || state.chatSending || (!chatInput.value.trim() && !state.chatFile);
}

function clearChatAttachment() {
  if (state.chatPreviewUrl) URL.revokeObjectURL(state.chatPreviewUrl);
  state.chatPreviewUrl = null;
  state.chatFile = null;
  chatFileInput.value = '';
  chatPreview.hidden = true;
  chatPreview.innerHTML = '';
  updateChatComposer();
}

function setChatAttachment(file) {
  if (!file) return;
  if (state.chatPreviewUrl) URL.revokeObjectURL(state.chatPreviewUrl);
  state.chatPreviewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
  state.chatFile = file;

  const isImage = file.type.startsWith('image/');
  const isAudio = file.type.startsWith('audio/');
  const isVideo = file.type.startsWith('video/');
  const thumb = isImage
    ? `<img class="chat-preview-thumb" src="${state.chatPreviewUrl}" alt="">`
    : `<span class="chat-preview-icon" aria-hidden="true">${isAudio ? '🎙' : isVideo ? '🎬' : '▤'}</span>`;
  const kind = isImage ? 'Foto' : isAudio ? (/^nota-de-voz/i.test(file.name) ? 'Nota de voz' : 'Audio') : isVideo ? 'Vídeo' : fileExtensionLabel(file.name);
  chatPreview.innerHTML = `${thumb}
    <div class="chat-preview-info"><strong>${esc(file.name)}</strong><small>${esc(kind)} · ${esc(fmtBytes(file.size))}</small></div>
    <button type="button" class="chat-preview-remove" id="chat-preview-remove" title="Quitar adjunto" aria-label="Quitar adjunto">✕</button>`;
  chatPreview.hidden = false;
  updateChatComposer();
}

chatPreview.addEventListener('click', (e) => {
  if (e.target.closest('#chat-preview-remove')) clearChatAttachment();
});

chatAttachBtn.addEventListener('click', () => {
  if (state.recorder || state.recStarting) return;
  chatFileInput.click();
});

chatFileInput.addEventListener('change', () => {
  const file = chatFileInput.files[0];
  chatFileInput.value = '';
  if (file) setChatAttachment(file);
});

chatInput.addEventListener('input', () => {
  autoGrowChatInput();
  updateChatComposer();
});

chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !window.matchMedia('(pointer: coarse)').matches) {
    e.preventDefault();
    $('#chat-form').requestSubmit();
  }
});

function pickRecorderMime() {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  return candidates.find((mime) => MediaRecorder.isTypeSupported?.(mime)) || '';
}

function audioExtensionFor(mime) {
  if (/mp4/i.test(mime)) return 'm4a';
  if (/ogg/i.test(mime)) return 'ogg';
  if (/wav/i.test(mime)) return 'wav';
  return 'webm';
}

async function startChatRecording() {
  if (state.recorder || state.recStarting) return;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('Tu navegador no permite grabar audio aquí');
    return;
  }
  state.recStarting = true;
  updateChatComposer();
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!state.user || !$('#app').offsetParent) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const mime = pickRecorderMime();
    let recorder;
    try {
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      toast('No se pudo iniciar la grabación');
      return;
    }
    state.recStream = stream;
    state.recorder = recorder;
    state.recChunks = [];
    state.recCancel = false;
    state.recStartedAt = Date.now();
    recorder.addEventListener('dataavailable', (e) => {
      if (e.data && e.data.size) state.recChunks.push(e.data);
    });
    recorder.addEventListener('stop', () => finishChatRecording(recorder));
    recorder.start();
    chatRecording.hidden = false;
    $('#chat-recording-time').textContent = 'Grabando 0:00';
    state.recTimer = setInterval(() => {
      const total = Math.floor((Date.now() - state.recStartedAt) / 1000);
      $('#chat-recording-time').textContent = `Grabando ${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
    }, 250);
    state.recAutoStop = setTimeout(() => stopChatRecording(false), 5 * 60 * 1000);
  } catch (err) {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
    toast(denied ? 'Permiso de micrófono denegado' : 'No se pudo acceder al micrófono');
  } finally {
    state.recStarting = false;
    updateChatComposer();
  }
}

function finishChatRecording(recorder) {
  if (state.recorder !== recorder) return;
  clearInterval(state.recTimer);
  clearTimeout(state.recAutoStop);
  state.recTimer = null;
  state.recAutoStop = null;
  state.recStream?.getTracks().forEach((t) => t.stop());
  const chunks = state.recChunks;
  const mime = String(recorder.mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm';
  const cancelled = state.recCancel;
  state.recorder = null;
  state.recStream = null;
  state.recChunks = [];
  state.recCancel = false;
  chatRecording.hidden = true;

  if (!cancelled && chunks.length) {
    const blob = new Blob(chunks, { type: mime });
    if (blob.size > 0) {
      const now = new Date();
      const stamp = `${String(now.getDate()).padStart(2, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
      const file = new File([blob], `nota-de-voz-${stamp}.${audioExtensionFor(mime)}`, { type: mime });
      setChatAttachment(file);
    }
  }
  updateChatComposer();
}

function stopChatRecording(cancelled = false) {
  const recorder = state.recorder;
  if (!recorder) return;
  state.recCancel = cancelled;
  if (recorder.state === 'inactive') {
    finishChatRecording(recorder);
    return;
  }
  try {
    recorder.stop();
  } catch {
    finishChatRecording(recorder);
  }
}

chatMicBtn.addEventListener('click', () => {
  if (state.recorder) stopChatRecording(false);
  else startChatRecording();
});
$('#chat-record-cancel').addEventListener('click', () => stopChatRecording(true));
$('#chat-record-stop').addEventListener('click', () => stopChatRecording(false));

$('#chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (state.recorder) {
    toast('Detén la grabación antes de enviar');
    return;
  }
  const body = chatInput.value.trim();
  const file = state.chatFile;
  if (!body && !file) return;
  chatSendBtn.disabled = true;
  state.chatSending = true;
  try {
    const fd = new FormData();
    fd.set('body', body);
    if (file) fd.set('file', file, file.name);
    const { message } = await api('/api/chat', { method: 'POST', body: fd });
    chatInput.value = '';
    autoGrowChatInput();
    clearChatAttachment();
    appendChatMessage(message);
    if (!window.matchMedia('(pointer: coarse)').matches) chatInput.focus();
  } catch (err) {
    toast(err.message);
  } finally {
    state.chatSending = false;
    updateChatComposer();
  }
});

autoGrowChatInput();
updateChatComposer();

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ---------- Inicio ----------
(async () => {
  try {
    const { user, users } = await api('/api/me');
    state.users = users;
    if (user) enterApp(user);
    else renderAccountPicker();
  } catch (err) {
    toast(err.message);
  }
})();
