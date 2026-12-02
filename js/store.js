import { SAMPLE_ATTENDEES } from './sampleData.js';

const STORAGE_DATA_KEY = 'event_attendance_demo_data_v3';
const STORAGE_EVENTS_KEY = 'event_attendance_demo_events_v3';
const STORAGE_ACTIVE_EVENT_KEY = 'event_attendance_active_event_v1';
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

const UBD_STUDENT_ID_PATTERN = /\b(2\d[bmdBMD]\d{4})\b/;

function resolveStudentFields(nameVal, roleVal, studentIdVal, emailVal) {
  const name = String(nameVal || '').trim();
  let studentId = String(studentIdVal || '').trim().toUpperCase();
  if (!studentId) {
    const m = name.match(UBD_STUDENT_ID_PATTERN);
    if (m) studentId = m[1].toUpperCase();
  }
  const role = studentId ? 'Student' : (String(roleVal || 'Student').trim() || 'Student');
  let email = String(emailVal || '').trim();
  if (role === 'Student' && studentId && !email) {
    email = `${studentId.toLowerCase()}@ubd.edu.bn`;
  }
  return { name, role, studentId: role === 'Student' ? studentId : '', email };
}

function todayIsoDate() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export class AttendanceStore {
  constructor() {
    this.mode = 'local'; // 'supabase' | 'local'
    this.connectionStatus = 'local'; // 'connected' | 'connecting' | 'error' | 'local'
    this.connectionError = '';
    this.events = [];
    this.activeEventId = localStorage.getItem(STORAGE_ACTIVE_EVENT_KEY) || '';
    this.attendees = []; // attendees for the currently active event
    this.allLocalAttendees = []; // local demo mode cache across all events
    this.supabase = null;
    this.realtimeChannel = null;
    this.broadcastChannel = null;
    this.authSub = null;
    this.listeners = new Set();
    this.configSource = 'none';
    this.config = { supabaseUrl: '', supabaseAnonKey: '' };
    this.user = null;
    this.authReady = false;
    this.needsEventsMigration = false;
    this.meta = this.loadMeta();
  }

  loadMeta() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_META_KEY) || '{}');
      return {
        defaultEventName: saved.eventName || 'UBD Main Event',
        soundEnabled: saved.soundEnabled !== false
      };
    } catch {
      return {
        defaultEventName: 'UBD Main Event',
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

  getActiveEvent() {
    return this.events.find((e) => e.id === this.activeEventId) || this.events[0] || null;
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
      // Expected in static local mode
    }

    if (envCfg.eventName) {
      this.meta.defaultEventName = envCfg.eventName;
    }

    let savedCfg = { supabaseUrl: '', supabaseAnonKey: '' };
    try {
      savedCfg = JSON.parse(localStorage.getItem(STORAGE_CFG_KEY) || '{}');
    } catch {
      savedCfg = {};
    }

    // Prefer Vercel server environment config (/api/config) over stale browser localStorage
    if (envCfg.supabaseUrl && envCfg.supabaseAnonKey) {
      this.config = {
        supabaseUrl: sanitizeCredential(envCfg.supabaseUrl).replace(/\/+$/, ''),
        supabaseAnonKey: sanitizeCredential(envCfg.supabaseAnonKey)
      };
      this.configSource = 'env';
      // Clear stale localStorage override so all devices stay synced with Vercel env
      try { localStorage.removeItem(STORAGE_CFG_KEY); } catch { /* ignore */ }
    } else if (savedCfg.supabaseUrl && savedCfg.supabaseAnonKey) {
      this.config = {
        supabaseUrl: sanitizeCredential(savedCfg.supabaseUrl).replace(/\/+$/, ''),
        supabaseAnonKey: sanitizeCredential(savedCfg.supabaseAnonKey)
      };
      this.configSource = 'localStorage';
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
    this.needsEventsMigration = false;

    try {
      this.user = JSON.parse(localStorage.getItem(STORAGE_DEMO_USER_KEY) || 'null');
    } catch {
      this.user = null;
    }

    try {
      const rawEvents = localStorage.getItem(STORAGE_EVENTS_KEY);
      const rawAttendees = localStorage.getItem(STORAGE_DATA_KEY);
      if (rawEvents && rawAttendees) {
        this.events = JSON.parse(rawEvents);
        this.allLocalAttendees = JSON.parse(rawAttendees);
      } else {
        const defaultEvent = {
          id: 'demo-event-1',
          name: this.meta.defaultEventName || 'UBD Main Event',
          event_date: todayIsoDate(),
          created_at: new Date().toISOString()
        };
        this.events = [defaultEvent];
        this.allLocalAttendees = SAMPLE_ATTENDEES.map((a) => ({
          ...a,
          event_id: defaultEvent.id
        }));
        this.persistLocal();
      }
    } catch {
      const defaultEvent = {
        id: 'demo-event-1',
        name: 'UBD Main Event',
        event_date: todayIsoDate(),
        created_at: new Date().toISOString()
      };
      this.events = [defaultEvent];
      this.allLocalAttendees = SAMPLE_ATTENDEES.map((a) => ({ ...a, event_id: defaultEvent.id }));
    }

    this.ensureValidActiveEvent();
    this.syncActiveLocalAttendees();

    if (typeof BroadcastChannel !== 'undefined' && !this.broadcastChannel) {
      this.broadcastChannel = new BroadcastChannel('event-attendance-local-sync-v3');
      this.broadcastChannel.onmessage = (event) => {
        if (this.mode !== 'local') return;
        if (event.data && event.data.type === 'sync') {
          if (Array.isArray(event.data.events)) this.events = event.data.events;
          if (Array.isArray(event.data.attendees)) this.allLocalAttendees = event.data.attendees;
          this.ensureValidActiveEvent();
          this.syncActiveLocalAttendees();
          this.emit('remote');
        }
      };
    }

    this.emit('init');
  }

  ensureValidActiveEvent() {
    if (!this.events.length) {
      this.activeEventId = '';
      return;
    }
    if (!this.events.some((e) => e.id === this.activeEventId)) {
      this.activeEventId = this.events[0].id;
    }
    try {
      localStorage.setItem(STORAGE_ACTIVE_EVENT_KEY, this.activeEventId);
    } catch {
      // ignore
    }
  }

  syncActiveLocalAttendees() {
    this.attendees = this.allLocalAttendees.filter((a) => a.event_id === this.activeEventId);
  }

  persistLocal() {
    try {
      localStorage.setItem(STORAGE_EVENTS_KEY, JSON.stringify(this.events));
      localStorage.setItem(STORAGE_DATA_KEY, JSON.stringify(this.allLocalAttendees));
    } catch (err) {
      console.warn('localStorage write failed:', err);
    }
    if (this.broadcastChannel) {
      this.broadcastChannel.postMessage({
        type: 'sync',
        events: this.events,
        attendees: this.allLocalAttendees
      });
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

      const { data: sessionData } = await client.auth.getSession();
      this.user = this.formatSupabaseUser(sessionData?.session?.user || null);

      const { data: listenerData } = client.auth.onAuthStateChange((_event, session) => {
        const nextUser = this.formatSupabaseUser(session?.user || null);
        const changed = nextUser?.email !== this.user?.email;
        this.user = nextUser;
        if (this.user && changed) {
          this.loadSupabaseData();
        } else if (!this.user) {
          this.teardownRealtime();
          this.attendees = [];
          this.events = [];
          this.emit('auth');
        }
      });
      this.authSub = listenerData?.subscription || null;

      if (this.user) {
        return await this.loadSupabaseData();
      } else {
        this.connectionStatus = 'connected';
        this.connectionError = '';
        this.attendees = [];
        this.events = [];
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

  async loadSupabaseData() {
    if (!this.supabase) return { ok: false, error: 'Supabase client not initialized.' };
    try {
      // 1. Load events
      const { data: evData, error: evErr } = await this.supabase
        .from('events')
        .select('*')
        .order('created_at', { ascending: false });

      if (evErr) {
        // Fallback if user hasn't run multi-event SQL migration yet
        if (evErr.message && (evErr.message.includes('events') || evErr.code === '42P01' || evErr.code === 'PGRST205')) {
          this.needsEventsMigration = true;
          this.events = [{ id: 'legacy', name: this.meta.defaultEventName || 'Main Event', event_date: todayIsoDate() }];
          this.activeEventId = 'legacy';
          return await this.loadLegacyAttendees();
        }
        throw new Error(evErr.message);
      }

      this.needsEventsMigration = false;
      this.events = evData || [];

      // If no event exists yet, create a default one automatically
      if (this.events.length === 0) {
        const { data: created, error: createErr } = await this.supabase
          .from('events')
          .insert({ name: this.meta.defaultEventName || 'Main Event', event_date: todayIsoDate() })
          .select()
          .single();
        if (createErr) throw new Error(createErr.message);
        this.events = [created];

        // Attach any pre-existing attendees with null event_id to this first event
        await this.supabase
          .from('attendees')
          .update({ event_id: created.id })
          .is('event_id', null);
      }

      this.ensureValidActiveEvent();
      await this.loadActiveEventAttendees();
      this.subscribeSupabaseRealtime();
      this.connectionStatus = 'connected';
      this.connectionError = '';
      this.emit('init');
      return { ok: true };
    } catch (err) {
      this.connectionStatus = 'error';
      this.connectionError = err.message || 'Failed to load data from Supabase.';
      this.emit('status');
      return { ok: false, error: this.connectionError };
    }
  }

  async loadLegacyAttendees() {
    const { data, error } = await this.supabase
      .from('attendees')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    this.attendees = data || [];
    this.connectionStatus = 'connected';
    this.connectionError = '';
    this.subscribeSupabaseRealtime();
    this.emit('init');
    return { ok: true };
  }

  async loadActiveEventAttendees() {
    if (!this.supabase || !this.activeEventId) {
      this.attendees = [];
      return;
    }
    if (this.needsEventsMigration) {
      await this.loadLegacyAttendees();
      return;
    }
    const { data, error } = await this.supabase
      .from('attendees')
      .select('*')
      .eq('event_id', this.activeEventId)
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    this.attendees = data || [];
  }

  subscribeSupabaseRealtime() {
    if (!this.supabase) return;
    this.teardownRealtime();

    const channel = this.supabase.channel('public:attendance-live');

    if (!this.needsEventsMigration) {
      channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'events' },
        (payload) => {
          const { eventType, new: newRow, old: oldRow } = payload;
          if (eventType === 'INSERT' && newRow) {
            if (!this.events.some((e) => e.id === newRow.id)) {
              this.events = [newRow, ...this.events];
              this.emit('remote');
            }
          } else if (eventType === 'UPDATE' && newRow) {
            const idx = this.events.findIndex((e) => e.id === newRow.id);
            if (idx >= 0) {
              const next = [...this.events];
              next[idx] = newRow;
              this.events = next;
              this.emit('remote');
            }
          } else if (eventType === 'DELETE' && oldRow) {
            this.events = this.events.filter((e) => e.id !== oldRow.id);
            if (this.activeEventId === oldRow.id) {
              this.ensureValidActiveEvent();
              this.loadActiveEventAttendees().then(() => this.emit('remote'));
            } else {
              this.emit('remote');
            }
          }
        }
      );
    }

    channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'attendees' },
      (payload) => {
        const { eventType, new: newRow, old: oldRow } = payload;
        const matchesActive = (row) =>
          this.needsEventsMigration || !row || !row.event_id || row.event_id === this.activeEventId;

        if (eventType === 'INSERT' && newRow && matchesActive(newRow)) {
          if (!this.attendees.some((a) => a.id === newRow.id)) {
            this.attendees = [newRow, ...this.attendees];
            this.emit('remote');
          }
        } else if (eventType === 'UPDATE' && newRow) {
          if (matchesActive(newRow)) {
            const idx = this.attendees.findIndex((a) => a.id === newRow.id);
            if (idx >= 0) {
              const next = [...this.attendees];
              next[idx] = newRow;
              this.attendees = next;
            } else {
              this.attendees = [newRow, ...this.attendees];
            }
            this.emit('remote');
          } else {
            this.attendees = this.attendees.filter((a) => a.id !== newRow.id);
            this.emit('remote');
          }
        } else if (eventType === 'DELETE' && oldRow) {
          this.attendees = this.attendees.filter((a) => a.id !== oldRow.id);
          this.emit('remote');
        }
      }
    );

    this.realtimeChannel = channel.subscribe((status) => {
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

  // ==================== Event Management ====================
  async selectEvent(eventId) {
    if (!eventId || eventId === this.activeEventId) return;
    this.activeEventId = eventId;
    try {
      localStorage.setItem(STORAGE_ACTIVE_EVENT_KEY, eventId);
    } catch {
      // ignore
    }

    if (this.mode === 'supabase' && this.supabase) {
      await this.loadActiveEventAttendees();
    } else {
      this.syncActiveLocalAttendees();
    }
    this.emit('event');
  }

  async createEvent({ name, event_date = '' }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Please enter an event name.');
    const cleanDate = String(event_date || '').trim();

    if (this.mode === 'supabase' && this.supabase) {
      if (this.needsEventsMigration) {
        throw new Error('Please run the updated schema.sql in Supabase SQL Editor first to enable multiple events.');
      }
      const { data, error } = await this.supabase
        .from('events')
        .insert({ name: cleanName, event_date: cleanDate })
        .select()
        .single();
      if (error) throw new Error(error.message || 'Failed to create event.');

      if (!this.events.some((e) => e.id === data.id)) {
        this.events = [data, ...this.events];
      }
      await this.selectEvent(data.id);
      return data;
    } else {
      const created = {
        id: generateId(),
        name: cleanName,
        event_date: cleanDate,
        created_at: new Date().toISOString()
      };
      this.events = [created, ...this.events];
      this.activeEventId = created.id;
      localStorage.setItem(STORAGE_ACTIVE_EVENT_KEY, created.id);
      this.syncActiveLocalAttendees();
      this.persistLocal();
      this.emit('event');
      return created;
    }
  }

  async updateEvent(eventId, { name, event_date }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Event name cannot be empty.');
    const cleanDate = String(event_date ?? '').trim();

    if (this.mode === 'supabase' && this.supabase) {
      if (this.needsEventsMigration) {
        this.events = this.events.map((e) => (e.id === eventId ? { ...e, name: cleanName, event_date: cleanDate } : e));
        this.saveMeta({ defaultEventName: cleanName });
        return;
      }
      const { error } = await this.supabase
        .from('events')
        .update({ name: cleanName, event_date: cleanDate })
        .eq('id', eventId);
      if (error) throw new Error(error.message || 'Failed to update event.');
      this.events = this.events.map((e) => (e.id === eventId ? { ...e, name: cleanName, event_date: cleanDate } : e));
      this.emit('event');
    } else {
      this.events = this.events.map((e) => (e.id === eventId ? { ...e, name: cleanName, event_date: cleanDate } : e));
      this.persistLocal();
      this.emit('event');
    }
  }

  async deleteEvent(eventId) {
    if (this.events.length <= 1) {
      throw new Error('You must keep at least one event.');
    }
    if (this.mode === 'supabase' && this.supabase) {
      if (this.needsEventsMigration) return;
      const { error } = await this.supabase.from('events').delete().eq('id', eventId);
      if (error) throw new Error(error.message || 'Failed to delete event.');
      this.events = this.events.filter((e) => e.id !== eventId);
      this.ensureValidActiveEvent();
      await this.loadActiveEventAttendees();
      this.emit('event');
    } else {
      this.events = this.events.filter((e) => e.id !== eventId);
      this.allLocalAttendees = this.allLocalAttendees.filter((a) => a.event_id !== eventId);
      this.ensureValidActiveEvent();
      this.syncActiveLocalAttendees();
      this.persistLocal();
      this.emit('event');
    }
  }

  // ==================== Auth ====================
  async signIn(emailInput, password) {
    const email = String(emailInput || '').trim();
    const pwd = String(password || '');
    if (!email || !pwd) {
      return { ok: false, error: 'Please enter both Email and Password.' };
    }

    if (this.mode === 'supabase' && this.supabase) {
      const { data, error } = await this.supabase.auth.signInWithPassword({ email, password: pwd });
      if (error) return { ok: false, error: error.message || 'Invalid email or password.' };
      this.user = this.formatSupabaseUser(data.user);
      const loadRes = await this.loadSupabaseData();
      if (!loadRes.ok) return { ok: true, warning: loadRes.error };
      return { ok: true };
    } else {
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
      this.events = [];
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
      await this.loadSupabaseData();
    } else {
      this.emit('data');
    }
  }

  // ==================== Attendees CRUD ====================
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
      this.allLocalAttendees = this.allLocalAttendees.map((a) => (a.id === id ? updated : a));
      this.persistLocal();
    }

    return updated;
  }

  async addAttendee(input) {
    const nowIso = new Date().toISOString();
    const checkedIn = Boolean(input.checked_in);
    const { name, role, studentId, email } = resolveStudentFields(
      input.name,
      input.category || 'Student',
      input.ticket_code,
      input.email
    );

    const payload = {
      ticket_code: studentId,
      name,
      company: (input.company || '').trim(),
      category: role,
      email,
      phone: (input.phone || '').trim(),
      seat: (input.seat || '').trim(),
      notes: (input.notes || '').trim(),
      checked_in: checkedIn,
      checked_in_at: checkedIn ? nowIso : null,
      checked_in_by: checkedIn ? this.getStaffDisplayName() : '',
      is_walk_in: Boolean(input.is_walk_in)
    };

    if (!this.needsEventsMigration && this.activeEventId) {
      payload.event_id = this.activeEventId;
    }

    if (!payload.name) throw new Error('Please enter the attendee name.');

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
        event_id: this.activeEventId,
        created_at: nowIso
      };
      this.allLocalAttendees = [localRecord, ...this.allLocalAttendees];
      this.syncActiveLocalAttendees();
      this.persistLocal();
      this.emit('data');
      return localRecord;
    }
  }

  async updateAttendee(id, patch) {
    const idx = this.attendees.findIndex((a) => a.id === id);
    if (idx === -1) return null;

    const { name, role, studentId, email } = resolveStudentFields(
      patch.name ?? this.attendees[idx].name,
      patch.category ?? this.attendees[idx].category,
      patch.ticket_code ?? this.attendees[idx].ticket_code,
      patch.email ?? this.attendees[idx].email
    );

    const cleanPatch = {
      ticket_code: studentId,
      name,
      company: (patch.company ?? this.attendees[idx].company).trim(),
      category: role,
      email,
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
      const { error } = await this.supabase.from('attendees').update(cleanPatch).eq('id', id);
      if (error) {
        this.attendees = prev;
        this.emit('data');
        throw new Error(error.message || 'Failed to update attendee.');
      }
    } else {
      this.allLocalAttendees = this.allLocalAttendees.map((a) => (a.id === id ? nextList[idx] : a));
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
      this.allLocalAttendees = this.allLocalAttendees.filter((a) => a.id !== id);
      this.persistLocal();
    }
  }

  async bulkImport(rows, importMode = 'append') {
    const nowIso = new Date().toISOString();
    const cleaned = rows
      .filter((r) => r && (String(r.name || '').trim() || String(r.ticket_code || '').trim()))
      .map((r) => {
        const { name, role, studentId, email } = resolveStudentFields(
          r.name || r.ticket_code,
          r.category || 'Public',
          r.ticket_code,
          r.email
        );
        const rec = {
          ticket_code: studentId,
          name: name || studentId,
          company: String(r.company || '').trim(),
          category: role,
          email,
          phone: String(r.phone || '').trim(),
          seat: String(r.seat || '').trim(),
          notes: String(r.notes || '').trim(),
          checked_in: Boolean(r.checked_in),
          checked_in_at: r.checked_in ? (r.checked_in_at || nowIso) : null,
          checked_in_by: r.checked_in ? (r.checked_in_by || 'Imported') : '',
          is_walk_in: Boolean(r.is_walk_in)
        };
        if (!this.needsEventsMigration && this.activeEventId) {
          rec.event_id = this.activeEventId;
        }
        return rec;
      });

    if (cleaned.length === 0) throw new Error('No valid attendee rows found.');

    if (this.mode === 'supabase' && this.supabase) {
      if (importMode === 'replace') {
        const query = this.supabase.from('attendees').delete();
        const { error: delErr } = this.needsEventsMigration
          ? await query.neq('id', '00000000-0000-0000-0000-000000000000')
          : await query.eq('event_id', this.activeEventId);
        if (delErr) throw new Error('Failed to clear existing list for this event: ' + delErr.message);
      }

      const chunkSize = 200;
      for (let i = 0; i < cleaned.length; i += chunkSize) {
        const chunk = cleaned.slice(i, i + chunkSize);
        const { error } = await this.supabase.from('attendees').insert(chunk);
        if (error) throw new Error('Bulk import failed: ' + error.message);
      }

      await this.loadActiveEventAttendees();
      this.emit('data');
      return cleaned.length;
    } else {
      const localRows = cleaned.map((r) => ({
        id: generateId(),
        ...r,
        event_id: this.activeEventId,
        created_at: nowIso
      }));
      if (importMode === 'replace') {
        this.allLocalAttendees = [
          ...localRows,
          ...this.allLocalAttendees.filter((a) => a.event_id !== this.activeEventId)
        ];
      } else {
        this.allLocalAttendees = [...localRows, ...this.allLocalAttendees];
      }
      this.syncActiveLocalAttendees();
      this.persistLocal();
      this.emit('data');
      return localRows.length;
    }
  }

  async resetDemoData() {
    if (this.mode !== 'local') return;
    const defaultEvent = {
      id: 'demo-event-1',
      name: this.meta.defaultEventName || 'UBD Main Event',
      event_date: todayIsoDate(),
      created_at: new Date().toISOString()
    };
    this.events = [defaultEvent];
    this.activeEventId = defaultEvent.id;
    this.allLocalAttendees = SAMPLE_ATTENDEES.map((a) => ({ ...a, event_id: defaultEvent.id }));
    this.syncActiveLocalAttendees();
    this.persistLocal();
    this.emit('init');
  }
}
