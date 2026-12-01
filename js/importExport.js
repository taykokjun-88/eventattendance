// Smart CSV & Excel (.xlsx / .xls) importer/exporter with auto-classification for Language Centre, UBD

const COLUMN_ALIASES = {
  ticket_code: [
    'student id', 'student_id', 'studentid', 'reg no', 'reg. no', 'registration number',
    'registration no', 'student registration', 'matric', 'matric no', 'matric number',
    'id number', 'id no', 'student no', 'ticket_code', 'ticket code', 'id',
    '学号', '学生证号', '编号'
  ],
  name: [
    'full name', 'fullname', 'student name', 'participant name', 'attendee name',
    'your name', 'name', 'attendee', 'guest', '姓名', '名字', '参会人'
  ],
  company: [
    'fico', 'f.i.c.o', 'faculty / institute / centre / office', 'faculty/institute/centre/office',
    'faculty', 'institute', 'centre', 'center', 'office', 'department', 'dept',
    'school', 'programme', 'program', 'major', 'affiliation', 'organization', 'org', 'company',
    '所属院系', '院系', '学院', '系别', '部门'
  ],
  category: [
    'role', 'identity', 'category', 'attendee type', 'participant type', 'designation',
    'status_type', 'ubd student', 'affiliation type', 'type', 'group', '身份', '类别', '分组'
  ],
  phone: [
    'phone', 'mobile', 'tel', 'telephone', 'contact', 'hp', 'whatsapp', '手机', '电话'
  ],
  email: ['email', 'e-mail', 'mail', '邮箱'],
  seat: ['seat', 'table', 'hall', 'room', '座位', '桌号'],
  notes: ['notes', 'note', 'remark', 'remarks', 'comment', 'dietary', '备注', '说明'],
  checked_in: ['checked_in', 'checked in', 'attendance', 'attended', 'check-in', '签到', '已签到']
};

const KNOWN_UBD_FICOS = [
  'lc', 'language centre', 'language center',
  'fass', 'fos', 'fit', 'sds', 'ubdsbe', 'sbe', 'shbie', 'ihs', 'paprsb', 'soascis', 'apb', 'apbm',
  'academy of brunei studies', 'faculty of arts', 'faculty of science', 'faculty of integrated',
  'school of business', 'school of digital', 'institute of health', 'institute of asian',
  'institute of policy', 'centre for lifelong', 'c3l', 'ilias', 'ias', 'ips', 'library', 'ubd'
];

const EMPTY_PLACEHOLDERS = new Set([
  '', '-', '--', '—', 'n/a', 'na', 'none', 'nil', 'null', 'not applicable', 'no', '无', '没有', '不适用'
]);

function cleanValue(val) {
  const s = String(val ?? '').trim();
  if (EMPTY_PLACEHOLDERS.has(s.toLowerCase())) return '';
  return s;
}

function normalizeHeader(h) {
  return String(h || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[()[\]:?]/g, ' ')
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

function mapHeaderToField(header) {
  const norm = normalizeHeader(header);
  if (!norm) return null;
  // Ignore Google Forms Timestamp column
  if (norm === 'timestamp' || norm === 'submitted at' || norm === 'submission time') return null;

  // Exact match first
  for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
    if (aliases.some((a) => norm === a)) return field;
  }
  // Substring match for long Google Forms question headers
  for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
    if (aliases.some((a) => a.length >= 3 && norm.includes(a))) return field;
  }
  return null;
}

function parseBool(val) {
  if (typeof val === 'boolean') return val;
  const s = String(val || '').trim().toLowerCase();
  return ['true', '1', 'yes', 'y', 'checked', 'checked in', 'attended', 'present', '是', '已签到', '✓', '✔'].includes(s);
}

function looksLikeUbdFico(ficoText) {
  const s = String(ficoText || '').trim().toLowerCase();
  if (!s) return false;
  return KNOWN_UBD_FICOS.some((k) => s === k || s.includes(k));
}

// UBD Student ID pattern: 2XBXXXX (e.g. 23B1234, also supports 2XM/2XD for postgrad)
const UBD_STUDENT_ID_EXACT = /^2\d[bmdBMD]\d{4}$/;
const UBD_STUDENT_ID_EXTRACT = /\b(2\d[bmdBMD]\d{4})\b/;

function extractStudentId(val) {
  const s = cleanValue(val);
  if (!s) return '';
  const match = s.match(UBD_STUDENT_ID_EXTRACT);
  if (match) return match[1].toUpperCase();
  // Fallback for other numeric student IDs (must contain digits so words like "Staff"/"Public" are ignored)
  if (/\d/.test(s) && s.length >= 4 && s.length <= 20 && !/\s/.test(s)) {
    return s.toUpperCase();
  }
  return '';
}

function looksLikeStudentId(idText) {
  return Boolean(extractStudentId(idText));
}

function autoClassifyRole(rawRole, studentId, fico) {
  // Rule: If a valid Student ID (e.g. 2XBXXXX) is present, role is ALWAYS Student
  if (looksLikeStudentId(studentId)) {
    return 'Student';
  }

  const s = cleanValue(rawRole).toLowerCase();
  if (s) {
    if (
      s.includes('student') || s.includes('undergrad') || s.includes('postgrad') ||
      s.includes('gennext') || s.includes('pelajar') || s.includes('学生') || s.includes('學生')
    ) {
      return 'Student';
    }
    if (
      s.includes('ubd staff') || s.includes('staff') || s.includes('lecturer') ||
      s.includes('professor') || s.includes('academic') || s.includes('admin') ||
      s.includes('kakitangan') || s.includes('教职') || s.includes('职员')
    ) {
      return 'UBD Staff';
    }
    if (
      s.includes('public') || s.includes('external') || s.includes('community') ||
      s.includes('guest') || s.includes('visitor') || s.includes('awam') ||
      s.includes('公众') || s.includes('公眾')
    ) {
      return 'Public';
    }
  }

  if (looksLikeUbdFico(fico)) return 'UBD Staff';
  return 'Public';
}

// RFC-4180 compliant CSV parser
function parseCsvText(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  const clean = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell);
        cell = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => String(c || '').trim() !== ''));
}

function rawTableToAttendees(matrix) {
  if (!matrix || matrix.length < 2) {
    throw new Error('No valid data rows found (file must include a header row and at least one attendee).');
  }

  const headers = matrix[0].map((h) => String(h || '').trim());
  const mapping = headers.map((h) => mapHeaderToField(h));

  // If no 'name' column detected, fallback to first unmapped non-timestamp column
  if (!mapping.includes('name')) {
    const firstValid = headers.findIndex((h, idx) => {
      const n = normalizeHeader(h);
      return mapping[idx] === null && n !== 'timestamp' && n !== 'no' && n !== '#';
    });
    mapping[firstValid >= 0 ? firstValid : 0] = 'name';
  }

  const detectedColumns = {};
  headers.forEach((h, idx) => {
    if (mapping[idx] && !detectedColumns[mapping[idx]]) {
      detectedColumns[mapping[idx]] = h;
    }
  });

  const attendees = [];
  const summary = { Student: 0, 'UBD Staff': 0, Public: 0, ficos: new Set() };

  for (let i = 1; i < matrix.length; i++) {
    const cols = matrix[i];
    if (!cols || cols.every((c) => String(c ?? '').trim() === '')) continue;

    const record = {
      ticket_code: '',
      name: '',
      company: '',
      category: '',
      phone: '',
      email: '',
      seat: '',
      notes: '',
      checked_in: false,
      is_walk_in: false
    };

    for (let c = 0; c < mapping.length; c++) {
      const field = mapping[c];
      if (!field) continue;
      const val = cols[c];
      if (val === undefined || val === null) continue;
      if (field === 'checked_in') {
        record.checked_in = parseBool(val);
      } else {
        const cleaned = cleanValue(val);
        if (cleaned) record[field] = cleaned;
      }
    }

    if (record.name || record.ticket_code) {
      // Normalize Student ID (extract 2XBXXXX if embedded, ignore non-ID words like "Staff"/"Public")
      let normalizedId = extractStudentId(record.ticket_code);
      // If Student ID column was empty or unmapped, scan all cells in row for 2XBXXXX
      if (!normalizedId) {
        for (let c = 0; c < cols.length; c++) {
          const m = String(cols[c] ?? '').match(UBD_STUDENT_ID_EXTRACT);
          if (m) {
            normalizedId = m[1].toUpperCase();
            break;
          }
        }
      }
      record.ticket_code = normalizedId;

      if (!record.name) record.name = record.ticket_code;
      const role = autoClassifyRole(record.category, record.ticket_code, record.company);
      record.category = role;
      // Only Students keep Student ID; auto-generate UBD student email if missing
      if (role !== 'Student') {
        record.ticket_code = '';
      } else if (record.ticket_code && !record.email) {
        record.email = `${record.ticket_code.toLowerCase()}@ubd.edu.bn`;
      }
      if (summary[role] !== undefined) summary[role]++;
      if (record.company) summary.ficos.add(record.company);
      attendees.push(record);
    }
  }

  return {
    headers,
    mapping,
    detectedColumns,
    summary: {
      Student: summary.Student,
      'UBD Staff': summary['UBD Staff'],
      Public: summary.Public,
      ficoCount: summary.ficos.size
    },
    attendees
  };
}

export async function parseAttendeeFile(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();

  if ((ext === 'xlsx' || ext === 'xls') && window.XLSX) {
    const buf = await file.arrayBuffer();
    const workbook = window.XLSX.read(buf, { type: 'array' });
    const firstSheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[firstSheetName];
    const matrix = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    return rawTableToAttendees(matrix);
  }

  if (ext === 'xlsx' || ext === 'xls') {
    throw new Error('Excel parser failed to load. Check your connection or save the file as CSV.');
  }

  const text = await file.text();
  const matrix = parseCsvText(text);
  return rawTableToAttendees(matrix);
}

function formatDateTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return iso;
  }
}

function buildAttendeeSheetRows(list, groupLabel = null) {
  return list.map((a, idx) => {
    const role = a.category || (a.ticket_code ? 'Student' : 'Public');
    const autoEmail =
      a.email || (role === 'Student' && a.ticket_code ? `${a.ticket_code.toLowerCase()}@ubd.edu.bn` : '');
    const row = {
      No: idx + 1,
      Name: a.name || '',
      Role: role,
      'Student ID': a.ticket_code || '',
      FICO: a.company || '',
      Email: autoEmail,
      Status: a.checked_in ? 'Checked In' : 'Not Checked In',
      Registration: a.is_walk_in ? 'Walk-in' : 'Pre-Registered',
      'Check-in Time': formatDateTime(a.checked_in_at),
      'Checked In By': a.checked_in_by || '',
      Notes: a.notes || ''
    };
    if (groupLabel) {
      return { Section: groupLabel, ...row };
    }
    return row;
  });
}

function splitAttendanceGroups(attendees) {
  const checkedPreReg = attendees
    .filter((a) => a.checked_in && !a.is_walk_in)
    .sort((a, b) => Date.parse(a.checked_in_at || 0) - Date.parse(b.checked_in_at || 0));
  const checkedWalkIn = attendees
    .filter((a) => a.checked_in && a.is_walk_in)
    .sort((a, b) => Date.parse(a.checked_in_at || 0) - Date.parse(b.checked_in_at || 0));
  const notCheckedIn = attendees
    .filter((a) => !a.checked_in)
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'en'));
  return { checkedPreReg, checkedWalkIn, notCheckedIn };
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getDateStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function exportToCsv(attendees, eventName = 'attendance') {
  const { checkedPreReg, checkedWalkIn, notCheckedIn } = splitAttendanceGroups(attendees);
  const rows = [
    ...buildAttendeeSheetRows(checkedPreReg, 'Checked In (Pre-Registered)'),
    ...buildAttendeeSheetRows(checkedWalkIn, 'Checked In (Walk-in)'),
    ...buildAttendeeSheetRows(notCheckedIn, 'Not Checked In')
  ];
  const headers = [
    'Section', 'No', 'Name', 'Role', 'Student ID', 'FICO', 'Email',
    'Status', 'Registration', 'Check-in Time', 'Checked In By', 'Notes'
  ];
  const escapeCsv = (val) => {
    const str = String(val ?? '');
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [
    headers.map(escapeCsv).join(','),
    ...rows.map((r) => headers.map((h) => escapeCsv(r[h])).join(','))
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const safeName = eventName.replace(/[^\w-]+/g, '_').slice(0, 36) || 'attendance';
  triggerDownload(blob, `${safeName}_Attendance_${getDateStamp()}.csv`);
}

export function exportToExcel(attendees, eventName = 'attendance', eventDate = '') {
  if (!window.XLSX) {
    exportToCsv(attendees, eventName);
    return;
  }

  const { checkedPreReg, checkedWalkIn, notCheckedIn } = splitAttendanceGroups(attendees);
  const totalPreReg = checkedPreReg.length + notCheckedIn.length;
  const totalCheckedIn = checkedPreReg.length + checkedWalkIn.length;
  const preRegRate = totalPreReg > 0 ? `${Math.round((checkedPreReg.length / totalPreReg) * 100)}%` : '0%';

  const roleStats = new Map([
    ['Student', { checked: 0, walkin: 0, absent: 0 }],
    ['UBD Staff', { checked: 0, walkin: 0, absent: 0 }],
    ['Public', { checked: 0, walkin: 0, absent: 0 }]
  ]);
  const ficoStats = new Map();

  for (const a of attendees) {
    const role = a.category || (a.ticket_code ? 'Student' : 'Public');
    if (!roleStats.has(role)) roleStats.set(role, { checked: 0, walkin: 0, absent: 0 });
    const rs = roleStats.get(role);
    if (a.checked_in && a.is_walk_in) rs.walkin++;
    else if (a.checked_in) rs.checked++;
    else rs.absent++;

    const fico = (a.company || '').trim() || '(No FICO)';
    if (!ficoStats.has(fico)) ficoStats.set(fico, { checked: 0, walkin: 0, absent: 0 });
    const fs = ficoStats.get(fico);
    if (a.checked_in && a.is_walk_in) fs.walkin++;
    else if (a.checked_in) fs.checked++;
    else fs.absent++;
  }

  const summaryMatrix = [
    ['Language Centre, Universiti Brunei Darussalam — Event Attendance Report'],
    ['Event Name', eventName],
    ['Event Date', eventDate || '-'],
    ['Exported At', formatDateTime(new Date().toISOString())],
    [],
    ['Category', 'Count'],
    ['Checked In (Pre-Registered)', checkedPreReg.length],
    ['Checked In (Walk-in)', checkedWalkIn.length],
    ['Total Checked In', totalCheckedIn],
    ['Not Checked In (Pre-Registered)', notCheckedIn.length],
    ['Total Pre-Registered', totalPreReg],
    ['Pre-Registered Attendance Rate', preRegRate],
    [],
    ['Breakdown by Role', 'Checked In (Pre-Reg)', 'Checked In (Walk-in)', 'Not Checked In', 'Total Checked In'],
    ...[...roleStats.entries()].map(([role, s]) => [role, s.checked, s.walkin, s.absent, s.checked + s.walkin]),
    [],
    ['Breakdown by FICO', 'Checked In (Pre-Reg)', 'Checked In (Walk-in)', 'Not Checked In', 'Total Checked In'],
    ...[...ficoStats.entries()].map(([fico, s]) => [fico, s.checked, s.walkin, s.absent, s.checked + s.walkin])
  ];

  const wb = window.XLSX.utils.book_new();

  const wsSummary = window.XLSX.utils.aoa_to_sheet(summaryMatrix);
  wsSummary['!cols'] = [{ wch: 36 }, { wch: 22 }, { wch: 20 }, { wch: 16 }, { wch: 18 }];
  window.XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  const attendeeCols = [
    { wch: 6 }, { wch: 24 }, { wch: 13 }, { wch: 15 }, { wch: 18 }, { wch: 26 },
    { wch: 14 }, { wch: 16 }, { wch: 20 }, { wch: 15 }, { wch: 26 }
  ];
  const emptyHeaders = ['No', 'Name', 'Role', 'Student ID', 'FICO', 'Email', 'Status', 'Registration', 'Check-in Time', 'Checked In By', 'Notes'];

  const addAttendeeSheet = (list, sheetName) => {
    const rows = buildAttendeeSheetRows(list);
    const ws = rows.length
      ? window.XLSX.utils.json_to_sheet(rows)
      : window.XLSX.utils.aoa_to_sheet([emptyHeaders]);
    ws['!cols'] = attendeeCols;
    window.XLSX.utils.book_append_sheet(wb, ws, sheetName);
  };

  addAttendeeSheet(checkedPreReg, 'Checked In (Pre-Reg)');
  addAttendeeSheet(checkedWalkIn, 'Checked In (Walk-in)');
  addAttendeeSheet(notCheckedIn, 'Not Checked In');

  const safeName = eventName.replace(/[^\w-]+/g, '_').slice(0, 36) || 'attendance';
  window.XLSX.writeFile(wb, `${safeName}_Attendance_${getDateStamp()}.xlsx`);
}

export function downloadTemplateCsv() {
  const headers = ['Name', 'Role', 'Student ID', 'FICO', 'Notes'];
  const sample = [
    ['Marcus Lin', 'Student', '23B1001', 'SDS', ''],
    ['Dr. Sarah Chen', 'UBD Staff', '', 'Language Centre', ''],
    ['David Tan', 'Public', '', '', 'Guest']
  ];
  const lines = [headers.join(','), ...sample.map((r) => r.join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, 'LC_UBD_Attendance_Template.csv');
}
