import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { Timestamp } from 'firebase/firestore';
import {
  ArrowRightLeft,
  Building2,
  Check,
  Copy,
  Edit3,
  FileSpreadsheet,
  Filter,
  FlaskConical,
  Landmark,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  Receipt,
  RotateCcw,
  Search,
  ShieldCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { CentralPanel } from './components/CentralPanel';
import { CentralReportTokensModal } from './components/CentralReportTokensModal';
import {
  CentralShareTokenPayload,
  CentralWhatsAppShareModal,
} from './components/CentralWhatsAppShareModal';
import { CycleModal } from './components/CycleModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ExpenseModal } from './components/ExpenseModal';
import { FundTransferModal } from './components/FundTransferModal';
import { ImportWizardModal } from './components/ImportWizardModal';
import { LoginScreen } from './components/LoginScreen';
import { MemberModal } from './components/MemberModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PaymentModal } from './components/PaymentModal';
import { PublicCentralReportView } from './components/PublicCentralReportView';
import { PublicReportView } from './components/PublicReportView';
import { PWAInstallBanner } from './components/PWAInstallBanner';
import { PWAInstallButton } from './components/PWAInstallButton';
import { ReceiptModal } from './components/ReceiptModal';
import { ReportsAndBackupPanel } from './components/ReportsAndBackupPanel';
import { ReportTokensModal } from './components/ReportTokensModal';
import { ReversalModal } from './components/ReversalModal';
import { StaffAndOfficesPanel } from './components/StaffAndOfficesPanel';
import { WhatsAppReportModal } from './components/WhatsAppReportModal';
import { auth, logoutUser } from './firebase';
import {
  appendAuditLog,
  AuthContextProfile,
  batchImportMembers,
  CleanupCategory,
  createDynamicRegion,
  createExpiringCentralReportToken,
  createExpiringReportToken,
  createStaffUserAccount,
  ensureInitialRegionsSeeded,
  loadAccessibleRegions,
  loadAuditLogs,
  loadCentralEntries,
  loadCentralReportTokens,
  loadCentralSettings,
  loadRegionCycles,
  loadRegionExpenses,
  loadRegionFundTransfers,
  loadRegionMembers,
  loadRegionPayments,
  loadRegionReportTokens,
  loadStaffUsers,
  recordCentralEntry,
  recordExpense,
  recordFundTransfer,
  recordPayment,
  resolveAuthProfile,
  reverseCentralEntry,
  reverseExpense,
  reverseFundTransfer,
  reversePayment,
  revokeCentralReportToken,
  revokeReportToken,
  saveInstallmentCycle,
  saveMember,
  superAdminCleanupData,
  transferMemberToRegion,
  updateCentralAllowNegativeBalance,
  updateRegionSettings,
  updateStaffUser,
} from './services/firestoreService';
import {
  AuditLog,
  CentralCategory,
  CentralEntry,
  CentralEntryType,
  CentralReportToken,
  CentralSettings,
  EXPENSE_CATEGORY_LABELS,
  ExpenseCategory,
  ExpenseEntry,
  ExpenseScope,
  FundTransfer,
  InstallmentCycle,
  Member,
  MEMBER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PaymentEntry,
  PaymentMethod,
  Region,
  ReportToken,
  ROLE_LABELS,
  StaffPermissions,
  StaffUser,
  TRANSFER_DIRECTION_LABELS,
  TransferDirection,
  UserRole,
} from './types';
import { getMergedDistrictOptions } from './utils/bdDistricts';
import {
  computeCentralSummary,
  computeRegionFinancials,
  DateRangeFilter,
  isWithinDateRange,
  MemberFinancialSummary,
} from './utils/calculations';
import { formatBDT, formatFriendlyError, generateSafeId, slugifyRegionId } from './utils/format';
import { exportJsonBackup } from './utils/importExport';
import { buildSandboxState } from './utils/sandboxData';

type TabKey = 'dashboard' | 'central_panel' | 'members' | 'finance' | 'reports' | 'offices_roles';

type RegionBundle = {
  members: Member[];
  cycles: InstallmentCycle[];
  payments: PaymentEntry[];
  expenses: ExpenseEntry[];
  fundTransfers: FundTransfer[];
};

function MainPortal() {
  // Check for public expiring report tokens in URL (?report=rpt_..., /r/rpt_..., ?centralReport=crpt_..., /cr/crpt_...)
  const { publicTokenId, publicCentralTokenId } = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const qCentral = params.get('centralReport');
    const matchCentral = window.location.pathname.match(/^\/cr\/([a-zA-Z0-9_\-]+)$/);
    const qMember = params.get('report');
    const matchMember = window.location.pathname.match(/^\/r\/([a-zA-Z0-9_\-]+)$/);
    return {
      publicCentralTokenId: qCentral || (matchCentral ? matchCentral[1] : null),
      publicTokenId: qMember || (matchMember ? matchMember[1] : null),
    };
  }, []);

  return (
    <div className="min-h-screen flex flex-col">
      <PWAInstallBanner />
      <div className="flex-1 flex flex-col">
        {publicCentralTokenId ? (
          <PublicCentralReportView tokenId={publicCentralTokenId} />
        ) : publicTokenId ? (
          <PublicReportView tokenId={publicTokenId} />
        ) : (
          <AuthenticatedApp />
        )}
      </div>
    </div>
  );
}

function AuthenticatedApp() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<AuthContextProfile | null>(null);
  const [isSandbox, setIsSandbox] = useState(false);

  // Region & ledger state
  const [regions, setRegions] = useState<Region[]>([]);
  const [selectedRegionId, setSelectedRegionId] = useState<string>('rangpur');
  const [members, setMembers] = useState<Member[]>([]);
  const [cycles, setCycles] = useState<InstallmentCycle[]>([]);
  const [payments, setPayments] = useState<PaymentEntry[]>([]);
  const [expenses, setExpenses] = useState<ExpenseEntry[]>([]);
  const [fundTransfers, setFundTransfers] = useState<FundTransfer[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [staffList, setStaffList] = useState<StaffUser[]>([]);

  // Central & cross-region state
  const [centralEntries, setCentralEntries] = useState<CentralEntry[]>([]);
  const [centralSettings, setCentralSettings] = useState<CentralSettings>({
    id: 'central',
    allowNegativeBalance: false,
    updatedByUid: '',
    updatedByName: '',
  });
  const [allRegionsBundle, setAllRegionsBundle] = useState<Record<string, RegionBundle>>({});
  const [crossRegionStats, setCrossRegionStats] = useState<Array<{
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
  }> | null>(null);

  // Sandbox in-memory store
  const [sandboxStore, setSandboxStore] = useState(() => buildSandboxState());

  // UI state
  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [authLoadError, setAuthLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [copiedUid, setCopiedUid] = useState(false);
  const [copiedContact, setCopiedContact] = useState('');

  // Dashboard & Members filters
  const [searchTerm, setSearchTerm] = useState('');
  const [districtFilter, setDistrictFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [dashboardDateRange, setDashboardDateRange] = useState<DateRangeFilter>({});

  // Finance Ledger filters
  const [financeSearch, setFinanceSearch] = useState('');
  const [financeMethodFilter, setFinanceMethodFilter] = useState<'all' | PaymentMethod>('all');
  const [financeDistrictFilter, setFinanceDistrictFilter] = useState('all');
  const [financeScopeFilter, setFinanceScopeFilter] = useState<'all' | ExpenseScope>('all');
  const [financeDateRange, setFinanceDateRange] = useState<DateRangeFilter>({});

  // Modals
  const [memberModalTarget, setMemberModalTarget] = useState<{ open: boolean; member: Member | null }>({
    open: false,
    member: null,
  });
  const [importOpen, setImportOpen] = useState(false);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [paymentInitialMemberId, setPaymentInitialMemberId] = useState<string | undefined>(undefined);
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [transferInitialDirection, setTransferInitialDirection] = useState<
    TransferDirection | undefined
  >(undefined);
  const [cycleModalTarget, setCycleModalTarget] = useState<{
    open: boolean;
    cycle: InstallmentCycle | null;
  }>({ open: false, cycle: null });
  const [whatsappTarget, setWhatsappTarget] = useState<MemberFinancialSummary | null>(null);
  const [receiptTarget, setReceiptTarget] = useState<PaymentEntry | null>(null);
  const [reportTokensModalOpen, setReportTokensModalOpen] = useState(false);
  const [reportTokens, setReportTokens] = useState<ReportToken[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(false);
  const [centralShareModalOpen, setCentralShareModalOpen] = useState(false);
  const [centralShareInitialDateRange, setCentralShareInitialDateRange] = useState<DateRangeFilter>({});
  const [centralTokensModalOpen, setCentralTokensModalOpen] = useState(false);
  const [centralTokens, setCentralTokens] = useState<CentralReportToken[]>([]);
  const [loadingCentralTokens, setLoadingCentralTokens] = useState(false);
  const [reversalModalTarget, setReversalModalTarget] = useState<
    | { mode: 'payment'; payment: PaymentEntry }
    | { mode: 'expense'; expense: ExpenseEntry }
    | { mode: 'transfer'; transfer: FundTransfer }
    | null
  >(null);

  const loadAuthenticatedContext = useCallback(async (user: User) => {
    setAuthLoadError('');
    try {
      const resolved = await resolveAuthProfile(
        user.uid,
        user.email,
        user.emailVerified,
        user.displayName
      );
      setProfile(resolved);

      const isAuthorized =
        resolved.isSuperAdmin || Boolean(resolved.staffUser && resolved.staffUser.isActive);
      if (!isAuthorized) {
        setRegions([]);
        return;
      }

      if (resolved.isSuperAdmin) {
        await ensureInitialRegionsSeeded(user.uid);
      }
      const accessible = await loadAccessibleRegions(resolved);
      setRegions(accessible);
      const selectable = resolved.isSuperAdmin
        ? accessible
        : accessible.filter((r) => r.isActive !== false);
      const pool = selectable.length > 0 ? selectable : accessible;
      if (pool.length > 0) {
        const preferred =
          resolved.staffUser?.assignedRegionId &&
          pool.some((r) => r.id === resolved.staffUser?.assignedRegionId)
            ? resolved.staffUser.assignedRegionId
            : pool.some((r) => r.id === 'rangpur')
              ? 'rangpur'
              : pool[0].id;
        setSelectedRegionId(preferred);
      }

      if (resolved.staffUser?.role === 'central_staff') {
        setActiveTab('central_panel');
      }
    } catch (err: unknown) {
      setAuthLoadError(formatFriendlyError(err, 'প্রোফাইল ও অফিসের তথ্য লোড করা যায়নি।'));
    }
  }, []);

  // Auth subscription
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (user) {
        setIsSandbox(false);
        await loadAuthenticatedContext(user);
      } else {
        setProfile(null);
        setRegions([]);
        setAuthLoadError('');
      }
      setAuthReady(true);
    });
    return unsub;
  }, [loadAuthenticatedContext]);

  const isSuperAdmin = isSandbox || Boolean(profile?.isSuperAdmin);
  const isCentralStaff = !isSandbox && profile?.staffUser?.role === 'central_staff';
  const canViewCentralPanel =
    isSuperAdmin || isCentralStaff || Boolean(profile?.staffUser?.canViewAllRegions);
  const canWriteCentral = isSuperAdmin || isCentralStaff;

  // Load region data whenever selectedRegionId or mode changes
  const refreshRegionData = useCallback(async () => {
    if (isSandbox) {
      setRegions(sandboxStore.regions);
      setMembers(sandboxStore.membersByRegion[selectedRegionId] || []);
      setCycles(sandboxStore.cyclesByRegion[selectedRegionId] || []);
      setPayments(sandboxStore.paymentsByRegion[selectedRegionId] || []);
      setExpenses(sandboxStore.expensesByRegion[selectedRegionId] || []);
      setFundTransfers(sandboxStore.fundTransfersByRegion[selectedRegionId] || []);
      setAuditLogs(sandboxStore.auditLogsByRegion[selectedRegionId] || []);
      setStaffList(sandboxStore.staffList);
      setCentralEntries(sandboxStore.centralEntries);
      setCentralSettings(sandboxStore.centralSettings);
      const bundle: Record<string, RegionBundle> = {};
      for (const r of sandboxStore.regions) {
        bundle[r.id] = {
          members: sandboxStore.membersByRegion[r.id] || [],
          cycles: sandboxStore.cyclesByRegion[r.id] || [],
          payments: sandboxStore.paymentsByRegion[r.id] || [],
          expenses: sandboxStore.expensesByRegion[r.id] || [],
          fundTransfers: sandboxStore.fundTransfersByRegion[r.id] || [],
        };
      }
      setAllRegionsBundle(bundle);
      return;
    }

    if (!profile || !selectedRegionId) return;
    setLoadingData(true);
    setActionError('');
    try {
      const [mems, cycs, pays, exps, trfs] = await Promise.all([
        loadRegionMembers(selectedRegionId, profile),
        loadRegionCycles(selectedRegionId),
        loadRegionPayments(selectedRegionId, profile),
        loadRegionExpenses(selectedRegionId),
        loadRegionFundTransfers(selectedRegionId),
      ]);
      setMembers(mems);
      setCycles(cycs);
      setPayments(pays);
      setExpenses(exps);
      setFundTransfers(trfs);

      const isAdminOrTreasurer =
        profile.isSuperAdmin ||
        profile.staffUser?.role === 'regional_admin' ||
        profile.staffUser?.role === 'treasurer';

      if (isAdminOrTreasurer) {
        const logs = await loadAuditLogs(selectedRegionId);
        setAuditLogs(logs);
      } else {
        setAuditLogs([]);
      }

      if (profile.isSuperAdmin || profile.staffUser?.role === 'regional_admin') {
        const staff = await loadStaffUsers(profile, selectedRegionId);
        setStaffList(staff);
      }
    } catch (err: unknown) {
      setActionError(formatFriendlyError(err, 'তথ্য লোড করতে সমস্যা হয়েছে।'));
    } finally {
      setLoadingData(false);
    }
  }, [isSandbox, sandboxStore, profile, selectedRegionId]);

  useEffect(() => {
    refreshRegionData();
  }, [refreshRegionData]);

  // Load Central + Cross-Region bundle
  const loadCentralAndAllRegions = useCallback(async () => {
    if (isSandbox) {
      const bundle: Record<string, RegionBundle> = {};
      const stats = sandboxStore.regions.map((r) => {
        const b: RegionBundle = {
          members: sandboxStore.membersByRegion[r.id] || [],
          cycles: sandboxStore.cyclesByRegion[r.id] || [],
          payments: sandboxStore.paymentsByRegion[r.id] || [],
          expenses: sandboxStore.expensesByRegion[r.id] || [],
          fundTransfers: sandboxStore.fundTransfersByRegion[r.id] || [],
        };
        bundle[r.id] = b;
        const res = computeRegionFinancials(b.members, b.cycles, b.payments, b.expenses, b.fundTransfers);
        return { region: r, ...res.totals };
      });
      setAllRegionsBundle(bundle);
      setCrossRegionStats(stats);
      setCentralEntries(sandboxStore.centralEntries);
      setCentralSettings(sandboxStore.centralSettings);
      return;
    }

    if (!profile || !canViewCentralPanel || regions.length === 0) return;

    const [cSettings, cEntries, regionResults] = await Promise.all([
      loadCentralSettings(),
      loadCentralEntries(),
      Promise.all(
        regions.map(async (r) => {
          const [mems, cycs, pays, exps, trfs] = await Promise.all([
            loadRegionMembers(r.id, profile),
            loadRegionCycles(r.id),
            loadRegionPayments(r.id, profile),
            loadRegionExpenses(r.id),
            loadRegionFundTransfers(r.id),
          ]);
          const res = computeRegionFinancials(mems, cycs, pays, exps, trfs);
          return {
            region: r,
            bundle: { members: mems, cycles: cycs, payments: pays, expenses: exps, fundTransfers: trfs },
            totals: res.totals,
          };
        })
      ),
    ]);

    const nextBundle: Record<string, RegionBundle> = {};
    const stats = regionResults.map((item) => {
      nextBundle[item.region.id] = item.bundle;
      return { region: item.region, ...item.totals };
    });

    setCentralSettings(cSettings);
    setCentralEntries(cEntries);
    setAllRegionsBundle(nextBundle);
    setCrossRegionStats(stats);
  }, [isSandbox, sandboxStore, profile, canViewCentralPanel, regions]);

  useEffect(() => {
    if (activeTab === 'central_panel' && canViewCentralPanel) {
      loadCentralAndAllRegions().catch((err) =>
        setActionError(formatFriendlyError(err, 'কেন্দ্রীয় প্যানেলের তথ্য লোড করা যায়নি।'))
      );
    }
  }, [activeTab, canViewCentralPanel, loadCentralAndAllRegions]);

  const visibleRegions = useMemo(
    () => (isSuperAdmin ? regions : regions.filter((r) => r.isActive !== false)),
    [regions, isSuperAdmin]
  );

  const currentRegion = useMemo(
    () =>
      visibleRegions.find((r) => r.id === selectedRegionId) ||
      visibleRegions[0] ||
      regions[0] ||
      null,
    [visibleRegions, regions, selectedRegionId]
  );

  // Derived permissions
  const isRegionalAdmin =
    isSuperAdmin ||
    (profile?.staffUser?.role === 'regional_admin' &&
      profile?.staffUser?.assignedRegionId === selectedRegionId);
  const canEditMembers =
    isRegionalAdmin ||
    (profile?.staffUser?.assignedRegionId === selectedRegionId &&
      Boolean(profile?.staffUser?.permissions?.canEditMembers));
  const canCollectPayments =
    isRegionalAdmin ||
    (profile?.staffUser?.assignedRegionId === selectedRegionId &&
      Boolean(profile?.staffUser?.permissions?.canCollectPayments));
  const canRecordExpenses =
    isRegionalAdmin ||
    (profile?.staffUser?.assignedRegionId === selectedRegionId &&
      Boolean(profile?.staffUser?.permissions?.canRecordExpenses));
  const canImportMembers =
    isRegionalAdmin ||
    (profile?.staffUser?.assignedRegionId === selectedRegionId &&
      Boolean(profile?.staffUser?.permissions?.canImportExport) &&
      canEditMembers);
  const canExportReports =
    isRegionalAdmin ||
    isCentralStaff ||
    (profile?.staffUser?.assignedRegionId === selectedRegionId &&
      (profile?.staffUser?.permissions?.canExportReports ??
        profile?.staffUser?.permissions?.canImportExport ??
        true));
  const canViewCrossRegion =
    isSuperAdmin || isCentralStaff || Boolean(profile?.staffUser?.canViewAllRegions);
  const isDistrictScopedRep =
    !isSuperAdmin &&
    !isCentralStaff &&
    !profile?.staffUser?.canViewAllRegions &&
    profile?.staffUser?.role === 'district_rep' &&
    !profile?.staffUser?.canViewAllDistricts;
  const lockedDistrict = isDistrictScopedRep ? profile?.staffUser?.assignedDistrict : undefined;

  const canSendWhatsAppReport =
    isRegionalAdmin ||
    canEditMembers ||
    canCollectPayments ||
    profile?.staffUser?.role === 'district_rep';
  const canReversePayments =
    isRegionalAdmin ||
    (profile?.staffUser?.assignedRegionId === selectedRegionId &&
      profile?.staffUser?.role === 'treasurer' &&
      canCollectPayments);
  const canReverseExpenses =
    isRegionalAdmin ||
    (profile?.staffUser?.assignedRegionId === selectedRegionId &&
      profile?.staffUser?.role === 'treasurer' &&
      canRecordExpenses);
  const canRecordRegionScopeExpense =
    isRegionalAdmin ||
    (profile?.staffUser?.assignedRegionId === selectedRegionId &&
      profile?.staffUser?.role !== 'district_rep' &&
      canRecordExpenses);
  const canTransferDistrictToRegion =
    isRegionalAdmin ||
    canCollectPayments ||
    (profile?.staffUser?.assignedRegionId === selectedRegionId &&
      profile?.staffUser?.role === 'district_rep');
  const canTransferRegionToCentral =
    isRegionalAdmin ||
    (profile?.staffUser?.assignedRegionId === selectedRegionId &&
      profile?.staffUser?.role === 'treasurer' &&
      canCollectPayments);

  const effectiveDashboardDistrict =
    isDistrictScopedRep && lockedDistrict ? lockedDistrict : districtFilter;
  const effectiveFinanceDistrict =
    isDistrictScopedRep && lockedDistrict ? lockedDistrict : financeDistrictFilter;

  // Live unfiltered financials (used for balance validation, Member table, Modals)
  const liveFinancials = useMemo(
    () => computeRegionFinancials(members, cycles, payments, expenses, fundTransfers),
    [members, cycles, payments, expenses, fundTransfers]
  );

  const lockedDistrictSummary = useMemo(
    () =>
      isDistrictScopedRep && lockedDistrict
        ? liveFinancials.districtSummaries.find((d) => d.district === lockedDistrict)
        : undefined,
    [isDistrictScopedRep, lockedDistrict, liveFinancials.districtSummaries]
  );

  // Dashboard filtered financials (respecting District & Start-End Date filters)
  const dashboardFiltered = useMemo(() => {
    const fMembers =
      effectiveDashboardDistrict === 'all'
        ? members
        : members.filter((m) => m.district === effectiveDashboardDistrict);
    const fPayments =
      effectiveDashboardDistrict === 'all'
        ? payments
        : payments.filter((p) => p.memberDistrict === effectiveDashboardDistrict);
    const fExpenses =
      effectiveDashboardDistrict === 'all'
        ? expenses
        : expenses.filter(
            (e) => e.scope === 'district' && e.district === effectiveDashboardDistrict
          );
    const fTransfers =
      effectiveDashboardDistrict === 'all'
        ? fundTransfers
        : fundTransfers.filter(
            (t) =>
              t.direction === 'district_to_region' &&
              t.fromDistrict === effectiveDashboardDistrict
          );
    return computeRegionFinancials(
      fMembers,
      cycles,
      fPayments,
      fExpenses,
      fTransfers,
      dashboardDateRange
    );
  }, [members, cycles, payments, expenses, fundTransfers, effectiveDashboardDistrict, dashboardDateRange]);

  const availableDistricts = useMemo(() => {
    const set = new Set(members.map((m) => m.district).filter(Boolean));
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'bn'));
  }, [members]);

  const financeDistrictOptions = useMemo(
    () =>
      getMergedDistrictOptions([
        ...availableDistricts,
        ...expenses.map((e) => e.district),
        ...fundTransfers.map((t) => t.fromDistrict),
      ]),
    [availableDistricts, expenses, fundTransfers]
  );

  const filteredSummaries = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return liveFinancials.memberSummaries.filter((ms) => {
      if (effectiveDashboardDistrict !== 'all' && ms.member.district !== effectiveDashboardDistrict)
        return false;
      if (
        statusFilter === 'active' ||
        statusFilter === 'transferred' ||
        statusFilter === 'inactive'
      ) {
        if (ms.member.status !== statusFilter) return false;
      } else if (statusFilter !== 'all' && ms.status !== statusFilter) {
        return false;
      }
      if (!term) return true;
      return (
        ms.member.name.toLowerCase().includes(term) ||
        ms.member.mobile.includes(term) ||
        (ms.member.district || '').toLowerCase().includes(term) ||
        (ms.member.upazila || '').toLowerCase().includes(term) ||
        (ms.member.serialNo || '').toLowerCase().includes(term)
      );
    });
  }, [liveFinancials.memberSummaries, effectiveDashboardDistrict, statusFilter, searchTerm]);

  const filteredPayments = useMemo(() => {
    const q = financeSearch.trim().toLowerCase();
    return payments.filter((p) => {
      if (financeMethodFilter !== 'all' && p.paymentMethod !== financeMethodFilter) return false;
      if (effectiveFinanceDistrict !== 'all' && p.memberDistrict !== effectiveFinanceDistrict)
        return false;
      if (!isWithinDateRange(p.paymentDate, financeDateRange)) return false;
      if (!q) return true;
      return (
        p.memberName.toLowerCase().includes(q) ||
        p.memberMobile.includes(q) ||
        p.receiptNo.toLowerCase().includes(q) ||
        p.cycleTitle.toLowerCase().includes(q)
      );
    });
  }, [payments, financeSearch, financeMethodFilter, effectiveFinanceDistrict, financeDateRange]);

  const filteredExpenses = useMemo(() => {
    const q = financeSearch.trim().toLowerCase();
    return expenses.filter((e) => {
      const scope: ExpenseScope = e.scope || 'region';
      if (financeScopeFilter !== 'all' && scope !== financeScopeFilter) return false;
      if (effectiveFinanceDistrict !== 'all') {
        if (scope !== 'district' || e.district !== effectiveFinanceDistrict) return false;
      }
      if (!isWithinDateRange(e.expenseDate, financeDateRange)) return false;
      if (!q) return true;
      return (
        e.title.toLowerCase().includes(q) ||
        e.voucherNo.toLowerCase().includes(q) ||
        (e.paidTo || '').toLowerCase().includes(q) ||
        (e.district || '').toLowerCase().includes(q)
      );
    });
  }, [expenses, financeSearch, financeScopeFilter, effectiveFinanceDistrict, financeDateRange]);

  const filteredFundTransfers = useMemo(() => {
    const q = financeSearch.trim().toLowerCase();
    return fundTransfers.filter((t) => {
      if (financeMethodFilter !== 'all' && t.paymentMethod !== financeMethodFilter) return false;
      if (effectiveFinanceDistrict !== 'all') {
        if (t.direction !== 'district_to_region' || t.fromDistrict !== effectiveFinanceDistrict) {
          return false;
        }
      }
      if (!isWithinDateRange(t.transferDate, financeDateRange)) return false;
      if (!q) return true;
      return (
        t.transferNo.toLowerCase().includes(q) ||
        (t.fromDistrict || '').toLowerCase().includes(q) ||
        (t.note || '').toLowerCase().includes(q)
      );
    });
  }, [fundTransfers, financeSearch, financeMethodFilter, effectiveFinanceDistrict, financeDateRange]);

  const centralSummary = useMemo(
    () => computeCentralSummary(regions, allRegionsBundle, centralEntries),
    [regions, allRegionsBundle, centralEntries]
  );

  const handleCopyText = (val: string, label: string) => {
    navigator.clipboard.writeText(val);
    setCopiedContact(label);
    setTimeout(() => setCopiedContact(''), 1600);
  };

  // Enter sandbox mode
  const handleEnterSandbox = () => {
    const fresh = buildSandboxState();
    setSandboxStore(fresh);
    setIsSandbox(true);
    setRegions(fresh.regions);
    setSelectedRegionId('rangpur');
    setActiveTab('dashboard');
  };

  // Handlers
  const handleSaveMember = async (
    data: Omit<Member, 'id' | 'regionId' | 'createdAt' | 'updatedAt' | 'updatedByUid'> & {
      id?: string;
    }
  ) => {
    if (!currentRegion) return;
    if (isSandbox) {
      const id = data.id || `mem_${data.mobile}`;
      if (
        members.some((m) => m.mobile === data.mobile && m.id !== id)
      ) {
        throw new Error(`মোবাইল নম্বর ${data.mobile} ইতোমধ্যে অন্য একজন সদস্যের জন্য নিবন্ধিত আছে।`);
      }
      const newMem: Member = {
        ...data,
        id,
        regionId: currentRegion.id,
        updatedByUid: 'sandbox_super',
      };
      setSandboxStore((prev) => {
        const list = prev.membersByRegion[currentRegion.id] || [];
        const exists = list.some((m) => m.id === id);
        const updatedList = exists ? list.map((m) => (m.id === id ? newMem : m)) : [...list, newMem];
        return {
          ...prev,
          membersByRegion: { ...prev.membersByRegion, [currentRegion.id]: updatedList },
        };
      });
      return;
    }

    if (!profile) return;
    const saved = await saveMember(currentRegion.id, data, profile.uid);
    await appendAuditLog(
      currentRegion.id,
      profile,
      data.id ? 'UPDATE_MEMBER' : 'CREATE_MEMBER',
      'member',
      saved.id,
      `সদস্য ${saved.name} (${saved.mobile}) তথ্য সংরক্ষণ`
    );
    await refreshRegionData();
  };

  const handleTransferMember = async (member: Member, destRegionId: string, carriedPaid: number) => {
    if (!currentRegion) return;
    const destRegion = regions.find((r) => r.id === destRegionId);
    if (!destRegion) throw new Error('গন্তব্য অঞ্চল পাওয়া যায়নি।');

    if (isSandbox) {
      setSandboxStore((prev) => {
        const srcList = (prev.membersByRegion[currentRegion.id] || []).map((m) =>
          m.id === member.id
            ? {
                ...m,
                status: 'transferred' as const,
                notes: `${m.notes ? `${m.notes} | ` : ''}বদলি: ${currentRegion.nameBn} → ${destRegion.nameBn}`,
              }
            : m
        );
        const destId = `mem_${member.mobile}`;
        const destList = prev.membersByRegion[destRegionId] || [];
        const movedMember: Member = {
          ...member,
          id: destId,
          regionId: destRegionId,
          openingBalance: carriedPaid,
          status: 'active',
          notes: `পূর্ববর্তী অঞ্চল (${currentRegion.nameBn}) হতে বদলিকৃত · বহনকৃত জমা: ৳ ${carriedPaid}`,
        };
        const existsDest = destList.some((m) => m.id === destId);
        return {
          ...prev,
          membersByRegion: {
            ...prev.membersByRegion,
            [currentRegion.id]: srcList,
            [destRegionId]: existsDest
              ? destList.map((m) => (m.id === destId ? movedMember : m))
              : [...destList, movedMember],
          },
        };
      });
      return;
    }

    if (!profile) return;
    await transferMemberToRegion(
      {
        sourceRegionId: currentRegion.id,
        sourceRegionName: currentRegion.nameBn,
        destRegionId,
        destRegionName: destRegion.nameBn,
        member,
        totalPaidToCarry: carriedPaid,
      },
      profile
    );
    await refreshRegionData();
  };

  const handleBatchImport = async (
    rows: Array<Omit<Member, 'id' | 'regionId' | 'createdAt' | 'updatedAt' | 'updatedByUid'>>
  ) => {
    if (!currentRegion) return { created: 0, updated: 0 };
    if (isSandbox) {
      let created = 0;
      let updated = 0;
      setSandboxStore((prev) => {
        const currentList = [...(prev.membersByRegion[currentRegion.id] || [])];
        const map = new Map(currentList.map((m) => [m.id, m]));
        for (const r of rows) {
          const id = `mem_${r.mobile}`;
          if (map.has(id)) updated += 1;
          else created += 1;
          map.set(id, {
            ...r,
            id,
            regionId: currentRegion.id,
            updatedByUid: 'sandbox_super',
          });
        }
        return {
          ...prev,
          membersByRegion: {
            ...prev.membersByRegion,
            [currentRegion.id]: Array.from(map.values()),
          },
        };
      });
      return { created, updated };
    }

    if (!profile) return { created: 0, updated: 0 };
    const res = await batchImportMembers(
      currentRegion.id,
      rows,
      members,
      profile.uid,
      isDistrictScopedRep
    );
    await appendAuditLog(
      currentRegion.id,
      profile,
      'BATCH_IMPORT_MEMBERS',
      'member_batch',
      currentRegion.id,
      `ফাইল থেকে নতুন ${res.created} ও আপডেট ${res.updated} জন সদস্য ইম্পোর্ট`
    );
    await refreshRegionData();
    return res;
  };

  const handleSaveCycle = async (input: {
    id?: string;
    title: string;
    amountPerMember: number;
    dueDate: string;
    description?: string;
    isActive: boolean;
  }) => {
    if (!currentRegion) return;
    if (isSandbox) {
      const id = input.id || generateSafeId('cyc', 8);
      const cyc: InstallmentCycle = {
        ...input,
        id,
        regionId: currentRegion.id,
        createdByUid: 'sandbox_super',
      };
      setSandboxStore((prev) => {
        const list = prev.cyclesByRegion[currentRegion.id] || [];
        const exists = list.some((c) => c.id === id);
        return {
          ...prev,
          cyclesByRegion: {
            ...prev.cyclesByRegion,
            [currentRegion.id]: exists
              ? list.map((c) => (c.id === id ? cyc : c))
              : [...list, cyc],
          },
        };
      });
      return;
    }

    if (!profile) return;
    const saved = await saveInstallmentCycle(currentRegion.id, input, profile.uid);
    await appendAuditLog(
      currentRegion.id,
      profile,
      input.id ? 'UPDATE_CYCLE' : 'CREATE_CYCLE',
      'cycle',
      saved.id,
      `কিস্তি "${saved.title}" (সমহার ${formatBDT(saved.amountPerMember)})`
    );
    await refreshRegionData();
  };

  const handleRecordPayment = async (input: {
    member: Member;
    cycleId: string;
    cycleTitle: string;
    amount: number;
    receiptNo: string;
    paymentMethod: PaymentMethod;
    paymentDate: string;
    note?: string;
  }) => {
    if (!currentRegion) throw new Error('অঞ্চল নির্বাচিত নয়');
    if (isSandbox) {
      if (
        payments.some(
          (p) =>
            p.receiptNo.toLowerCase() === input.receiptNo.toLowerCase() &&
            p.entryType === 'payment'
        )
      ) {
        throw new Error(`রসিদ নম্বর "${input.receiptNo}" ইতোমধ্যে ব্যবহৃত হয়েছে।`);
      }
      const pay: PaymentEntry = {
        id: generateSafeId('pay', 10),
        regionId: currentRegion.id,
        memberId: input.member.id,
        memberName: input.member.name,
        memberMobile: input.member.mobile,
        memberDistrict: input.member.district,
        cycleId: input.cycleId,
        cycleTitle: input.cycleTitle,
        amount: input.amount,
        entryType: 'payment',
        receiptNo: input.receiptNo,
        paymentMethod: input.paymentMethod,
        paymentDate: input.paymentDate,
        note: input.note,
        recordedByUid: 'sandbox_super',
        recordedByName: 'ডেমো অ্যাডমিন',
      };
      setSandboxStore((prev) => ({
        ...prev,
        paymentsByRegion: {
          ...prev.paymentsByRegion,
          [currentRegion.id]: [pay, ...(prev.paymentsByRegion[currentRegion.id] || [])],
        },
      }));
      setReceiptTarget(pay);
      return pay;
    }

    if (!profile) throw new Error('লগইন প্রয়োজন');
    const saved = await recordPayment(currentRegion.id, input, payments, profile);
    await appendAuditLog(
      currentRegion.id,
      profile,
      'RECORD_PAYMENT',
      'payment',
      saved.id,
      `${saved.memberName}-এর ${formatBDT(saved.amount)} জমা (রসিদ: ${saved.receiptNo})`
    );
    await refreshRegionData();
    setReceiptTarget(saved);
    return saved;
  };

  const handleReversePayment = async (original: PaymentEntry, reason: string) => {
    if (!currentRegion) return;
    const trimmed = reason.trim();
    if (!trimmed) return;

    if (isSandbox) {
      const rev: PaymentEntry = {
        ...original,
        id: generateSafeId('rev', 10),
        amount: -Math.abs(original.amount),
        entryType: 'reversal',
        reversedPaymentId: original.id,
        reversalReason: trimmed,
        receiptNo: `REV-${original.receiptNo}`,
        note: `রিভার্সাল: ${trimmed}`,
      };
      setSandboxStore((prev) => ({
        ...prev,
        paymentsByRegion: {
          ...prev.paymentsByRegion,
          [currentRegion.id]: [rev, ...(prev.paymentsByRegion[currentRegion.id] || [])],
        },
      }));
      return;
    }

    if (!profile) return;
    await reversePayment(currentRegion.id, original, trimmed, profile);
    await appendAuditLog(
      currentRegion.id,
      profile,
      'REVERSE_PAYMENT',
      'payment',
      original.id,
      `রসিদ ${original.receiptNo} (${formatBDT(original.amount)}) রিভার্সাল — কারণ: ${trimmed}`
    );
    await refreshRegionData();
  };

  const handleRecordExpense = async (input: {
    scope: ExpenseScope;
    district?: string;
    voucherNo: string;
    category: ExpenseCategory;
    title: string;
    amount: number;
    expenseDate: string;
    paidTo?: string;
    note?: string;
  }) => {
    if (!currentRegion) throw new Error('অঞ্চল নির্বাচিত নয়');
    const allowNeg = Boolean(currentRegion.allowNegativeBalance);
    const availableScopeCash =
      input.scope === 'district'
        ? liveFinancials.districtSummaries.find((d) => d.district === input.district)
            ?.districtCashBalance ?? 0
        : liveFinancials.totals.regionCashBalance;

    if (isSandbox) {
      if (!allowNeg && input.amount > availableScopeCash) {
        throw new Error(
          `উপলব্ধ নগদ ব্যালেন্স (${formatBDT(availableScopeCash)}) এর চেয়ে বেশি খরচ অনুমোদিত নয়।`
        );
      }
      if (expenses.some((e) => e.voucherNo.toLowerCase() === input.voucherNo.toLowerCase())) {
        throw new Error(`ভাউচার নম্বর "${input.voucherNo}" ইতোমধ্যে ব্যবহৃত হয়েছে।`);
      }
      const exp: ExpenseEntry = {
        id: generateSafeId('exp', 10),
        regionId: currentRegion.id,
        ...input,
        isReversed: false,
        recordedByUid: 'sandbox_super',
        recordedByName: 'ডেমো অ্যাডমিন',
      };
      setSandboxStore((prev) => ({
        ...prev,
        expensesByRegion: {
          ...prev.expensesByRegion,
          [currentRegion.id]: [exp, ...(prev.expensesByRegion[currentRegion.id] || [])],
        },
      }));
      return exp;
    }

    if (!profile) throw new Error('লগইন প্রয়োজন');
    const saved = await recordExpense(
      currentRegion.id,
      input,
      availableScopeCash,
      allowNeg,
      expenses,
      profile
    );
    await appendAuditLog(
      currentRegion.id,
      profile,
      'RECORD_EXPENSE',
      'expense',
      saved.id,
      `[${saved.scope === 'district' ? `জেলা: ${saved.district}` : 'অঞ্চল'}] ব্যয় "${saved.title}" ${formatBDT(saved.amount)} (ভাউচার: ${saved.voucherNo})`
    );
    await refreshRegionData();
    return saved;
  };

  const handleReverseExpense = async (exp: ExpenseEntry, reason: string) => {
    if (!currentRegion) return;
    const trimmed = reason.trim();
    if (!trimmed) return;
    if (isSandbox) {
      setSandboxStore((prev) => ({
        ...prev,
        expensesByRegion: {
          ...prev.expensesByRegion,
          [currentRegion.id]: (prev.expensesByRegion[currentRegion.id] || []).map((item) =>
            item.id === exp.id ? { ...item, isReversed: true, reversalReason: trimmed } : item
          ),
        },
      }));
      return;
    }
    if (!profile) return;
    await reverseExpense(currentRegion.id, exp.id, trimmed, profile);
    await appendAuditLog(
      currentRegion.id,
      profile,
      'REVERSE_EXPENSE',
      'expense',
      exp.id,
      `ভাউচার ${exp.voucherNo} বাতিল — কারণ: ${trimmed}`
    );
    await refreshRegionData();
  };

  const handleRecordFundTransfer = async (input: {
    direction: TransferDirection;
    fromDistrict?: string;
    transferNo: string;
    amount: number;
    transferDate: string;
    paymentMethod: PaymentMethod;
    note?: string;
  }) => {
    if (!currentRegion) throw new Error('অঞ্চল নির্বাচিত নয়');
    const allowNeg = Boolean(currentRegion.allowNegativeBalance);
    const available =
      input.direction === 'district_to_region'
        ? liveFinancials.districtSummaries.find((d) => d.district === input.fromDistrict)
            ?.districtCashBalance ?? 0
        : liveFinancials.totals.regionCashBalance;

    if (isSandbox) {
      if (!allowNeg && input.amount > available) {
        throw new Error(
          `উপলব্ধ নগদ ব্যালেন্স (${formatBDT(available)}) এর চেয়ে বেশি স্থানান্তর করা যাবে না।`
        );
      }
      if (
        fundTransfers.some(
          (t) => t.transferNo.toLowerCase() === input.transferNo.toLowerCase()
        )
      ) {
        throw new Error(`স্থানান্তর নম্বর "${input.transferNo}" ইতোমধ্যে ব্যবহৃত হয়েছে।`);
      }
      const trf: FundTransfer = {
        id: generateSafeId('trf', 10),
        regionId: currentRegion.id,
        regionName: currentRegion.nameBn,
        ...input,
        isReversed: false,
        recordedByUid: 'sandbox_super',
        recordedByName: 'ডেমো অ্যাডমিন',
      };
      setSandboxStore((prev) => ({
        ...prev,
        fundTransfersByRegion: {
          ...prev.fundTransfersByRegion,
          [currentRegion.id]: [trf, ...(prev.fundTransfersByRegion[currentRegion.id] || [])],
        },
      }));
      return;
    }

    if (!profile) throw new Error('লগইন প্রয়োজন');
    const saved = await recordFundTransfer(
      currentRegion.id,
      currentRegion.nameBn,
      input,
      available,
      allowNeg,
      fundTransfers,
      profile
    );
    await appendAuditLog(
      currentRegion.id,
      profile,
      'RECORD_FUND_TRANSFER',
      'fundTransfer',
      saved.id,
      `${TRANSFER_DIRECTION_LABELS[saved.direction]}${saved.fromDistrict ? ` (${saved.fromDistrict})` : ''}: ${formatBDT(saved.amount)} [${saved.transferNo}]`
    );
    await refreshRegionData();
  };

  const handleReverseFundTransfer = async (trf: FundTransfer, reason: string) => {
    if (!currentRegion) return;
    const trimmed = reason.trim();
    if (!trimmed) return;
    if (isSandbox) {
      setSandboxStore((prev) => ({
        ...prev,
        fundTransfersByRegion: {
          ...prev.fundTransfersByRegion,
          [currentRegion.id]: (prev.fundTransfersByRegion[currentRegion.id] || []).map((item) =>
            item.id === trf.id ? { ...item, isReversed: true, reversalReason: trimmed } : item
          ),
        },
      }));
      return;
    }
    if (!profile) return;
    await reverseFundTransfer(currentRegion.id, trf.id, trimmed, profile);
    await appendAuditLog(
      currentRegion.id,
      profile,
      'REVERSE_FUND_TRANSFER',
      'fundTransfer',
      trf.id,
      `স্থানান্তর ${trf.transferNo} (${formatBDT(trf.amount)}) বাতিল — কারণ: ${trimmed}`
    );
    await refreshRegionData();
  };

  // Central Panel handlers
  const handleRecordCentralEntry = async (input: {
    entryType: CentralEntryType;
    category: CentralCategory;
    voucherNo: string;
    title: string;
    amount: number;
    entryDate: string;
    targetArea?: string;
    partyName?: string;
    paymentMethod?: PaymentMethod;
    note?: string;
  }) => {
    const allowNeg = Boolean(centralSettings.allowNegativeBalance);
    if (isSandbox) {
      if (input.entryType === 'expense' && !allowNeg && input.amount > centralSummary.centralNetBalance) {
        throw new Error(
          `কেন্দ্রীয় ব্যালেন্স (${formatBDT(centralSummary.centralNetBalance)}) এর চেয়ে বেশি ব্যয় অনুমোদিত নয়।`
        );
      }
      if (centralEntries.some((c) => c.voucherNo.toLowerCase() === input.voucherNo.toLowerCase())) {
        throw new Error(`ভাউচার নম্বর "${input.voucherNo}" ইতোমধ্যে ব্যবহৃত হয়েছে।`);
      }
      const entry: CentralEntry = {
        id: generateSafeId('cnt', 10),
        ...input,
        isReversed: false,
        recordedByUid: 'sandbox_super',
        recordedByName: 'ডেমো সুপার অ্যাডমিন',
      };
      setSandboxStore((prev) => ({
        ...prev,
        centralEntries: [entry, ...prev.centralEntries],
      }));
      return;
    }

    if (!profile) throw new Error('লগইন প্রয়োজন');
    const saved = await recordCentralEntry(
      input,
      centralSummary.centralNetBalance,
      allowNeg,
      centralEntries,
      profile
    );
    if (currentRegion) {
      await appendAuditLog(
        currentRegion.id,
        profile,
        'RECORD_CENTRAL_ENTRY',
        'centralEntry',
        saved.id,
        `কেন্দ্রীয় ${saved.entryType === 'income' ? 'আয়' : 'ব্যয়'} "${saved.title}" ${formatBDT(saved.amount)}`
      );
    }
    const updated = await loadCentralEntries();
    setCentralEntries(updated);
  };

  const handleReverseCentralEntry = async (entry: CentralEntry, reason: string) => {
    if (isSandbox) {
      setSandboxStore((prev) => ({
        ...prev,
        centralEntries: prev.centralEntries.map((c) =>
          c.id === entry.id ? { ...c, isReversed: true, reversalReason: reason } : c
        ),
      }));
      return;
    }
    if (!profile) return;
    await reverseCentralEntry(entry.id, reason, profile);
    const updated = await loadCentralEntries();
    setCentralEntries(updated);
  };

  const handleToggleCentralNegativeBalance = async (nextVal: boolean) => {
    if (isSandbox) {
      setSandboxStore((prev) => ({
        ...prev,
        centralSettings: { ...prev.centralSettings, allowNegativeBalance: nextVal },
      }));
      return;
    }
    if (!profile) return;
    const updated = await updateCentralAllowNegativeBalance(nextVal, profile);
    setCentralSettings(updated);
  };

  const handleCreateWhatsAppToken = async (
    summary: MemberFinancialSummary,
    durationHours: number
  ): Promise<string> => {
    if (!currentRegion) throw new Error('অঞ্চল নির্বাচিত নয়');
    if (isSandbox) {
      return generateSafeId('rpt', 20);
    }
    if (!profile) throw new Error('লগইন প্রয়োজন');
    const token = await createExpiringReportToken(
      {
        region: currentRegion,
        member: summary.member,
        openingBalance: summary.openingBalance,
        totalRequired: summary.totalRequired,
        totalPaid: summary.totalPaid,
        balanceDue: summary.balanceDue,
        installments: summary.installments,
        durationHours,
      },
      profile.uid
    );
    await appendAuditLog(
      currentRegion.id,
      profile,
      'GENERATE_WHATSAPP_REPORT',
      'reportToken',
      token.tokenId,
      `${summary.member.name}-এর জন্য ${durationHours} ঘণ্টার হোয়াটসঅ্যাপ রিপোর্ট লিংক তৈরি`
    );
    return token.tokenId;
  };

  const handleRefreshReportTokens = async () => {
    if (!currentRegion) return;
    if (isSandbox) {
      setReportTokens([]);
      return;
    }
    setLoadingTokens(true);
    try {
      const list = await loadRegionReportTokens(currentRegion.id);
      setReportTokens(list);
    } catch (err) {
      setActionError(formatFriendlyError(err, 'হোয়াটসঅ্যাপ লিংক তালিকা লোড করা যায়নি।'));
    } finally {
      setLoadingTokens(false);
    }
  };

  const handleRevokeReportToken = async (tokenId: string) => {
    if (isSandbox) {
      setReportTokens((prev) => prev.map((t) => (t.tokenId === tokenId ? { ...t, revoked: true } : t)));
      return;
    }
    await revokeReportToken(tokenId);
    if (profile && currentRegion) {
      await appendAuditLog(
        currentRegion.id,
        profile,
        'REVOKE_REPORT_TOKEN',
        'reportToken',
        tokenId,
        `হোয়াটসঅ্যাপ রিপোর্ট লিংক (${tokenId}) বাতিল করা হয়েছে`
      );
    }
    await handleRefreshReportTokens();
  };

  const handleCreateCentralWhatsAppToken = async (
    payload: CentralShareTokenPayload
  ): Promise<string> => {
    if (isSandbox) {
      const tokenId = generateSafeId('crpt', 24);
      const demoToken: CentralReportToken = {
        tokenId,
        ...payload,
        expiresAt: Timestamp.fromDate(
          new Date(Date.now() + payload.durationHours * 3600 * 1000)
        ),
        revoked: false,
        createdByUid: 'sandbox_super',
        createdByName: 'ডেমো সুপার অ্যাডমিন',
        createdAt: Timestamp.now(),
      };
      setCentralTokens((prev) => [demoToken, ...prev]);
      return tokenId;
    }
    if (!profile) throw new Error('লগইন প্রয়োজন');
    const created = await createExpiringCentralReportToken(payload, profile);
    if (currentRegion) {
      await appendAuditLog(
        currentRegion.id,
        profile,
        'GENERATE_CENTRAL_WHATSAPP_REPORT',
        'centralReportToken',
        created.tokenId,
        `কেন্দ্রীয় রিপোর্ট "${created.title}" (${created.durationHours} ঘণ্টার মেয়াদ) তৈরি`
      );
    }
    return created.tokenId;
  };

  const handleRefreshCentralTokens = async () => {
    if (isSandbox) {
      return;
    }
    setLoadingCentralTokens(true);
    try {
      const list = await loadCentralReportTokens();
      setCentralTokens(list);
    } catch (err) {
      setActionError(formatFriendlyError(err, 'কেন্দ্রীয় শেয়ার লিংক তালিকা লোড করা যায়নি।'));
    } finally {
      setLoadingCentralTokens(false);
    }
  };

  const handleRevokeCentralToken = async (tokenId: string) => {
    if (isSandbox) {
      setCentralTokens((prev) =>
        prev.map((t) => (t.tokenId === tokenId ? { ...t, revoked: true } : t))
      );
      return;
    }
    await revokeCentralReportToken(tokenId);
    if (profile && currentRegion) {
      await appendAuditLog(
        currentRegion.id,
        profile,
        'REVOKE_CENTRAL_REPORT_TOKEN',
        'centralReportToken',
        tokenId,
        `কেন্দ্রীয় হোয়াটসঅ্যাপ রিপোর্ট লিংক (${tokenId}) বাতিল করা হয়েছে`
      );
    }
    await handleRefreshCentralTokens();
  };

  const handleCreateDynamicRegion = async (input: {
    nameBn: string;
    nameEn: string;
    code: string;
    address: string;
    officePhone?: string;
    defaultTokenHours?: number;
  }) => {
    if (isSandbox) {
      const id = slugifyRegionId(input.nameEn || input.code);
      const newReg: Region = {
        id,
        nameBn: input.nameBn,
        nameEn: input.nameEn,
        code: input.code,
        address: input.address,
        officePhone: input.officePhone || '',
        defaultTokenHours: input.defaultTokenHours || 24,
        allowNegativeBalance: false,
        sortOrder: regions.length + 1,
        isActive: true,
        createdByUid: 'sandbox_super',
      };
      setSandboxStore((prev) => ({
        ...prev,
        regions: [...prev.regions, newReg],
        membersByRegion: { ...prev.membersByRegion, [id]: [] },
        cyclesByRegion: { ...prev.cyclesByRegion, [id]: [] },
        paymentsByRegion: { ...prev.paymentsByRegion, [id]: [] },
        expensesByRegion: { ...prev.expensesByRegion, [id]: [] },
        fundTransfersByRegion: { ...prev.fundTransfersByRegion, [id]: [] },
        auditLogsByRegion: { ...prev.auditLogsByRegion, [id]: [] },
      }));
      return;
    }

    if (!profile) return;
    const created = await createDynamicRegion(
      { ...input, sortOrder: regions.length + 1 },
      profile.uid
    );
    const updatedRegions = await loadAccessibleRegions(profile);
    setRegions(updatedRegions);
    await appendAuditLog(
      created.id,
      profile,
      'CREATE_REGION',
      'region',
      created.id,
      `নতুন অফিস/অঞ্চল "${created.nameBn}" (${created.code}) যোগ করা হয়েছে`
    );
  };

  const handleUpdateRegion = async (
    regionId: string,
    updates: {
      nameBn?: string;
      nameEn?: string;
      code?: string;
      address: string;
      officePhone?: string;
      adminName?: string;
      adminMobile?: string;
      defaultTokenHours: number;
      allowNegativeBalance?: boolean;
      isActive?: boolean;
    }
  ) => {
    if (isSandbox) {
      setSandboxStore((prev) => ({
        ...prev,
        regions: prev.regions.map((r) => (r.id === regionId ? { ...r, ...updates } : r)),
      }));
      return;
    }
    if (!profile) return;
    await updateRegionSettings(regionId, updates, profile.isSuperAdmin);
    const updatedRegions = await loadAccessibleRegions(profile);
    setRegions(updatedRegions);
    await appendAuditLog(
      regionId,
      profile,
      'UPDATE_REGION',
      'region',
      regionId,
      `অঞ্চল/অফিসের ঠিকানা ও সেটিংস হালনাগাদ`
    );
  };

  const handleCreateStaff = async (input: {
    mobile: string;
    password: string;
    customGoogleEmail?: string;
    name: string;
    designation?: string;
    role: UserRole;
    assignedRegionId: string;
    assignedDistrict?: string;
    canViewAllRegions: boolean;
    canViewAllDistricts: boolean;
    permissions: StaffPermissions;
  }) => {
    if (isSandbox) {
      const staff: StaffUser = {
        uid: generateSafeId('sb_u', 8),
        mobile: input.mobile,
        email: input.customGoogleEmail || `${input.mobile}@sesip-welfare.app`,
        name: input.name,
        designation: input.designation,
        role: input.role,
        assignedRegionId: input.assignedRegionId,
        assignedDistrict: input.assignedDistrict,
        canViewAllRegions: input.canViewAllRegions,
        canViewAllDistricts: input.canViewAllDistricts,
        permissions: input.permissions,
        isActive: true,
        createdByUid: 'sandbox_super',
      };
      setSandboxStore((prev) => ({ ...prev, staffList: [staff, ...prev.staffList] }));
      return;
    }
    if (!profile) return;
    const created = await createStaffUserAccount(input, profile);
    await appendAuditLog(
      input.assignedRegionId,
      profile,
      'CREATE_STAFF_ROLE',
      'user',
      created.uid,
      `${created.name} (${created.mobile}) কে "${ROLE_LABELS[created.role]}" হিসেবে যুক্ত করা হয়েছে`
    );
    await refreshRegionData();
  };

  const handleUpdateStaff = async (
    targetUser: StaffUser,
    updates: Partial<
      Pick<
        StaffUser,
        | 'name'
        | 'designation'
        | 'role'
        | 'assignedRegionId'
        | 'assignedDistrict'
        | 'canViewAllRegions'
        | 'canViewAllDistricts'
        | 'permissions'
        | 'isActive'
      >
    >
  ) => {
    if (isSandbox) {
      setSandboxStore((prev) => ({
        ...prev,
        staffList: prev.staffList.map((u) => (u.uid === targetUser.uid ? { ...u, ...updates } : u)),
      }));
      return;
    }
    if (!profile) return;
    await updateStaffUser(targetUser, updates);
    await appendAuditLog(
      targetUser.assignedRegionId,
      profile,
      'UPDATE_STAFF_ROLE',
      'user',
      targetUser.uid,
      `${targetUser.name} (${targetUser.mobile}) এর রোল/অনুমতি পরিবর্তন`
    );
    await refreshRegionData();
  };

  const handleDownloadBackupBeforeWipe = () => {
    if (!currentRegion) return;
    exportJsonBackup(
      {
        exportedAt: new Date().toISOString(),
        region: currentRegion,
        members,
        cycles,
        payments,
        expenses,
        fundTransfers,
        centralEntries,
      },
      `SESIP_PreReset_Backup_${currentRegion.code}`
    );
  };

  const handleRunCleanup = async (options: {
    scope: 'region' | 'district' | 'central';
    regionId?: string;
    district?: string;
    categories: CleanupCategory[];
    cutoffDate?: string;
  }): Promise<{ deletedDocs: number }> => {
    if (isSandbox) {
      let deletedDocs = 0;
      const cats = new Set(options.categories);
      setSandboxStore((prev) => {
        const next = { ...prev };
        if (options.scope === 'central' || cats.has('central')) {
          deletedDocs += prev.centralEntries.length;
          next.centralEntries = [];
        }
        if ((options.scope === 'region' || options.scope === 'district') && options.regionId) {
          const rId = options.regionId;
          const dist = options.scope === 'district' ? options.district : undefined;
          if (cats.has('members')) {
            const list = prev.membersByRegion[rId] || [];
            const kept = dist ? list.filter((m) => m.district !== dist) : [];
            deletedDocs += list.length - kept.length;
            next.membersByRegion = { ...prev.membersByRegion, [rId]: kept };
          }
          if (cats.has('payments')) {
            const list = prev.paymentsByRegion[rId] || [];
            const kept = dist ? list.filter((p) => p.memberDistrict !== dist) : [];
            deletedDocs += list.length - kept.length;
            next.paymentsByRegion = { ...prev.paymentsByRegion, [rId]: kept };
          }
          if (cats.has('expenses')) {
            const list = prev.expensesByRegion[rId] || [];
            const kept = dist ? list.filter((e) => e.district !== dist) : [];
            deletedDocs += list.length - kept.length;
            next.expensesByRegion = { ...prev.expensesByRegion, [rId]: kept };
          }
          if (cats.has('fundTransfers')) {
            const list = prev.fundTransfersByRegion[rId] || [];
            const kept = dist ? list.filter((t) => t.fromDistrict !== dist) : [];
            deletedDocs += list.length - kept.length;
            next.fundTransfersByRegion = { ...prev.fundTransfersByRegion, [rId]: kept };
          }
          if (cats.has('cycles') && !dist) {
            deletedDocs += (prev.cyclesByRegion[rId] || []).length;
            next.cyclesByRegion = { ...prev.cyclesByRegion, [rId]: [] };
          }
          if (cats.has('auditLogs') && !dist) {
            deletedDocs += (prev.auditLogsByRegion[rId] || []).length;
            next.auditLogsByRegion = { ...prev.auditLogsByRegion, [rId]: [] };
          }
        }
        return next;
      });
      return { deletedDocs };
    }

    const res = await superAdminCleanupData(options);
    await refreshRegionData();
    if (canViewCentralPanel) {
      await loadCentralAndAllRegions();
    }
    return res;
  };

  if (!authReady) {
    return (
      <div className="flex-1 bg-slate-50 flex items-center justify-center p-4">
        <div className="text-center">
          <div className="h-8 w-8 rounded-full border-2 border-teal-700 border-t-transparent animate-spin mx-auto mb-3" />
          <p className="text-xs text-slate-600">পোর্টাল লোড হচ্ছে...</p>
        </div>
      </div>
    );
  }

  if (!firebaseUser && !isSandbox) {
    return <LoginScreen onEnterSandbox={handleEnterSandbox} />;
  }

  if (firebaseUser && authLoadError) {
    return (
      <div className="flex-1 bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm space-y-4">
          <ShieldCheck className="w-10 h-10 text-red-600 mx-auto" />
          <h2 className="text-base font-bold text-slate-900">সংযোগ বা তথ্য লোডে সমস্যা হয়েছে</h2>
          <p className="text-xs text-slate-600 leading-relaxed">{authLoadError}</p>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => loadAuthenticatedContext(firebaseUser)}
              className="flex-1 rounded-lg bg-teal-700 py-2 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer"
            >
              পুনরায় চেষ্টা করুন
            </button>
            <button
              type="button"
              onClick={() => logoutUser()}
              className="flex-1 rounded-lg border border-slate-200 bg-white py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              লগআউট
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Signed-in Firebase user without assigned role yet
  if (
    firebaseUser &&
    profile &&
    !profile.isSuperAdmin &&
    (!profile.staffUser || !profile.staffUser.isActive)
  ) {
    return (
      <div className="flex-1 bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <ShieldCheck className="w-10 h-10 text-amber-600 mx-auto mb-3" />
          <h2 className="text-lg font-bold text-slate-900 mb-2">অনুমোদন অপেক্ষমাণ</h2>
          <p className="text-xs text-slate-600 leading-relaxed mb-4">
            আপনার অ্যাকাউন্টটি এখনো কোনো অঞ্চল/অফিসের অ্যাডমিন কর্তৃক সক্রিয় করা হয়নি। অনুগ্রহ করে আপনার আঞ্চলিক অ্যাডমিনের কাছে নিচের তথ্য পাঠিয়ে রোল অনুমোদন নিন।
          </p>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-left text-xs space-y-1.5 mb-5">
            <p>
              <span className="text-slate-500">ইমেইল:</span>{' '}
              <span className="font-mono-num text-slate-800">{profile.email}</span>
            </p>
            <p className="flex items-center justify-between gap-2">
              <span>
                <span className="text-slate-500">অ্যাকাউন্ট কোড:</span>{' '}
                <span className="font-mono-num text-slate-800">{profile.uid}</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(profile.uid);
                  setCopiedUid(true);
                  setTimeout(() => setCopiedUid(false), 1500);
                }}
                className="inline-flex items-center gap-1 text-teal-700 font-medium cursor-pointer"
              >
                {copiedUid ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{copiedUid ? 'কপি হয়েছে' : 'কপি'}</span>
              </button>
            </p>
          </div>
          <button
            type="button"
            onClick={() => logoutUser()}
            className="w-full rounded-lg border border-slate-200 bg-white py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            লগআউট করুন
          </button>
        </div>
      </div>
    );
  }

  const navItems: Array<{ key: TabKey; label: string; icon: React.ReactNode; show: boolean }> = [
    {
      key: 'dashboard',
      label: 'ড্যাশবোর্ড',
      icon: <LayoutDashboard className="w-4 h-4" />,
      show: true,
    },
    {
      key: 'central_panel',
      label: 'কেন্দ্রীয় তহবিল ও হিসাব',
      icon: <Landmark className="w-4 h-4" />,
      show: canViewCentralPanel,
    },
    {
      key: 'members',
      label: 'সদস্য ও হোয়াটসঅ্যাপ',
      icon: <Users className="w-4 h-4" />,
      show: true,
    },
    {
      key: 'finance',
      label: 'কিস্তি, স্থানান্তর ও ব্যয়',
      icon: <Wallet className="w-4 h-4" />,
      show: true,
    },
    {
      key: 'reports',
      label: 'রিপোর্ট ও ব্যাকআপ',
      icon: <FileSpreadsheet className="w-4 h-4" />,
      show: true,
    },
    {
      key: 'offices_roles',
      label: 'অফিস ও রোল নিয়ন্ত্রণ',
      icon: <Building2 className="w-4 h-4" />,
      show: isSuperAdmin || isRegionalAdmin,
    },
  ];

  const actorDisplayName = isSandbox
    ? 'ডেমো সুপার অ্যাডমিন'
    : profile?.staffUser?.name || profile?.email || 'অ্যাডমিন';
  const actorRoleLabel = isSandbox
    ? 'ডেমো প্রিভিউ মোড'
    : profile?.isSuperAdmin
      ? ROLE_LABELS.super_admin
      : profile?.staffUser
        ? ROLE_LABELS[profile.staffUser.role]
        : '';

  return (
    <div className="flex-1 bg-slate-50 flex">
      {/* Sidebar Desktop */}
      <aside className="hidden lg:flex lg:w-[260px] lg:flex-col border-r border-slate-200 bg-white shrink-0 no-print">
        <div className="p-5 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900 truncate">সেসিপ কল্যাণ সমিতি</p>
              <p className="text-[11px] text-slate-500 truncate">SESIP Welfare Portal</p>
            </div>
          </div>

          {/* Dynamic Region/Office Switcher */}
          <div className="mt-4">
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              নির্বাচিত অঞ্চল / অফিস ({visibleRegions.length})
            </label>
            <select
              value={currentRegion?.id || selectedRegionId}
              onChange={(e) => {
                setSelectedRegionId(e.target.value);
                setDistrictFilter('all');
                setFinanceDistrictFilter('all');
                setSearchTerm('');
              }}
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-900 focus:border-teal-600 focus:outline-none"
            >
              {visibleRegions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.nameBn} ({r.code}){r.isActive === false ? ' [নিষ্ক্রিয়]' : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems
            .filter((n) => n.show)
            .map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  activeTab === item.key
                    ? 'bg-teal-50 text-teal-800 border border-teal-200'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="text-xs">
            <p className="font-semibold text-slate-900 truncate">{actorDisplayName}</p>
            <p className="text-[11px] text-slate-500 truncate">
              {actorRoleLabel}
              {profile?.staffUser?.assignedDistrict ? ` · ${profile.staffUser.assignedDistrict}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (isSandbox) setIsSandbox(false);
              else logoutUser();
            }}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{isSandbox ? 'লগইন স্ক্রিনে ফিরুন' : 'লগআউট'}</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-72 max-w-[85vw] bg-white h-full flex flex-col p-4 z-10">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-3">
              <span className="text-sm font-bold text-slate-900">সেসিপ কল্যাণ সমিতি</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mb-4">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                অঞ্চল / অফিস নির্বাচন ({visibleRegions.length})
              </label>
              <select
                value={currentRegion?.id || selectedRegionId}
                onChange={(e) => {
                  setSelectedRegionId(e.target.value);
                  setDistrictFilter('all');
                  setFinanceDistrictFilter('all');
                }}
                className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-900"
              >
                {visibleRegions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nameBn}{r.isActive === false ? ' [নিষ্ক্রিয়]' : ''}
                  </option>
                ))}
              </select>
            </div>

            <nav className="flex-1 space-y-1">
              {navItems
                .filter((n) => n.show)
                .map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.key);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-xs font-medium ${
                      activeTab === item.key
                        ? 'bg-teal-50 text-teal-800 border border-teal-200'
                        : 'text-slate-600'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                ))}
            </nav>

            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                if (isSandbox) setIsSandbox(false);
                else logoutUser();
              }}
              className="mt-4 w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 py-2 text-xs font-medium text-slate-700"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{isSandbox ? 'লগইন স্ক্রিনে ফিরুন' : 'লগআউট'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header Bar */}
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                {activeTab === 'central_panel'
                  ? 'কেন্দ্রীয় তহবিল ও সমন্বিত হিসাব প্যানেল'
                  : currentRegion?.nameBn || 'অঞ্চল নির্বাচন করুন'}
              </h1>
              <p className="text-[11px] text-slate-500 truncate">
                {activeTab === 'central_panel'
                  ? 'সেসিপ (SESIP) জনবল কল্যাণ সমিতি — জাতীয় পর্যায়ের হিসাব ও সকল অঞ্চল তদারকি'
                  : currentRegion?.address || 'ঠিকানা নির্ধারিত নয়'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <PWAInstallButton />
            {canCollectPayments && members.length > 0 && activeTab !== 'central_panel' && (
              <button
                type="button"
                onClick={() => {
                  setPaymentInitialMemberId(undefined);
                  setPaymentModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>কিস্তি জমা</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto space-y-6">
          {isSandbox && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 no-print">
              <span className="inline-flex items-center gap-2 font-medium">
                <FlaskConical className="w-4 h-4 text-amber-700 shrink-0" />
                <span>
                  ডেমো প্রিভিউ মোড চালু আছে — এখানে কোনো পরিবর্তন মূল সার্ভারে সংরক্ষিত হবে না।
                </span>
              </span>
              <button
                type="button"
                onClick={() => setIsSandbox(false)}
                className="font-semibold underline hover:text-amber-950 cursor-pointer"
              >
                মূল লগইন পাতায় যান
              </button>
            </div>
          )}

          {copiedContact && (
            <div className="fixed bottom-5 right-5 z-50 rounded-lg bg-slate-900 text-white px-3.5 py-2 text-xs font-medium shadow-lg flex items-center gap-1.5 no-print">
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span>{copiedContact} কপি হয়েছে</span>
            </div>
          )}

          {actionError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
              {actionError}
            </div>
          )}

          {loadingData && (
            <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
              তথ্য লোড হচ্ছে...
            </div>
          )}

          {/* Tab: Central Welfare Fund Panel */}
          {!loadingData && activeTab === 'central_panel' && canViewCentralPanel && (
            <CentralPanel
              regions={isSuperAdmin || isCentralStaff ? regions : visibleRegions}
              dataByRegion={allRegionsBundle}
              centralEntries={centralEntries}
              centralSettings={centralSettings}
              isSuperAdmin={isSuperAdmin}
              canWriteCentral={canWriteCentral}
              canExportReports={canExportReports}
              onRefreshAllRegions={loadCentralAndAllRegions}
              onSelectRegion={(rId) => {
                setSelectedRegionId(rId);
                setDistrictFilter('all');
                setActiveTab('dashboard');
              }}
              onRecordCentralEntry={handleRecordCentralEntry}
              onReverseCentralEntry={handleReverseCentralEntry}
              onToggleCentralNegativeBalance={handleToggleCentralNegativeBalance}
              onOpenWhatsAppShare={(currentDateRange) => {
                setCentralShareInitialDateRange(currentDateRange);
                setCentralShareModalOpen(true);
              }}
              onOpenShareTokens={() => {
                setCentralTokensModalOpen(true);
                handleRefreshCentralTokens();
              }}
            />
          )}

          {/* Tab 1: Dashboard */}
          {!loadingData && currentRegion && activeTab === 'dashboard' && (
            <div className="space-y-6">
              {/* Dashboard Interactive Filter Bar */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <Filter className="w-3.5 h-3.5 text-teal-700" />
                  <span>ফিল্টার:</span>
                </span>
                {visibleRegions.length > 1 && (
                  <select
                    value={currentRegion.id}
                    onChange={(e) => {
                      setSelectedRegionId(e.target.value);
                      setDistrictFilter('all');
                    }}
                    className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-800"
                  >
                    {visibleRegions.map((r) => (
                      <option key={r.id} value={r.id}>
                        অঞ্চল: {r.nameBn}
                      </option>
                    ))}
                  </select>
                )}
                {!isDistrictScopedRep && (
                  <select
                    value={districtFilter}
                    onChange={(e) => setDistrictFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                  >
                    <option value="all">সকল জেলা</option>
                    {availableDistricts.map((d) => (
                      <option key={d} value={d}>
                        জেলা: {d}
                      </option>
                    ))}
                  </select>
                )}
                <div className="flex items-center gap-1.5 text-xs">
                  <input
                    type="date"
                    value={dashboardDateRange.start || ''}
                    onChange={(e) =>
                      setDashboardDateRange((prev) => ({ ...prev, start: e.target.value || undefined }))
                    }
                    className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-mono-num"
                    title="শুরুর তারিখ"
                  />
                  <span className="text-slate-400">–</span>
                  <input
                    type="date"
                    value={dashboardDateRange.end || ''}
                    onChange={(e) =>
                      setDashboardDateRange((prev) => ({ ...prev, end: e.target.value || undefined }))
                    }
                    className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-mono-num"
                    title="শেষ তারিখ"
                  />
                </div>
                {(districtFilter !== 'all' ||
                  dashboardDateRange.start ||
                  dashboardDateRange.end) && (
                  <button
                    type="button"
                    onClick={() => {
                      setDistrictFilter('all');
                      setDashboardDateRange({});
                    }}
                    className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                  >
                    রিসেট
                  </button>
                )}
              </div>

              {/* KPI Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">মোট সদস্য (সক্রিয়)</p>
                  <p className="text-2xl font-bold font-mono-num text-slate-900 mt-1">
                    {dashboardFiltered.totals.memberCount}{' '}
                    <span className="text-sm font-normal text-slate-500">
                      ({dashboardFiltered.totals.activeMemberCount})
                    </span>
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">নির্ধারিত প্রাপ্য</p>
                  <p className="text-2xl font-bold font-mono-num text-slate-900 mt-1">
                    {formatBDT(dashboardFiltered.totals.totalRequired)}
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                  <p className="text-xs text-emerald-800">মোট আদায়</p>
                  <p className="text-2xl font-bold font-mono-num text-emerald-800 mt-1">
                    {formatBDT(dashboardFiltered.totals.totalCollected)}
                  </p>
                </div>
                <div className="rounded-xl border border-red-200 bg-red-50/60 p-4">
                  <p className="text-xs text-red-800">মোট বকেয়া</p>
                  <p className="text-2xl font-bold font-mono-num text-red-700 mt-1">
                    {formatBDT(dashboardFiltered.totals.totalDue)}
                  </p>
                </div>
                <div
                  className={`rounded-xl border p-4 ${
                    dashboardFiltered.totals.netCashBalance < 0
                      ? 'border-red-300 bg-red-50'
                      : 'border-teal-200 bg-teal-50/60'
                  }`}
                >
                  {isDistrictScopedRep ? (
                    <>
                      <p className="text-xs text-teal-800">জেলার হাতে নগদ ব্যালেন্স</p>
                      <p
                        className={`text-2xl font-bold font-mono-num mt-1 ${
                          dashboardFiltered.totals.districtsCashTotal < 0
                            ? 'text-red-700'
                            : 'text-teal-900'
                        }`}
                      >
                        {formatBDT(dashboardFiltered.totals.districtsCashTotal)}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono-num mt-0.5">
                        জেলা ব্যয়: {formatBDT(dashboardFiltered.totals.districtExpensesTotal)} · প্রেরিত:{' '}
                        {formatBDT(dashboardFiltered.totals.transferredDistrictToRegionTotal)}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-xs text-teal-800">অঞ্চলে অবশিষ্ট নিট তহবিল</p>
                      <p
                        className={`text-2xl font-bold font-mono-num mt-1 ${
                          dashboardFiltered.totals.netCashBalance < 0
                            ? 'text-red-700'
                            : 'text-teal-900'
                        }`}
                      >
                        {formatBDT(dashboardFiltered.totals.netCashBalance)}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono-num mt-0.5">
                        ব্যয়: {formatBDT(dashboardFiltered.totals.totalExpenses)}
                      </p>
                    </>
                  )}
                </div>
              </div>

              {/* 3-Tier Fund Flow Strip */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      ৩-স্তরের তহবিল প্রবাহ (জেলা → অঞ্চল → কেন্দ্র)
                    </h3>
                    <p className="text-xs text-slate-500">
                      জেলা থেকে প্রাপ্ত অর্থ অঞ্চলে এবং অঞ্চল থেকে প্রেরিত অর্থ কেন্দ্রীয় তহবিলে স্বয়ংক্রিয়ভাবে সমন্বয় হয়
                    </p>
                  </div>
                  {(canTransferDistrictToRegion || canTransferRegionToCentral) && (
                    <button
                      type="button"
                      onClick={() => {
                        setTransferInitialDirection(undefined);
                        setTransferModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      <span>তহবিল স্থানান্তর করুন</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div
                    className={`rounded-xl border p-4 ${
                      dashboardFiltered.totals.districtsCashTotal < 0
                        ? 'border-red-300 bg-red-50/70'
                        : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <p className="text-xs font-medium text-slate-600">জেলার হাতে নগদ</p>
                    <p
                      className={`text-xl font-bold font-mono-num mt-1 ${
                        dashboardFiltered.totals.districtsCashTotal < 0
                          ? 'text-red-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {formatBDT(dashboardFiltered.totals.districtsCashTotal)}
                    </p>
                    <p className="text-[11px] text-slate-500 font-mono-num mt-1">
                      জেলা ব্যয়: {formatBDT(dashboardFiltered.totals.districtExpensesTotal)} · অঞ্চলে প্রেরিত:{' '}
                      {formatBDT(dashboardFiltered.totals.transferredDistrictToRegionTotal)}
                    </p>
                  </div>

                  {!isDistrictScopedRep && (
                    <>
                      <div
                        className={`rounded-xl border p-4 ${
                          dashboardFiltered.totals.regionCashBalance < 0
                            ? 'border-red-300 bg-red-50/70'
                            : 'border-teal-200 bg-teal-50/50'
                        }`}
                      >
                        <p className="text-xs font-medium text-teal-800">অঞ্চলের হাতে নগদ</p>
                        <p
                          className={`text-xl font-bold font-mono-num mt-1 ${
                            dashboardFiltered.totals.regionCashBalance < 0
                              ? 'text-red-700'
                              : 'text-teal-900'
                          }`}
                        >
                          {formatBDT(dashboardFiltered.totals.regionCashBalance)}
                        </p>
                        <p className="text-[11px] text-slate-600 font-mono-num mt-1">
                          জেলা হতে প্রাপ্ত: {formatBDT(dashboardFiltered.totals.transferredDistrictToRegionTotal)}{' '}
                          · অঞ্চল ব্যয়: {formatBDT(dashboardFiltered.totals.regionExpensesTotal)}
                        </p>
                      </div>

                      <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4">
                        <p className="text-xs font-medium text-indigo-800">কেন্দ্রীয় তহবিলে প্রেরিত</p>
                        <p className="text-xl font-bold font-mono-num text-indigo-900 mt-1">
                          {formatBDT(dashboardFiltered.totals.transferredRegionToCentralTotal)}
                        </p>
                        <p className="text-[11px] text-indigo-700 mt-1">
                          কেন্দ্রীয় হিসাবে যুক্ত হয়েছে
                        </p>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Empty state onboarding for new regions */}
              {members.length === 0 && (
                <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
                  <h2 className="text-base font-semibold text-slate-900 mb-2">
                    {currentRegion.nameBn}-এ এখনো কোনো সদস্য যুক্ত করা হয়নি
                  </h2>
                  <p className="text-xs text-slate-600 max-w-lg mx-auto mb-5 leading-relaxed">
                    আপনি Excel (`.xlsx`) বা UTF-8 `.csv` ফাইল আপলোড করে একসাথে সকল সদস্য যুক্ত করতে পারেন অথবা ম্যানুয়ালি নতুন সদস্য ও মামলার কিস্তি যোগ করতে পারেন।
                  </p>
                  <div className="flex flex-wrap justify-center gap-3">
                    {canImportMembers && (
                      <button
                        type="button"
                        onClick={() => setImportOpen(true)}
                        className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-4 h-4" />
                        <span>Excel / CSV ইম্পোর্ট করুন</span>
                      </button>
                    )}
                    {canEditMembers && (
                      <button
                        type="button"
                        onClick={() => setMemberModalTarget({ open: true, member: null })}
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>নতুন সদস্য যোগ করুন</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Active Installment Cycles & District Summary */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-2xl border border-slate-200 bg-white p-6">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-sm font-semibold text-slate-900">
                      মামলার সমহারে নির্ধারিত কিস্তি চক্র
                    </h3>
                    {isRegionalAdmin && (
                      <button
                        type="button"
                        onClick={() => setCycleModalTarget({ open: true, cycle: null })}
                        className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                      >
                        + নতুন কিস্তি
                      </button>
                    )}
                  </div>
                  {cycles.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4">
                      এখনো কোনো কিস্তি নির্ধারণ করা হয়নি।
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {cycles.map((c) => (
                        <div key={c.id} className="py-3 flex items-center justify-between gap-3">
                          <div>
                            <p className="text-xs font-semibold text-slate-900">{c.title}</p>
                            <p className="text-[11px] text-slate-500 font-mono-num">
                              শেষ তারিখ: {c.dueDate} · {c.isActive ? 'সক্রিয়' : 'নিষ্ক্রিয়'}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="text-sm font-bold font-mono-num text-teal-800">
                              {formatBDT(c.amountPerMember)}
                            </p>
                            {isRegionalAdmin && (
                              <button
                                type="button"
                                onClick={() => setCycleModalTarget({ open: true, cycle: c })}
                                className="text-[11px] text-slate-500 hover:text-teal-700 cursor-pointer"
                              >
                                এডিট
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-6">
                  <h3 className="text-sm font-semibold text-slate-900 mb-4">
                    জেলাভিত্তিক আদায় ও নগদ অবস্থান
                  </h3>
                  {dashboardFiltered.districtSummaries.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4">কোনো জেলা ডাটা নেই।</p>
                  ) : (
                    <div className="space-y-3">
                      {dashboardFiltered.districtSummaries.slice(0, 8).map((d) => (
                        <div key={d.district}>
                          <div className="flex items-center justify-between text-xs mb-1 gap-2">
                            <span className="font-medium text-slate-800">
                              {d.district} ({d.memberCount} জন)
                            </span>
                            <span className="font-mono-num text-slate-600 text-[11px]">
                              আদায়: {formatBDT(d.totalPaid)} · হাতে:{' '}
                              <span
                                className={
                                  d.districtCashBalance < 0
                                    ? 'text-red-700 font-semibold'
                                    : 'text-teal-700 font-semibold'
                                }
                              >
                                {formatBDT(d.districtCashBalance)}
                              </span>
                            </span>
                          </div>
                          <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className="h-full bg-teal-600 rounded-full"
                              style={{ width: `${d.collectionRate}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Tab 2: Members Directory & WhatsApp Expiring Report Action */}
          {!loadingData && currentRegion && activeTab === 'members' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="নাম, মোবাইল, জেলা বা সিরিয়াল দিয়ে খুঁজুন..."
                      className="w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                  <select
                    value={districtFilter}
                    onChange={(e) => setDistrictFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    <option value="all">সকল জেলা</option>
                    {availableDistricts.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    <option value="all">সকল অবস্থা</option>
                    <option value="active">সদস্য: সক্রিয়</option>
                    <option value="transferred">সদস্য: বদলি</option>
                    <option value="inactive">সদস্য: স্থগিত</option>
                    <option value="paid">হিসাব: পরিশোধিত</option>
                    <option value="partial">হিসাব: আংশিক</option>
                    <option value="due">হিসাব: বকেয়া</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(canSendWhatsAppReport || isRegionalAdmin) && (
                    <button
                      type="button"
                      onClick={() => {
                        setReportTokensModalOpen(true);
                        handleRefreshReportTokens();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                    >
                      <Link2 className="w-3.5 h-3.5 text-teal-700" />
                      <span>সক্রিয় হোয়াটসঅ্যাপ লিংক</span>
                    </button>
                  )}
                  {canImportMembers && (
                    <button
                      type="button"
                      onClick={() => setImportOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Excel / CSV ইম্পোর্ট</span>
                    </button>
                  )}
                  {canEditMembers && (
                    <button
                      type="button"
                      onClick={() => setMemberModalTarget({ open: true, member: null })}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>নতুন সদস্য</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-3 px-3 font-medium">সিরিয়াল</th>
                        <th className="py-3 px-3 font-medium">সদস্যের নাম ও দ্রুত জমা</th>
                        <th className="py-3 px-3 font-medium">জেলা / উপজেলা / নিজ জেলা</th>
                        <th className="py-3 px-3 font-medium">মোবাইল (কপি) ও হোয়াটসঅ্যাপ</th>
                        <th className="py-3 px-3 font-medium text-right">মোট জমা</th>
                        <th className="py-3 px-3 font-medium text-right">বকেয়া</th>
                        <th className="py-3 px-3 font-medium text-right">কার্যক্রম</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredSummaries.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-10 text-center text-slate-500">
                            কোনো সদস্য পাওয়া যায়নি।
                          </td>
                        </tr>
                      ) : (
                        filteredSummaries.map((ms) => (
                          <tr key={ms.member.id} className="hover:bg-slate-50/70">
                            <td className="py-3 px-3 font-mono-num text-slate-500">
                              {ms.member.serialNo || '—'}
                            </td>
                            <td className="py-3 px-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="font-semibold text-slate-900">{ms.member.name}</p>
                                {canCollectPayments && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPaymentInitialMemberId(ms.member.id);
                                      setPaymentModalOpen(true);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md bg-teal-700 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-teal-800 cursor-pointer whitespace-nowrap"
                                    title="এই সদস্যের কিস্তি জমা নিন"
                                  >
                                    <Plus className="w-3 h-3" />
                                    <span>৳ জমা</span>
                                  </button>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                {ms.member.designation || 'পদবি উল্লেখ নেই'} ·{' '}
                                {MEMBER_STATUS_LABELS[ms.member.status]}
                              </p>
                              {ms.member.email && (
                                <div className="flex items-center gap-1 mt-0.5">
                                  <span className="text-[11px] text-slate-500 font-mono-num">
                                    {ms.member.email}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleCopyText(ms.member.email || '', 'ইমেইল')}
                                    className="p-0.5 text-slate-400 hover:text-teal-700 cursor-pointer"
                                    title="ইমেইল কপি করুন"
                                  >
                                    <Copy className="w-3 h-3" />
                                  </button>
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-3 text-slate-700">
                              <p className="font-medium">{ms.member.district}</p>
                              <p className="text-[11px] text-slate-500">
                                {ms.member.upazila || '—'}
                                {ms.member.homeDistrict ? ` · নিজ: ${ms.member.homeDistrict}` : ''}
                              </p>
                            </td>
                            <td className="py-3 px-3">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono-num font-medium text-slate-900">
                                  {ms.member.mobile}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleCopyText(ms.member.mobile, 'মোবাইল নম্বর')}
                                  className="p-1 rounded hover:bg-slate-100 text-slate-500 hover:text-teal-700 cursor-pointer"
                                  title="মোবাইল নম্বর কপি করুন"
                                >
                                  <Copy className="w-3 h-3" />
                                </button>
                                {canSendWhatsAppReport && (
                                  <button
                                    type="button"
                                    onClick={() => setWhatsappTarget(ms)}
                                    className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 transition-colors cursor-pointer whitespace-nowrap"
                                  >
                                    <MessageCircle className="w-3 h-3" />
                                    <span>রিপোর্ট সেন্ড</span>
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-3 text-right font-mono-num font-semibold text-emerald-700">
                              {formatBDT(ms.totalPaid)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono-num font-semibold">
                              <span className={ms.balanceDue > 0 ? 'text-red-700' : 'text-slate-500'}>
                                {formatBDT(ms.balanceDue)}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right whitespace-nowrap space-x-2">
                              {canEditMembers && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMemberModalTarget({ open: true, member: ms.member })
                                  }
                                  className="inline-flex items-center gap-0.5 text-slate-600 hover:text-slate-900 font-medium cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  <span>এডিট</span>
                                </button>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Tab 3: Installment Cycles, Payments, Fund Transfers & Expenses Ledger */}
          {!loadingData && currentRegion && activeTab === 'finance' && (
            <div className="space-y-6">
              {/* Installment Cycles Management */}
              <div className="rounded-2xl border border-slate-200 bg-white p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      সমহারে নির্ধারিত মামলার কিস্তি ({currentRegion.nameBn})
                    </h2>
                    <p className="text-xs text-slate-500">
                      প্রতিটি সক্রিয় কিস্তি এই অফিস/অঞ্চলের সকল সক্রিয় সদস্যের প্রাপ্যে সমহারে যুক্ত হয়
                    </p>
                  </div>
                  {isRegionalAdmin && (
                    <button
                      type="button"
                      onClick={() => setCycleModalTarget({ open: true, cycle: null })}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>নতুন কিস্তি যোগ</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {cycles.length === 0 ? (
                    <p className="text-xs text-slate-500 col-span-full py-4">
                      কোনো কিস্তি চক্র তৈরি করা হয়নি।
                    </p>
                  ) : (
                    cycles.map((c) => (
                      <div
                        key={c.id}
                        className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-col justify-between"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="text-xs font-semibold text-slate-900">{c.title}</h3>
                            <span
                              className={`text-[11px] font-medium ${
                                c.isActive ? 'text-emerald-700' : 'text-slate-400'
                              }`}
                            >
                              {c.isActive ? 'সক্রিয়' : 'বন্ধ'}
                            </span>
                          </div>
                          <p className="text-xl font-bold font-mono-num text-teal-800 mt-2">
                            {formatBDT(c.amountPerMember)}
                          </p>
                          <p className="text-[11px] text-slate-500 font-mono-num mt-1">
                            শেষ তারিখ: {c.dueDate}
                          </p>
                        </div>
                        {isRegionalAdmin && (
                          <button
                            type="button"
                            onClick={() => setCycleModalTarget({ open: true, cycle: c })}
                            className="mt-3 text-left text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                          >
                            তথ্য সংশোধন করুন
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Finance Ledgers Filter Bar */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <Filter className="w-3.5 h-3.5 text-teal-700" />
                  <span>লেজার ফিল্টার:</span>
                </span>
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={financeSearch}
                    onChange={(e) => setFinanceSearch(e.target.value)}
                    placeholder="সদস্য, রসিদ, ভাউচার বা রেফারেন্স দিয়ে খুঁজুন..."
                    className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:border-teal-600 focus:outline-none"
                  />
                </div>
                {!isDistrictScopedRep && (
                  <select
                    value={financeDistrictFilter}
                    onChange={(e) => setFinanceDistrictFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  >
                    <option value="all">সকল জেলা</option>
                    {financeDistrictOptions.map((d) => (
                      <option key={d} value={d}>
                        জেলা: {d}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  value={financeMethodFilter}
                  onChange={(e) => setFinanceMethodFilter(e.target.value as 'all' | PaymentMethod)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                >
                  <option value="all">সকল মাধ্যম</option>
                  {Object.entries(PAYMENT_METHOD_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <select
                  value={financeScopeFilter}
                  onChange={(e) => setFinanceScopeFilter(e.target.value as 'all' | ExpenseScope)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                >
                  <option value="all">ব্যয়ের স্তর: সব</option>
                  <option value="region">শুধু অঞ্চল ব্যয়</option>
                  <option value="district">শুধু জেলা ব্যয়</option>
                </select>
                <input
                  type="date"
                  value={financeDateRange.start || ''}
                  onChange={(e) =>
                    setFinanceDateRange((prev) => ({ ...prev, start: e.target.value || undefined }))
                  }
                  className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-mono-num"
                />
                <input
                  type="date"
                  value={financeDateRange.end || ''}
                  onChange={(e) =>
                    setFinanceDateRange((prev) => ({ ...prev, end: e.target.value || undefined }))
                  }
                  className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-mono-num"
                />
                {(financeSearch ||
                  financeMethodFilter !== 'all' ||
                  financeDistrictFilter !== 'all' ||
                  financeScopeFilter !== 'all' ||
                  financeDateRange.start ||
                  financeDateRange.end) && (
                  <button
                    type="button"
                    onClick={() => {
                      setFinanceSearch('');
                      setFinanceMethodFilter('all');
                      setFinanceDistrictFilter('all');
                      setFinanceScopeFilter('all');
                      setFinanceDateRange({});
                    }}
                    className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                  >
                    রিসেট
                  </button>
                )}
              </div>

              {/* 3-Tier Fund Transfers Ledger */}
              <div className="rounded-2xl border border-slate-200 bg-white p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      তহবিল স্থানান্তর লেজার (জেলা → অঞ্চল → কেন্দ্র) ({filteredFundTransfers.length})
                    </h3>
                    <p className="text-xs text-slate-500">
                      জেলার নগদ:{' '}
                      <span className="font-mono-num font-semibold">
                        {formatBDT(
                          isDistrictScopedRep
                            ? lockedDistrictSummary?.districtCashBalance ?? 0
                            : liveFinancials.totals.districtsCashTotal
                        )}
                      </span>
                      {!isDistrictScopedRep && (
                        <>
                          {' '}· অঞ্চলের নগদ:{' '}
                          <span
                            className={`font-mono-num font-semibold ${
                              liveFinancials.totals.regionCashBalance < 0
                                ? 'text-red-700'
                                : 'text-teal-700'
                            }`}
                          >
                            {formatBDT(liveFinancials.totals.regionCashBalance)}
                          </span>{' '}
                          · কেন্দ্রে প্রেরিত:{' '}
                          <span className="font-mono-num font-semibold text-indigo-700">
                            {formatBDT(liveFinancials.totals.transferredRegionToCentralTotal)}
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {canTransferDistrictToRegion && (
                      <button
                        type="button"
                        onClick={() => {
                          setTransferInitialDirection('district_to_region');
                          setTransferModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-2 text-xs font-medium text-teal-800 hover:bg-teal-100 cursor-pointer"
                      >
                        <ArrowRightLeft className="w-3.5 h-3.5" />
                        <span>জেলা → অঞ্চল স্থানান্তর</span>
                      </button>
                    )}
                    {canTransferRegionToCentral && (
                      <button
                        type="button"
                        onClick={() => {
                          setTransferInitialDirection('region_to_central');
                          setTransferModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-700 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-800 cursor-pointer"
                      >
                        <Landmark className="w-3.5 h-3.5" />
                        <span>অঞ্চল → কেন্দ্র প্রেরণ</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2.5 px-3 font-medium">তারিখ ও রেফারেন্স</th>
                        <th className="py-2.5 px-3 font-medium">ধাপ / বিবরণ</th>
                        <th className="py-2.5 px-3 font-medium">মাধ্যম ও নোট</th>
                        <th className="py-2.5 px-3 font-medium text-right">পরিমাণ</th>
                        <th className="py-2.5 px-3 font-medium text-right">অবস্থা</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredFundTransfers.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-500">
                            কোনো তহবিল স্থানান্তরের রেকর্ড পাওয়া যায়নি।
                          </td>
                        </tr>
                      ) : (
                        filteredFundTransfers.map((t) => (
                          <tr
                            key={t.id}
                            className={t.isReversed ? 'bg-slate-50 text-slate-400 line-through' : ''}
                          >
                            <td className="py-2.5 px-3 font-mono-num">
                              <p className="font-medium text-slate-900">{t.transferNo}</p>
                              <p className="text-[11px] text-slate-500">{t.transferDate}</p>
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`inline-block rounded px-2 py-0.5 text-[11px] font-medium ${
                                  t.direction === 'district_to_region'
                                    ? 'bg-teal-50 text-teal-800 border border-teal-200'
                                    : 'bg-indigo-50 text-indigo-800 border border-indigo-200'
                                }`}
                              >
                                {TRANSFER_DIRECTION_LABELS[t.direction]}
                              </span>
                              <p className="text-[11px] text-slate-600 mt-1">
                                {t.direction === 'district_to_region'
                                  ? `উৎস জেলা: ${t.fromDistrict || '—'}`
                                  : `প্রেরক: ${t.regionName} → কেন্দ্রীয় তহবিল`}
                              </p>
                            </td>
                            <td className="py-2.5 px-3 text-slate-700">
                              <p>{PAYMENT_METHOD_LABELS[t.paymentMethod]}</p>
                              <p className="text-[11px] text-slate-500">{t.note || '—'}</p>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-indigo-800">
                              {formatBDT(t.amount)}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {t.isReversed ? (
                                <span className="text-[11px] text-amber-700 no-underline">বাতিলকৃত</span>
                              ) : canReversePayments ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReversalModalTarget({ mode: 'transfer', transfer: t })
                                  }
                                  className="text-amber-700 hover:underline cursor-pointer"
                                >
                                  বাতিল
                                </button>
                              ) : (
                                <span className="text-[11px] text-emerald-700">সম্পন্ন</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Payments Ledger */}
              <div className="rounded-2xl border border-slate-200 bg-white p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <h3 className="text-base font-semibold text-slate-900">
                    আদায় ও সংশোধন/রিভার্সাল লেজার ({filteredPayments.length})
                  </h3>
                  {canCollectPayments && members.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPaymentInitialMemberId(undefined);
                        setPaymentModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>নতুন জমা এন্ট্রি</span>
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2.5 px-3 font-medium">তারিখ ও রসিদ</th>
                        <th className="py-2.5 px-3 font-medium">সদস্য ও জেলা</th>
                        <th className="py-2.5 px-3 font-medium">কিস্তি ও মাধ্যম</th>
                        <th className="py-2.5 px-3 font-medium text-right">পরিমাণ</th>
                        <th className="py-2.5 px-3 font-medium text-right">কার্যক্রম</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredPayments.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-500">
                            কোনো জমার রেকর্ড পাওয়া যায়নি।
                          </td>
                        </tr>
                      ) : (
                        filteredPayments.map((p) => {
                          const isReversed = payments.some(
                            (other) =>
                              other.entryType === 'reversal' && other.reversedPaymentId === p.id
                          );
                          return (
                            <tr
                              key={p.id}
                              className={
                                p.entryType === 'reversal'
                                  ? 'bg-amber-50/50'
                                  : isReversed
                                    ? 'bg-slate-50 text-slate-400'
                                    : ''
                              }
                            >
                              <td className="py-2.5 px-3 font-mono-num">
                                <p className="font-medium text-slate-900">{p.receiptNo}</p>
                                <p className="text-[11px] text-slate-500">{p.paymentDate}</p>
                              </td>
                              <td className="py-2.5 px-3">
                                <p className="font-medium text-slate-900">{p.memberName}</p>
                                <p className="text-[11px] text-slate-500">
                                  {p.memberDistrict} ·{' '}
                                  <span className="font-mono-num">{p.memberMobile}</span>
                                </p>
                              </td>
                              <td className="py-2.5 px-3 text-slate-700">
                                <p>{p.cycleTitle}</p>
                                <p className="text-[11px] text-slate-500">
                                  {PAYMENT_METHOD_LABELS[p.paymentMethod]} · আদায়কারী:{' '}
                                  {p.recordedByName}
                                </p>
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono-num font-semibold">
                                <span
                                  className={p.amount < 0 ? 'text-amber-700' : 'text-emerald-700'}
                                >
                                  {formatBDT(p.amount)}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-2">
                                {p.entryType === 'payment' && (
                                  <button
                                    type="button"
                                    onClick={() => setReceiptTarget(p)}
                                    className="inline-flex items-center gap-1 text-teal-700 hover:underline cursor-pointer"
                                  >
                                    <Receipt className="w-3 h-3" />
                                    <span>রসিদ</span>
                                  </button>
                                )}
                                {p.entryType === 'payment' && !isReversed && canReversePayments && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setReversalModalTarget({ mode: 'payment', payment: p })
                                    }
                                    className="inline-flex items-center gap-1 text-amber-700 hover:underline cursor-pointer"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    <span>রিভার্সাল</span>
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Expenses Ledger */}
              <div className="rounded-2xl border border-slate-200 bg-white p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      মামলা পরিচালনা, জেলা ও অঞ্চল ব্যয়ের হিসাব ({filteredExpenses.length})
                    </h3>
                    <p className="text-xs text-slate-500">
                      {isDistrictScopedRep ? (
                        <>
                          {lockedDistrict} জেলার ব্যয়:{' '}
                          <span className="font-mono-num font-semibold">
                            {formatBDT(lockedDistrictSummary?.districtExpenses ?? 0)}
                          </span>{' '}
                          · জেলার নগদ:{' '}
                          <span className="font-mono-num font-semibold text-teal-700">
                            {formatBDT(lockedDistrictSummary?.districtCashBalance ?? 0)}
                          </span>
                        </>
                      ) : (
                        <>
                          মোট ব্যয়:{' '}
                          <span className="font-mono-num font-semibold">
                            {formatBDT(liveFinancials.totals.totalExpenses)}
                          </span>{' '}
                          (জেলা: {formatBDT(liveFinancials.totals.districtExpensesTotal)} · অঞ্চল:{' '}
                          {formatBDT(liveFinancials.totals.regionExpensesTotal)}) · অঞ্চলের নগদ ব্যালেন্স:{' '}
                          <span
                            className={`font-mono-num font-semibold ${
                              liveFinancials.totals.regionCashBalance < 0
                                ? 'text-red-700'
                                : 'text-teal-700'
                            }`}
                          >
                            {formatBDT(liveFinancials.totals.regionCashBalance)}
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                  {canRecordExpenses && (
                    <button
                      type="button"
                      onClick={() => setExpenseModalOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>খরচ এন্ট্রি</span>
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2.5 px-3 font-medium">ভাউচার ও তারিখ</th>
                        <th className="py-2.5 px-3 font-medium">খাত ও স্তর</th>
                        <th className="py-2.5 px-3 font-medium">প্রাপক</th>
                        <th className="py-2.5 px-3 font-medium text-right">পরিমাণ</th>
                        <th className="py-2.5 px-3 font-medium text-right">অবস্থা</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredExpenses.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-500">
                            কোনো খরচের রেকর্ড পাওয়া যায়নি।
                          </td>
                        </tr>
                      ) : (
                        filteredExpenses.map((exp) => (
                          <tr
                            key={exp.id}
                            className={exp.isReversed ? 'bg-slate-50 text-slate-400 line-through' : ''}
                          >
                            <td className="py-2.5 px-3 font-mono-num">
                              <p className="font-medium text-slate-900">{exp.voucherNo}</p>
                              <p className="text-[11px] text-slate-500">{exp.expenseDate}</p>
                            </td>
                            <td className="py-2.5 px-3">
                              <p className="font-medium text-slate-900">{exp.title}</p>
                              <p className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                                <span>{EXPENSE_CATEGORY_LABELS[exp.category]}</span>
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    exp.scope === 'district'
                                      ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                      : 'bg-teal-50 text-teal-800 border border-teal-200'
                                  }`}
                                >
                                  {exp.scope === 'district'
                                    ? `জেলা: ${exp.district || '—'}`
                                    : 'অঞ্চল ব্যয়'}
                                </span>
                              </p>
                            </td>
                            <td className="py-2.5 px-3 text-slate-700">{exp.paidTo || '—'}</td>
                            <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-red-700">
                              {formatBDT(exp.amount)}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {exp.isReversed ? (
                                <span className="text-[11px] text-amber-700 no-underline">বাতিলকৃত</span>
                              ) : canReverseExpenses ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReversalModalTarget({ mode: 'expense', expense: exp })
                                  }
                                  className="text-amber-700 hover:underline cursor-pointer"
                                >
                                  বাতিল
                                </button>
                              ) : (
                                <span className="text-[11px] text-emerald-700">অনুমোদিত</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Tab 4: Reports, Cross-Region Summary & Backup */}
          {!loadingData && currentRegion && activeTab === 'reports' && (
            <ReportsAndBackupPanel
              regions={visibleRegions}
              currentRegion={currentRegion}
              members={members}
              cycles={cycles}
              payments={payments}
              expenses={expenses}
              fundTransfers={fundTransfers}
              auditLogs={auditLogs}
              crossRegionStats={crossRegionStats}
              canViewCrossRegion={canViewCrossRegion}
              canExportReports={canExportReports}
              canRestoreBackup={isSuperAdmin}
              isDistrictScopedRep={isDistrictScopedRep}
              lockedDistrict={lockedDistrict}
              onSelectRegion={(rId) => {
                setSelectedRegionId(rId);
                setDistrictFilter('all');
              }}
              onLoadCrossRegionStats={loadCentralAndAllRegions}
              onRestoreJsonMembers={(restored) => handleBatchImport(restored)}
            />
          )}

          {/* Tab 5: Dynamic Offices & Role-Based Access Control */}
          {!loadingData && currentRegion && activeTab === 'offices_roles' && (
            <StaffAndOfficesPanel
              regions={regions}
              currentRegion={currentRegion}
              staffList={staffList}
              isSuperAdmin={isSuperAdmin}
              isRegionalAdmin={isRegionalAdmin}
              onCreateRegion={handleCreateDynamicRegion}
              onUpdateRegion={handleUpdateRegion}
              onCreateStaff={handleCreateStaff}
              onUpdateStaff={handleUpdateStaff}
              onDownloadBackupFirst={handleDownloadBackupBeforeWipe}
              onRunCleanup={handleRunCleanup}
            />
          )}
        </main>
      </div>

      {/* Modals */}
      {memberModalTarget.open && currentRegion && (
        <MemberModal
          regionId={currentRegion.id}
          regionName={currentRegion.nameBn}
          initialMember={memberModalTarget.member}
          isSuperAdmin={isSuperAdmin}
          regions={visibleRegions}
          memberTotalPaid={
            memberModalTarget.member
              ? liveFinancials.memberSummaries.find(
                  (m) => m.member.id === memberModalTarget.member?.id
                )?.totalPaid ?? 0
              : 0
          }
          onTransferMember={
            memberModalTarget.member
              ? async (destRegionId) => {
                  const target = memberModalTarget.member!;
                  const paid =
                    liveFinancials.memberSummaries.find((m) => m.member.id === target.id)
                      ?.totalPaid ?? 0;
                  await handleTransferMember(target, destRegionId, paid);
                }
              : undefined
          }
          onSave={handleSaveMember}
          onClose={() => setMemberModalTarget({ open: false, member: null })}
        />
      )}

      {importOpen && currentRegion && (
        <ImportWizardModal
          regionName={currentRegion.nameBn}
          existingMembers={members}
          onImportRows={handleBatchImport}
          onClose={() => setImportOpen(false)}
        />
      )}

      {paymentModalOpen && currentRegion && (
        <PaymentModal
          regionName={currentRegion.nameBn}
          members={members}
          cycles={cycles}
          initialMemberId={paymentInitialMemberId}
          onSave={handleRecordPayment}
          onClose={() => setPaymentModalOpen(false)}
        />
      )}

      {expenseModalOpen && currentRegion && (
        <ExpenseModal
          regionName={currentRegion.nameBn}
          regionCashBalance={liveFinancials.totals.regionCashBalance}
          districtSummaries={liveFinancials.districtSummaries}
          allowNegativeBalance={Boolean(currentRegion.allowNegativeBalance)}
          lockedDistrict={lockedDistrict}
          canRecordRegionScope={canRecordRegionScopeExpense}
          onSave={handleRecordExpense}
          onClose={() => setExpenseModalOpen(false)}
        />
      )}

      {transferModalOpen && currentRegion && (
        <FundTransferModal
          region={currentRegion}
          totals={liveFinancials.totals}
          districtSummaries={liveFinancials.districtSummaries}
          initialDirection={transferInitialDirection}
          lockedDistrict={lockedDistrict}
          canTransferDistrictToRegion={canTransferDistrictToRegion}
          canTransferRegionToCentral={canTransferRegionToCentral}
          onSubmit={handleRecordFundTransfer}
          onClose={() => setTransferModalOpen(false)}
        />
      )}

      {cycleModalTarget.open && currentRegion && (
        <CycleModal
          regionName={currentRegion.nameBn}
          initialCycle={cycleModalTarget.cycle}
          onSave={handleSaveCycle}
          onClose={() => setCycleModalTarget({ open: false, cycle: null })}
        />
      )}

      {whatsappTarget && currentRegion && (
        <WhatsAppReportModal
          region={currentRegion}
          summary={whatsappTarget}
          isSandbox={isSandbox}
          onCreateToken={(hours) => handleCreateWhatsAppToken(whatsappTarget, hours)}
          onClose={() => setWhatsappTarget(null)}
        />
      )}

      {reportTokensModalOpen && currentRegion && (
        <ReportTokensModal
          region={currentRegion}
          tokens={reportTokens}
          loading={loadingTokens}
          canRevoke={isRegionalAdmin || canSendWhatsAppReport}
          onRefresh={handleRefreshReportTokens}
          onRevoke={handleRevokeReportToken}
          onClose={() => setReportTokensModalOpen(false)}
        />
      )}

      {centralShareModalOpen && canViewCentralPanel && canExportReports && (
        <CentralWhatsAppShareModal
          regions={visibleRegions}
          dataByRegion={allRegionsBundle}
          centralEntries={centralEntries}
          initialDateRange={centralShareInitialDateRange}
          isSandbox={isSandbox}
          onCreateToken={handleCreateCentralWhatsAppToken}
          onClose={() => setCentralShareModalOpen(false)}
        />
      )}

      {centralTokensModalOpen && canViewCentralPanel && (
        <CentralReportTokensModal
          tokens={centralTokens}
          loading={loadingCentralTokens}
          canRevoke={canWriteCentral || isSuperAdmin}
          onRefresh={handleRefreshCentralTokens}
          onRevoke={handleRevokeCentralToken}
          onClose={() => setCentralTokensModalOpen(false)}
        />
      )}

      {receiptTarget && currentRegion && (
        <ReceiptModal
          region={currentRegion}
          payment={receiptTarget}
          memberWritNo={members.find((m) => m.id === receiptTarget.memberId)?.writNo}
          onClose={() => setReceiptTarget(null)}
        />
      )}

      {reversalModalTarget && (
        <ReversalModal
          mode={reversalModalTarget.mode}
          title={
            reversalModalTarget.mode === 'payment'
              ? reversalModalTarget.payment.memberName
              : reversalModalTarget.mode === 'expense'
                ? reversalModalTarget.expense.title
                : TRANSFER_DIRECTION_LABELS[reversalModalTarget.transfer.direction]
          }
          refNo={
            reversalModalTarget.mode === 'payment'
              ? reversalModalTarget.payment.receiptNo
              : reversalModalTarget.mode === 'expense'
                ? reversalModalTarget.expense.voucherNo
                : reversalModalTarget.transfer.transferNo
          }
          amount={
            reversalModalTarget.mode === 'payment'
              ? reversalModalTarget.payment.amount
              : reversalModalTarget.mode === 'expense'
                ? reversalModalTarget.expense.amount
                : reversalModalTarget.transfer.amount
          }
          subInfo={
            reversalModalTarget.mode === 'payment'
              ? `${reversalModalTarget.payment.cycleTitle} · ${reversalModalTarget.payment.paymentDate}`
              : reversalModalTarget.mode === 'expense'
                ? `${EXPENSE_CATEGORY_LABELS[reversalModalTarget.expense.category]} · ${reversalModalTarget.expense.expenseDate}`
                : `${reversalModalTarget.transfer.fromDistrict || reversalModalTarget.transfer.regionName} · ${reversalModalTarget.transfer.transferDate}`
          }
          onConfirm={async (reason) => {
            if (reversalModalTarget.mode === 'payment') {
              await handleReversePayment(reversalModalTarget.payment, reason);
            } else if (reversalModalTarget.mode === 'expense') {
              await handleReverseExpense(reversalModalTarget.expense, reason);
            } else {
              await handleReverseFundTransfer(reversalModalTarget.transfer, reason);
            }
          }}
          onClose={() => setReversalModalTarget(null)}
        />
      )}

      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainPortal />
    </ErrorBoundary>
  );
}
