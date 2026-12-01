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
    'fico', 'f.i.c.o', 'faculty', 'department', 'dept', 'major', 'programme', 'program', 'class', 'course',
    'company', 'organization', 'org', 'school', 'affiliation',
    '所属院系', '院系', '学院', '系别', '专业', '班级', '公司', '单位', '部门'
  ],
  category: [
    'role', 'identity', 'attendee type', 'participant type', 'category', 'type', 'group', 'status_type',
    '身份', '类别', '分组', '票种', '分类'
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

function normalizeRole(val, hasStudentId) {
  const s = String(val || '').trim().toLowerCase();
  if (!s) return hasStudentId ? 'Student' : 'Public';
  if (s.includes('student') || s.includes('学生') || s.includes('學生')) return 'Student';
  if (s.includes('ubd') || s.includes('staff') || s.includes('faculty') || s.includes('lecturer') || s.includes('教职') || s.includes('职员')) return 'UBD Staff';
  if (s.includes('public') || s.includes('guest') || s.includes('visitor') || s.includes('公众') || s.includes('公眾')) return 'Public';
  return String(val).trim();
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
        const str = String(val).trim();
        if (str) record[field] = str;
      }
    }

    if (record.name || record.ticket_code) {
      if (!record.name) record.name = record.ticket_code;
      record.category = normalizeRole(record.category, Boolean(record.ticket_code));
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

function buildAttendeeSheetRows(list, groupLabel = null) {
  return list.map((a, idx) => {
    const row = {
      No: idx + 1,
      Name: a.name || '',
      Role: a.category || (a.ticket_code ? 'Student' : 'Public'),
      'Student ID': a.ticket_code || '',
      FICO: a.company || '',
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
    'Section', 'No', 'Name', 'Role', 'Student ID', 'FICO',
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

  // Build Role & FICO breakdown for Summary sheet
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
    ['Event Attendance Summary Report'],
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

  // Sheet 1: Summary
  const wsSummary = window.XLSX.utils.aoa_to_sheet(summaryMatrix);
  wsSummary['!cols'] = [{ wch: 32 }, { wch: 22 }, { wch: 20 }, { wch: 16 }, { wch: 18 }];
  window.XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  const attendeeCols = [
    { wch: 6 }, { wch: 24 }, { wch: 13 }, { wch: 15 }, { wch: 18 },
    { wch: 14 }, { wch: 16 }, { wch: 20 }, { wch: 15 }, { wch: 26 }
  ];
  const emptyHeaders = ['No', 'Name', 'Role', 'Student ID', 'FICO', 'Status', 'Registration', 'Check-in Time', 'Checked In By', 'Notes'];

  const addAttendeeSheet = (list, sheetName) => {
    const rows = buildAttendeeSheetRows(list);
    const ws = rows.length
      ? window.XLSX.utils.json_to_sheet(rows)
      : window.XLSX.utils.aoa_to_sheet([emptyHeaders]);
    ws['!cols'] = attendeeCols;
    window.XLSX.utils.book_append_sheet(wb, ws, sheetName);
  };

  // Sheet 2: Checked In (Pre-Registered)
  addAttendeeSheet(checkedPreReg, 'Checked In (Pre-Reg)');
  // Sheet 3: Checked In (Walk-in)
  addAttendeeSheet(checkedWalkIn, 'Checked In (Walk-in)');
  // Sheet 4: Not Checked In
  addAttendeeSheet(notCheckedIn, 'Not Checked In');

  const safeName = eventName.replace(/[^\w-]+/g, '_').slice(0, 36) || 'attendance';
  window.XLSX.writeFile(wb, `${safeName}_Attendance_${getDateStamp()}.xlsx`);
}

export function downloadTemplateCsv() {
  const headers = ['Name', 'Role', 'Student ID', 'FICO', 'Notes'];
  const sample = [
    ['Marcus Lin', 'Student', '23B1001', 'SDS', ''],
    ['Dr. Sarah Chen', 'UBD Staff', '', 'FASS', ''],
    ['David Tan', 'Public', '', '', 'Guest']
  ];
  const lines = [headers.join(','), ...sample.map((r) => r.join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, 'attendance_template.csv');
}
