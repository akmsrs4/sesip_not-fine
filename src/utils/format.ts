import { BLUEPRINT_LIMITS } from '../types';

export function formatBDT(amount: number): string {
  const safe = Math.round(Number.isFinite(amount) ? amount : 0);
  const sign = safe < 0 ? '-' : '';
  return `${sign}৳ ${Math.abs(safe).toLocaleString('en-US')}`;
}

export function normalizeMobile(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let str = String(raw).trim();
  // Convert Bengali numerals to ASCII digits
  const bnDigits = '০১২৩৪৫৬৭৮৯';
  str = str.replace(/[০-৯]/g, (d) => String(bnDigits.indexOf(d)));
  // Keep digits only
  let digits = str.replace(/\D/g, '');
  if (digits.startsWith('880') && digits.length >= 13) {
    digits = '0' + digits.slice(3);
  } else if (digits.length === 10 && digits.startsWith('1')) {
    digits = '0' + digits;
  }
  return digits.slice(0, 11);
}

export function isValidBDMobile(mobile: string): boolean {
  return BLUEPRINT_LIMITS.mobileRegex.test(mobile);
}

export function maskMobile(mobile: string): string {
  const clean = normalizeMobile(mobile);
  if (clean.length === 11) {
    return `${clean.slice(0, 3)}****${clean.slice(7)}`;
  }
  if (clean.length >= 6) {
    return `${clean.slice(0, 2)}****${clean.slice(-2)}`;
  }
  return '017****0000';
}

export function toWhatsAppNumber(mobile: string): string {
  const clean = normalizeMobile(mobile);
  if (clean.startsWith('0') && clean.length === 11) {
    return `88${clean}`;
  }
  return clean;
}

export function generateSafeId(prefix = 'id', length = 14): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 20);
  return cleanPrefix ? `${cleanPrefix}_${out}` : out;
}

export function todayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDateBn(isoOrTimestamp: unknown): string {
  if (!isoOrTimestamp) return '—';
  let d: Date | null = null;
  if (typeof isoOrTimestamp === 'string') {
    d = new Date(isoOrTimestamp);
  } else if (
    typeof isoOrTimestamp === 'object' &&
    isoOrTimestamp !== null &&
    'toDate' in isoOrTimestamp &&
    typeof (isoOrTimestamp as { toDate: () => Date }).toDate === 'function'
  ) {
    d = (isoOrTimestamp as { toDate: () => Date }).toDate();
  } else if (isoOrTimestamp instanceof Date) {
    d = isoOrTimestamp;
  }
  if (!d || Number.isNaN(d.getTime())) return String(isoOrTimestamp);
  return d.toLocaleDateString('bn-BD', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatDateTimeBn(isoOrTimestamp: unknown): string {
  if (!isoOrTimestamp) return '—';
  let d: Date | null = null;
  if (typeof isoOrTimestamp === 'string') {
    d = new Date(isoOrTimestamp);
  } else if (
    typeof isoOrTimestamp === 'object' &&
    isoOrTimestamp !== null &&
    'toDate' in isoOrTimestamp &&
    typeof (isoOrTimestamp as { toDate: () => Date }).toDate === 'function'
  ) {
    d = (isoOrTimestamp as { toDate: () => Date }).toDate();
  } else if (isoOrTimestamp instanceof Date) {
    d = isoOrTimestamp;
  }
  if (!d || Number.isNaN(d.getTime())) return String(isoOrTimestamp);
  return d.toLocaleString('bn-BD', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function clampString(val: unknown, maxLen: number): string {
  if (val === null || val === undefined) return '';
  return String(val).trim().slice(0, maxLen);
}

export function slugifyRegionId(nameEnOrCode: string): string {
  const base = nameEnOrCode
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return base || `office_${generateSafeId('', 6).toLowerCase()}`;
}

export function toSafeInt(val: unknown, min = 0, max = 50000000): number {
  const num = Math.round(Number(val));
  if (!Number.isFinite(num)) return min;
  return Math.max(min, Math.min(max, num));
}

export function hasExtraMobileDigits(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  let str = String(raw).trim();
  const bnDigits = '০১২৩৪৫৬৭৮৯';
  str = str.replace(/[০-৯]/g, (d) => String(bnDigits.indexOf(d)));
  const digits = str.replace(/\D/g, '');
  if (digits.startsWith('880')) {
    return digits.length > 13;
  }
  return digits.length > 11;
}

export function makeLedgerLockId(prefix: 'rcpt' | 'vch' | 'trf' | 'cnt', refNo: string): string {
  const clean = refNo.trim().toLowerCase();
  const bytes = new TextEncoder().encode(clean);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `${prefix}_${hex}`.slice(0, 120);
}

export function formatFriendlyError(err: unknown, fallback = 'কাজটি সম্পন্ন করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।'): string {
  if (!err) return fallback;
  const raw = err instanceof Error ? err.message : String(err);

  // Extract inner error if JSON-formatted by handleFirestoreError
  let detail = raw;
  if (raw.startsWith('{') && raw.includes('"error"')) {
    try {
      const parsed = JSON.parse(raw) as { error?: string };
      if (parsed?.error) detail = parsed.error;
    } catch {
      // Keep raw
    }
  }

  const lower = detail.toLowerCase();
  if (lower.includes('permission_denied') || lower.includes('insufficient permissions')) {
    return 'আপনার এই কাজটি করার অনুমতি নেই। অনুগ্রহ করে আপনার অঞ্চল বা কেন্দ্রীয় অ্যাডমিনের সাথে যোগাযোগ করুন।';
  }
  if (lower.includes('quota exceeded')) {
    return 'দৈনিক সার্ভার ব্যবহারের সীমা সাময়িকভাবে পূর্ণ হয়েছে। অনুগ্রহ করে আগামীকাল পুনরায় চেষ্টা করুন।';
  }
  if (lower.includes('client is offline') || lower.includes('network-request-failed') || lower.includes('unavailable')) {
    return 'ইন্টারনেট সংযোগ পাওয়া যাচ্ছে না বা সার্ভার সাময়িকভাবে ব্যস্ত। সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।';
  }
  if (lower.includes('operation-not-allowed')) {
    return 'মোবাইল ও পাসওয়ার্ড লগইন পদ্ধতিটি বর্তমানে সক্রিয় নেই। অনুগ্রহ করে অ্যাডমিনের সাথে যোগাযোগ করুন।';
  }
  if (lower.includes('email-already-in-use')) {
    return 'এই মোবাইল নম্বর বা ইমেইল দিয়ে ইতোমধ্যে একটি অ্যাকাউন্ট তৈরি করা আছে।';
  }
  if (lower.includes('invalid-credential') || lower.includes('wrong-password') || lower.includes('user-not-found')) {
    return 'মোবাইল নম্বর বা পাসওয়ার্ড সঠিক নয়।';
  }
  if (raw.startsWith('{')) {
    return fallback;
  }
  return detail || fallback;
}

