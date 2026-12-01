import { SAMPLE_ATTENDEES } from './sampleData.js';

const STORAGE_DATA_KEY = 'event_attendance_demo_data_v2';
const STORAGE_CFG_KEY = 'event_attendance_supabase_cfg_v1';
const STORAGE_META_KEY = 'event_attendance_meta_v2';
const STORAGE_DEMO_USER_KEY = 'event_attendance_demo_user_v1';

function generateId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
}

function sanitizeCredential(val) {
  return String(val || '').replace(/[\r\n\s]+/g, '').trim();
}

function isValidHeaderAscii(str) {
  return /^[\x21-\x7E]+$/.test(str);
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
    this.authSub = null;
    this.listeners = new Set();
    this.configSource = 'none';
    this.config = { supabaseUrl: '', supabaseAnonKey: '' };
    this.user = null; // { email, displayName } | null
    this.authReady = false;
    this.meta = this.loadMeta();
  }

  loadMeta() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_META_KEY) || '{}');
      return {
        eventName: saved.eventName || 'Event Attendance Check-In',
        soundEnabled: saved.soundEnabled !== false
      };
    } catch {
      return {
        eventName: 'Event Attendance Check-In',
        soundEnabled: true
      };
    }
  }

  saveMeta(patch) {
    this.meta = { ...this.meta, ...patch };
    try {
      localStorage.setItem(STORAGE_META_KEY, JSON.stringify(this.meta));
    } catch {
      // ignore
    }
    this.emit('meta');
  }

  getStaffDisplayName() {
    if (this.user && this.user.displayName) return this.user.displayName;
    if (this.user && this.user.email) return this.user.email.split('@')[0];
    return 'Staff';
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
    let envCfg = { supabaseUrl: '', supabaseAnonKey: '', eventName: '' };
    try {
      const resp = await fetch('/api/config', { cache: 'no-store' });
      if (resp.ok) {
        const ct = resp.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          envCfg = await resp.json();
        }
      }
    } catch {
      // Expected in local static mode
    }

    if (envCfg.eventName && !localStorage.getItem(STORAGE_META_KEY)) {
      this.meta.eventName = envCfg.eventName;
    }

    let savedCfg = { supabaseUrl: '', supabaseAnonKey: '' };
    try {
      savedCfg = JSON.parse(localStorage.getItem(STORAGE_CFG_KEY) || '{}');
    } catch {
      savedCfg = {};
    }

    if (savedCfg.supabaseUrl && savedCfg.supabaseAnonKey) {
      this.config = {
        supabaseUrl: sanitizeCredential(savedCfg.supabaseUrl).replace(/\/+$/, ''),
        supabaseAnonKey: sanitizeCredential(savedCfg.supabaseAnonKey)
      };
      this.configSource = 'localStorage';
    } else if (envCfg.supabaseUrl && envCfg.supabaseAnonKey) {
      this.config = {
        supabaseUrl: sanitizeCredential(envCfg.supabaseUrl).replace(/\/+$/, ''),
        supabaseAnonKey: sanitizeCredential(envCfg.supabaseAnonKey)
      };
      this.configSource = 'env';
    }

    if (this.config.supabaseUrl && this.config.supabaseAnonKey) {
      await this.connectSupabase(this.config.supabaseUrl, this.config.supabaseAnonKey);
    } else {
      this.initLocalMode();
    }
    this.authReady = true;
    this.emit('auth');
  }

  initLocalMode() {
    this.teardownRealtime();
    this.teardownAuthSub();
    this.mode = 'local';
    this.connectionStatus = 'local';
    this.connectionError = '';

    try {
      const savedUser = JSON.parse(localStorage.getItem(STORAGE_DEMO_USER_KEY) || 'null');
      this.user = savedUser;
    } catch {
      this.user = null;
    }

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

  teardownAuthSub() {
    if (this.authSub) {
      try {
        this.authSub.unsubscribe();
      } catch {
        // ignore
      }
      this.authSub = null;
    }
  }

  formatSupabaseUser(sbUser) {
    if (!sbUser) return null;
    const email = sbUser.email || '';
    const displayName =
      sbUser.user_metadata?.display_name ||
      sbUser.user_metadata?.name ||
      (email ? email.split('@')[0] : 'Staff');
    return { id: sbUser.id, email, displayName };
  }

  async connectSupabase(url, anonKey) {
    this.teardownRealtime();
    this.teardownAuthSub();

    const cleanUrl = sanitizeCredential(url).replace(/\/+$/, '');
    const cleanKey = sanitizeCredential(anonKey);

    if (!cleanUrl || !cleanKey) {
      this.connectionStatus = 'error';
      this.connectionError = 'Please enter both Supabase Project URL and Publishable / Anon Key.';
      this.emit('status');
      return { ok: false, error: this.connectionError };
    }

    if (!isValidHeaderAscii(cleanKey)) {
      this.connectionStatus = 'error';
      this.connectionError = 'API Key contains invalid characters. Use the Copy button in Supabase Settings -> API Keys.';
      this.emit('status');
      return { ok: false, error: this.connectionError };
    }

    if (!window.supabase || !window.supabase.createClient) {
      this.connectionStatus = 'error';
      this.connectionError = 'Supabase SDK failed to load. Please check your internet connection.';
      this.mode = 'local';
      this.initLocalMode();
      return { ok: false, error: this.connectionError };
    }

    this.connectionStatus = 'connecting';
    this.connectionError = '';
    this.emit('status');

    try {
      const client = window.supabase.createClient(cleanUrl, cleanKey, {
        realtime: { params: { eventsPerSecond: 10 } }
      });

      this.supabase = client;
      this.mode = 'supabase';
      this.config = { supabaseUrl: cleanUrl, supabaseAnonKey: cleanKey };

      // Check existing login session
      const { data: sessionData } = await client.auth.getSession();
      this.user = this.formatSupabaseUser(sessionData?.session?.user || null);

      // Listen for auth state changes
      const { data: listenerData } = client.auth.onAuthStateChange((_event, session) => {
        const nextUser = this.formatSupabaseUser(session?.user || null);
        const changed = nextUser?.email !== this.user?.email;
        this.user = nextUser;
        if (this.user && changed) {
          this.loadSupabaseAttendees();
        } else if (!this.user) {
          this.teardownRealtime();
          this.attendees = [];
          this.emit('auth');
        }
      });
      this.authSub = listenerData?.subscription || null;

      if (this.user) {
        const loaded = await this.loadSupabaseAttendees();
        return loaded;
      } else {
        // Connected & waiting for staff login
        this.connectionStatus = 'connected';
        this.connectionError = '';
        this.attendees = [];
        this.emit('auth');
        return { ok: true };
      }
    } catch (err) {
      console.error('Supabase connect error:', err);
      this.connectionStatus = 'error';
      this.connectionError = err.message || 'Failed to connect to Supabase.';
      this.emit('status');
      return { ok: false, error: this.connectionError };
    }
  }

  async loadSupabaseAttendees() {
    if (!this.supabase) return { ok: false, error: 'Supabase client not initialized.' };
    try {
      const { data, error } = await this.supabase
        .from('attendees')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) {
        throw new Error(error.message || 'Cannot read attendees table. Please run schema.sql.');
      }

      this.attendees = data || [];
      this.connectionStatus = 'connected';
      this.connectionError = '';
      this.subscribeSupabaseRealtime();
      this.emit('init');
      return { ok: true };
    } catch (err) {
      this.connectionStatus = 'error';
      this.connectionError = err.message || 'Failed to load attendees.';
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
            if (!this.attendees.some((a) => a.id === newRow.id)) {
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
          this.connectionError = 'Realtime sync disconnected. Reconnecting...';
          this.emit('status');
        }
      });
  }

  // Staff Authentication (supports 3+ individual staff accounts via Supabase Auth)
  async signIn(emailInput, password) {
    const email = String(emailInput || '').trim();
    const pwd = String(password || '');
    if (!email || !pwd) {
      return { ok: false, error: 'Please enter both Email and Password.' };
    }

    if (this.mode === 'supabase' && this.supabase) {
      const { data, error } = await this.supabase.auth.signInWithPassword({
        email,
        password: pwd
      });
      if (error) {
        return { ok: false, error: error.message || 'Invalid email or password.' };
      }
      this.user = this.formatSupabaseUser(data.user);
      const loadRes = await this.loadSupabaseAttendees();
      if (!loadRes.ok) {
        return { ok: true, warning: loadRes.error };
      }
      return { ok: true };
    } else {
      // Local Demo Mode login
      const displayName = email.includes('@') ? email.split('@')[0] : email;
      this.user = { email, displayName };
      try {
        localStorage.setItem(STORAGE_DEMO_USER_KEY, JSON.stringify(this.user));
      } catch {
        // ignore
      }
      this.emit('auth');
      return { ok: true };
    }
  }

  async signOut() {
    if (this.mode === 'supabase' && this.supabase) {
      this.teardownRealtime();
      await this.supabase.auth.signOut();
      this.user = null;
      this.attendees = [];
    } else {
      this.user = null;
      localStorage.removeItem(STORAGE_DEMO_USER_KEY);
    }
    this.emit('auth');
  }

  async saveSupabaseConfig(url, anonKey) {
    const cleanUrl = sanitizeCredential(url).replace(/\/+$/, '');
    const cleanKey = sanitizeCredential(anonKey);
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
    if (this.mode === 'supabase' && this.supabase && this.user) {
      await this.loadSupabaseAttendees();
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
    const by = nextChecked ? this.getStaffDisplayName() : '';

    const updated = {
      ...current,
      checked_in: nextChecked,
      checked_in_at: nowIso,
      checked_in_by: by
    };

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
        this.attendees = prev;
        this.emit('data');
        throw new Error(error.message || 'Failed to sync check-in.');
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
      ticket_code: (input.ticket_code || '').trim(),
      name: (input.name || '').trim(),
      company: (input.company || '').trim(),
      category: (input.category || 'Walk-in').trim() || 'Walk-in',
      email: (input.email || '').trim(),
      phone: (input.phone || '').trim(),
      seat: (input.seat || '').trim(),
      notes: (input.notes || '').trim(),
      checked_in: checkedIn,
      checked_in_at: checkedIn ? nowIso : null,
      checked_in_by: checkedIn ? this.getStaffDisplayName() : '',
      is_walk_in: Boolean(input.is_walk_in)
    };

    if (!payload.name) {
      throw new Error('Please enter the attendee name.');
    }

    if (this.mode === 'supabase' && this.supabase) {
      const { data, error } = await this.supabase
        .from('attendees')
        .insert(payload)
        .select()
        .single();

      if (error) throw new Error(error.message || 'Failed to add attendee.');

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
      ticket_code: (patch.ticket_code ?? this.attendees[idx].ticket_code).trim(),
      name: (patch.name ?? this.attendees[idx].name).trim(),
      company: (patch.company ?? this.attendees[idx].company).trim(),
      category: (patch.category ?? this.attendees[idx].category).trim() || 'Pre-Registered',
      email: (patch.email ?? this.attendees[idx].email).trim(),
      phone: (patch.phone ?? this.attendees[idx].phone).trim(),
      seat: (patch.seat ?? this.attendees[idx].seat).trim(),
      notes: (patch.notes ?? this.attendees[idx].notes).trim()
    };

    if (!cleanPatch.name) throw new Error('Name cannot be empty.');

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
        throw new Error(error.message || 'Failed to update attendee.');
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
        throw new Error(error.message || 'Failed to delete attendee.');
      }
    } else {
      this.persistLocal();
    }
  }

  async bulkImport(rows, importMode = 'append') {
    const nowIso = new Date().toISOString();
    const cleaned = rows
      .filter((r) => r && (String(r.name || '').trim() || String(r.ticket_code || '').trim()))
      .map((r) => ({
        ticket_code: String(r.ticket_code || '').trim(),
        name: String(r.name || r.ticket_code || '').trim(),
        company: String(r.company || '').trim(),
        category: String(r.category || 'Pre-Registered').trim() || 'Pre-Registered',
        email: String(r.email || '').trim(),
        phone: String(r.phone || '').trim(),
        seat: String(r.seat || '').trim(),
        notes: String(r.notes || '').trim(),
        checked_in: Boolean(r.checked_in),
        checked_in_at: r.checked_in ? (r.checked_in_at || nowIso) : null,
        checked_in_by: r.checked_in ? (r.checked_in_by || 'Imported') : '',
        is_walk_in: Boolean(r.is_walk_in)
      }));

    if (cleaned.length === 0) {
      throw new Error('No valid attendee rows found.');
    }

    if (this.mode === 'supabase' && this.supabase) {
      if (importMode === 'replace') {
        const { error: delErr } = await this.supabase
          .from('attendees')
          .delete()
          .neq('id', '00000000-0000-0000-0000-000000000000');
        if (delErr) throw new Error('Failed to clear existing list: ' + delErr.message);
      }

      const chunkSize = 200;
      for (let i = 0; i < cleaned.length; i += chunkSize) {
        const chunk = cleaned.slice(i, i + chunkSize);
        const { error } = await this.supabase.from('attendees').insert(chunk);
        if (error) throw new Error('Bulk import failed: ' + error.message);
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
