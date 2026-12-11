import React, { useState } from 'react';
import { AlertTriangle, Download, Trash2 } from 'lucide-react';
import { Region } from '../types';
import { CleanupCategory } from '../services/firestoreService';
import { BD_DISTRICTS } from '../utils/bdDistricts';
import { formatFriendlyError } from '../utils/format';

interface SuperAdminResetPanelProps {
  regions: Region[];
  activeRegionId: string;
  onDownloadBackupFirst: () => void;
  onRunCleanup: (options: {
    scope: 'region' | 'district' | 'central';
    regionId?: string;
    district?: string;
    categories: CleanupCategory[];
    cutoffDate?: string;
  }) => Promise<{ deletedDocs: number }>;
}

const REGION_CATEGORIES: Array<{ key: CleanupCategory; label: string }> = [
  { key: 'payments', label: 'আদায় / জমার খতিয়ান' },
  { key: 'expenses', label: 'ব্যয়ের খতিয়ান' },
  { key: 'fundTransfers', label: 'তহবিল স্থানান্তর খতিয়ান' },
  { key: 'members', label: 'সদস্য তালিকা' },
  { key: 'cycles', label: 'কিস্তি সাইকেল' },
  { key: 'auditLogs', label: 'অডিট লগ' },
  { key: 'reportTokens', label: 'হোয়াটসঅ্যাপ লিংক' },
];

export const SuperAdminResetPanel: React.FC<SuperAdminResetPanelProps> = ({
  regions,
  activeRegionId,
  onDownloadBackupFirst,
  onRunCleanup,
}) => {
  const [scope, setScope] = useState<'region' | 'district' | 'central'>('region');
  const [targetRegionId, setTargetRegionId] = useState<string>(activeRegionId || regions[0]?.id || '');
  const [targetDistrict, setTargetDistrict] = useState<string>(BD_DISTRICTS[0]);
  const [selectedCats, setSelectedCats] = useState<CleanupCategory[]>([
    'payments',
    'expenses',
    'fundTransfers',
    'members',
  ]);
  const [cutoffDate, setCutoffDate] = useState<string>('');
  const [confirmWord, setConfirmWord] = useState<string>('');
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const toggleCat = (cat: CleanupCategory) => {
    setSelectedCats((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const handleCleanup = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');

    if (confirmWord.trim().toUpperCase() !== 'DELETE') {
      setErrorMsg('নিশ্চিত করতে নিচের বক্সে ইংরেজিতে DELETE লিখুন।');
      return;
    }
    if (scope !== 'central' && selectedCats.length === 0) {
      setErrorMsg('অন্তত একটি ডাটা ক্যাটাগরি নির্বাচন করুন।');
      return;
    }
    if (scope === 'district' && !targetDistrict.trim()) {
      setErrorMsg('জেলা নির্বাচন করুন।');
      return;
    }

    setRunning(true);
    try {
      const { deletedDocs } = await onRunCleanup({
        scope,
        regionId: scope === 'central' ? undefined : targetRegionId,
        district: scope === 'district' ? targetDistrict : undefined,
        categories: scope === 'central' ? ['central'] : selectedCats,
        cutoffDate: cutoffDate || undefined,
      });
      setConfirmWord('');
      setStatusMsg(`সফলভাবে মোট ${deletedDocs} টি পরীক্ষামূলক/ভুল রেকর্ড স্থায়ীভাবে মুছে ফেলা হয়েছে।`);
    } catch (err: unknown) {
      setErrorMsg(formatFriendlyError(err, 'ডাটা মুছে ফেলা যায়নি।'));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="rounded-xl border border-red-200 bg-red-50/40 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-red-100 text-red-700 flex items-center justify-center shrink-0">
            <Trash2 className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-red-900">
              পরীক্ষামূলক বা ভুল ডাটা মুছুন ও রিসেট সেন্টার (শুধু সুপার অ্যাডমিন)
            </h3>
            <p className="text-xs text-red-700 mt-0.5">
              কোনো অঞ্চল, নির্দিষ্ট জেলা বা কেন্দ্রীয় তহবিলের পরীক্ষামূলক বা ভুল ব্যাকআপ রিস্টোর করা তথ্য নিরাপদে পরিষ্কার করুন।
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onDownloadBackupFirst}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-teal-700" />
          <span>মোছার আগে ব্যাকআপ ডাউনলোড করুন</span>
        </button>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-300 bg-white px-3.5 py-2.5 text-xs text-red-700">
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
          {statusMsg}
        </div>
      )}

      <form onSubmit={handleCleanup} className="space-y-4 bg-white rounded-xl border border-red-200/70 p-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              কোন স্তরের ডাটা মুছবেন
            </label>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as 'region' | 'district' | 'central')}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white"
            >
              <option value="region">সম্পূর্ণ একটি অঞ্চল/অফিসের ডাটা</option>
              <option value="district">নির্দিষ্ট একটি জেলার ডাটা</option>
              <option value="central">কেন্দ্রীয় তহবিলের সকল লেনদেন</option>
            </select>
          </div>

          {scope !== 'central' && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                লক্ষ্য অঞ্চল / অফিস
              </label>
              <select
                value={targetRegionId}
                onChange={(e) => setTargetRegionId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                {regions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nameBn} ({r.code})
                  </option>
                ))}
              </select>
            </div>
          )}

          {scope === 'district' && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                লক্ষ্য জেলা
              </label>
              <select
                value={targetDistrict}
                onChange={(e) => setTargetDistrict(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                {BD_DISTRICTS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              এই তারিখ বা তার আগের ডাটা (ঐচ্ছিক)
            </label>
            <input
              type="date"
              value={cutoffDate}
              onChange={(e) => setCutoffDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num"
            />
          </div>
        </div>

        {scope !== 'central' && (
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-2">
              কোন কোন ডাটা মুছে ফেলা হবে তা টিক দিন:
            </label>
            <div className="flex flex-wrap gap-2">
              {REGION_CATEGORIES.filter(
                (c) => scope === 'region' || (c.key !== 'cycles' && c.key !== 'auditLogs')
              ).map((c) => {
                const checked = selectedCats.includes(c.key);
                return (
                  <label
                    key={c.key}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs cursor-pointer ${
                      checked
                        ? 'border-red-400 bg-red-50 text-red-900 font-medium'
                        : 'border-slate-200 bg-slate-50 text-slate-600'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleCat(c.key)}
                      className="rounded text-red-600"
                    />
                    <span>{c.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-end justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex-1 min-w-[220px]">
            <label className="block text-xs font-medium text-red-800 mb-1 flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>মুছে ফেলা স্থায়ী — নিশ্চিত করতে নিচে DELETE লিখুন:</span>
            </label>
            <input
              type="text"
              value={confirmWord}
              onChange={(e) => setConfirmWord(e.target.value)}
              placeholder="DELETE"
              className="w-full max-w-xs rounded-lg border border-red-300 px-3 py-2 text-xs font-mono-num focus:border-red-600 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={running || confirmWord.trim().toUpperCase() !== 'DELETE'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{running ? 'ডাটা পরিষ্কার হচ্ছে...' : 'পরীক্ষামূলক / ভুল ডাটা মুছুন'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
