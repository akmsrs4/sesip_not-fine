import { Member } from '../types';
import { clampString, isValidBDMobile, normalizeMobile, toSafeInt } from './format';

export interface ParsedSpreadsheet {
  headers: string[];
  rows: string[][];
  hasCorruptedQuestionMarks: boolean;
  detectedHeaderRowIndex: number;
}

export interface ColumnMapping {
  serialNo: number;
  writNo: number;
  name: number;
  designation: number;
  workplace: number;
  mobile: number;
  whatsappMobile: number;
  email: number;
  district: number;
  upazila: number;
  homeDistrict: number;
  openingBalance: number;
}

export interface ImportPreviewRow {
  rowIndex: number;
  serialNo: string;
  writNo: string;
  name: string;
  designation: string;
  workplace: string;
  mobile: string;
  whatsappMobile: string;
  email: string;
  district: string;
  upazila: string;
  homeDistrict: string;
  openingBalance: number;
  valid: boolean;
  error?: string;
}

export async function parseExcelOrCsvFile(file: File): Promise<ParsedSpreadsheet> {
  const XLSX = await import('xlsx');
  const isCsv = file.name.toLowerCase().endsWith('.csv');
  let matrix: string[][] = [];

  if (isCsv) {
    const text = await file.text();
    const workbook = XLSX.read(text, { type: 'string', raw: false });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    matrix = XLSX.utils.sheet_to_json<string[]>(firstSheet, { header: 1, defval: '' }) as string[][];
  } else {
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    matrix = XLSX.utils.sheet_to_json<string[]>(firstSheet, { header: 1, defval: '' }) as string[][];
  }

  const normalizedMatrix = matrix.map((row) =>
    (Array.isArray(row) ? row : []).map((cell) => String(cell ?? '').trim())
  );

  // Detect actual header row (skipping banner title rows like "Writ Petition No ...")
  let headerIdx = 0;
  for (let i = 0; i < Math.min(8, normalizedMatrix.length); i++) {
    const nonEmptyCount = normalizedMatrix[i].filter((c) => c.length > 0).length;
    const joined = normalizedMatrix[i].join(' ').toLowerCase();
    if (
      nonEmptyCount >= 4 &&
      (joined.includes('email') ||
        joined.includes('mobile') ||
        joined.includes('নাম') ||
        joined.includes('মোবাইল') ||
        joined.includes('জেলা') ||
        joined.includes('???'))
    ) {
      headerIdx = i;
      break;
    }
    if (nonEmptyCount >= 5 && headerIdx === 0 && i > 0) {
      headerIdx = i;
    }
  }

  const rawHeaders = normalizedMatrix[headerIdx] || [];
  const headers = rawHeaders.map((h, idx) => {
    const clean = h.replace(/\s+/g, ' ').trim();
    return clean || `কলাম ${idx + 1}`;
  });

  const dataRows = normalizedMatrix
    .slice(headerIdx + 1)
    .filter((r) => r.some((cell) => cell.length > 0));

  const sampleText = normalizedMatrix.slice(0, 15).flat().join(' ');
  const qCount = (sampleText.match(/\?{3,}/g) || []).length;

  return {
    headers,
    rows: dataRows,
    hasCorruptedQuestionMarks: qCount >= 3,
    detectedHeaderRowIndex: headerIdx,
  };
}

export function guessColumnMapping(headers: string[]): ColumnMapping {
  const findCol = (patterns: RegExp[], fallback = -1): number => {
    const idx = headers.findIndex((h) => patterns.some((p) => p.test(h)));
    return idx >= 0 ? idx : fallback;
  };

  // Also support positional fallback matching Rangpur SESIP CSV layout (10 columns)
  const isRangpurShape = headers.length >= 9 && headers.some((h) => /email/i.test(h));

  return {
    serialNo: findCol([/ক্রমিক|সিরিয়াল|serial|sl|writ\s*no|রিট/i], isRangpurShape ? 1 : -1),
    writNo: findCol([/রিট\s*নং|writ\s*petition|মামলা/i], -1),
    name: findCol([/^নাম|সদস্যের\s*নাম|name|petitioner/i], isRangpurShape ? 2 : -1),
    designation: findCol([/পদবি|designation|post/i], -1),
    workplace: findCol([/কর্মস্থল|প্রতিষ্ঠান|অফিস|workplace|institute|school/i], isRangpurShape ? 3 : -1),
    mobile: findCol([/মোবাইল|ফোন|mobile|phone|contact/i], isRangpurShape ? 4 : -1),
    whatsappMobile: findCol([/হোয়াটসঅ্যাপ|whatsapp|বিকল্প/i], -1),
    email: findCol([/email|ইমেইল|ই-মেইল/i], isRangpurShape ? 5 : -1),
    district: findCol([/^জেলা$|কর্মস্থল\s*জেলা|district/i], isRangpurShape ? 7 : -1),
    upazila: findCol([/উপজেলা|থানা|upazila|thana/i], isRangpurShape ? 8 : -1),
    homeDistrict: findCol([/নিজ\s*জেলা|স্থায়ী\s*জেলা|home\s*district/i], isRangpurShape ? 9 : -1),
    openingBalance: findCol([/পূর্ব|জমা|opening|paid|balance/i], -1),
  };
}

function extractLineField(block: string, labelRegex: RegExp): string {
  const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (labelRegex.test(line)) {
      return line.replace(labelRegex, '').trim();
    }
  }
  return '';
}

export function buildImportPreview(
  rows: string[][],
  mapping: ColumnMapping,
  defaultDistrict: string,
  defaultWritNo = 'Writ Petition No 10621 of 2024'
): ImportPreviewRow[] {
  const seenMobiles = new Set<string>();

  return rows.map((row, idx) => {
    const get = (colIdx: number) => (colIdx >= 0 && colIdx < row.length ? row[colIdx].trim() : '');

    // Smart parsing if Name cell contains multi-line Name + Father + NID + Home District (like Rangpur sheet)
    const rawNameBlock = get(mapping.name);
    const firstNameLine = rawNameBlock
      .split(/\r?\n/)[0]
      ?.replace(/^(নাম|Name)\s*[:\-–]\s*/i, '')
      .trim();
    const extractedHomeDist = extractLineField(rawNameBlock, /^(নিজ জেলা|Home District)\s*[:\-–]/i);

    const rawWorkplaceBlock = get(mapping.workplace);
    const wpLines = rawWorkplaceBlock.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    const name = clampString(firstNameLine || rawNameBlock || `সদস্য #${idx + 1}`, 160);
    const serialNo = clampString(get(mapping.serialNo), 40);
    const writNo = clampString(get(mapping.writNo) || defaultWritNo, 80);
    const designation = clampString(get(mapping.designation) || (wpLines.length > 1 ? wpLines[0] : ''), 160);
    const workplace = clampString(wpLines.join(', '), 240);

    const mobile = normalizeMobile(get(mapping.mobile));
    const whatsappMobile = normalizeMobile(get(mapping.whatsappMobile)) || mobile;
    const email = clampString(get(mapping.email), 150);

    // Try extracting district from explicit column, or fallback from workplace last comma token, or defaultDistrict
    let district = clampString(get(mapping.district), 80);
    if (!district && wpLines.length > 0) {
      const lastSegment = wpLines[wpLines.length - 1].split(',').pop()?.trim() || '';
      if (lastSegment && !lastSegment.includes('?')) {
        district = clampString(lastSegment, 80);
      }
    }
    if (!district) district = defaultDistrict || 'অনির্ধারিত';

    const upazila = clampString(get(mapping.upazila), 80);
    const homeDistrict = clampString(get(mapping.homeDistrict) || extractedHomeDist, 80);
    const openingBalance = toSafeInt(get(mapping.openingBalance) || 0, 0, 10000000);

    let valid = true;
    let error: string | undefined;

    if (!name || /^\?+$/.test(name)) {
      valid = false;
      error = 'নাম অস্পষ্ট বা ফাঁকা';
    } else if (!isValidBDMobile(mobile)) {
      valid = false;
      error = mobile ? `অবৈধ মোবাইল (${mobile})` : 'মোবাইল নম্বর নেই';
    } else if (seenMobiles.has(mobile)) {
      valid = false;
      error = 'ফাইলে ডুপ্লিকেট মোবাইল নম্বর';
    } else {
      seenMobiles.add(mobile);
    }

    return {
      rowIndex: idx + 1,
      serialNo,
      writNo,
      name,
      designation,
      workplace,
      mobile,
      whatsappMobile,
      email,
      district,
      upazila,
      homeDistrict,
      openingBalance,
      valid,
      error,
    };
  });
}

export async function exportMembersToExcel(members: Member[], filename: string) {
  const XLSX = await import('xlsx');
  const data = members.map((m, idx) => ({
    'ক্রমিক': idx + 1,
    'রিট সিরিয়াল নং': m.serialNo || '',
    'রিট পিটিশন নং': m.writNo || '',
    'সদস্যের নাম': m.name,
    'পদবি': m.designation || '',
    'বর্তমান কর্মস্থল': m.workplace || '',
    'মোবাইল নম্বর (আইডি)': m.mobile,
    'হোয়াটসঅ্যাপ নম্বর': m.whatsappMobile || m.mobile,
    'Email Address': m.email || '',
    'কর্মস্থল জেলা': m.district,
    'উপজেলা': m.upazila || '',
    'নিজ জেলা': m.homeDistrict || '',
    'পূর্বের জমা (টাকা)': m.openingBalance || 0,
    'স্ট্যাটাস': m.status,
    'মন্তব্য': m.notes || '',
  }));
  const ws = XLSX.utils.json_to_sheet(data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Members');
  XLSX.writeFile(wb, `${filename}.xlsx`);
}

export function exportRowsToCsvUtf8(
  headers: string[],
  rows: Array<Array<string | number>>,
  filename: string
) {
  const escape = (cell: string | number) => {
    const str = String(cell ?? '');
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csvLines = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))];
  const bom = '\uFEFF';
  const blob = new Blob([bom + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function exportJsonBackup(payload: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
