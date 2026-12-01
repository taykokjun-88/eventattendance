// Sample attendees for Local Demo Mode (Student, UBD Staff, Public)
const now = Date.now();
const minsAgo = (m) => new Date(now - m * 60 * 1000).toISOString();

export const SAMPLE_ATTENDEES = [
  {
    id: 'demo-001',
    ticket_code: '23B1001',
    name: 'Marcus Lin',
    company: 'SDS',
    category: 'Student',
    notes: '',
    checked_in: true,
    checked_in_at: minsAgo(18),
    checked_in_by: 'staff1',
    is_walk_in: false,
    created_at: minsAgo(1440)
  },
  {
    id: 'demo-002',
    ticket_code: '',
    name: 'Dr. Sarah Chen',
    company: 'FASS',
    category: 'UBD Staff',
    notes: 'Faculty representative',
    checked_in: true,
    checked_in_at: minsAgo(12),
    checked_in_by: 'staff2',
    is_walk_in: false,
    created_at: minsAgo(1440)
  },
  {
    id: 'demo-003',
    ticket_code: '22B2045',
    name: 'Wei Zhang',
    company: 'FOS',
    category: 'Student',
    notes: '',
    checked_in: false,
    checked_in_at: null,
    checked_in_by: '',
    is_walk_in: false,
    created_at: minsAgo(1400)
  },
  {
    id: 'demo-004',
    ticket_code: '',
    name: 'David Tan',
    company: '',
    category: 'Public',
    notes: 'Invited guest',
    checked_in: false,
    checked_in_at: null,
    checked_in_by: '',
    is_walk_in: false,
    created_at: minsAgo(1350)
  },
  {
    id: 'demo-005',
    ticket_code: '24B3018',
    name: 'Aisha Rahman',
    company: 'UBDSBE',
    category: 'Student',
    notes: '',
    checked_in: true,
    checked_in_at: minsAgo(5),
    checked_in_by: 'staff3',
    is_walk_in: false,
    created_at: minsAgo(1300)
  },
  {
    id: 'demo-006',
    ticket_code: '',
    name: 'Haji Amirul',
    company: 'FIT',
    category: 'UBD Staff',
    notes: '',
    checked_in: false,
    checked_in_at: null,
    checked_in_by: '',
    is_walk_in: false,
    created_at: minsAgo(1250)
  }
];
