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
  category text not null default 'General',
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

alter table public.attendees enable row level security;
create policy "Allow anon all" on public.attendees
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

// DOM Elements
const $ = (id) => document.getElementById(id);

const els = {
  eventTitle: $('eventTitle'),
  editTitleBtn: $('editTitleBtn'),
  syncStatusBadge: $('syncStatusBadge'),
  syncStatusText: $('syncStatusText'),
  staffChipBtn: $('staffChipBtn'),
  staffNameDisplay: $('staffNameDisplay'),

  statTotal: $('statTotal'),
  statWalkInSub: $('statWalkInSub'),
  statChecked: $('statChecked'),
  statRecentSub: $('statRecentSub'),
  statPending: $('statPending'),
  statRate: $('statRate'),
  progressFill: $('progressFill'),
  categoryMiniStats: $('categoryMiniStats'),

  searchInput: $('searchInput'),
  clearSearchBtn: $('clearSearchBtn'),
  sortSelect: $('sortSelect'),
  tabCountAll: $('tabCountAll'),
  tabCountPending: $('tabCountPending'),
  tabCountChecked: $('tabCountChecked'),
  categoryFilterBar: $('categoryFilterBar'),

  listSummary: $('listSummary'),
  attendeeList: $('attendeeList'),
  emptyState: $('emptyState'),
  emptyTitle: $('emptyTitle'),
  emptyDesc: $('emptyDesc'),
  emptyClearBtn: $('emptyClearBtn'),
  emptyWalkInBtn: $('emptyWalkInBtn'),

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
  fieldName: $('fieldName'),
  fieldCategory: $('fieldCategory'),
  fieldCompany: $('fieldCompany'),
  fieldPhone: $('fieldPhone'),
  fieldEmail: $('fieldEmail'),
  fieldTicketCode: $('fieldTicketCode'),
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

// Subtle Web Audio chime for fast eyes-free check-in confirmation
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
    // ignore audio autoplay restrictions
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
  if (norm.includes('speak') || norm.includes('嘉宾') || norm.includes('讲者')) return 'badge-speaker';
  if (norm.includes('media') || norm.includes('媒体')) return 'badge-media';
  if (norm.includes('staff') || norm.includes('工作')) return 'badge-staff';
  if (norm.includes('walk') || norm.includes('现场')) return 'badge-walkin';
  if (norm.includes('general') || norm.includes('普通') || norm.includes('标准')) return 'badge-general';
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

  // Keep at most 2 toasts on screen
  while (els.toastContainer.children.length >= 2) {
    els.toastContainer.firstChild.remove();
  }
  els.toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, options.duration || 4500);
}

// Filtering & Sorting
function getFilteredAttendees() {
  const q = uiState.search.trim().toLowerCase();
  const list = store.attendees.filter((a) => {
    if (uiState.statusFilter === 'checked' && !a.checked_in) return false;
    if (uiState.statusFilter === 'pending' && a.checked_in) return false;
    if (uiState.categoryFilter !== 'all' && (a.category || 'General') !== uiState.categoryFilter) {
      return false;
    }
    if (!q) return true;
    const hay = [
      a.name,
      a.company,
      a.phone,
      a.email,
      a.ticket_code,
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
    switch (uiState.sortBy) {
      case 'name_asc':
        return (a.name || '').localeCompare(b.name || '', 'zh-CN');
      case 'recent_checkin': {
        const ta = a.checked_in_at ? Date.parse(a.checked_in_at) : 0;
        const tb = b.checked_in_at ? Date.parse(b.checked_in_at) : 0;
        if (tb !== ta) return tb - ta;
        return (a.name || '').localeCompare(b.name || '', 'zh-CN');
      }
      case 'category': {
        const cmp = (a.category || '').localeCompare(b.category || '', 'zh-CN');
        if (cmp !== 0) return cmp;
        return (a.name || '').localeCompare(b.name || '', 'zh-CN');
      }
      case 'pending_first':
      default: {
        if (a.checked_in !== b.checked_in) return a.checked_in ? 1 : -1;
        return (a.name || '').localeCompare(b.name || '', 'zh-CN');
      }
    }
  });

  return list;
}

// Render Functions
function renderMetaAndStatus() {
  els.eventTitle.textContent = store.meta.eventName;
  document.title = `${store.meta.eventName} · Event Attendance`;
  els.staffNameDisplay.textContent = store.meta.staffName;
  els.prefSoundToggle.checked = store.meta.soundEnabled;

  els.syncStatusBadge.classList.remove('sync-live', 'sync-local', 'sync-error');
  if (store.mode === 'supabase' && store.connectionStatus === 'connected') {
    els.syncStatusBadge.classList.add('sync-live');
    els.syncStatusText.textContent = 'Supabase 实时同步中';
  } else if (store.connectionStatus === 'connecting') {
    els.syncStatusBadge.classList.add('sync-local');
    els.syncStatusText.textContent = '正在连接 Supabase...';
  } else if (store.connectionStatus === 'error') {
    els.syncStatusBadge.classList.add('sync-error');
    els.syncStatusText.textContent = '同步异常 · 点击检查';
  } else {
    els.syncStatusBadge.classList.add('sync-local');
    els.syncStatusText.textContent = '本地演示模式 · 点击接入同步';
  }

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
  els.statWalkInSub.textContent = `含现场报名 ${walkIns} 人`;
  els.statChecked.textContent = checked;
  els.statPending.textContent = pending;
  els.statRate.textContent = `${rate}%`;
  els.progressFill.style.width = `${rate}%`;

  const latestChecked = all
    .filter((a) => a.checked_in && a.checked_in_at)
    .sort((a, b) => Date.parse(b.checked_in_at) - Date.parse(a.checked_in_at))[0];

  if (latestChecked) {
    els.statRecentSub.textContent = `最新：${latestChecked.name} (${formatTimeShort(latestChecked.checked_in_at)})`;
  } else {
    els.statRecentSub.textContent = '等待首位嘉宾签到';
  }

  els.tabCountAll.textContent = total;
  els.tabCountPending.textContent = pending;
  els.tabCountChecked.textContent = checked;

  // Category aggregation
  const catMap = new Map();
  for (const a of all) {
    const c = a.category || 'General';
    if (!catMap.has(c)) catMap.set(c, { total: 0, checked: 0 });
    const entry = catMap.get(c);
    entry.total++;
    if (a.checked_in) entry.checked++;
  }

  // Ensure active category still exists
  if (uiState.categoryFilter !== 'all' && !catMap.has(uiState.categoryFilter)) {
    uiState.categoryFilter = 'all';
  }

  // Mini stats in progress card
  const sortedCats = [...catMap.entries()].sort((a, b) => b[1].total - a[1].total);
  els.categoryMiniStats.innerHTML = sortedCats
    .slice(0, 6)
    .map(
      ([cat, stat]) =>
        `<span class="mini-stat-pill">${escapeHtml(cat)} ${stat.checked}/${stat.total}</span>`
    )
    .join('');

  // Category filter chips
  const chipsHtml = [
    `<button class="cat-chip ${uiState.categoryFilter === 'all' ? 'active' : ''}" data-cat="all">
      全部分组 <span class="cat-chip-count">${total}</span>
    </button>`,
    ...sortedCats.map(
      ([cat, stat]) =>
        `<button class="cat-chip ${uiState.categoryFilter === cat ? 'active' : ''}" data-cat="${escapeHtml(cat)}">
          ${escapeHtml(cat)} <span class="cat-chip-count">${stat.checked}/${stat.total}</span>
        </button>`
    )
  ].join('');
  els.categoryFilterBar.innerHTML = chipsHtml;
}

function renderList() {
  const filtered = getFilteredAttendees();
  const q = uiState.search.trim();

  els.listSummary.textContent =
    filtered.length === store.attendees.length
      ? `共 ${filtered.length} 位参会者`
      : `筛选显示 ${filtered.length} / ${store.attendees.length} 位参会者`;

  if (filtered.length === 0) {
    els.attendeeList.innerHTML = '';
    els.emptyState.classList.remove('hidden');
    if (store.attendees.length === 0) {
      els.emptyTitle.textContent = '名单还是空的';
      els.emptyDesc.textContent = '点击右上角“导入名单”上传 CSV / Excel，或点击下方新增现场报名。';
      els.emptyClearBtn.classList.add('hidden');
    } else {
      els.emptyTitle.textContent = q ? `未找到与“${q}”匹配的参会者` : '当前筛选条件下没有参会者';
      els.emptyDesc.textContent = '可以清空筛选条件，或直接为其办理现场临时报名并签到。';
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
        ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg><span>已签到</span>`
        : `<span>一键签到</span>`;

      const metaParts = [];
      if (a.company) metaParts.push(`<span class="meta-item">${highlightMatch(a.company, q)}</span>`);
      if (a.ticket_code) metaParts.push(`<span class="code-pill">${highlightMatch(a.ticket_code, q)}</span>`);
      if (a.seat) metaParts.push(`<span class="meta-item">座位: <strong>${highlightMatch(a.seat, q)}</strong></span>`);

      const contactParts = [];
      if (a.phone) contactParts.push(`<span>${highlightMatch(a.phone, q)}</span>`);
      if (a.email) contactParts.push(`<span>${highlightMatch(a.email, q)}</span>`);

      const checkStamp = a.checked_in
        ? `<div class="checkin-stamp">
             <span>✓ ${formatTimeShort(a.checked_in_at)} 签到</span>
             ${a.checked_in_by ? `<span>· ${escapeHtml(a.checked_in_by)}</span>` : ''}
           </div>`
        : '';

      return `
        <div class="attendee-row ${checkedCls}" data-id="${escapeHtml(a.id)}">
          <div class="attendee-primary">
            <div class="name-line">
              <span class="attendee-name">${highlightMatch(a.name, q)}</span>
              <span class="badge ${badgeCls}">${escapeHtml(a.category || 'General')}</span>
              ${a.is_walk_in ? '<span class="walkin-tag">Walk-in</span>' : ''}
            </div>
            ${metaParts.length ? `<div class="meta-line">${metaParts.join('')}</div>` : ''}
            ${a.notes ? `<div class="notes-line">备注：${highlightMatch(a.notes, q)}</div>` : ''}
          </div>

          <div class="attendee-secondary">
            ${checkStamp}
            ${contactParts.length ? `<div>${contactParts.join(' · ')}</div>` : ''}
          </div>

          <div class="attendee-actions">
            <button type="button" class="row-edit-btn" data-action="edit" data-id="${escapeHtml(a.id)}" title="编辑资料" aria-label="编辑 ${escapeHtml(a.name)}">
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

function openWalkInModal(prefillName = '') {
  els.attendeeModalTitle.textContent = '现场临时报名 (Walk-in)';
  els.fieldId.value = '';
  els.fieldName.value = prefillName;
  els.fieldCategory.value = 'Walk-in';
  els.fieldCompany.value = '';
  els.fieldPhone.value = '';
  els.fieldEmail.value = '';
  els.fieldTicketCode.value = '';
  els.fieldSeat.value = '';
  els.fieldNotes.value = '';
  els.fieldCheckInNow.checked = true;
  els.walkInCheckRow.classList.remove('hidden');
  els.btnDeleteAttendee.classList.add('hidden');
  els.btnSubmitAttendee.textContent = '保存并签到';
  openModal(els.attendeeModal);
  setTimeout(() => els.fieldName.focus(), 50);
}

function openEditModal(id) {
  const person = store.attendees.find((a) => a.id === id);
  if (!person) return;
  els.attendeeModalTitle.textContent = '编辑参会者资料';
  els.fieldId.value = person.id;
  els.fieldName.value = person.name || '';
  els.fieldCategory.value = person.category || 'General';
  els.fieldCompany.value = person.company || '';
  els.fieldPhone.value = person.phone || '';
  els.fieldEmail.value = person.email || '';
  els.fieldTicketCode.value = person.ticket_code || '';
  els.fieldSeat.value = person.seat || '';
  els.fieldNotes.value = person.notes || '';
  els.walkInCheckRow.classList.add('hidden');
  els.btnDeleteAttendee.classList.remove('hidden');
  els.btnSubmitAttendee.textContent = '保存修改';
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

// Event Handlers
async function handleToggleCheckIn(id) {
  try {
    const updated = await store.toggleCheckIn(id);
    if (!updated) return;
    playCheckInSound(updated.checked_in);
    const label = updated.checked_in ? `✓ 已签到：${updated.name}` : `已撤销签到：${updated.name}`;
    showToast(label, {
      undoLabel: '撤销',
      onUndo: () => {
        store.toggleCheckIn(id, !updated.checked_in).catch((e) => showToast('撤销失败：' + e.message));
      }
    });
  } catch (err) {
    showToast('操作失败：' + err.message);
  }
}

async function handleImportFile(file) {
  if (!file) return;
  els.importError.classList.add('hidden');
  try {
    const { attendees } = await parseAttendeeFile(file);
    uiState.pendingImportRows = attendees;
    els.importPreviewSummary.textContent = `已解析 ${attendees.length} 位参会者（预览前 8 条）`;
    els.importPreviewBody.innerHTML = attendees
      .slice(0, 8)
      .map(
        (r) => `
        <tr>
          <td><strong>${escapeHtml(r.name)}</strong></td>
          <td>${escapeHtml(r.company)}</td>
          <td>${escapeHtml(r.category)}</td>
          <td>${escapeHtml(r.phone)}</td>
          <td>${escapeHtml([r.ticket_code, r.seat].filter(Boolean).join(' / '))}</td>
        </tr>`
      )
      .join('');
    els.importPreviewSection.classList.remove('hidden');
    els.btnConfirmImport.disabled = false;
  } catch (err) {
    uiState.pendingImportRows = [];
    els.importPreviewSection.classList.add('hidden');
    els.btnConfirmImport.disabled = true;
    els.importError.textContent = err.message || '解析文件失败';
    els.importError.classList.remove('hidden');
  }
}

function bindEvents() {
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

  // Category filter delegation
  els.categoryFilterBar.addEventListener('click', (e) => {
    const chip = e.target.closest('.cat-chip');
    if (!chip) return;
    uiState.categoryFilter = chip.dataset.cat;
    renderStatsAndCategories();
    renderList();
  });

  // Attendee list delegation (check-in & edit)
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

  // Empty state actions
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

  els.emptyWalkInBtn.addEventListener('click', () => {
    openWalkInModal(uiState.search.trim());
  });

  // Topbar actions
  els.btnWalkIn.addEventListener('click', () => openWalkInModal(''));

  const renameEvent = () => {
    const next = prompt('请输入活动名称：', store.meta.eventName);
    if (next && next.trim()) {
      store.saveMeta({ eventName: next.trim() });
    }
  };
  els.eventTitle.addEventListener('click', renameEvent);
  els.editTitleBtn.addEventListener('click', renameEvent);

  els.staffChipBtn.addEventListener('click', () => {
    const next = prompt('设置当前点名人员/通道名称（签到记录会自动附带此标识）：', store.meta.staffName);
    if (next && next.trim()) {
      store.saveMeta({ staffName: next.trim() });
      showToast(`已切换当前点名员为：${next.trim()}`);
    }
  });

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
    showToast('已导出 Excel (.xlsx) 签到报告');
  });

  els.btnExportCsv.addEventListener('click', () => {
    exportToCsv(store.attendees, store.meta.eventName);
    showToast('已导出 CSV 签到报告');
  });

  // Walk-in / Edit form submit
  els.fieldCheckInNow.addEventListener('change', () => {
    if (!els.fieldId.value) {
      els.btnSubmitAttendee.textContent = els.fieldCheckInNow.checked ? '保存并签到' : '仅保存报名';
    }
  });

  els.attendeeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = els.fieldId.value;
    const payload = {
      name: els.fieldName.value,
      category: els.fieldCategory.value || 'Walk-in',
      company: els.fieldCompany.value,
      phone: els.fieldPhone.value,
      email: els.fieldEmail.value,
      ticket_code: els.fieldTicketCode.value,
      seat: els.fieldSeat.value,
      notes: els.fieldNotes.value
    };

    try {
      els.btnSubmitAttendee.disabled = true;
      if (id) {
        await store.updateAttendee(id, payload);
        showToast(`已更新：${payload.name}`);
      } else {
        const created = await store.addAttendee({
          ...payload,
          checked_in: els.fieldCheckInNow.checked,
          is_walk_in: true
        });
        if (created.checked_in) playCheckInSound(true);
        showToast(created.checked_in ? `✓ 已现场报名并签到：${created.name}` : `已添加：${created.name}`);
      }
      closeModal(els.attendeeModal);
    } catch (err) {
      showToast('保存失败：' + err.message);
    } finally {
      els.btnSubmitAttendee.disabled = false;
    }
  });

  els.btnDeleteAttendee.addEventListener('click', async () => {
    const id = els.fieldId.value;
    if (!id) return;
    if (!confirm('确定要删除这位参会者的记录吗？')) return;
    try {
      await store.deleteAttendee(id);
      closeModal(els.attendeeModal);
      showToast('已删除该参会者');
    } catch (err) {
      showToast('删除失败：' + err.message);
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
    showToast('已下载 CSV 导入模板');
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
    if (mode === 'replace' && !confirm('确定清空当前所有名单并替换为新导入的名单吗？')) {
      return;
    }
    try {
      els.btnConfirmImport.disabled = true;
      els.btnConfirmImport.textContent = '导入中...';
      const count = await store.bulkImport(uiState.pendingImportRows, mode);
      closeModal(els.importModal);
      showToast(`✓ 成功导入 ${count} 位参会者`);
    } catch (err) {
      els.importError.textContent = err.message || '导入失败';
      els.importError.classList.remove('hidden');
    } finally {
      els.btnConfirmImport.disabled = false;
      els.btnConfirmImport.textContent = '确认导入';
    }
  });

  // Settings modal actions
  els.btnConnectSupabase.addEventListener('click', async () => {
    const url = els.cfgSupabaseUrl.value.trim();
    const key = els.cfgSupabaseKey.value.trim();
    els.btnConnectSupabase.disabled = true;
    els.btnConnectSupabase.textContent = '连接中...';
    els.cfgStatusMsg.classList.add('hidden');

    const res = await store.saveSupabaseConfig(url, key);
    els.btnConnectSupabase.disabled = false;
    els.btnConnectSupabase.textContent = '测试并连接 Supabase';

    if (res.ok) {
      els.cfgStatusMsg.className = 'alert-info';
      els.cfgStatusMsg.textContent = '✓ 已成功连接 Supabase，多人实时同步已开启！';
      showToast('✓ 已接入 Supabase 多人实时同步');
    } else {
      els.cfgStatusMsg.className = 'alert-error';
      els.cfgStatusMsg.textContent = res.error || '连接失败';
    }
  });

  els.btnDisconnectSupabase.addEventListener('click', () => {
    if (!confirm('确定断开 Supabase 并切回本地演示模式吗？')) return;
    store.disconnectSupabase();
    els.cfgStatusMsg.className = 'alert-info';
    els.cfgStatusMsg.textContent = '已切换回本地演示模式。';
    showToast('已切换回本地演示模式');
  });

  els.btnCopySql.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(SCHEMA_SQL_SNIPPET);
      els.btnCopySql.textContent = '已复制 ✓';
      setTimeout(() => (els.btnCopySql.textContent = '复制 SQL'), 1800);
    } catch {
      showToast('复制失败，请手动选中复制');
    }
  });

  els.prefSoundToggle.addEventListener('change', (e) => {
    store.saveMeta({ soundEnabled: e.target.checked });
  });

  els.btnResetDemo.addEventListener('click', async () => {
    await store.resetDemoData();
    showToast('已恢复 14 条演示名单');
  });

  // Close modals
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
      if (uiState.search) {
        uiState.search = '';
        els.searchInput.value = '';
        els.clearSearchBtn.classList.add('hidden');
        renderList();
      }
      return;
    }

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

// Initialize app
store.subscribe((reason) => {
  renderAll();
  if (reason === 'remote') {
    // Subtle visual pulse could be added; list is already updated live
  }
});

bindEvents();
store.init();
