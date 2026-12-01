import { SAMPLE_ATTENDEES } from './sampleData.js';

const STORAGE_DATA_KEY = 'event_attendance_demo_data_v1';
const STORAGE_CFG_KEY = 'event_attendance_supabase_cfg_v1';
const STORAGE_META_KEY = 'event_attendance_meta_v1';

function generateId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
}

export class AttendanceStore {
  constructor() {
    this.mode = 'local'; // 'supabase' | 'local'
    this.connectionStatus = 'local'; // 'connected' | 'connecting' | 'error' | 'local'
    this.connectionError = '';
    this.attendees = [];
    this.supabase = null;
    this.realtimeChannel = null;
    this.broadcastChannel = null;
    this.listeners = new Set();
    this.configSource = 'none'; // 'env' | 'localStorage' | 'none'
    this.config = { supabaseUrl: '', supabaseAnonKey: '' };
    this.meta = this.loadMeta();
  }

  loadMeta() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_META_KEY) || '{}');
      return {
        eventName: saved.eventName || '2026 年度创新峰会 · 签到台',
        staffName: saved.staffName || '入口A',
        soundEnabled: saved.soundEnabled !== false
      };
    } catch {
      return {
        eventName: '2026 年度创新峰会 · 签到台',
        staffName: '入口A',
        soundEnabled: true
      };
    }
  }

  saveMeta(patch) {
    this.meta = { ...this.meta, ...patch };
    try {
      localStorage.setItem(STORAGE_META_KEY, JSON.stringify(this.meta));
    } catch {
      // ignore quota errors
    }
    this.emit('meta');
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason = 'data') {
    for (const fn of this.listeners) {
      try {
        fn(reason);
      } catch (err) {
        console.error('Store listener error:', err);
      }
    }
  }

  async init() {
    // 1. Check Vercel /api/config first (environment variables)
    let envCfg = { supabaseUrl: '', supabaseAnonKey: '', eventName: '' };
    try {
      const resp = await fetch('/api/config', { cache: 'no-store' });
      if (resp.ok) {
        const contentType = resp.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          envCfg = await resp.json();
        }
      }
    } catch {
      // Expected when opened statically or via local python server
    }

    if (envCfg.eventName && !localStorage.getItem(STORAGE_META_KEY)) {
      this.meta.eventName = envCfg.eventName;
    }

    // 2. Check saved localStorage Supabase config (overrides or fills in)
    let savedCfg = { supabaseUrl: '', supabaseAnonKey: '' };
    try {
      savedCfg = JSON.parse(localStorage.getItem(STORAGE_CFG_KEY) || '{}');
    } catch {
      savedCfg = {};
    }

    if (savedCfg.supabaseUrl && savedCfg.supabaseAnonKey) {
      this.config = {
        supabaseUrl: savedCfg.supabaseUrl.trim(),
        supabaseAnonKey: savedCfg.supabaseAnonKey.trim()
      };
      this.configSource = 'localStorage';
    } else if (envCfg.supabaseUrl && envCfg.supabaseAnonKey) {
      this.config = {
        supabaseUrl: envCfg.supabaseUrl.trim(),
        supabaseAnonKey: envCfg.supabaseAnonKey.trim()
      };
      this.configSource = 'env';
    }

    if (this.config.supabaseUrl && this.config.supabaseAnonKey) {
      await this.connectSupabase(this.config.supabaseUrl, this.config.supabaseAnonKey);
    } else {
      this.initLocalMode();
    }
  }

  initLocalMode() {
    this.teardownRealtime();
    this.mode = 'local';
    this.connectionStatus = 'local';
    this.connectionError = '';

    try {
      const raw = localStorage.getItem(STORAGE_DATA_KEY);
      if (raw) {
        this.attendees = JSON.parse(raw);
      } else {
        this.attendees = structuredClone(SAMPLE_ATTENDEES);
        this.persistLocal();
      }
    } catch {
      this.attendees = structuredClone(SAMPLE_ATTENDEES);
    }

    if (typeof BroadcastChannel !== 'undefined' && !this.broadcastChannel) {
      this.broadcastChannel = new BroadcastChannel('event-attendance-local-sync');
      this.broadcastChannel.onmessage = (event) => {
        if (this.mode !== 'local') return;
        if (event.data && event.data.type === 'sync' && Array.isArray(event.data.attendees)) {
          this.attendees = event.data.attendees;
          this.emit('remote');
        }
      };
    }

    this.emit('init');
  }

  persistLocal() {
    try {
      localStorage.setItem(STORAGE_DATA_KEY, JSON.stringify(this.attendees));
    } catch (err) {
      console.warn('localStorage write failed:', err);
    }
    if (this.broadcastChannel) {
      this.broadcastChannel.postMessage({ type: 'sync', attendees: this.attendees });
    }
  }

  teardownRealtime() {
    if (this.realtimeChannel && this.supabase) {
      try {
        this.supabase.removeChannel(this.realtimeChannel);
      } catch {
        // ignore
      }
      this.realtimeChannel = null;
    }
  }

  async connectSupabase(url, anonKey) {
    this.teardownRealtime();
    this.connectionStatus = 'connecting';
    this.connectionError = '';
    this.emit('status');

    if (!window.supabase || !window.supabase.createClient) {
      this.connectionStatus = 'error';
      this.connectionError = 'Supabase SDK 未能加载，请检查网络连接。';
      this.mode = 'local';
      this.initLocalMode();
      return { ok: false, error: this.connectionError };
    }

    try {
      const client = window.supabase.createClient(url, anonKey, {
        realtime: { params: { eventsPerSecond: 10 } }
      });

      const { data, error } = await client
        .from('attendees')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) {
        throw new Error(error.message || '无法读取 attendees 表，请确认已执行 schema.sql');
      }

      this.supabase = client;
      this.mode = 'supabase';
      this.attendees = data || [];
      this.connectionStatus = 'connected';
      this.connectionError = '';
      this.config = { supabaseUrl: url, supabaseAnonKey: anonKey };

      this.subscribeSupabaseRealtime();
      this.emit('init');
      return { ok: true };
    } catch (err) {
      console.error('Supabase connect error:', err);
      this.connectionStatus = 'error';
      this.connectionError = err.message || '连接 Supabase 失败';
      // Keep local fallback visible if we have no data
      if (this.attendees.length === 0) {
        this.attendees = structuredClone(SAMPLE_ATTENDEES);
      }
      this.emit('status');
      return { ok: false, error: this.connectionError };
    }
  }

  subscribeSupabaseRealtime() {
    if (!this.supabase) return;
    this.teardownRealtime();

    this.realtimeChannel = this.supabase
      .channel('public:attendees')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'attendees' },
        (payload) => {
          const { eventType, new: newRow, old: oldRow } = payload;
          if (eventType === 'INSERT' && newRow) {
            const exists = this.attendees.some((a) => a.id === newRow.id);
            if (!exists) {
              this.attendees = [newRow, ...this.attendees];
              this.emit('remote');
            }
          } else if (eventType === 'UPDATE' && newRow) {
            const idx = this.attendees.findIndex((a) => a.id === newRow.id);
            if (idx >= 0) {
              const next = [...this.attendees];
              next[idx] = newRow;
              this.attendees = next;
            } else {
              this.attendees = [newRow, ...this.attendees];
            }
            this.emit('remote');
          } else if (eventType === 'DELETE' && oldRow) {
            this.attendees = this.attendees.filter((a) => a.id !== oldRow.id);
            this.emit('remote');
          }
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          this.connectionStatus = 'connected';
          this.emit('status');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          this.connectionStatus = 'error';
          this.connectionError = 'Realtime 实时通道断开，正在重连...';
          this.emit('status');
        }
      });
  }

  async saveSupabaseConfig(url, anonKey) {
    const cleanUrl = (url || '').trim().replace(/\/+$/, '');
    const cleanKey = (anonKey || '').trim();
    if (!cleanUrl || !cleanKey) {
      return { ok: false, error: '请填写完整的 Project URL 和 Anon Key' };
    }
    const result = await this.connectSupabase(cleanUrl, cleanKey);
    if (result.ok) {
      localStorage.setItem(
        STORAGE_CFG_KEY,
        JSON.stringify({ supabaseUrl: cleanUrl, supabaseAnonKey: cleanKey })
      );
      this.configSource = 'localStorage';
    }
    return result;
  }

  disconnectSupabase() {
    localStorage.removeItem(STORAGE_CFG_KEY);
    this.config = { supabaseUrl: '', supabaseAnonKey: '' };
    this.configSource = 'none';
    this.supabase = null;
    this.initLocalMode();
  }

  async refresh() {
    if (this.mode === 'supabase' && this.supabase) {
      const { data, error } = await this.supabase
        .from('attendees')
        .select('*')
        .order('created_at', { ascending: false });
      if (!error && data) {
        this.attendees = data;
        this.emit('data');
      }
    } else {
      this.emit('data');
    }
  }

  async toggleCheckIn(id, forceState = null) {
    const idx = this.attendees.findIndex((a) => a.id === id);
    if (idx === -1) return null;

    const current = this.attendees[idx];
    const nextChecked = forceState !== null ? Boolean(forceState) : !current.checked_in;
    const nowIso = nextChecked ? new Date().toISOString() : null;
    const by = nextChecked ? (this.meta.staffName || '签到台') : '';

    const updated = {
      ...current,
      checked_in: nextChecked,
      checked_in_at: nowIso,
      checked_in_by: by
    };

    // Optimistic update for instant feel
    const prev = this.attendees;
    const nextList = [...this.attendees];
    nextList[idx] = updated;
    this.attendees = nextList;
    this.emit('data');

    if (this.mode === 'supabase' && this.supabase) {
      const { error } = await this.supabase
        .from('attendees')
        .update({
          checked_in: nextChecked,
          checked_in_at: nowIso,
          checked_in_by: by
        })
        .eq('id', id);

      if (error) {
        // Revert optimistic update on failure
        this.attendees = prev;
        this.emit('data');
        throw new Error(error.message || '同步签到状态失败');
      }
    } else {
      this.persistLocal();
    }

    return updated;
  }

  async addAttendee(input) {
    const nowIso = new Date().toISOString();
    const checkedIn = Boolean(input.checked_in);
    const payload = {
      name: (input.name || '').trim(),
      company: (input.company || '').trim(),
      category: (input.category || 'Walk-in').trim() || 'Walk-in',
      email: (input.email || '').trim(),
      phone: (input.phone || '').trim(),
      ticket_code: (input.ticket_code || '').trim(),
      seat: (input.seat || '').trim(),
      notes: (input.notes || '').trim(),
      checked_in: checkedIn,
      checked_in_at: checkedIn ? nowIso : null,
      checked_in_by: checkedIn ? (this.meta.staffName || '签到台') : '',
      is_walk_in: Boolean(input.is_walk_in)
    };

    if (!payload.name) {
      throw new Error('请输入参会者姓名');
    }

    if (this.mode === 'supabase' && this.supabase) {
      const { data, error } = await this.supabase
        .from('attendees')
        .insert(payload)
        .select()
        .single();

      if (error) throw new Error(error.message || '新增参会者失败');

      // Realtime may also deliver this insert; deduplicate by id
      if (!this.attendees.some((a) => a.id === data.id)) {
        this.attendees = [data, ...this.attendees];
        this.emit('data');
      }
      return data;
    } else {
      const localRecord = {
        id: generateId(),
        ...payload,
        created_at: nowIso
      };
      this.attendees = [localRecord, ...this.attendees];
      this.persistLocal();
      this.emit('data');
      return localRecord;
    }
  }

  async updateAttendee(id, patch) {
    const idx = this.attendees.findIndex((a) => a.id === id);
    if (idx === -1) return null;

    const cleanPatch = {
      name: (patch.name ?? this.attendees[idx].name).trim(),
      company: (patch.company ?? this.attendees[idx].company).trim(),
      category: (patch.category ?? this.attendees[idx].category).trim() || 'General',
      email: (patch.email ?? this.attendees[idx].email).trim(),
      phone: (patch.phone ?? this.attendees[idx].phone).trim(),
      ticket_code: (patch.ticket_code ?? this.attendees[idx].ticket_code).trim(),
      seat: (patch.seat ?? this.attendees[idx].seat).trim(),
      notes: (patch.notes ?? this.attendees[idx].notes).trim()
    };

    if (!cleanPatch.name) throw new Error('姓名不能为空');

    const prev = this.attendees;
    const nextList = [...this.attendees];
    nextList[idx] = { ...nextList[idx], ...cleanPatch };
    this.attendees = nextList;
    this.emit('data');

    if (this.mode === 'supabase' && this.supabase) {
      const { error } = await this.supabase
        .from('attendees')
        .update(cleanPatch)
        .eq('id', id);

      if (error) {
        this.attendees = prev;
        this.emit('data');
        throw new Error(error.message || '更新资料失败');
      }
    } else {
      this.persistLocal();
    }

    return nextList[idx];
  }

  async deleteAttendee(id) {
    const prev = this.attendees;
    this.attendees = this.attendees.filter((a) => a.id !== id);
    this.emit('data');

    if (this.mode === 'supabase' && this.supabase) {
      const { error } = await this.supabase.from('attendees').delete().eq('id', id);
      if (error) {
        this.attendees = prev;
        this.emit('data');
        throw new Error(error.message || '删除失败');
      }
    } else {
      this.persistLocal();
    }
  }

  async bulkImport(rows, importMode = 'append') {
    const nowIso = new Date().toISOString();
    const cleaned = rows
      .filter((r) => r && String(r.name || '').trim())
      .map((r) => ({
        name: String(r.name || '').trim(),
        company: String(r.company || '').trim(),
        category: String(r.category || 'General').trim() || 'General',
        email: String(r.email || '').trim(),
        phone: String(r.phone || '').trim(),
        ticket_code: String(r.ticket_code || '').trim(),
        seat: String(r.seat || '').trim(),
        notes: String(r.notes || '').trim(),
        checked_in: Boolean(r.checked_in),
        checked_in_at: r.checked_in ? (r.checked_in_at || nowIso) : null,
        checked_in_by: r.checked_in ? (r.checked_in_by || '导入记录') : '',
        is_walk_in: Boolean(r.is_walk_in)
      }));

    if (cleaned.length === 0) {
      throw new Error('没有找到有效的参会者姓名记录');
    }

    if (this.mode === 'supabase' && this.supabase) {
      if (importMode === 'replace') {
        const { error: delErr } = await this.supabase
          .from('attendees')
          .delete()
          .neq('id', '00000000-0000-0000-0000-000000000000');
        if (delErr) throw new Error('清空旧名单失败：' + delErr.message);
      }

      // Insert in chunks of 200 for reliability on large events
      const chunkSize = 200;
      for (let i = 0; i < cleaned.length; i += chunkSize) {
        const chunk = cleaned.slice(i, i + chunkSize);
        const { error } = await this.supabase.from('attendees').insert(chunk);
        if (error) throw new Error('批量导入失败：' + error.message);
      }

      await this.refresh();
      return cleaned.length;
    } else {
      const localRows = cleaned.map((r) => ({
        id: generateId(),
        ...r,
        created_at: nowIso
      }));
      this.attendees = importMode === 'replace' ? localRows : [...localRows, ...this.attendees];
      this.persistLocal();
      this.emit('data');
      return localRows.length;
    }
  }

  async resetDemoData() {
    if (this.mode !== 'local') return;
    this.attendees = structuredClone(SAMPLE_ATTENDEES);
    this.persistLocal();
    this.emit('data');
  }
}
