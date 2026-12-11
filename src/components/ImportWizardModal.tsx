import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import { Member } from '../types';
import { formatFriendlyError } from '../utils/format';
import {
  buildImportPreview,
  ColumnMapping,
  guessColumnMapping,
  ImportPreviewRow,
  ParsedSpreadsheet,
  parseExcelOrCsvFile,
} from '../utils/importExport';

interface ImportWizardModalProps {
  regionName: string;
  existingMembers: Member[];
  onImportRows: (
    rows: Array<
      Omit<Member, 'id' | 'regionId' | 'createdAt' | 'updatedAt' | 'updatedByUid'>
    >
  ) => Promise<{ created: number; updated: number }>;
  onClose: () => void;
}

const MAPPING_FIELDS: Array<{ key: keyof ColumnMapping; label: string; required?: boolean }> = [
  { key: 'name', label: 'সদস্যের নাম', required: true },
  { key: 'mobile', label: 'মোবাইল নম্বর (আইডি)', required: true },
  { key: 'district', label: 'কর্মস্থল জেলা', required: true },
  { key: 'upazila', label: 'উপজেলা / থানা' },
  { key: 'homeDistrict', label: 'নিজ জেলা' },
  { key: 'email', label: 'Email Address' },
  { key: 'serialNo', label: 'রিট সিরিয়াল নং' },
  { key: 'writNo', label: 'রিট পিটিশন নং' },
  { key: 'designation', label: 'পদবি' },
  { key: 'workplace', label: 'বর্তমান কর্মস্থল' },
  { key: 'whatsappMobile', label: 'হোয়াটসঅ্যাপ নম্বর' },
  { key: 'openingBalance', label: 'পূর্বের জমা (টাকা)' },
];

export const ImportWizardModal: React.FC<ImportWizardModalProps> = ({
  regionName,
  existingMembers,
  onImportRows,
  onClose,
}) => {
  const [parsed, setParsed] = useState<ParsedSpreadsheet | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [defaultDistrict, setDefaultDistrict] = useState('');
  const [defaultWritNo, setDefaultWritNo] = useState('Writ Petition No 10621 of 2024');
  const [fileName, setFileName] = useState('');
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<{ created: number; updated: number } | null>(null);
  const [error, setError] = useState('');

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setResult(null);
    setFileName(file.name);
    try {
      const sheet = await parseExcelOrCsvFile(file);
      if (sheet.rows.length === 0) {
        setError('ফাইলে কোনো ডাটা সারি পাওয়া যায়নি।');
        setParsed(null);
        return;
      }
      setParsed(sheet);
      setMapping(guessColumnMapping(sheet.headers));
    } catch {
      setError('ফাইলটি পড়া যায়নি। অনুগ্রহ করে সঠিক .xlsx অথবা UTF-8 .csv ফাইল আপলোড করুন।');
    }
  };

  const previewRows: ImportPreviewRow[] = useMemo(() => {
    if (!parsed || !mapping) return [];
    return buildImportPreview(parsed.rows, mapping, defaultDistrict, defaultWritNo);
  }, [parsed, mapping, defaultDistrict, defaultWritNo]);

  const validRows = useMemo(() => previewRows.filter((r) => r.valid), [previewRows]);
  const invalidCount = previewRows.length - validRows.length;
  const existingMobiles = useMemo(
    () => new Set(existingMembers.map((m) => m.mobile)),
    [existingMembers]
  );

  const handleDownloadSample = async () => {
    try {
      const XLSX = await import('xlsx');
      const sampleData = [
        {
          'ক্রমিক/সিরিয়াল নং': '12',
          'রিট পিটিশন নং': 'Writ Petition No 10621 of 2024',
          'সদস্যের নাম': 'মো: আবুল কালাম আজাদ',
          'পদবি': 'উপজেলা একাডেমিক সুপারভাইজার',
          'বর্তমান কর্মস্থল': 'উপজেলা মাধ্যমিক শিক্ষা অফিস, মিঠাপুকুর, রংপুর',
          'মোবাইল নম্বর': '01712345678',
          'হোয়াটসঅ্যাপ নম্বর': '01712345678',
          'Email Address': 'example@gmail.com',
          'কর্মস্থল জেলা': 'রংপুর',
          'উপজেলা': 'মিঠাপুকুর',
          'নিজ জেলা': 'দিনাজপুর',
          'পূর্বের জমা': 0,
        },
      ];
      const ws = XLSX.utils.json_to_sheet(sampleData);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Template');
      XLSX.writeFile(wb, 'SESIP_Member_Import_Template.xlsx');
    } catch (err: unknown) {
      setError(formatFriendlyError(err, 'নমুনা ফাইল ডাউনলোড করা যায়নি।'));
    }
  };

  const handleConfirmImport = async () => {
    if (validRows.length === 0) {
      setError('ইম্পোর্ট করার মতো কোনো বৈধ সারি নেই।');
      return;
    }
    setImporting(true);
    setError('');
    try {
      const payload = validRows.map((r) => ({
        serialNo: r.serialNo,
        writNo: r.writNo,
        name: r.name,
        designation: r.designation,
        workplace: r.workplace,
        mobile: r.mobile,
        whatsappMobile: r.whatsappMobile,
        email: r.email,
        district: r.district,
        upazila: r.upazila,
        homeDistrict: r.homeDistrict,
        openingBalance: r.openingBalance,
        status: 'active' as const,
        notes: '',
      }));
      const res = await onImportRows(payload);
      setResult(res);
    } catch (err: unknown) {
      setError(formatFriendlyError(err, 'ইম্পোর্ট সম্পন্ন করা যায়নি।'));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
      <div className="w-full max-w-4xl rounded-2xl border border-slate-200 bg-white shadow-xl my-6">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="w-5 h-5 text-teal-700" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Excel (.xlsx) ও UTF-8 CSV সদস্য তালিকা ইম্পোর্ট
              </h3>
              <p className="text-xs text-slate-500">টার্গেট অফিস/অঞ্চল: {regionName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
              {error}
            </div>
          )}

          {result && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5 text-emerald-800">
                <CheckCircle2 className="w-5 h-5 shrink-0" />
                <p className="text-sm font-medium">
                  ইম্পোর্ট সম্পন্ন হয়েছে: নতুন যুক্ত {result.created} জন, তথ্য হালনাগাদ {result.updated} জন।
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 cursor-pointer"
              >
                সম্পন্ন
              </button>
            </div>
          )}

          {/* Upload & Template Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4">
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>ফাইল নির্বাচন করুন (.xlsx / .csv)</span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>
              <span className="text-xs text-slate-600">
                {fileName ? `নির্বাচিত: ${fileName}` : 'কোনো ফাইল নির্বাচন করা হয়নি'}
              </span>
            </div>

            <button
              type="button"
              onClick={handleDownloadSample}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>নমুনা Excel টেমপ্লেট ডাউনলোড</span>
            </button>
          </div>

          {parsed?.hasCorruptedQuestionMarks && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex items-start gap-3 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold mb-1">ফাইলে বাংলা লেখা ভাঙা (`???`) হিসেবে শনাক্ত হয়েছে</p>
                <p className="leading-relaxed">
                  এক্সেল থেকে সাধারণ CSV-তে সেভ করলে বাংলা লেখা `???` হয়ে যায়। সঠিক বাংলা নাম ও ঠিকানা পেতে মূল ফাইলটি Excel থেকে সরাসরি <strong>.xlsx</strong> অথবা <strong>CSV UTF-8 (Comma delimited)</strong> ফরম্যাটে সেভ করে আপলোড করুন।
                </p>
              </div>
            </div>
          )}

          {parsed && mapping && (
            <>
              {/* Defaults & Column Mapping */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-slate-200 p-4 bg-white">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    ডিফল্ট কর্মস্থল জেলা (যদি ফাইলে ফাঁকা থাকে)
                  </label>
                  <input
                    type="text"
                    value={defaultDistrict}
                    onChange={(e) => setDefaultDistrict(e.target.value)}
                    placeholder="যেমন: রংপুর বা দিনাজপুর"
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    ডিফল্ট রিট পিটিশন নম্বর
                  </label>
                  <input
                    type="text"
                    value={defaultWritNo}
                    onChange={(e) => setDefaultWritNo(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-800 mb-2">
                  কলাম ম্যাপিং যাচাই করুন
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
                  {MAPPING_FIELDS.map((field) => (
                    <div key={field.key} className="rounded-lg border border-slate-200 p-2 bg-slate-50">
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        {field.label} {field.required && <span className="text-red-600">*</span>}
                      </label>
                      <select
                        value={mapping[field.key]}
                        onChange={(e) =>
                          setMapping({ ...mapping, [field.key]: Number(e.target.value) })
                        }
                        className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                      >
                        <option value={-1}>— নির্বাচন নেই —</option>
                        {parsed.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            {idx + 1}. {h.slice(0, 28)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {/* Live Preview Table */}
              <div>
                <div className="flex items-center justify-between mb-2 text-xs">
                  <span className="font-semibold text-slate-800">
                    প্রিভিউ ({previewRows.length}টি সারি)
                  </span>
                  <div className="flex items-center gap-3">
                    <span className="text-emerald-700 font-medium">বৈধ: {validRows.length}</span>
                    {invalidCount > 0 && (
                      <span className="text-red-600 font-medium">ত্রুটিপূর্ণ/বাদ: {invalidCount}</span>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto max-h-60 rounded-xl border border-slate-200">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-2.5">#</th>
                        <th className="py-2 px-2.5">নাম</th>
                        <th className="py-2 px-2.5">মোবাইল</th>
                        <th className="py-2 px-2.5">জেলা</th>
                        <th className="py-2 px-2.5">উপজেলা</th>
                        <th className="py-2 px-2.5">নিজ জেলা</th>
                        <th className="py-2 px-2.5">অবস্থা</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {previewRows.slice(0, 60).map((r) => (
                        <tr key={r.rowIndex} className={r.valid ? '' : 'bg-red-50/50'}>
                          <td className="py-1.5 px-2.5 font-mono-num text-slate-500">{r.rowIndex}</td>
                          <td className="py-1.5 px-2.5 font-medium text-slate-900">{r.name}</td>
                          <td className="py-1.5 px-2.5 font-mono-num">{r.mobile || '—'}</td>
                          <td className="py-1.5 px-2.5">{r.district}</td>
                          <td className="py-1.5 px-2.5">{r.upazila || '—'}</td>
                          <td className="py-1.5 px-2.5">{r.homeDistrict || '—'}</td>
                          <td className="py-1.5 px-2.5">
                            {r.valid ? (
                              <span className="text-emerald-700">
                                {existingMobiles.has(r.mobile) ? 'আপডেট হবে' : 'নতুন'}
                              </span>
                            ) : (
                              <span className="text-red-600">{r.error}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {previewRows.length > 60 && (
                  <p className="mt-1.5 text-[11px] text-slate-500">
                    প্রিভিউতে প্রথম ৬০টি সারি দেখানো হচ্ছে; নিশ্চিত করলে সবগুলো বৈধ ({validRows.length}টি) সারি ইম্পোর্ট হবে।
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-200 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            বন্ধ করুন
          </button>
          <button
            type="button"
            disabled={importing || validRows.length === 0 || Boolean(result)}
            onClick={handleConfirmImport}
            className="rounded-lg bg-teal-700 px-5 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
          >
            {importing ? 'ইম্পোর্ট হচ্ছে...' : `বৈধ ${validRows.length} জন ইম্পোর্ট করুন`}
          </button>
        </div>
      </div>
    </div>
  );
};
