// CSV & Excel (.xlsx / .xls) import/export with bilingual auto-mapping

const COLUMN_ALIASES = {
  name: ['name', 'full name', 'fullname', 'guest', 'attendee', '姓名', '名字', '参会人', '嘉宾', '人员'],
  company: ['company', 'organization', 'org', 'department', 'dept', 'affiliation', '公司', '单位', '机构', '部门', '组织'],
  category: ['category', 'ticket', 'ticket type', 'type', 'group', 'role', 'tag', 'tier', '票种', '分类', '分组', '标签', '身份', '类别'],
  phone: ['phone', 'mobile', 'tel', 'telephone', 'cell', 'contact', '手机', '手机号', '电话', '联系电话', '联系方式'],
  email: ['email', 'e-mail', 'mail', '邮箱', '电子邮箱', '邮件'],
  ticket_code: ['ticket_code', 'ticket code', 'code', 'badge', 'id', 'pass', '编号', '票号', '签到码', '工号'],
  seat: ['seat', 'table', 'seat number', 'table number', '座位', '座位号', '桌号', '席位'],
  notes: ['notes', 'note', 'remark', 'remarks', 'comment', 'memo', '备注', '说明', '特殊需求'],
  checked_in: ['checked_in', 'checked in', 'status', 'attended', 'check-in', '签到', '签到状态', '状态', '已签到']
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
  for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
    if (aliases.some((a) => norm === a || norm.includes(a))) {
      return field;
    }
  }
  return null;
}

function parseBool(val) {
  if (typeof val === 'boolean') return val;
  const s = String(val || '').trim().toLowerCase();
  return ['true', '1', 'yes', 'y', 'checked', 'checked in', 'attended', '是', '已签到', '已到', '✓', '✔'].includes(s);
}

// RFC-4180 compliant CSV parser fallback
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
    throw new Error('文件中没有检测到有效的数据行（需要包含表头和至少一行数据）');
  }

  const headers = matrix[0].map((h) => String(h || '').trim());
  const mapping = headers.map((h) => mapHeaderToField(h));

  // If no 'name' column detected, fallback to first column
  if (!mapping.includes('name')) {
    mapping[0] = 'name';
  }

  const attendees = [];
  for (let i = 1; i < matrix.length; i++) {
    const cols = matrix[i];
    if (!cols || cols.every((c) => String(c ?? '').trim() === '')) continue;

    const record = {
      name: '',
      company: '',
      category: 'General',
      phone: '',
      email: '',
      ticket_code: '',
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

    if (record.name) {
      attendees.push(record);
    }
  }

  return {
    headers,
    mapping,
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
    throw new Error('Excel 解析组件未加载，请检查网络或先将文件另存为 CSV 格式导入');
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
    姓名: a.name || '',
    公司部门: a.company || '',
    分组票种: a.category || 'General',
    签到状态: a.checked_in ? '已签到' : '未签到',
    签到时间: formatDateTime(a.checked_in_at),
    点名人员: a.checked_in_by || '',
    是否现场报名: a.is_walk_in ? '是' : '否',
    票号编号: a.ticket_code || '',
    座位桌号: a.seat || '',
    手机号: a.phone || '',
    邮箱: a.email || '',
    备注: a.notes || ''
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
  const headers = Object.keys(rows[0] || { 姓名: '', 签到状态: '' });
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
  const safeName = eventName.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 32) || 'attendance';
  triggerDownload(blob, `${safeName}_签到报告_${getDateStamp()}.csv`);
}

export function exportToExcel(attendees, eventName = 'attendance') {
  if (!window.XLSX) {
    exportToCsv(attendees, eventName);
    return;
  }
  const rows = buildExportRows(attendees);
  const ws = window.XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 18 }, { wch: 22 }, { wch: 12 }, { wch: 10 },
    { wch: 20 }, { wch: 14 }, { wch: 12 }, { wch: 12 },
    { wch: 10 }, { wch: 16 }, { wch: 24 }, { wch: 28 }
  ];
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, '签到名单');
  const safeName = eventName.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 32) || 'attendance';
  window.XLSX.writeFile(wb, `${safeName}_签到报告_${getDateStamp()}.xlsx`);
}

export function downloadTemplateCsv() {
  const headers = ['姓名', '公司', '票种', '手机号', '邮箱', '编号', '座位', '备注'];
  const sample = [
    ['张小明', '星云科技', 'VIP', '138-0013-0001', 'xiaoming@example.com', 'VIP-001', 'A-01', '需领取嘉宾证'],
    ['Emily Chen', 'Apex Labs', 'General', '139-0013-0002', 'emily@example.com', 'GEN-002', 'B-10', ''],
    ['李华', '清风传媒', 'Media', '137-0013-0003', 'lihua@example.com', 'MED-003', 'Media-01', '携带相机']
  ];
  const lines = [headers.join(','), ...sample.map((r) => r.join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, '参会名单导入模板.csv');
}
