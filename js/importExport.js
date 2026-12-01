// CSV & Excel (.xlsx / .xls) import/export with Student ID priority auto-mapping

const COLUMN_ALIASES = {
  ticket_code: [
    'student id', 'student_id', 'studentid', 'matric', 'matric no', 'matric number',
    'id number', 'id no', 'id', 'ticket_code', 'ticket code', 'code', 'badge', 'reg id',
    '学号', '学生证号', '编号', '票号', '签到码'
  ],
  name: [
    'name', 'full name', 'fullname', 'student name', 'attendee', 'guest',
    '姓名', '名字', '参会人', '学生姓名'
  ],
  company: [
    'faculty', 'department', 'dept', 'major', 'programme', 'program', 'class', 'course',
    'company', 'organization', 'org', 'school', 'affiliation',
    '学院', '系别', '专业', '班级', '公司', '单位', '部门'
  ],
  category: [
    'category', 'ticket', 'ticket type', 'type', 'group', 'role', 'tag', 'tier', 'batch',
    '票种', '分类', '分组', '标签', '身份', '类别'
  ],
  phone: [
    'phone', 'mobile', 'tel', 'telephone', 'cell', 'contact', 'hp', 'whatsapp',
    '手机', '手机号', '电话', '联系电话', '联系方式'
  ],
  email: ['email', 'e-mail', 'mail', '邮箱', '电子邮箱', '邮件'],
  seat: ['seat', 'table', 'seat number', 'table number', 'hall', 'room', '座位', '座位号', '桌号'],
  notes: ['notes', 'note', 'remark', 'remarks', 'comment', 'memo', 'dietary', '备注', '说明'],
  checked_in: ['checked_in', 'checked in', 'status', 'attended', 'check-in', 'attendance', '签到', '状态', '已签到']
};

function normalizeHeader(h) {
  return String(h || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
}

function mapHeaderToField(header) {
  const norm = normalizeHeader(header);
  if (!norm) return null;
  // Exact alias match first for accuracy (e.g., "id" vs "student id")
  for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
    if (aliases.some((a) => norm === a)) {
      return field;
    }
  }
  // Substring fallback
  for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
    if (aliases.some((a) => a.length > 2 && norm.includes(a))) {
      return field;
    }
  }
  return null;
}

function parseBool(val) {
  if (typeof val === 'boolean') return val;
  const s = String(val || '').trim().toLowerCase();
  return ['true', '1', 'yes', 'y', 'checked', 'checked in', 'attended', 'present', '是', '已签到', '✓', '✔'].includes(s);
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

  // If no 'name' column detected, fallback to first unmapped column (or column 0)
  if (!mapping.includes('name')) {
    const firstUnmapped = mapping.findIndex((m) => m === null);
    mapping[firstUnmapped >= 0 ? firstUnmapped : 0] = 'name';
  }

  const attendees = [];
  for (let i = 1; i < matrix.length; i++) {
    const cols = matrix[i];
    if (!cols || cols.every((c) => String(c ?? '').trim() === '')) continue;

    const record = {
      ticket_code: '',
      name: '',
      company: '',
      category: 'Pre-Registered',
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
        const str = String(val).trim();
        if (str) record[field] = str;
      }
    }

    if (record.name || record.ticket_code) {
      if (!record.name) record.name = record.ticket_code;
      attendees.push(record);
    }
  }

  return { headers, mapping, attendees };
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

function buildExportRows(attendees) {
  return attendees.map((a) => ({
    'Student ID': a.ticket_code || '',
    Name: a.name || '',
    'Department / Program': a.company || '',
    Category: a.category || 'Pre-Registered',
    Status: a.checked_in ? 'Checked In' : 'Not Checked In',
    'Check-in Time': formatDateTime(a.checked_in_at),
    'Checked In By': a.checked_in_by || '',
    'Walk-in': a.is_walk_in ? 'Yes' : 'No',
    Seat: a.seat || '',
    Phone: a.phone || '',
    Email: a.email || '',
    Notes: a.notes || ''
  }));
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
  const rows = buildExportRows(attendees);
  const headers = Object.keys(rows[0] || { 'Student ID': '', Name: '', Status: '' });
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
  const safeName = eventName.replace(/[^\w-]+/g, '_').slice(0, 32) || 'attendance';
  triggerDownload(blob, `${safeName}_report_${getDateStamp()}.csv`);
}

export function exportToExcel(attendees, eventName = 'attendance') {
  if (!window.XLSX) {
    exportToCsv(attendees, eventName);
    return;
  }
  const rows = buildExportRows(attendees);
  const ws = window.XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 16 }, { wch: 22 }, { wch: 24 }, { wch: 15 },
    { wch: 14 }, { wch: 20 }, { wch: 16 }, { wch: 10 },
    { wch: 12 }, { wch: 16 }, { wch: 24 }, { wch: 26 }
  ];
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'Attendance');
  const safeName = eventName.replace(/[^\w-]+/g, '_').slice(0, 32) || 'attendance';
  window.XLSX.writeFile(wb, `${safeName}_report_${getDateStamp()}.xlsx`);
}

export function downloadTemplateCsv() {
  const headers = ['Student ID', 'Name', 'Department', 'Category', 'Phone', 'Email', 'Seat', 'Notes'];
  const sample = [
    ['S2026101', 'Marcus Lin', 'Computer Science', 'Pre-Registered', '012-345-6701', 'marcus@university.edu', 'A-01', 'Vegetarian'],
    ['S2026102', 'Sarah Chen', 'Business Analytics', 'VIP', '012-345-6702', 'sarah@university.edu', 'A-02', ''],
    ['S2026103', 'David Tan', 'Software Engineering', 'Pre-Registered', '012-345-6703', 'david@university.edu', 'B-10', '']
  ];
  const lines = [headers.join(','), ...sample.map((r) => r.join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, 'attendance_template.csv');
}
