/* Зарядка электромобиля — PWA frontend */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const LAST_STATE_KEY = 'ev_last_state_v1';
  const PENDING_KEY = 'ev_pending_v1';
  const THEME_KEY = 'ev_theme_v1';

  const state = { capacity: 68.8, sessions: [] };
  let pending = loadPending();
  let deferredInstallPrompt = null;

  function loadPending() {
    try {
      const arr = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch { return []; }
  }
  function savePending() {
    try { localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch {}
  }
  function saveLastState() {
    try { localStorage.setItem(LAST_STATE_KEY, JSON.stringify(state)); } catch {}
  }

  /* ---------------- Utils ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function parseNum(v) {
    if (v === '' || v === null || v === undefined) return null;
    const n = Number(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  function fmt(n, digits = 2) {
    if (n === null || n === undefined || !Number.isFinite(n)) return '—';
    return n.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }
  function todayISO() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }
  const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  function parseISO(iso) {
    if (!iso || typeof iso !== 'string') return null;
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d);
  }
  function fmtDateFull(iso) {
    const d = parseISO(iso);
    if (!d) return iso || '—';
    return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
  }
  function dateParts(iso) {
    const d = parseISO(iso);
    if (!d) return { day: '—', mon: '' };
    return { day: String(d.getDate()).padStart(2, '0'), mon: MONTHS_SHORT[d.getMonth()] };
  }
  function fmtShortDate(iso) {
    const d = parseISO(iso);
    if (!d) return '—';
    return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function calc(s) {
    const cap = state.capacity;
    const mb = s.meter_before, ma = s.meter_after, pb = s.pct_before, pa = s.pct_after;
    const has = v => v !== null && v !== undefined && Number.isFinite(+v);
    const meter = has(mb) && has(ma) ? +ma - +mb : null;
    const dPct = has(pb) && has(pa) ? +pa - +pb : null;
    const battery = dPct !== null && cap > 0 ? cap * dPct / 100 : null;
    const loss = meter !== null && battery !== null ? meter - battery : null;
    const lossPct = loss !== null && meter > 0 ? loss / meter * 100 : null;
    const complete = meter !== null && battery !== null;
    const eff = lossPct !== null ? 100 - lossPct : null;
    return { meter, dPct, battery, loss, lossPct, complete, eff };
  }

  function allSessions() {
    const pend = pending.map(p => ({
      id: p.clientId,
      date: p.data.date,
      meter_before: p.data.meter_before,
      meter_after: p.data.meter_after,
      pct_before: p.data.pct_before,
      pct_after: p.data.pct_after,
      note: p.data.note || '',
      _pending: true,
    }));
    return [...state.sessions, ...pend];
  }
  function sortAsc(list) {
    return [...list].sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      const ai = typeof a.id === 'number' ? a.id : 1e15;
      const bi = typeof b.id === 'number' ? b.id : 1e15;
      return ai - bi;
    });
  }
  function completedSessions() {
    return sortAsc(allSessions()).filter(s => calc(s).complete);
  }
  function aggregate() {
    const done = completedSessions();
    let meter = 0, battery = 0, loss = 0;
    done.forEach(s => { const c = calc(s); meter += c.meter; battery += c.battery; loss += c.loss; });
    const lossPct = meter > 0 ? loss / meter * 100 : null;
    const eff = lossPct !== null ? 100 - lossPct : null;
    return { done, count: done.length, meter, battery, loss, lossPct, eff };
  }

  /* ---------------- Toast ---------------- */
  function toast(message, type = 'ok', duration = 3200) {
    const wrap = $('#toasts');
    const el = document.createElement('div');
    el.className = 'toast' + (type === 'error' ? ' error' : type === 'warn' ? ' warn' : '');
    const icons = {
      ok: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
      error: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
      warn: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 9v5M12 17h.01"/></svg>',
    };
    el.innerHTML = (icons[type] || icons.ok) + '<span>' + esc(message) + '</span>';
    wrap.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 320);
    }, duration);
  }

  /* ---------------- API ---------------- */
  async function api(path, options = {}) {
    const controller = new AbortController();
    const timeoutMs = Number(options.timeout) || 8000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    // Относительный URL: работает и в корне, и в подпапке (/charge/)
    const url = String(path).replace(/^\/+/, '');
    let res;
    try {
      res = await fetch(url, {
        headers: { 'Content-Type': 'application/json' },
        ...options,
        signal: controller.signal,
      });
    } catch (e) {
      clearTimeout(timeout);
      const err = new Error(e && e.name === 'AbortError' ? 'Сервер не отвечает' : 'Нет соединения с сервером');
      err.isNetwork = true;
      throw err;
    }
    let data = null;
    try { data = await res.json(); } catch {} finally { clearTimeout(timeout); }
    if (!res.ok) {
      throw new Error((data && data.error) || `Ошибка сервера (${res.status})`);
    }
    return data;
  }

  function loadCachedState() {
    try {
      const cached = JSON.parse(localStorage.getItem(LAST_STATE_KEY) || 'null');
      if (cached && Array.isArray(cached.sessions)) {
        state.capacity = Number(cached.capacity) || 68.8;
        state.sessions = cached.sessions;
        return true;
      }
    } catch {}
    return false;
  }

  async function loadState() {
    try {
      const data = await api('/api/state');
      state.capacity = Number(data.capacity) || 68.8;
      state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
      saveLastState();
    } catch (e) {
      if (!state.sessions.length) loadCachedState();
      if (!e.isNetwork) toast(e.message, 'error');
      else toast('Нет сети — показаны последние сохранённые данные', 'warn');
    }
    renderAll();
    hideSplash();
  }

  async function flushPending() {
    if (!pending.length || !navigator.onLine) return;
    const still = [];
    let sent = 0;
    for (const item of pending) {
      try {
        await api('/api/sessions', { method: 'POST', body: JSON.stringify(item.data) });
        sent++;
      } catch (e) {
        if (e.isNetwork) { still.push(item); }
        else { toast('Отложенная запись не отправлена: ' + e.message, 'error', 5000); }
      }
    }
    pending = still;
    savePending();
    if (sent) {
      await loadState();
      toast(sent === 1 ? 'Отложенная запись отправлена' : `Отправлено отложенных записей: ${sent}`);
    }
  }

  /* ---------------- Rendering ---------------- */
  function hideSplash() {
    if (window.__evSplashTimer) { clearTimeout(window.__evSplashTimer); window.__evSplashTimer = null; }
    const sp = $('#splash');
    if (sp) sp.classList.add('hidden');
  }

  function renderAll() {
    renderKpis();
    renderRecent();
    renderHistory();
    renderSettings();
  }

  function renderKpis() {
    const a = aggregate();
    $('#kpiLossPct').textContent = a.lossPct !== null ? fmt(a.lossPct, 1) + '%' : '—';
  }

  function renderRecent() {
    const box = $('#recentList');
    const list = sortAsc(allSessions()).reverse().slice(0, 5);
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">Пока нет зарядок.<br>Добавьте первую запись.</div>';
      return;
    }
    box.innerHTML = list.map(s => {
      const c = calc(s);
      const p = dateParts(s.date);
      const title = `Счётчик ${fmt(s.meter_before, 0)} → ${s.meter_after != null ? fmt(s.meter_after, 0) : '—'}`;
      const sub = `Заряд ${fmt(s.pct_before, 1)}% → ${s.pct_after != null ? fmt(s.pct_after, 1) + '%' : '—'}` + (s.note ? ` · ${esc(s.note)}` : '');
      let right;
      if (s._pending) right = '<span class="pending-tag">ожидает отправки</span>';
      else if (!c.complete) right = '<em>не завершена</em>';
      else right = `<strong>+${fmt(c.battery, 2)} кВт·ч</strong><em>потери ${fmt(c.loss, 2)} · ${fmt(c.lossPct, 1)}%</em>`;
      return `<div class="recent-item">
        <div class="recent-date"><strong>${p.day}</strong><span>${p.mon}</span></div>
        <div class="recent-info"><strong>${title}</strong><span>${sub}</span></div>
        <div class="recent-right">${right}</div>
      </div>`;
    }).join('');
  }

  const ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/></svg>';

  function renderHistory() {
    const box = $('#historyList');
    const list = sortAsc(allSessions()).reverse();
    const done = list.filter(s => calc(s).complete).length;
    $('#historySub').textContent = list.length
      ? `${list.length} ${plural(list.length, 'запись', 'записи', 'записей')} · ${done} ${plural(done, 'завершённая', 'завершённые', 'завершённых')}`
      : 'Пока нет записей';
    if (!list.length) {
      box.innerHTML = '<div class="card"><div class="empty-state">Здесь появится история зарядок.<br>Добавьте первую на вкладке «Обзор».</div></div>';
      return;
    }
    box.innerHTML = list.map(s => {
      const c = calc(s);
      const dateFull = fmtDateFull(s.date);
      const status = s._pending
        ? '<span class="pill pill-amber h-status">Ожидает отправки</span>'
        : (!c.complete ? '<span class="pill pill-amber h-status">Не завершена</span>' : '');
      const batteryVal = c.complete ? `${fmt(c.battery, 2)}` : '—';
      const lossVal = c.complete ? `${fmt(c.loss, 2)}` : '—';
      const lossSub = c.complete ? `${fmt(c.lossPct, 1)}%` : '—';
      const pctText = `${fmt(s.pct_before, 1)}% → ${s.pct_after != null ? fmt(s.pct_after, 1) + '%' : '—'}`;
      const dPctText = c.dPct !== null ? `${c.dPct >= 0 ? '+' : ''}${fmt(c.dPct, 1)}%` : '—';
      const meterText = c.meter !== null ? fmt(c.meter, 2) : '—';
      const rangeBefore = fmt(s.meter_before, 0);
      const rangeAfter = s.meter_after != null ? fmt(s.meter_after, 0) : '—';
      const actions = (s._pending
        ? `<button class="icon-btn del" type="button" data-del="${esc(s.id)}" title="Удалить" aria-label="Удалить">${ICON_DEL}</button>`
        : `<button class="icon-btn" type="button" data-edit="${s.id}" title="Редактировать" aria-label="Редактировать">${ICON_EDIT}</button>
           <button class="icon-btn del" type="button" data-del="${s.id}" title="Удалить" aria-label="Удалить">${ICON_DEL}</button>`);
      return `<article class="history-card${s._pending ? ' h-pending' : ''}">
        <div class="h-date">
          <strong>${dateFull}</strong>
          <span>${rangeBefore} → ${rangeAfter} кВт·ч</span>
          ${status}
        </div>
        <div class="h-metrics">
          <div class="h-metric"><span>По счётчику</span><strong>${meterText}</strong><small>кВт·ч</small></div>
          <div class="h-metric"><span>В батарею</span><strong class="green">${batteryVal}</strong><small>кВт·ч</small></div>
          <div class="h-metric"><span>Потери</span><strong class="amber">${lossVal}</strong><small>${lossSub}</small></div>
          <div class="h-metric"><span>Заряд</span><strong>${pctText}</strong><small>${dPctText}</small></div>
          ${s.note ? `<div class="h-note">${esc(s.note)}</div>` : ''}
        </div>
        <div class="h-actions">${actions}</div>
      </article>`;
    }).join('');
  }

  function plural(n, one, few, many) {
    const n10 = n % 10, n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return one;
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
    return many;
  }

  /* ---------------- Settings tab ---------------- */
  function renderSettings() {
    const capInput = $('#capInput');
    if (capInput && document.activeElement !== capInput) capInput.value = String(state.capacity);
    $('#footerCap').textContent = `Батарея ${fmt(state.capacity, 1)} кВт·ч`;
    updateThemeButtons();
  }

  function updatePreview(mode) {
    const isAdd = mode === 'add';
    const inPrefix = isAdd ? 'add' : 'edit';
    const outPrefix = isAdd ? 'pv' : 'epv';
    const val = suffix => parseNum($('#' + inPrefix + suffix).value);
    const mb = val('MeterBefore'), ma = val('MeterAfter'), pb = val('PctBefore'), pa = val('PctAfter');
    let meter = null, battery = null, loss = null, lossPct = null;
    if (mb !== null && ma !== null) meter = ma - mb;
    if (pb !== null && pa !== null && state.capacity > 0) battery = state.capacity * (pa - pb) / 100;
    if (meter !== null && battery !== null) {
      loss = meter - battery;
      if (meter > 0) lossPct = loss / meter * 100;
    }
    const mEl = $('#' + outPrefix + 'Meter');
    const bEl = $('#' + outPrefix + 'Battery');
    const lEl = $('#' + outPrefix + 'Loss');
    const pEl = $('#' + outPrefix + 'LossPct');
    mEl.textContent = fmt(meter, 2);
    bEl.textContent = fmt(battery, 2);
    lEl.textContent = fmt(loss, 2);
    pEl.textContent = lossPct !== null ? fmt(lossPct, 1) + '%' : '—';
  }

  /* ---------------- Forms ---------------- */
  function collectForm(prefix) {
    const get = id => $('#' + prefix + id).value.trim();
    return {
      date: get('Date'),
      meter_before: get('MeterBefore'),
      meter_after: get('MeterAfter'),
      pct_before: get('PctBefore'),
      pct_after: get('PctAfter'),
      note: get('Note'),
    };
  }

  function readAndValidate(prefix, requireAfter = true) {
    const data = collectForm(prefix);
    const errors = [];
    const mark = (suffix, bad) => { const el = $('#' + prefix + suffix); if (el) el.classList.toggle('invalid', !!bad); };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date) || !parseISO(data.date)) { errors.push('Укажите корректную дату'); mark('Date', true); } else mark('Date', false);

    const numField = (key, suffix, label, opts = {}) => {
      const { required = false, min, max } = opts;
      const raw = data[key];
      if (raw === '') {
        if (required) { errors.push(`Укажите «${label}»`); mark(suffix, true); }
        else mark(suffix, false);
        data[key] = null;
        return;
      }
      const n = parseNum(raw);
      if (n === null) { errors.push(`«${label}» должно быть числом`); mark(suffix, true); data[key] = null; return; }
      if (min !== undefined && n < min) { errors.push(`«${label}» не может быть меньше ${min}`); mark(suffix, true); data[key] = null; return; }
      if (max !== undefined && n > max) { errors.push(`«${label}» не может быть больше ${max}`); mark(suffix, true); data[key] = null; return; }
      mark(suffix, false);
      data[key] = n;
    };
    numField('meter_before', 'MeterBefore', 'Счётчик до', { required: true, min: 0 });
    numField('meter_after', 'MeterAfter', 'Счётчик после', { required: requireAfter, min: 0 });
    numField('pct_before', 'PctBefore', 'Заряд до', { required: true, min: 0, max: 100 });
    numField('pct_after', 'PctAfter', 'Заряд после', { required: requireAfter, min: 0, max: 100 });
    if (data.note.length > 300) data.note = data.note.slice(0, 300);
    return { data, errors };
  }

  function resetAddForm() {
    const keepDate = $('#addDate').value || todayISO();
    $('#addForm').reset();
    $('#addDate').value = keepDate;
    ['addMeterBefore', 'addMeterAfter', 'addPctBefore', 'addPctAfter', 'addNote', 'addDate'].forEach(id => {
      const el = $('#' + id);
      if (el) el.classList.remove('invalid');
    });
    updatePreview('add');
  }

  async function handleAddSubmit(e) {
    e.preventDefault();
    const { data, errors } = readAndValidate('add', true);
    if (errors.length) { toast(errors[0], 'error'); return; }
    const btn = $('#addSubmit');
    btn.disabled = true;
    const prevHtml = btn.innerHTML;
    btn.innerHTML = 'Сохранение…';
    try {
      const res = await api('/api/sessions', { method: 'POST', body: JSON.stringify(data) });
      state.sessions.push(res.session);
      saveLastState();
      toast('Зарядка сохранена');
      resetAddForm();
      renderAll();
    } catch (err) {
      if (err.isNetwork || !navigator.onLine) {
        const clientId = 'p-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
        pending.push({ clientId, data });
        savePending();
        toast('Нет сети — запись сохранена и отправится позже', 'warn', 4500);
        resetAddForm();
        renderAll();
      } else {
        toast(err.message, 'error');
      }
    } finally {
      btn.disabled = false;
      btn.innerHTML = prevHtml;
    }
  }

  /* ---------------- Edit modal ---------------- */
  const editDialog = $('#editDialog');
  let editingId = null;

  function openEdit(id) {
    const s = state.sessions.find(x => x.id === id);
    if (!s) return;
    editingId = id;
    $('#editId').value = id;
    $('#editDate').value = s.date || '';
    $('#editMeterBefore').value = s.meter_before != null ? s.meter_before : '';
    $('#editMeterAfter').value = s.meter_after != null ? s.meter_after : '';
    $('#editPctBefore').value = s.pct_before != null ? s.pct_before : '';
    $('#editPctAfter').value = s.pct_after != null ? s.pct_after : '';
    $('#editNote').value = s.note || '';
    $('#editSub').textContent = `Запись от ${fmtDateFull(s.date)}`;
    ['editDate', 'editMeterBefore', 'editMeterAfter', 'editPctBefore', 'editPctAfter'].forEach(id => $('#' + id).classList.remove('invalid'));
    updatePreview('edit');
    if (typeof editDialog.showModal === 'function') editDialog.showModal();
    else editDialog.setAttribute('open', '');
  }
  function closeEdit() {
    if (typeof editDialog.close === 'function') editDialog.close();
    else editDialog.removeAttribute('open');
    editingId = null;
  }

  async function handleEditSubmit(e) {
    e.preventDefault();
    if (!editingId) return;
    const { data, errors } = readAndValidate('edit', false);
    if (errors.length) { toast(errors[0], 'error'); return; }
    try {
      const res = await api('/api/sessions/' + editingId, { method: 'PUT', body: JSON.stringify(data) });
      const idx = state.sessions.findIndex(x => x.id === editingId);
      if (idx >= 0) state.sessions[idx] = res.session;
      saveLastState();
      closeEdit();
      renderAll();
      toast('Изменения сохранены');
    } catch (err) {
      toast(err.isNetwork ? 'Нет сети — попробуйте позже' : err.message, 'error');
    }
  }

  async function removeSession(id) {
    if (typeof id === 'string' && id.startsWith('p-')) {
      pending = pending.filter(p => p.clientId !== id);
      savePending();
      renderAll();
      toast('Отложенная запись удалена');
      return;
    }
    const s = state.sessions.find(x => x.id === id);
    if (!s) return;
    if (!confirm(`Удалить зарядку от ${fmtDateFull(s.date)}?`)) return;
    try {
      await api('/api/sessions/' + id, { method: 'DELETE' });
      state.sessions = state.sessions.filter(x => x.id !== id);
      saveLastState();
      renderAll();
      if (editingId === id) closeEdit();
      toast('Запись удалена');
    } catch (err) {
      toast(err.isNetwork ? 'Нет сети — попробуйте позже' : err.message, 'error');
    }
  }

  /* ---------------- Tabs ---------------- */
  function setTab(tab) {
    const valid = ['overview', 'history', 'settings'];
    if (!valid.includes(tab)) tab = 'overview';
    $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + tab));
    $$('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    try { history.replaceState(null, '', '#' + tab); } catch {}
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  /* ---------------- PWA install ---------------- */
  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }
  function isAndroid() { return /Android/i.test(navigator.userAgent); }
  function isIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function installHintText() {
    if (isStandalone()) return 'Приложение уже установлено — вы открываете его в полноэкранном режиме.';
    if (!window.isSecureContext) return 'Для установки откройте сайт по HTTPS-адресу (Tailscale).';
    if (deferredInstallPrompt) return 'Нажмите «Установить приложение» — браузер добавит «Зарядку» на главный экран.';
    if (isIOS()) return 'В Safari: «Поделиться» → «На экран „Домой“».';
    if (isAndroid()) return 'В Chrome: меню ⋮ → «Установить приложение» или «Добавить на главный экран».';
    return 'В меню браузера выберите «Установить приложение».';
  }
  function updateInstallVisibility() {
    const btn = $('#installBtn2');
    const hint = $('#installHint');
    if (btn) {
      btn.classList.toggle('hidden', isStandalone());
      btn.textContent = deferredInstallPrompt ? 'Установить приложение' : 'Как установить';
    }
    if (hint) hint.textContent = installHintText();
  }
  async function doInstall() {
    if (isStandalone()) { toast('Приложение уже установлено'); return; }
    if (!deferredInstallPrompt) {
      toast(installHintText(), 'warn', 6500);
      updateInstallVisibility();
      return;
    }
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    promptEvent.prompt();
    try {
      const choice = await promptEvent.userChoice;
      if (choice && choice.outcome === 'accepted') toast('Приложение устанавливается…');
      else toast('Установку можно запустить из меню браузера', 'warn', 5000);
    } catch {}
    updateInstallVisibility();
  }

  /* ---------------- Theme ---------------- */
  function getEffectiveTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function updateThemeButtons() {
    const theme = getEffectiveTheme();
    $$('#themeSeg .seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.themeChoice === theme);
      btn.setAttribute('aria-pressed', btn.dataset.themeChoice === theme ? 'true' : 'false');
    });
  }
  function applyTheme() {
    const theme = getEffectiveTheme();
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#08110f' : '#0f9d77');
    updateThemeButtons();
  }
  function setTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') return;
    localStorage.setItem(THEME_KEY, theme);
    applyTheme();
  }

  /* ---------------- Events ---------------- */
  function bindEvents() {
    // nav
    $$('.nav-btn').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
    $$('[data-goto]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.goto)));

    // add form
    $('#addForm').addEventListener('submit', handleAddSubmit);
    ['addMeterBefore', 'addMeterAfter', 'addPctBefore', 'addPctAfter'].forEach(id => {
      $('#' + id).addEventListener('input', () => { updatePreview('add'); $('#' + id).classList.remove('invalid'); });
    });
    $('#addDate').addEventListener('input', () => $('#addDate').classList.remove('invalid'));

    // history clicks
    $('#historyList').addEventListener('click', e => {
      const editBtn = e.target.closest('[data-edit]');
      if (editBtn) { openEdit(Number(editBtn.dataset.edit)); return; }
      const delBtn = e.target.closest('[data-del]');
      if (delBtn) {
        const raw = delBtn.dataset.del;
        removeSession(raw.startsWith('p-') ? raw : Number(raw));
      }
    });

    // edit modal
    $('#editForm').addEventListener('submit', handleEditSubmit);
    $('#editClose').addEventListener('click', closeEdit);
    $('#editCancel').addEventListener('click', closeEdit);
    $('#editDelete').addEventListener('click', () => { if (editingId) removeSession(editingId); });
    editDialog.addEventListener('click', e => { if (e.target === editDialog) closeEdit(); });
    ['editMeterBefore', 'editMeterAfter', 'editPctBefore', 'editPctAfter'].forEach(id => {
      $('#' + id).addEventListener('input', () => { updatePreview('edit'); $('#' + id).classList.remove('invalid'); });
    });

    // capacity
    $('#capForm').addEventListener('submit', async e => {
      e.preventDefault();
      const val = parseNum($('#capInput').value);
      if (val === null || val <= 0) { toast('Введите ёмкость больше 0', 'error'); return; }
      try {
        const res = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ capacity: val }) });
        state.capacity = Number(res.capacity) || val;
        saveLastState();
        renderAll();
        toast('Ёмкость батареи сохранена');
      } catch (err) {
        toast(err.isNetwork ? 'Нет сети — попробуйте позже' : err.message, 'error');
      }
    });

    // import backup
    $('#importBtn').addEventListener('click', () => $('#importFile').click());
    $('#importFile').addEventListener('change', async e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        if (!json || !Array.isArray(json.sessions)) throw new Error('В файле нет массива sessions');
        if (!confirm(`Импортировать ${json.sessions.length} записей? Все текущие данные будут заменены.`)) return;
        const res = await api('/api/import', { method: 'POST', body: JSON.stringify(json) });
        state.capacity = Number(res.capacity) || state.capacity;
        state.sessions = Array.isArray(res.sessions) ? res.sessions : [];
        saveLastState();
        renderAll();
        toast('Данные восстановлены из копии');
      } catch (err) {
        toast('Ошибка импорта: ' + err.message, 'error', 5000);
      }
    });

    // install
    const installBtn = $('#installBtn2');
    if (installBtn) installBtn.addEventListener('click', doInstall);
    window.addEventListener('beforeinstallprompt', e => {
      e.preventDefault();
      deferredInstallPrompt = e;
      updateInstallVisibility();
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      updateInstallVisibility();
      toast('Приложение установлено');
    });

    // theme
    $$('#themeSeg .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => setTheme(btn.dataset.themeChoice));
    });
    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (!localStorage.getItem(THEME_KEY)) applyTheme();
      });
    }

    // online / offline
    window.addEventListener('online', () => {
      toast('Соединение восстановлено');
      flushPending();
    });
    window.addEventListener('offline', () => toast('Нет сети — доступны последние данные', 'warn'));

    // shortcuts
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && editDialog.hasAttribute('open')) closeEdit();
    });
  }

  /* ---------------- Init ---------------- */
  function init() {
    applyTheme();
    const d = todayISO();
    const addDate = $('#addDate');
    if (addDate && !addDate.value) addDate.value = d;

    bindEvents();
    // open tab from hash
    let hash = (location.hash || '').replace('#', '');
    if (hash === 'data') hash = 'settings';
    if (hash === 'add') {
      setTab('overview');
      setTimeout(() => { const el = $('#addMeterBefore'); if (el) el.focus(); }, 350);
    } else if (['overview', 'history', 'settings'].includes(hash)) {
      setTab(hash);
    } else {
      setTab('overview');
    }

    updatePreview('add');
    updateInstallVisibility();

    // Сначала показываем сохранённые данные — приложение открывается мгновенно,
    // даже если сеть медленная или недоступна.
    loadCachedState();
    renderAll();
    hideSplash();

    loadState().then(() => {
      if (navigator.onLine) flushPending();
      if (pending.length) renderAll();
    });

    if ('serviceWorker' in navigator && window.isSecureContext) {
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        // после обновления service worker перезагружаем страницу один раз,
        // чтобы не смешивать старую и новую версии файлов
        if (hadController) location.reload();
      });
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
          .then(reg => reg.update().catch(() => {}))
          .catch(() => {});
      });
    }
    if (window.matchMedia) {
      const mq = window.matchMedia('(display-mode: standalone)');
      mq.addEventListener?.('change', updateInstallVisibility);
    }
  }

  function safeInit() {
    try { init(); } catch (e) { console.error(e); hideSplash(); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', safeInit);
  else safeInit();
})();
