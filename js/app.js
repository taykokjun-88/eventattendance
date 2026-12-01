import { AttendanceStore } from './store.js';
import {
  parseAttendeeFile,
  exportToCsv,
  exportToExcel,
  downloadTemplateCsv
} from './importExport.js';

const SCHEMA_SQL_SNIPPET = `create table if not exists public.attendees (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  company text default '',
  category text not null default 'Pre-Registered',
  email text default '',
  phone text default '',
  ticket_code text default '',
  seat text default '',
  notes text default '',
  checked_in boolean not null default false,
  checked_in_at timestamptz,
  checked_in_by text default '',
  is_walk_in boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table public.attendees to anon, authenticated;

alter table public.attendees enable row level security;
create policy "Allow staff all" on public.attendees
  for all to anon, authenticated using (true) with check (true);

alter publication supabase_realtime add table public.attendees;`;

const store = new AttendanceStore();

const uiState = {
  search: '',
  statusFilter: 'all', // 'all' | 'pending' | 'checked'
  categoryFilter: 'all',
  sortBy: 'pending_first',
  pendingImportRows: []
};

const $ = (id) => document.getElementById(id);

const els = {
  // Views
  loginView: $('loginView'),
  dashboardView: $('dashboardView'),

  // Login screen
  loginSyncBadge: $('loginSyncBadge'),
  loginSyncText: $('loginSyncText'),
  loginForm: $('loginForm'),
  loginEmail: $('loginEmail'),
  loginPassword: $('loginPassword'),
  loginError: $('loginError'),
  btnLoginSubmit: $('btnLoginSubmit'),
  loginDemoHint: $('loginDemoHint'),
  btnLoginSettings: $('btnLoginSettings'),

  // Topbar
  eventTitle: $('eventTitle'),
  editTitleBtn: $('editTitleBtn'),
  syncStatusBadge: $('syncStatusBadge'),
  syncStatusText: $('syncStatusText'),
  staffNameDisplay: $('staffNameDisplay'),
  btnSignOut: $('btnSignOut'),

  // Stats
  statTotal: $('statTotal'),
  statWalkInSub: $('statWalkInSub'),
  statChecked: $('statChecked'),
  statRecentSub: $('statRecentSub'),
  statPending: $('statPending'),
  statRate: $('statRate'),
  progressFill: $('progressFill'),
  categoryMiniStats: $('categoryMiniStats'),

  // Toolbar
  searchInput: $('searchInput'),
  clearSearchBtn: $('clearSearchBtn'),
  sortSelect: $('sortSelect'),
  tabCountAll: $('tabCountAll'),
  tabCountPending: $('tabCountPending'),
  tabCountChecked: $('tabCountChecked'),
  categoryFilterBar: $('categoryFilterBar'),

  // List
  listSummary: $('listSummary'),
  attendeeList: $('attendeeList'),
  emptyState: $('emptyState'),
  emptyTitle: $('emptyTitle'),
  emptyDesc: $('emptyDesc'),
  emptyClearBtn: $('emptyClearBtn'),
  emptyWalkInBtn: $('emptyWalkInBtn'),

  // Actions
  btnWalkIn: $('btnWalkIn'),
  btnImport: $('btnImport'),
  btnExportMenu: $('btnExportMenu'),
  exportDropdown: $('exportDropdown'),
  btnExportXlsx: $('btnExportXlsx'),
  btnExportCsv: $('btnExportCsv'),
  btnSettings: $('btnSettings'),

  // Attendee modal
  attendeeModal: $('attendeeModal'),
  attendeeModalTitle: $('attendeeModalTitle'),
  attendeeForm: $('attendeeForm'),
  fieldId: $('fieldId'),
  fieldTicketCode: $('fieldTicketCode'),
  fieldName: $('fieldName'),
  fieldCompany: $('fieldCompany'),
  fieldCategory: $('fieldCategory'),
  fieldPhone: $('fieldPhone'),
  fieldEmail: $('fieldEmail'),
  fieldSeat: $('fieldSeat'),
  fieldNotes: $('fieldNotes'),
  fieldCheckInNow: $('fieldCheckInNow'),
  walkInCheckRow: $('walkInCheckRow'),
  btnDeleteAttendee: $('btnDeleteAttendee'),
  btnSubmitAttendee: $('btnSubmitAttendee'),

  // Import modal
  importModal: $('importModal'),
  btnDownloadTemplate: $('btnDownloadTemplate'),
  dropZone: $('dropZone'),
  importFileInput: $('importFileInput'),
  importError: $('importError'),
  importPreviewSection: $('importPreviewSection'),
  importPreviewSummary: $('importPreviewSummary'),
  importPreviewBody: $('importPreviewBody'),
  btnConfirmImport: $('btnConfirmImport'),

  // Settings modal
  settingsModal: $('settingsModal'),
  cfgSupabaseUrl: $('cfgSupabaseUrl'),
  cfgSupabaseKey: $('cfgSupabaseKey'),
  cfgStatusMsg: $('cfgStatusMsg'),
  btnConnectSupabase: $('btnConnectSupabase'),
  btnDisconnectSupabase: $('btnDisconnectSupabase'),
  sqlPreview: $('sqlPreview'),
  btnCopySql: $('btnCopySql'),
  prefSoundToggle: $('prefSoundToggle'),
  resetDemoRow: $('resetDemoRow'),
  btnResetDemo: $('btnResetDemo'),

  toastContainer: $('toastContainer')
};

// Subtle Web Audio chime for check-in confirmation
let audioCtx = null;
function playCheckInSound(checked) {
  if (!store.meta.soundEnabled) return;
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!audioCtx) audioCtx = new AudioContextClass();
    if (audioCtx.state === 'suspended') audioCtx.resume();

    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    if (checked) {
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.exponentialRampToValueAtTime(990, now + 0.08);
    } else {
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(300, now + 0.08);
    }
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.17);
  } catch {
    // ignore
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function highlightMatch(text, query) {
  const safe = escapeHtml(text);
  if (!query) return safe;
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return safe.replace(new RegExp(`(${escapedQuery})`, 'gi'), '<mark class="hl">$1</mark>');
  } catch {
    return safe;
  }
}

function getCategoryBadgeClass(cat) {
  const norm = String(cat || '').toLowerCase();
  if (norm.includes('vip')) return 'badge-vip';
  if (norm.includes('speak')) return 'badge-speaker';
  if (norm.includes('media')) return 'badge-media';
  if (norm.includes('staff')) return 'badge-staff';
  if (norm.includes('walk')) return 'badge-walkin';
  if (norm.includes('pre') || norm.includes('general')) return 'badge-general';
  return 'badge-custom';
}

function formatTimeShort(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return '';
  }
}

function showToast(message, options = {}) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  const span = document.createElement('span');
  span.textContent = message;
  toast.appendChild(span);

  if (options.undoLabel && typeof options.onUndo === 'function') {
    const btn = document.createElement('button');
    btn.className = 'toast-undo';
    btn.textContent = options.undoLabel;
    btn.addEventListener('click', () => {
      options.onUndo();
      toast.remove();
    });
    toast.appendChild(btn);
  }

  while (els.toastContainer.children.length >= 2) {
    els.toastContainer.firstChild.remove();
  }
  els.toastContainer.appendChild(toast);

  setTimeout(() => toast.remove(), options.duration || 4500);
}

// Filtering & Sorting (Exact Student ID match always floats to the top!)
function getFilteredAttendees() {
  const q = uiState.search.trim().toLowerCase();
  const list = store.attendees.filter((a) => {
    if (uiState.statusFilter === 'checked' && !a.checked_in) return false;
    if (uiState.statusFilter === 'pending' && a.checked_in) return false;
    if (uiState.categoryFilter !== 'all' && (a.category || 'Pre-Registered') !== uiState.categoryFilter) {
      return false;
    }
    if (!q) return true;
    const hay = [
      a.ticket_code,
      a.name,
      a.company,
      a.phone,
      a.email,
      a.seat,
      a.category,
      a.notes
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });

  list.sort((a, b) => {
    // Priority 1: If searching, exact Student ID match comes first, then startsWith Student ID
    if (q) {
      const idA = (a.ticket_code || '').toLowerCase();
      const idB = (b.ticket_code || '').toLowerCase();
      const exactA = idA === q ? 2 : idA.startsWith(q) ? 1 : 0;
      const exactB = idB === q ? 2 : idB.startsWith(q) ? 1 : 0;
      if (exactB !== exactA) return exactB - exactA;
    }

    switch (uiState.sortBy) {
      case 'student_id':
        return (a.ticket_code || '').localeCompare(b.ticket_code || '', 'en', { numeric: true });
      case 'name_asc':
        return (a.name || '').localeCompare(b.name || '', 'en');
      case 'recent_checkin': {
        const ta = a.checked_in_at ? Date.parse(a.checked_in_at) : 0;
        const tb = b.checked_in_at ? Date.parse(b.checked_in_at) : 0;
        if (tb !== ta) return tb - ta;
        return (a.name || '').localeCompare(b.name || '', 'en');
      }
      case 'pending_first':
      default: {
        if (a.checked_in !== b.checked_in) return a.checked_in ? 1 : -1;
        return (a.ticket_code || a.name || '').localeCompare(b.ticket_code || b.name || '', 'en', { numeric: true });
      }
    }
  });

  return list;
}

// Render Functions
function renderSyncBadge(badgeEl, textEl) {
  badgeEl.classList.remove('sync-live', 'sync-local', 'sync-error');
  if (store.mode === 'supabase' && store.connectionStatus === 'connected') {
    badgeEl.classList.add('sync-live');
    textEl.textContent = 'Supabase Live Sync';
  } else if (store.connectionStatus === 'connecting') {
    badgeEl.classList.add('sync-local');
    textEl.textContent = 'Connecting to Supabase...';
  } else if (store.connectionStatus === 'error') {
    badgeEl.classList.add('sync-error');
    textEl.textContent = 'Sync Error · Click to fix';
  } else {
    badgeEl.classList.add('sync-local');
    textEl.textContent = 'Local Demo Mode';
  }
}

function renderAuthView() {
  const isLoggedIn = Boolean(store.user);
  els.loginView.classList.toggle('hidden', isLoggedIn);
  els.dashboardView.classList.toggle('hidden', !isLoggedIn);

  renderSyncBadge(els.loginSyncBadge, els.loginSyncText);
  els.loginDemoHint.classList.toggle('hidden', store.mode !== 'local');
}

function renderMetaAndStatus() {
  els.eventTitle.textContent = store.meta.eventName;
  document.title = `${store.meta.eventName} · Check-In`;
  els.staffNameDisplay.textContent = store.getStaffDisplayName();
  els.prefSoundToggle.checked = store.meta.soundEnabled;

  renderSyncBadge(els.syncStatusBadge, els.syncStatusText);
  els.resetDemoRow.classList.toggle('hidden', store.mode !== 'local');
  els.btnDisconnectSupabase.classList.toggle('hidden', store.mode !== 'supabase');
}

function renderStatsAndCategories() {
  const all = store.attendees;
  const total = all.length;
  const checked = all.filter((a) => a.checked_in).length;
  const pending = total - checked;
  const walkIns = all.filter((a) => a.is_walk_in).length;
  const rate = total > 0 ? Math.round((checked / total) * 100) : 0;

  els.statTotal.textContent = total;
  els.statWalkInSub.textContent = `Includes ${walkIns} walk-in${walkIns === 1 ? '' : 's'}`;
  els.statChecked.textContent = checked;
  els.statPending.textContent = pending;
  els.statRate.textContent = `${rate}%`;
  els.progressFill.style.width = `${rate}%`;

  const latestChecked = all
    .filter((a) => a.checked_in && a.checked_in_at)
    .sort((a, b) => Date.parse(b.checked_in_at) - Date.parse(a.checked_in_at))[0];

  if (latestChecked) {
    els.statRecentSub.textContent = `Latest: ${latestChecked.name} (${formatTimeShort(latestChecked.checked_in_at)})`;
  } else {
    els.statRecentSub.textContent = 'Waiting for first check-in';
  }

  els.tabCountAll.textContent = total;
  els.tabCountPending.textContent = pending;
  els.tabCountChecked.textContent = checked;

  const catMap = new Map();
  for (const a of all) {
    const c = a.category || 'Pre-Registered';
    if (!catMap.has(c)) catMap.set(c, { total: 0, checked: 0 });
    const entry = catMap.get(c);
    entry.total++;
    if (a.checked_in) entry.checked++;
  }

  if (uiState.categoryFilter !== 'all' && !catMap.has(uiState.categoryFilter)) {
    uiState.categoryFilter = 'all';
  }

  const sortedCats = [...catMap.entries()].sort((a, b) => b[1].total - a[1].total);
  els.categoryMiniStats.innerHTML = sortedCats
    .slice(0, 6)
    .map(
      ([cat, stat]) =>
        `<span class="mini-stat-pill">${escapeHtml(cat)} ${stat.checked}/${stat.total}</span>`
    )
    .join('');

  els.categoryFilterBar.innerHTML = [
    `<button class="cat-chip ${uiState.categoryFilter === 'all' ? 'active' : ''}" data-cat="all">
      All Categories <span class="cat-chip-count">${total}</span>
    </button>`,
    ...sortedCats.map(
      ([cat, stat]) =>
        `<button class="cat-chip ${uiState.categoryFilter === cat ? 'active' : ''}" data-cat="${escapeHtml(cat)}">
          ${escapeHtml(cat)} <span class="cat-chip-count">${stat.checked}/${stat.total}</span>
        </button>`
    )
  ].join('');
}

function renderList() {
  const filtered = getFilteredAttendees();
  const q = uiState.search.trim();

  els.listSummary.textContent =
    filtered.length === store.attendees.length
      ? `Showing ${filtered.length} attendee${filtered.length === 1 ? '' : 's'}`
      : `Showing ${filtered.length} of ${store.attendees.length} attendees`;

  if (filtered.length === 0) {
    els.attendeeList.innerHTML = '';
    els.emptyState.classList.remove('hidden');
    if (store.attendees.length === 0) {
      els.emptyTitle.textContent = 'No attendees loaded yet';
      els.emptyDesc.textContent = 'Click "Upload List" above to import your CSV / Excel sheet, or register a walk-in.';
      els.emptyClearBtn.classList.add('hidden');
    } else {
      els.emptyTitle.textContent = q ? `No match for "${q}"` : 'No attendees match the current filters';
      els.emptyDesc.textContent = 'Try another Student ID or name, or register this person as a walk-in.';
      els.emptyClearBtn.classList.remove('hidden');
    }
    return;
  }

  els.emptyState.classList.add('hidden');

  const html = filtered
    .map((a) => {
      const badgeCls = getCategoryBadgeClass(a.category);
      const checkedCls = a.checked_in ? 'is-checked' : '';
      const btnCls = a.checked_in ? 'checked' : 'unchecked';
      const btnContent = a.checked_in
        ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg><span>Checked In</span>`
        : `<span>Check In</span>`;

      const metaParts = [];
      if (a.company) metaParts.push(`<span class="meta-item">${highlightMatch(a.company, q)}</span>`);
      if (a.seat) metaParts.push(`<span class="meta-item">Seat: <strong>${highlightMatch(a.seat, q)}</strong></span>`);

      const contactParts = [];
      if (a.phone) contactParts.push(`<span>${highlightMatch(a.phone, q)}</span>`);
      if (a.email) contactParts.push(`<span>${highlightMatch(a.email, q)}</span>`);

      const checkStamp = a.checked_in
        ? `<div class="checkin-stamp">
             <span>✓ Checked in ${formatTimeShort(a.checked_in_at)}</span>
             ${a.checked_in_by ? `<span>· by ${escapeHtml(a.checked_in_by)}</span>` : ''}
           </div>`
        : '';

      return `
        <div class="attendee-row ${checkedCls}" data-id="${escapeHtml(a.id)}">
          <div class="attendee-primary">
            <div class="name-line">
              ${a.ticket_code ? `<span class="student-id-pill">${highlightMatch(a.ticket_code, q)}</span>` : ''}
              <span class="attendee-name">${highlightMatch(a.name, q)}</span>
              <span class="badge ${badgeCls}">${escapeHtml(a.category || 'Pre-Registered')}</span>
              ${a.is_walk_in ? '<span class="walkin-tag">Walk-in</span>' : ''}
            </div>
            ${metaParts.length ? `<div class="meta-line">${metaParts.join('')}</div>` : ''}
            ${a.notes ? `<div class="notes-line">Note: ${highlightMatch(a.notes, q)}</div>` : ''}
          </div>

          <div class="attendee-secondary">
            ${checkStamp}
            ${contactParts.length ? `<div>${contactParts.join(' · ')}</div>` : ''}
          </div>

          <div class="attendee-actions">
            <button type="button" class="row-edit-btn" data-action="edit" data-id="${escapeHtml(a.id)}" title="Edit attendee" aria-label="Edit ${escapeHtml(a.name)}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M12 20h9"></path>
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
              </svg>
            </button>
            <button type="button" class="btn-checkin ${btnCls}" data-action="toggle" data-id="${escapeHtml(a.id)}">
              ${btnContent}
            </button>
          </div>
        </div>
      `;
    })
    .join('');

  els.attendeeList.innerHTML = html;
}

function renderAll() {
  renderAuthView();
  if (!store.user) return;
  renderMetaAndStatus();
  renderStatsAndCategories();
  renderList();
}

// Modal helpers
function openModal(modalEl) {
  modalEl.classList.remove('hidden');
}

function closeModal(modalEl) {
  modalEl.classList.add('hidden');
}

function openWalkInModal(prefillQuery = '') {
  els.attendeeModalTitle.textContent = 'Walk-in Registration';
  els.fieldId.value = '';
  // If prefill looks like an ID (has digits), put in Student ID; otherwise put in Name
  const looksLikeId = /\d/.test(prefillQuery);
  els.fieldTicketCode.value = looksLikeId ? prefillQuery : '';
  els.fieldName.value = looksLikeId ? '' : prefillQuery;
  els.fieldCompany.value = '';
  els.fieldCategory.value = 'Walk-in';
  els.fieldPhone.value = '';
  els.fieldEmail.value = '';
  els.fieldSeat.value = '';
  els.fieldNotes.value = '';
  els.fieldCheckInNow.checked = true;
  els.walkInCheckRow.classList.remove('hidden');
  els.btnDeleteAttendee.classList.add('hidden');
  els.btnSubmitAttendee.textContent = 'Save & Check In';
  openModal(els.attendeeModal);
  setTimeout(() => (looksLikeId ? els.fieldName : els.fieldTicketCode).focus(), 50);
}

function openEditModal(id) {
  const person = store.attendees.find((a) => a.id === id);
  if (!person) return;
  els.attendeeModalTitle.textContent = 'Edit Attendee';
  els.fieldId.value = person.id;
  els.fieldTicketCode.value = person.ticket_code || '';
  els.fieldName.value = person.name || '';
  els.fieldCompany.value = person.company || '';
  els.fieldCategory.value = person.category || 'Pre-Registered';
  els.fieldPhone.value = person.phone || '';
  els.fieldEmail.value = person.email || '';
  els.fieldSeat.value = person.seat || '';
  els.fieldNotes.value = person.notes || '';
  els.walkInCheckRow.classList.add('hidden');
  els.btnDeleteAttendee.classList.remove('hidden');
  els.btnSubmitAttendee.textContent = 'Save Changes';
  openModal(els.attendeeModal);
  setTimeout(() => els.fieldName.focus(), 50);
}

function openSettingsModal() {
  els.cfgSupabaseUrl.value = store.config.supabaseUrl || '';
  els.cfgSupabaseKey.value = store.config.supabaseAnonKey || '';
  els.sqlPreview.textContent = SCHEMA_SQL_SNIPPET;
  els.cfgStatusMsg.classList.add('hidden');
  if (store.connectionError) {
    els.cfgStatusMsg.textContent = store.connectionError;
    els.cfgStatusMsg.className = 'alert-error';
  }
  openModal(els.settingsModal);
}

// Actions
async function handleToggleCheckIn(id) {
  try {
    const updated = await store.toggleCheckIn(id);
    if (!updated) return;
    playCheckInSound(updated.checked_in);
    const idLabel = updated.ticket_code ? ` (${updated.ticket_code})` : '';
    const msg = updated.checked_in
      ? `✓ Checked in: ${updated.name}${idLabel}`
      : `Undid check-in: ${updated.name}${idLabel}`;
    showToast(msg, {
      undoLabel: 'Undo',
      onUndo: () => {
        store.toggleCheckIn(id, !updated.checked_in).catch((e) => showToast('Undo failed: ' + e.message));
      }
    });
  } catch (err) {
    showToast('Action failed: ' + err.message);
  }
}

async function handleImportFile(file) {
  if (!file) return;
  els.importError.classList.add('hidden');
  try {
    const { attendees } = await parseAttendeeFile(file);
    uiState.pendingImportRows = attendees;
    els.importPreviewSummary.textContent = `Parsed ${attendees.length} attendees (showing first 8 rows)`;
    els.importPreviewBody.innerHTML = attendees
      .slice(0, 8)
      .map(
        (r) => `
        <tr>
          <td><code>${escapeHtml(r.ticket_code || '—')}</code></td>
          <td><strong>${escapeHtml(r.name)}</strong></td>
          <td>${escapeHtml(r.company)}</td>
          <td>${escapeHtml(r.category)}</td>
          <td>${escapeHtml(r.phone)}</td>
        </tr>`
      )
      .join('');
    els.importPreviewSection.classList.remove('hidden');
    els.btnConfirmImport.disabled = false;
  } catch (err) {
    uiState.pendingImportRows = [];
    els.importPreviewSection.classList.add('hidden');
    els.btnConfirmImport.disabled = true;
    els.importError.textContent = err.message || 'Failed to parse file.';
    els.importError.classList.remove('hidden');
  }
}

function bindEvents() {
  // Login Form
  els.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.loginError.classList.add('hidden');
    els.btnLoginSubmit.disabled = true;
    els.btnLoginSubmit.textContent = 'Signing in...';

    const res = await store.signIn(els.loginEmail.value, els.loginPassword.value);
    els.btnLoginSubmit.disabled = false;
    els.btnLoginSubmit.textContent = 'Sign In to Check-In Desk';

    if (!res.ok) {
      els.loginError.textContent = res.error || 'Sign in failed.';
      els.loginError.classList.remove('hidden');
    } else {
      els.loginPassword.value = '';
      showToast(`Signed in as ${store.getStaffDisplayName()}`);
      setTimeout(() => els.searchInput.focus(), 100);
    }
  });

  els.btnLoginSettings.addEventListener('click', openSettingsModal);
  els.loginSyncBadge.addEventListener('click', openSettingsModal);

  els.btnSignOut.addEventListener('click', async () => {
    await store.signOut();
    showToast('Signed out');
  });

  // Search
  els.searchInput.addEventListener('input', (e) => {
    uiState.search = e.target.value;
    els.clearSearchBtn.classList.toggle('hidden', !uiState.search);
    renderList();
  });

  els.clearSearchBtn.addEventListener('click', () => {
    uiState.search = '';
    els.searchInput.value = '';
    els.clearSearchBtn.classList.add('hidden');
    els.searchInput.focus();
    renderList();
  });

  // Status tabs
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      uiState.statusFilter = btn.dataset.status;
      renderList();
    });
  });

  // Sort
  els.sortSelect.addEventListener('change', (e) => {
    uiState.sortBy = e.target.value;
    renderList();
  });

  // Category filter
  els.categoryFilterBar.addEventListener('click', (e) => {
    const chip = e.target.closest('.cat-chip');
    if (!chip) return;
    uiState.categoryFilter = chip.dataset.cat;
    renderStatsAndCategories();
    renderList();
  });

  // Attendee list actions
  els.attendeeList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const { action, id } = btn.dataset;
    if (action === 'toggle') {
      handleToggleCheckIn(id);
    } else if (action === 'edit') {
      openEditModal(id);
    }
  });

  // Empty state
  els.emptyClearBtn.addEventListener('click', () => {
    uiState.search = '';
    uiState.statusFilter = 'all';
    uiState.categoryFilter = 'all';
    els.searchInput.value = '';
    els.clearSearchBtn.classList.add('hidden');
    document.querySelectorAll('.seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.status === 'all');
    });
    renderAll();
  });

  els.emptyWalkInBtn.addEventListener('click', () => openWalkInModal(uiState.search.trim()));

  // Topbar actions
  els.btnWalkIn.addEventListener('click', () => openWalkInModal(''));

  const renameEvent = () => {
    const next = prompt('Enter event title:', store.meta.eventName);
    if (next && next.trim()) {
      store.saveMeta({ eventName: next.trim() });
    }
  };
  els.eventTitle.addEventListener('click', renameEvent);
  els.editTitleBtn.addEventListener('click', renameEvent);

  els.syncStatusBadge.addEventListener('click', openSettingsModal);
  els.btnSettings.addEventListener('click', openSettingsModal);

  // Export dropdown
  els.btnExportMenu.addEventListener('click', (e) => {
    e.stopPropagation();
    els.exportDropdown.classList.toggle('hidden');
  });
  document.addEventListener('click', () => els.exportDropdown.classList.add('hidden'));

  els.btnExportXlsx.addEventListener('click', () => {
    exportToExcel(store.attendees, store.meta.eventName);
    showToast('Exported Excel (.xlsx) attendance report');
  });

  els.btnExportCsv.addEventListener('click', () => {
    exportToCsv(store.attendees, store.meta.eventName);
    showToast('Exported CSV attendance report');
  });

  // Walk-in / Edit form
  els.fieldCheckInNow.addEventListener('change', () => {
    if (!els.fieldId.value) {
      els.btnSubmitAttendee.textContent = els.fieldCheckInNow.checked ? 'Save & Check In' : 'Save Only';
    }
  });

  els.attendeeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = els.fieldId.value;
    const payload = {
      ticket_code: els.fieldTicketCode.value,
      name: els.fieldName.value,
      company: els.fieldCompany.value,
      category: els.fieldCategory.value || 'Walk-in',
      phone: els.fieldPhone.value,
      email: els.fieldEmail.value,
      seat: els.fieldSeat.value,
      notes: els.fieldNotes.value
    };

    try {
      els.btnSubmitAttendee.disabled = true;
      if (id) {
        await store.updateAttendee(id, payload);
        showToast(`Updated: ${payload.name}`);
      } else {
        const created = await store.addAttendee({
          ...payload,
          checked_in: els.fieldCheckInNow.checked,
          is_walk_in: true
        });
        if (created.checked_in) playCheckInSound(true);
        showToast(created.checked_in ? `✓ Registered & checked in: ${created.name}` : `Added: ${created.name}`);
      }
      closeModal(els.attendeeModal);
    } catch (err) {
      showToast('Save failed: ' + err.message);
    } finally {
      els.btnSubmitAttendee.disabled = false;
    }
  });

  els.btnDeleteAttendee.addEventListener('click', async () => {
    const id = els.fieldId.value;
    if (!id) return;
    if (!confirm('Are you sure you want to delete this attendee?')) return;
    try {
      await store.deleteAttendee(id);
      closeModal(els.attendeeModal);
      showToast('Attendee deleted');
    } catch (err) {
      showToast('Delete failed: ' + err.message);
    }
  });

  // Import modal
  els.btnImport.addEventListener('click', () => {
    uiState.pendingImportRows = [];
    els.importFileInput.value = '';
    els.importError.classList.add('hidden');
    els.importPreviewSection.classList.add('hidden');
    els.btnConfirmImport.disabled = true;
    openModal(els.importModal);
  });

  els.btnDownloadTemplate.addEventListener('click', () => {
    downloadTemplateCsv();
    showToast('Downloaded CSV template');
  });

  els.importFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleImportFile(file);
  });

  els.dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.dropZone.classList.add('dragover');
  });
  els.dropZone.addEventListener('dragleave', () => els.dropZone.classList.remove('dragover'));
  els.dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    els.dropZone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleImportFile(file);
  });

  els.btnConfirmImport.addEventListener('click', async () => {
    if (!uiState.pendingImportRows.length) return;
    const mode = document.querySelector('input[name="importMode"]:checked')?.value || 'append';
    if (mode === 'replace' && !confirm('Replace the entire existing attendee list? This cannot be undone.')) {
      return;
    }
    try {
      els.btnConfirmImport.disabled = true;
      els.btnConfirmImport.textContent = 'Importing...';
      const count = await store.bulkImport(uiState.pendingImportRows, mode);
      closeModal(els.importModal);
      showToast(`✓ Successfully imported ${count} attendees`);
    } catch (err) {
      els.importError.textContent = err.message || 'Import failed.';
      els.importError.classList.remove('hidden');
    } finally {
      els.btnConfirmImport.disabled = false;
      els.btnConfirmImport.textContent = 'Import Attendees';
    }
  });

  // Settings modal
  els.btnConnectSupabase.addEventListener('click', async () => {
    const url = els.cfgSupabaseUrl.value.trim();
    const key = els.cfgSupabaseKey.value.trim();
    els.btnConnectSupabase.disabled = true;
    els.btnConnectSupabase.textContent = 'Connecting...';
    els.cfgStatusMsg.classList.add('hidden');

    const res = await store.saveSupabaseConfig(url, key);
    els.btnConnectSupabase.disabled = false;
    els.btnConnectSupabase.textContent = 'Test & Connect';

    if (res.ok) {
      els.cfgStatusMsg.className = 'alert-info';
      els.cfgStatusMsg.textContent = '✓ Connected to Supabase! Staff can now sign in with their accounts.';
      showToast('✓ Connected to Supabase Live Sync');
    } else {
      els.cfgStatusMsg.className = 'alert-error';
      els.cfgStatusMsg.textContent = res.error || 'Connection failed.';
    }
  });

  els.btnDisconnectSupabase.addEventListener('click', () => {
    if (!confirm('Disconnect Supabase and switch back to Local Demo Mode?')) return;
    store.disconnectSupabase();
    els.cfgStatusMsg.className = 'alert-info';
    els.cfgStatusMsg.textContent = 'Switched back to Local Demo Mode.';
    showToast('Switched to Local Demo Mode');
  });

  els.btnCopySql.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(SCHEMA_SQL_SNIPPET);
      els.btnCopySql.textContent = 'Copied ✓';
      setTimeout(() => (els.btnCopySql.textContent = 'Copy SQL'), 1800);
    } catch {
      showToast('Copy failed, please copy manually');
    }
  });

  els.prefSoundToggle.addEventListener('change', (e) => {
    store.saveMeta({ soundEnabled: e.target.checked });
  });

  els.btnResetDemo.addEventListener('click', async () => {
    await store.resetDemoData();
    showToast('Sample student list restored');
  });

  // Modal close buttons
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal($(btn.dataset.closeModal)));
  });

  [els.attendeeModal, els.importModal, els.settingsModal].forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop);
    });
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';

    if (e.key === 'Escape') {
      const openModals = [els.attendeeModal, els.importModal, els.settingsModal].filter(
        (m) => !m.classList.contains('hidden')
      );
      if (openModals.length) {
        openModals.forEach(closeModal);
        return;
      }
      if (store.user && uiState.search) {
        uiState.search = '';
        els.searchInput.value = '';
        els.clearSearchBtn.classList.add('hidden');
        renderList();
      }
      return;
    }

    if (!store.user) return;

    if (!inInput && e.key === '/') {
      e.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
    } else if (!inInput && (e.key === 'n' || e.key === 'N')) {
      e.preventDefault();
      openWalkInModal('');
    }
  });
}

store.subscribe(() => renderAll());
bindEvents();
store.init();
