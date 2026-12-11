import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  Filter,
  Globe2,
  History,
  Printer,
  Upload,
  X,
} from 'lucide-react';
import {
  AuditLog,
  ExpenseEntry,
  FundTransfer,
  InstallmentCycle,
  Member,
  PAYMENT_METHOD_LABELS,
  PaymentEntry,
  Region,
  TRANSFER_DIRECTION_LABELS,
} from '../types';
import {
  computeRegionFinancials,
  DateRangeFilter,
  isWithinDateRange,
  RegionFinancialTotals,
} from '../utils/calculations';
import { getMergedDistrictOptions } from '../utils/bdDistricts';
import {
  clampString,
  formatBDT,
  formatDateTimeBn,
  formatFriendlyError,
  isValidBDMobile,
  normalizeMobile,
  toSafeInt,
} from '../utils/format';
import { exportJsonBackup, exportMembersToExcel, exportRowsToCsvUtf8 } from '../utils/importExport';

interface CrossRegionStat {
  region: Region;
  memberCount: number;
  totalRequired: number;
  totalCollected: number;
  totalDue: number;
  districtExpensesTotal: number;
  regionExpensesTotal: number;
  totalExpenses: number;
  transferredDistrictToRegionTotal: number;
  transferredRegionToCentralTotal: number;
  districtsCashTotal: number;
  regionCashBalance: number;
  netCashBalance: number;
}

interface ReportsAndBackupPanelProps {
  regions: Region[];
  currentRegion: Region;
  members: Member[];
  cycles: InstallmentCycle[];
  payments: PaymentEntry[];
  expenses: ExpenseEntry[];
  fundTransfers: FundTransfer[];
  auditLogs: AuditLog[];
  crossRegionStats: CrossRegionStat[] | null;
  canViewCrossRegion: boolean;
  canExportReports: boolean;
  canRestoreBackup: boolean;
  isDistrictScopedRep?: boolean;
  lockedDistrict?: string;
  onSelectRegion: (regionId: string) => void;
  onLoadCrossRegionStats: () => Promise<void>;
  onRestoreJsonMembers: (
    members: Array<Omit<Member, 'id' | 'regionId' | 'createdAt' | 'updatedAt' | 'updatedByUid'>>
  ) => Promise<{ created: number; updated: number }>;
}

type PendingMemberRow = Omit<
  Member,
  'id' | 'regionId' | 'createdAt' | 'updatedAt' | 'updatedByUid'
>;

export const ReportsAndBackupPanel: React.FC<ReportsAndBackupPanelProps> = ({
  regions,
  currentRegion,
  members,
  cycles,
  payments,
  expenses,
  fundTransfers,
  auditLogs,
  crossRegionStats,
  canViewCrossRegion,
  canExportReports,
  canRestoreBackup,
  isDistrictScopedRep = false,
  lockedDistrict,
  onSelectRegion,
  onLoadCrossRegionStats,
  onRestoreJsonMembers,
}) => {
  // Independent Report Filter Bar
  const [districtFilter, setDistrictFilter] = useState<string>(lockedDistrict || 'all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [dateRange, setDateRange] = useState<DateRangeFilter>({});

  const [loadingCross, setLoadingCross] = useState(false);
  const [crossErr, setCrossErr] = useState('');
  const [exportingExcel, setExportingExcel] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState('');
  const [restoreErr, setRestoreErr] = useState('');

  // Backup restore preview modal state (Extra 2)
  const [restorePreview, setRestorePreview] = useState<{
    fileName: string;
    cleaned: PendingMemberRow[];
    newCount: number;
    updateCount: number;
  } | null>(null);

  const effectiveDistrict = lockedDistrict || districtFilter;

  const districtOptions = useMemo(
    () =>
      getMergedDistrictOptions(members.map((m) => m.district)).filter((d) =>
        members.some((m) => m.district === d)
      ),
    [members]
  );

  // Filtered calculation engine respecting date range + district + status
  const { totals, memberSummaries, districtSummaries } = useMemo(
    () =>
      computeRegionFinancials(
        members,
        cycles,
        payments,
        expenses,
        fundTransfers,
        dateRange
      ),
    [members, cycles, payments, expenses, fundTransfers, dateRange]
  );

  const filteredMemberSummaries = useMemo(() => {
    return memberSummaries.filter((ms) => {
      if (effectiveDistrict !== 'all' && ms.member.district !== effectiveDistrict) return false;
      if (statusFilter !== 'all' && ms.status !== statusFilter) return false;
      return true;
    });
  }, [memberSummaries, effectiveDistrict, statusFilter]);

  const filteredDistrictSummaries = useMemo(() => {
    if (effectiveDistrict === 'all') return districtSummaries;
    return districtSummaries.filter((d) => d.district === effectiveDistrict);
  }, [districtSummaries, effectiveDistrict]);

  const filteredTransfers = useMemo(() => {
    return fundTransfers.filter((t) => {
      if (!isWithinDateRange(t.transferDate, dateRange)) return false;
      if (effectiveDistrict !== 'all') {
        return t.direction === 'district_to_region' && t.fromDistrict === effectiveDistrict;
      }
      return true;
    });
  }, [fundTransfers, dateRange, effectiveDistrict]);

  const activeTotals: RegionFinancialTotals = useMemo(() => {
    if (effectiveDistrict === 'all') return totals;
    const ds = filteredDistrictSummaries[0];
    if (!ds) {
      return {
        ...totals,
        memberCount: 0,
        activeMemberCount: 0,
        totalRequired: 0,
        totalCollected: 0,
        totalDue: 0,
        districtExpensesTotal: 0,
        transferredDistrictToRegionTotal: 0,
        districtsCashTotal: 0,
      };
    }
    return {
      ...totals,
      memberCount: ds.memberCount,
      activeMemberCount: ds.activeCount,
      totalRequired: ds.totalRequired,
      totalCollected: ds.totalPaid,
      totalDue: ds.totalDue,
      districtExpensesTotal: ds.districtExpenses,
      transferredDistrictToRegionTotal: ds.transferredToRegion,
      districtsCashTotal: ds.districtCashBalance,
      collectionRate: ds.collectionRate,
    };
  }, [totals, effectiveDistrict, filteredDistrictSummaries]);

  const handleLoadCross = async () => {
    setLoadingCross(true);
    setCrossErr('');
    try {
      await onLoadCrossRegionStats();
    } catch (err: unknown) {
      setCrossErr(formatFriendlyError(err, 'সকল অঞ্চলের হিসাব লোড করা যায়নি।'));
    } finally {
      setLoadingCross(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'ক্রমিক',
      'নাম',
      'মোবাইল (আইডি)',
      'ইমেইল',
      'কর্মস্থল জেলা',
      'উপজেলা',
      'নিজ জেলা',
      'মোট নির্ধারিত (টাকা)',
      'মোট জমা (টাকা)',
      'বকেয়া (টাকা)',
      'অবস্থা',
    ];
    const rows = filteredMemberSummaries.map((ms, idx) => [
      ms.member.serialNo || idx + 1,
      ms.member.name,
      ms.member.mobile,
      ms.member.email || '',
      ms.member.district,
      ms.member.upazila || '',
      ms.member.homeDistrict || '',
      ms.totalRequired,
      ms.totalPaid,
      ms.balanceDue,
      ms.status === 'paid' ? 'পরিশোধিত' : ms.status === 'partial' ? 'আংশিক' : 'বকেয়া',
    ]);
    const suffix = effectiveDistrict !== 'all' ? `_${effectiveDistrict}` : '';
    exportRowsToCsvUtf8(headers, rows, `${currentRegion.code}${suffix}_Report`);
  };

  const handleExportExcel = async () => {
    setExportingExcel(true);
    setRestoreErr('');
    try {
      const suffix = effectiveDistrict !== 'all' ? `_${effectiveDistrict}` : '';
      await exportMembersToExcel(
        filteredMemberSummaries.map((m) => m.member),
        `${currentRegion.code}${suffix}_Members`
      );
    } catch (err: unknown) {
      setRestoreErr(formatFriendlyError(err, 'Excel ফাইল তৈরি করা যায়নি।'));
    } finally {
      setExportingExcel(false);
    }
  };

  const handleFullBackup = () => {
    exportJsonBackup(
      {
        version: 3,
        exportedAt: new Date().toISOString(),
        region: currentRegion,
        cycles,
        members,
        payments,
        expenses,
        fundTransfers,
        totals,
      },
      `${currentRegion.code}_Full_Backup_${new Date().toISOString().slice(0, 10)}`
    );
  };

  const handleJsonFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRestoreMsg('');
    setRestoreErr('');

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { members?: unknown[] };
      if (!parsed || !Array.isArray(parsed.members)) {
        setRestoreErr('সঠিক ব্যাকআপ ফাইল নয়। অনুগ্রহ করে সঠিক ব্যাকআপ ফাইল নির্বাচন করুন।');
        return;
      }

      const seen = new Set<string>();
      const cleaned: PendingMemberRow[] = [];

      for (const item of parsed.members) {
        if (!item || typeof item !== 'object') continue;
        const m = item as Record<string, unknown>;
        const mob = normalizeMobile(m.mobile);
        const name = clampString(m.name, 160);
        if (!name || !isValidBDMobile(mob) || seen.has(mob)) continue;
        seen.add(mob);

        const waMob = normalizeMobile(m.whatsappMobile);
        cleaned.push({
          serialNo: clampString(m.serialNo || '', 40),
          writNo: clampString(m.writNo || '', 80),
          name,
          designation: clampString(m.designation || '', 160),
          workplace: clampString(m.workplace || '', 240),
          mobile: mob,
          whatsappMobile: isValidBDMobile(waMob) ? waMob : mob,
          email: clampString(m.email || '', 150),
          district: clampString(m.district || 'অনির্ধারিত', 80),
          upazila: clampString(m.upazila || '', 80),
          homeDistrict: clampString(m.homeDistrict || '', 80),
          openingBalance: toSafeInt(m.openingBalance ?? 0, 0, 10000000),
          status: (['active', 'transferred', 'inactive'].includes(String(m.status))
            ? String(m.status)
            : 'active') as Member['status'],
          notes: clampString(m.notes || '', 500),
        });
      }

      if (cleaned.length === 0) {
        setRestoreErr('রিস্টোর করার মতো কোনো বৈধ সদস্য রেকর্ড পাওয়া যায়নি।');
        return;
      }

      const existingIds = new Set(members.map((m) => m.id));
      let newCount = 0;
      let updateCount = 0;
      for (const row of cleaned) {
        if (existingIds.has(`mem_${row.mobile}`)) updateCount += 1;
        else newCount += 1;
      }

      setRestorePreview({
        fileName: file.name,
        cleaned,
        newCount,
        updateCount,
      });
    } catch (err: unknown) {
      setRestoreErr(formatFriendlyError(err, 'ব্যাকআপ ফাইলটি পড়া যায়নি।'));
    }
  };

  const confirmRestore = async () => {
    if (!restorePreview) return;
    setRestoring(true);
    setRestoreErr('');
    try {
      const res = await onRestoreJsonMembers(restorePreview.cleaned);
      setRestoreMsg(
        `সদস্য তথ্য রিস্টোর সম্পন্ন হয়েছে: নতুন যুক্ত ${res.created} জন, তথ্য হালনাগাদ ${res.updated} জন।`
      );
      setRestorePreview(null);
    } catch (err: unknown) {
      setRestoreErr(formatFriendlyError(err, 'ব্যাকআপ রিস্টোর করা যায়নি।'));
    } finally {
      setRestoring(false);
    }
  };

  const printedAt = formatDateTimeBn(new Date());

  return (
    <div className="space-y-6">
      {/* Official Print Header (Only visible when printing / saving PDF) */}
      <div className="hidden print:block border-b-2 border-teal-800 pb-4 mb-4 text-center">
        <h1 className="text-lg font-bold text-slate-900">সেসিপ জনবল কল্যাণ সমিতি</h1>
        <p className="text-xs font-semibold text-teal-800">
          {currentRegion.nameBn} ({currentRegion.code}) — আর্থিক ও সদস্য বিবরণী
        </p>
        <p className="text-[11px] text-slate-600">{currentRegion.address}</p>
        <p className="text-[11px] text-slate-500 mt-1">
          জেলা: {effectiveDistrict === 'all' ? 'সকল জেলা' : effectiveDistrict}
          {dateRange.start || dateRange.end
            ? ` · সময়সীমা: ${dateRange.start || 'শুরু'} হতে ${dateRange.end || 'আজ'}`
            : ''}
          {' · '}প্রিন্ট সময়: {printedAt}
        </p>
      </div>

      {/* Export, Print & Backup Toolbar + Separate Report Filters */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6 space-y-4 no-print">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              রিপোর্ট জেনারেট, এক্সপোর্ট ও ব্যাকআপ
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              অঞ্চল ও জেলা অনুযায়ী আলাদা রিপোর্ট দেখুন, প্রিন্ট/PDF বা Excel ডাউনলোড করুন
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canExportReports && (
              <>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>প্রিন্ট / PDF</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>UTF-8 CSV</span>
                </button>
                <button
                  type="button"
                  disabled={exportingExcel}
                  onClick={handleExportExcel}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  <span>{exportingExcel ? 'তৈরি হচ্ছে...' : 'Excel (.xlsx)'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleFullBackup}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>সম্পূর্ণ ব্যাকআপ</span>
                </button>
              </>
            )}

            {canRestoreBackup && (
              <label
                className={`inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 cursor-pointer ${
                  restoring ? 'opacity-60 pointer-events-none' : ''
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{restoring ? 'রিস্টোর হচ্ছে...' : 'ব্যাকআপ রিস্টোর (Super Admin)'}</span>
                <input
                  type="file"
                  accept=".json"
                  disabled={restoring}
                  onChange={handleJsonFilePick}
                  className="hidden"
                />
              </label>
            )}
          </div>
        </div>

        {/* Dedicated Report Filter Bar */}
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 flex flex-wrap items-center gap-2.5 text-xs">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-700 mr-1">
            <Filter className="w-3.5 h-3.5 text-teal-700" />
            <span>রিপোর্ট ফিল্টার:</span>
          </span>

          {canViewCrossRegion && (
            <select
              value={currentRegion.id}
              onChange={(e) => {
                setDistrictFilter('all');
                onSelectRegion(e.target.value);
              }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium"
            >
              {regions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.nameBn} ({r.code})
                </option>
              ))}
            </select>
          )}

          <select
            value={effectiveDistrict}
            disabled={Boolean(lockedDistrict)}
            onChange={(e) => setDistrictFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs disabled:bg-slate-100"
          >
            <option value="all">সকল জেলা ({districtOptions.length})</option>
            {districtOptions.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="all">সকল পেমেন্ট অবস্থা</option>
            <option value="paid">পরিশোধিত</option>
            <option value="partial">আংশিক জমা</option>
            <option value="due">বকেয়া রয়েছে</option>
          </select>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={dateRange.start || ''}
              onChange={(e) =>
                setDateRange((prev) => ({ ...prev, start: e.target.value || undefined }))
              }
              className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono-num text-xs"
            />
            <span className="text-slate-400">–</span>
            <input
              type="date"
              value={dateRange.end || ''}
              onChange={(e) =>
                setDateRange((prev) => ({ ...prev, end: e.target.value || undefined }))
              }
              className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono-num text-xs"
            />
          </div>

          {(districtFilter !== 'all' || statusFilter !== 'all' || dateRange.start || dateRange.end) && (
            <button
              type="button"
              onClick={() => {
                if (!lockedDistrict) setDistrictFilter('all');
                setStatusFilter('all');
                setDateRange({});
              }}
              className="text-xs text-teal-700 hover:underline font-medium cursor-pointer"
            >
              ফিল্টার রিসেট
            </button>
          )}
        </div>

        {restoreMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
            {restoreMsg}
          </div>
        )}
        {restoreErr && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700">
            {restoreErr}
          </div>
        )}
      </div>

      {/* 3-Tier Snapshot Summary Cards for Selected Scope */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-[11px] text-slate-500">
            {effectiveDistrict === 'all' ? 'অঞ্চলে মোট আদায়' : `${effectiveDistrict} জেলায় আদায়`}
          </p>
          <p className="text-lg font-bold font-mono-num text-emerald-700 mt-0.5">
            {formatBDT(activeTotals.totalCollected)}
          </p>
          <p className="text-[11px] text-slate-400">
            সদস্য: {activeTotals.memberCount} জন
            {statusFilter !== 'all' ? ` (তালিকায়: ${filteredMemberSummaries.length})` : ''}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-[11px] text-slate-500">জেলা পর্যায়ের ব্যয় ও প্রেরণ</p>
          <p className="text-lg font-bold font-mono-num text-slate-900 mt-0.5">
            {formatBDT(activeTotals.districtExpensesTotal + activeTotals.transferredDistrictToRegionTotal)}
          </p>
          <p className="text-[11px] text-slate-500">
            জেলা ব্যয়: {formatBDT(activeTotals.districtExpensesTotal)} · প্রেরিত:{' '}
            {formatBDT(activeTotals.transferredDistrictToRegionTotal)}
          </p>
        </div>
        {effectiveDistrict === 'all' ? (
          <>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-[11px] text-slate-500">অঞ্চল ব্যয় ও অঞ্চল নগদ</p>
              <p className="text-lg font-bold font-mono-num text-slate-900 mt-0.5">
                {formatBDT(activeTotals.regionCashBalance)}
              </p>
              <p className="text-[11px] text-slate-500">
                অঞ্চল ব্যয়: {formatBDT(activeTotals.regionExpensesTotal)}
              </p>
            </div>
            <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-4">
              <p className="text-[11px] text-teal-800">কেন্দ্রীয় তহবিলে প্রেরিত</p>
              <p className="text-lg font-bold font-mono-num text-teal-900 mt-0.5">
                {formatBDT(activeTotals.transferredRegionToCentralTotal)}
              </p>
              <p className="text-[11px] text-teal-700">মোট বকেয়া: {formatBDT(activeTotals.totalDue)}</p>
            </div>
          </>
        ) : (
          <>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-[11px] text-slate-500">জেলার হাতে থাকা নগদ</p>
              <p
                className={`text-lg font-bold font-mono-num mt-0.5 ${
                  activeTotals.districtsCashTotal < 0 ? 'text-red-700' : 'text-slate-900'
                }`}
              >
                {formatBDT(activeTotals.districtsCashTotal)}
              </p>
              <p className="text-[11px] text-slate-500">
                নির্ধারিত: {formatBDT(activeTotals.totalRequired)}
              </p>
            </div>
            <div className="rounded-xl border border-red-200 bg-red-50/60 p-4">
              <p className="text-[11px] text-red-800">{effectiveDistrict} জেলায় মোট বকেয়া</p>
              <p className="text-lg font-bold font-mono-num text-red-700 mt-0.5">
                {formatBDT(activeTotals.totalDue)}
              </p>
              <p className="text-[11px] text-red-700">আদায়ের হার: {activeTotals.collectionRate}%</p>
            </div>
          </>
        )}
      </div>

      {/* District-wise 3-Tier Breakdown */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              জেলাভিত্তিক আদায়, ব্যয়, স্থানান্তর ও নগদ হিসাব ({currentRegion.nameBn})
            </h3>
            <p className="text-xs text-slate-500">
              {currentRegion.address}
              {isDistrictScopedRep ? ' · শুধু আপনার দায়িত্বপ্রাপ্ত জেলার হিসাব প্রদর্শিত হচ্ছে' : ''}
            </p>
          </div>
          <span className="font-mono-num text-xs font-semibold text-teal-700 shrink-0">
            আদায়ের হার: {activeTotals.collectionRate}%
          </span>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="py-2.5 px-3 font-medium">জেলা</th>
                <th className="py-2.5 px-3 font-medium text-right">সদস্য</th>
                <th className="py-2.5 px-3 font-medium text-right">মোট আদায়</th>
                <th className="py-2.5 px-3 font-medium text-right">জেলা ব্যয়</th>
                <th className="py-2.5 px-3 font-medium text-right">অঞ্চলে প্রেরিত</th>
                <th className="py-2.5 px-3 font-medium text-right">জেলার নগদ</th>
                <th className="py-2.5 px-3 font-medium text-right">বকেয়া</th>
                <th className="py-2.5 px-3 font-medium text-right">আদায় %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredDistrictSummaries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-slate-500">
                    কোনো জেলার তথ্য পাওয়া যায়নি।
                  </td>
                </tr>
              ) : (
                filteredDistrictSummaries.map((d) => (
                  <tr key={d.district} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 font-medium text-slate-900">{d.district}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{d.memberCount}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num text-emerald-700 font-medium">
                      {formatBDT(d.totalPaid)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num text-amber-700">
                      {formatBDT(d.districtExpenses)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num text-teal-700 font-medium">
                      {formatBDT(d.transferredToRegion)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-slate-900">
                      {formatBDT(d.districtCashBalance)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num text-red-700 font-medium">
                      {formatBDT(d.totalDue)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{d.collectionRate}%</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Fund Transfer Report Table */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6">
        <h3 className="text-base font-semibold text-slate-900 mb-3">
          তহবিল স্থানান্তর রিপোর্ট (জেলা → অঞ্চল → কেন্দ্র)
        </h3>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="py-2.5 px-3 font-medium">তারিখ ও চালান নং</th>
                <th className="py-2.5 px-3 font-medium">ধাপ / উৎস</th>
                <th className="py-2.5 px-3 font-medium">মাধ্যম ও নোট</th>
                <th className="py-2.5 px-3 font-medium text-right">পরিমাণ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredTransfers.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-slate-500">
                    নির্বাচিত ফিল্টারে কোনো তহবিল স্থানান্তর তথ্য নেই।
                  </td>
                </tr>
              ) : (
                filteredTransfers.map((t) => (
                  <tr key={t.id} className={t.isReversed ? 'opacity-50 line-through' : ''}>
                    <td className="py-2.5 px-3 font-mono-num">
                      <span className="font-semibold text-slate-900">{t.transferNo}</span> ·{' '}
                      <span className="text-slate-500">{t.transferDate}</span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-800">
                      {TRANSFER_DIRECTION_LABELS[t.direction]}
                      {t.fromDistrict ? ` (${t.fromDistrict})` : ''}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">
                      {PAYMENT_METHOD_LABELS[t.paymentMethod]}
                      {t.note ? ` · ${t.note}` : ''}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-bold text-teal-800">
                      {formatBDT(t.amount)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Cross-Region Comparative Report */}
      {canViewCrossRegion && (
        <div className="rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <Globe2 className="w-4 h-4 text-teal-700" />
                <span>সকল অঞ্চল ও অফিসের সমন্বিত হিসাব</span>
              </h3>
              <p className="text-xs text-slate-500">
                দেশের সকল অঞ্চলের ৩-স্তর নগদ স্থিতি ও কেন্দ্রে প্রেরণের তুলনামূলক চিত্র
              </p>
            </div>
            <button
              type="button"
              onClick={handleLoadCross}
              disabled={loadingCross}
              className="no-print rounded-lg border border-teal-200 bg-teal-50 px-3.5 py-2 text-xs font-medium text-teal-800 hover:bg-teal-100 cursor-pointer"
            >
              {loadingCross ? 'তথ্য লোড হচ্ছে...' : 'সকল অঞ্চলের হিসাব হালনাগাদ করুন'}
            </button>
          </div>

          {crossErr && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700">
              {crossErr}
            </div>
          )}

          {crossRegionStats ? (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-3 font-medium">অঞ্চল / অফিস</th>
                    <th className="py-2.5 px-3 font-medium text-right">সদস্য</th>
                    <th className="py-2.5 px-3 font-medium text-right">মোট আদায়</th>
                    <th className="py-2.5 px-3 font-medium text-right">জেলা নগদ</th>
                    <th className="py-2.5 px-3 font-medium text-right">অঞ্চল নগদ</th>
                    <th className="py-2.5 px-3 font-medium text-right">কেন্দ্রে প্রেরিত</th>
                    <th className="py-2.5 px-3 font-medium text-right">মোট ব্যয়</th>
                    <th className="py-2.5 px-3 font-medium text-right">বকেয়া</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {crossRegionStats.map((row) => (
                    <tr key={row.region.id}>
                      <td className="py-2.5 px-3 font-medium text-slate-900">{row.region.nameBn}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num">{row.memberCount}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-emerald-700 font-medium">
                        {formatBDT(row.totalCollected)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-slate-700">
                        {formatBDT(row.districtsCashTotal)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-slate-900 font-medium">
                        {formatBDT(row.regionCashBalance)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-teal-800">
                        {formatBDT(row.transferredRegionToCentralTotal)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-amber-700">
                        {formatBDT(row.totalExpenses)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-red-700">
                        {formatBDT(row.totalDue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              সকল অঞ্চল ও অফিসের সমন্বিত রিপোর্ট দেখতে উপরের বাটনে ক্লিক করুন।
            </p>
          )}
        </div>
      )}

      {/* Official Print Signatory Block */}
      <div className="hidden print:grid grid-cols-3 gap-8 pt-10 text-center text-xs text-slate-700">
        <div>
          <div className="border-t border-slate-500 pt-1">প্রস্তুতকারী</div>
        </div>
        <div>
          <div className="border-t border-slate-500 pt-1">কোষাধ্যক্ষ</div>
        </div>
        <div>
          <div className="border-t border-slate-500 pt-1">আঞ্চলিক / কেন্দ্রীয় অ্যাডমিন</div>
        </div>
      </div>

      {/* Audit Logs */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6 no-print">
        <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2 mb-4">
          <History className="w-4 h-4 text-teal-700" />
          <span>অডিট লগ ও কার্যক্রমের ইতিহাস</span>
        </h3>

        <div className="overflow-x-auto max-h-72 rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2 px-3 font-medium">সময়</th>
                <th className="py-2 px-3 font-medium">ব্যবহারকারী</th>
                <th className="py-2 px-3 font-medium">কার্যক্রম</th>
                <th className="py-2 px-3 font-medium">বিবরণ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-slate-500">
                    এখনো কোনো অডিট লগ রেকর্ড হয়নি।
                  </td>
                </tr>
              ) : (
                auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-2 px-3 font-mono-num text-slate-500 whitespace-nowrap">
                      {formatDateTimeBn(log.createdAt)}
                    </td>
                    <td className="py-2 px-3 font-medium text-slate-800">{log.actorName}</td>
                    <td className="py-2 px-3 text-slate-600">{log.action}</td>
                    <td className="py-2 px-3 text-slate-700">{log.summary}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* JSON Backup Restore Preview Confirmation Modal (Extra 2) */}
      {restorePreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-600" />
                <h3 className="text-base font-bold text-slate-900">ব্যাকআপ রিস্টোর প্রিভিউ</h3>
              </div>
              <button
                type="button"
                onClick={() => setRestorePreview(null)}
                className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-1.5">
              <p>
                <strong>ফাইল:</strong> {restorePreview.fileName}
              </p>
              <p>
                <strong>লক্ষ্য অঞ্চল:</strong> {currentRegion.nameBn} ({currentRegion.code})
              </p>
              <p>
                <strong>মোট বৈধ সদস্য:</strong> {restorePreview.cleaned.length} জন (নতুন:{' '}
                <span className="text-emerald-700 font-semibold">{restorePreview.newCount}</span>,
                হালনাগাদ:{' '}
                <span className="text-amber-700 font-semibold">{restorePreview.updateCount}</span>)
              </p>
            </div>

            <div>
              <p className="text-xs font-semibold text-slate-700 mb-1.5">নমুনা তালিকা (প্রথম ৫ জন):</p>
              <div className="rounded-lg border border-slate-200 divide-y divide-slate-100 text-xs">
                {restorePreview.cleaned.slice(0, 5).map((m) => (
                  <div key={m.mobile} className="px-3 py-2 flex justify-between">
                    <span>
                      {m.name} ({m.district})
                    </span>
                    <span className="font-mono-num text-slate-500">{m.mobile}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={handleFullBackup}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>আগে বর্তমান ব্যাকআপ নিন</span>
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setRestorePreview(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs text-slate-700 cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="button"
                  disabled={restoring}
                  onClick={confirmRestore}
                  className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-60 cursor-pointer"
                >
                  {restoring ? 'রিস্টোর হচ্ছে...' : 'নিশ্চিত রিস্টোর শুরু করুন'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
