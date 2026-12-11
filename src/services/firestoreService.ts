import {
  collection,
  deleteDoc,
  doc,
  DocumentReference,
  DocumentSnapshot,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  QueryConstraint,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { createStaffAuthWithCommit, db, handleFirestoreError, OperationType } from '../firebase';
import {
  AuditLog,
  BLUEPRINT_LIMITS,
  CentralEntry,
  CentralReportEntryRow,
  CentralReportRegionRow,
  CentralReportToken,
  CentralReportTransferRow,
  CentralSettings,
  ExpenseEntry,
  ExpenseScope,
  FundTransfer,
  INITIAL_REGIONS,
  InstallmentCycle,
  Member,
  PaymentEntry,
  Region,
  ReportToken,
  StaffPermissions,
  StaffUser,
  SUPER_ADMIN_EMAIL,
  TokenInstallmentLine,
  TransferDirection,
  UserRole,
} from '../types';
import {
  clampString,
  generateSafeId,
  isValidBDMobile,
  makeLedgerLockId,
  maskMobile,
  normalizeMobile,
  slugifyRegionId,
  toSafeInt,
} from '../utils/format';

async function fetchAllPaginated<T>(
  collectionPath: string,
  baseConstraints: QueryConstraint[],
  pageSize = 500,
  maxPages = 20
): Promise<T[]> {
  const results: T[] = [];
  let lastSnap: DocumentSnapshot | null = null;
  for (let page = 0; page < maxPages; page++) {
    const constraints: QueryConstraint[] = [...baseConstraints];
    if (lastSnap) {
      constraints.push(startAfter(lastSnap));
    }
    constraints.push(limit(pageSize));
    const snap = await getDocs(query(collection(db, collectionPath), ...constraints));
    for (const d of snap.docs) {
      results.push(d.data() as T);
    }
    if (snap.docs.length < pageSize) {
      break;
    }
    lastSnap = snap.docs[snap.docs.length - 1];
  }
  return results;
}

export interface AuthContextProfile {
  uid: string;
  email: string;
  emailVerified: boolean;
  isSuperAdmin: boolean;
  staffUser: StaffUser | null;
}

export async function resolveAuthProfile(
  uid: string,
  email: string | null,
  emailVerified: boolean,
  displayName: string | null
): Promise<AuthContextProfile> {
  const normalizedEmail = (email || '').toLowerCase();
  const isEmailSuper = normalizedEmail === SUPER_ADMIN_EMAIL.toLowerCase() && emailVerified;

  let isAdminDoc = false;
  try {
    const adminSnap = await getDoc(doc(db, 'admins', uid));
    isAdminDoc = adminSnap.exists();
  } catch {
    isAdminDoc = false;
  }

  const isSuperAdmin = isEmailSuper || isAdminDoc;

  let staffUser: StaffUser | null = null;
  try {
    const userSnap = await getDoc(doc(db, 'users', uid));
    if (userSnap.exists()) {
      staffUser = userSnap.data() as StaffUser;
    }
  } catch (err) {
    if (!isSuperAdmin) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}`);
    }
  }

  // If super admin doesn't have an /admins/{uid} or /users/{uid} record yet, register cleanly
  if (isSuperAdmin && !isAdminDoc) {
    try {
      await setDoc(doc(db, 'admins', uid), {
        uid,
        email: normalizedEmail || SUPER_ADMIN_EMAIL,
        name: clampString(displayName || 'কেন্দ্রীয় সুপার অ্যাডমিন', 120),
        createdAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal if rules already let email pass
    }
  }

  return {
    uid,
    email: normalizedEmail,
    emailVerified,
    isSuperAdmin,
    staffUser,
  };
}

export async function ensureInitialRegionsSeeded(actorUid: string): Promise<void> {
  const regionsPath = 'regions';
  try {
    const snap = await getDocs(query(collection(db, regionsPath), limit(50)));
    const existingIds = new Set(snap.docs.map((d) => d.id));
    const missing = INITIAL_REGIONS.filter((r) => !existingIds.has(r.id));
    if (missing.length === 0) return;

    const batch = writeBatch(db);
    for (const r of missing) {
      const ref = doc(db, regionsPath, r.id);
      batch.set(ref, {
        id: r.id,
        nameBn: r.nameBn,
        nameEn: r.nameEn,
        code: r.code,
        address: r.address,
        officePhone: '',
        adminName: '',
        adminMobile: '',
        defaultTokenHours: 24,
        sortOrder: r.sortOrder,
        isActive: true,
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, regionsPath);
  }
}

export async function loadAccessibleRegions(profile: AuthContextProfile): Promise<Region[]> {
  const path = 'regions';
  try {
    let list: Region[] = [];
    if (
      profile.isSuperAdmin ||
      profile.staffUser?.role === 'central_staff' ||
      profile.staffUser?.canViewAllRegions
    ) {
      list = await fetchAllPaginated<Region>(path, [], 100, 10);
    } else if (profile.staffUser?.assignedRegionId) {
      list = await fetchAllPaginated<Region>(
        path,
        [where('id', '==', profile.staffUser.assignedRegionId)],
        10,
        1
      );
    } else {
      return [];
    }
    return list.sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createDynamicRegion(
  input: {
    nameBn: string;
    nameEn: string;
    code: string;
    address: string;
    officePhone?: string;
    adminName?: string;
    adminMobile?: string;
    defaultTokenHours?: number;
    sortOrder?: number;
  },
  actorUid: string
): Promise<Region> {
  const regionId = slugifyRegionId(input.nameEn || input.code);
  const path = `regions/${regionId}`;
  try {
    const existingSnap = await getDoc(doc(db, 'regions', regionId));
    const finalId = existingSnap.exists()
      ? `${regionId}_${generateSafeId('', 4).toLowerCase()}`
      : regionId;

    const payload: Region = {
      id: finalId,
      nameBn: clampString(input.nameBn, 120),
      nameEn: clampString(input.nameEn || input.nameBn, 120),
      code: clampString(input.code || finalId.toUpperCase(), 32),
      address: clampString(input.address, 300),
      officePhone: clampString(input.officePhone || '', 30),
      adminName: clampString(input.adminName || '', 120),
      adminMobile: clampString(input.adminMobile || '', 20),
      defaultTokenHours: toSafeInt(input.defaultTokenHours || 24, 1, 720),
      sortOrder: toSafeInt(input.sortOrder ?? 100, 0, 10000),
      isActive: true,
      createdByUid: actorUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'regions', finalId), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateRegionSettings(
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
  },
  isSuperAdmin: boolean
): Promise<void> {
  const path = `regions/${regionId}`;
  try {
    const patch: Record<string, unknown> = {
      address: clampString(updates.address, 300),
      officePhone: clampString(updates.officePhone || '', 30),
      adminName: clampString(updates.adminName || '', 120),
      adminMobile: clampString(updates.adminMobile || '', 20),
      defaultTokenHours: toSafeInt(updates.defaultTokenHours, 1, 720),
      updatedAt: serverTimestamp(),
    };
    if (typeof updates.allowNegativeBalance === 'boolean') {
      patch.allowNegativeBalance = updates.allowNegativeBalance;
    }
    if (isSuperAdmin) {
      if (updates.nameBn) patch.nameBn = clampString(updates.nameBn, 120);
      if (updates.nameEn) patch.nameEn = clampString(updates.nameEn, 120);
      if (updates.code) patch.code = clampString(updates.code, 32);
      if (typeof updates.isActive === 'boolean') patch.isActive = updates.isActive;
    }
    await updateDoc(doc(db, 'regions', regionId), patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function appendAuditLog(
  regionId: string,
  actor: AuthContextProfile,
  action: string,
  targetType: string,
  targetId: string,
  summary: string
): Promise<void> {
  const logId = generateSafeId('log', 12);
  const path = `regions/${regionId}/auditLogs/${logId}`;
  try {
    await setDoc(doc(db, 'regions', regionId, 'auditLogs', logId), {
      id: logId,
      regionId,
      actorUid: actor.uid,
      actorName: clampString(actor.staffUser?.name || actor.email || 'সুপার অ্যাডমিন', 120),
      actorRole: actor.isSuperAdmin ? 'super_admin' : actor.staffUser?.role || 'staff',
      action: clampString(action, 80),
      targetType: clampString(targetType, 60),
      targetId: clampString(targetId, 128),
      summary: clampString(summary, 500),
      createdAt: serverTimestamp(),
    });
  } catch {
    // Audit logging should not block primary UX if secondary
  }
}

export async function loadAuditLogs(regionId: string): Promise<AuditLog[]> {
  const path = `regions/${regionId}/auditLogs`;
  try {
    const snap = await getDocs(
      query(collection(db, path), orderBy('createdAt', 'desc'), limit(100))
    );
    return snap.docs.map((d) => d.data() as AuditLog);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function loadRegionMembers(
  regionId: string,
  profile: AuthContextProfile
): Promise<Member[]> {
  const path = `regions/${regionId}/members`;
  try {
    const canSeeAllDistricts =
      profile.isSuperAdmin ||
      profile.staffUser?.role === 'central_staff' ||
      profile.staffUser?.canViewAllRegions ||
      profile.staffUser?.role === 'regional_admin' ||
      profile.staffUser?.role === 'treasurer' ||
      profile.staffUser?.canViewAllDistricts;

    const constraints: QueryConstraint[] = canSeeAllDistricts
      ? []
      : [where('district', '==', profile.staffUser?.assignedDistrict || '__none__')];

    const list = await fetchAllPaginated<Member>(path, constraints, 500, 20);
    return list.sort((a, b) => {
      const na = Number(a.serialNo) || 999999;
      const nb = Number(b.serialNo) || 999999;
      if (na !== nb) return na - nb;
      return a.name.localeCompare(b.name, 'bn');
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveMember(
  regionId: string,
  memberInput: Omit<Member, 'id' | 'regionId' | 'createdAt' | 'updatedAt' | 'updatedByUid'> & {
    id?: string;
  },
  actorUid: string
): Promise<Member> {
  const mobile = normalizeMobile(memberInput.mobile);
  if (!isValidBDMobile(mobile)) {
    throw new Error('সঠিক ১১ ডিজিটের বাংলাদেশি মোবাইল নম্বর দিন (যেমন: 017XXXXXXXX)।');
  }
  // Keep original member ID when editing so historical payments linked to member.id stay intact
  const memberId = memberInput.id || `mem_${mobile}`;
  const path = `regions/${regionId}/members/${memberId}`;
  const ref = doc(db, 'regions', regionId, 'members', memberId);

  try {
    // Prevent duplicate mobile numbers on another member in the same region
    try {
      const dupSnap = await getDocs(
        query(collection(db, 'regions', regionId, 'members'), where('mobile', '==', mobile), limit(5))
      );
      const conflict = dupSnap.docs.find((d) => d.id !== memberId);
      if (conflict) {
        const conflictData = conflict.data() as Member;
        throw new Error(
          `এই মোবাইল নম্বর (${mobile}) ইতোমধ্যে সদস্য "${conflictData.name}"-এর নামে নিবন্ধিত রয়েছে।`
        );
      }
    } catch (dupErr) {
      if (dupErr instanceof Error && dupErr.message.includes('ইতোমধ্যে সদস্য')) {
        throw dupErr;
      }
      // District-scoped staff might not have full list permission across all districts; continue safely
    }

    const existingSnap = await getDoc(ref);
    const baseData = {
      id: memberId,
      regionId,
      serialNo: clampString(memberInput.serialNo || '', 40),
      writNo: clampString(memberInput.writNo || '', 80),
      name: clampString(memberInput.name, BLUEPRINT_LIMITS.nameMax),
      designation: clampString(memberInput.designation || '', 160),
      workplace: clampString(memberInput.workplace || '', BLUEPRINT_LIMITS.workplaceMax),
      mobile,
      whatsappMobile: clampString(normalizeMobile(memberInput.whatsappMobile) || mobile, 20),
      email: clampString(memberInput.email || '', 150),
      district: clampString(memberInput.district, BLUEPRINT_LIMITS.districtMax),
      upazila: clampString(memberInput.upazila || '', 80),
      homeDistrict: clampString(memberInput.homeDistrict || '', 80),
      openingBalance: toSafeInt(memberInput.openingBalance, 0, 10000000),
      status: memberInput.status || 'active',
      notes: clampString(memberInput.notes || '', BLUEPRINT_LIMITS.noteMax),
      updatedAt: serverTimestamp(),
      updatedByUid: actorUid,
    };

    if (existingSnap.exists()) {
      await updateDoc(ref, baseData);
    } else {
      await setDoc(ref, {
        ...baseData,
        createdAt: serverTimestamp(),
      });
    }
    return baseData as Member;
  } catch (err) {
    if (err instanceof Error && err.message.includes('ইতোমধ্যে সদস্য')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function transferMemberToRegion(
  input: {
    sourceRegionId: string;
    sourceRegionName: string;
    destRegionId: string;
    destRegionName: string;
    member: Member;
    totalPaidToCarry: number;
  },
  actor: AuthContextProfile
): Promise<void> {
  if (input.sourceRegionId === input.destRegionId) {
    throw new Error('বর্তমান ও নতুন অঞ্চল একই হতে পারে না।');
  }
  const destId = `mem_${input.member.mobile}`;
  const srcRef = doc(db, 'regions', input.sourceRegionId, 'members', input.member.id);
  const destRef = doc(db, 'regions', input.destRegionId, 'members', destId);

  try {
    const destSnap = await getDoc(destRef);
    const batch = writeBatch(db);
    const noteSuffix = `বদলি: ${input.sourceRegionName} → ${input.destRegionName}`;
    batch.update(srcRef, {
      status: 'transferred',
      notes: clampString(
        input.member.notes ? `${input.member.notes} | ${noteSuffix}` : noteSuffix,
        BLUEPRINT_LIMITS.noteMax
      ),
      updatedAt: serverTimestamp(),
      updatedByUid: actor.uid,
    });

    const destPayload = {
      id: destId,
      regionId: input.destRegionId,
      serialNo: clampString(input.member.serialNo || '', 40),
      writNo: clampString(input.member.writNo || '', 80),
      name: clampString(input.member.name, BLUEPRINT_LIMITS.nameMax),
      designation: clampString(input.member.designation || '', 160),
      workplace: clampString(input.member.workplace || '', BLUEPRINT_LIMITS.workplaceMax),
      mobile: input.member.mobile,
      whatsappMobile: clampString(input.member.whatsappMobile || input.member.mobile, 20),
      email: clampString(input.member.email || '', 150),
      district: clampString(input.member.district, BLUEPRINT_LIMITS.districtMax),
      upazila: clampString(input.member.upazila || '', 80),
      homeDistrict: clampString(input.member.homeDistrict || '', 80),
      openingBalance: toSafeInt(input.totalPaidToCarry, 0, 10000000),
      status: 'active',
      notes: clampString(
        `পূর্ববর্তী অঞ্চল (${input.sourceRegionName}) হতে বদলিকৃত · বহনকৃত জমা: ৳ ${toSafeInt(input.totalPaidToCarry, 0, 10000000)}`,
        BLUEPRINT_LIMITS.noteMax
      ),
      updatedAt: serverTimestamp(),
      updatedByUid: actor.uid,
    };

    if (destSnap.exists()) {
      batch.update(destRef, destPayload);
    } else {
      batch.set(destRef, { ...destPayload, createdAt: serverTimestamp() });
    }
    await batch.commit();

    await Promise.all([
      appendAuditLog(
        input.sourceRegionId,
        actor,
        'MEMBER_TRANSFER_OUT',
        'member',
        input.member.id,
        `সদস্য ${input.member.name} (${input.member.mobile})-কে ${input.destRegionName}-এ বদলি করা হয়েছে`
      ),
      appendAuditLog(
        input.destRegionId,
        actor,
        'MEMBER_TRANSFER_IN',
        'member',
        destId,
        `${input.sourceRegionName} হতে সদস্য ${input.member.name} (${input.member.mobile}) আগমন (জমা: ৳${input.totalPaidToCarry})`
      ),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `regions/${input.destRegionId}/members/${destId}`);
  }
}

export async function batchImportMembers(
  regionId: string,
  rows: Array<
    Omit<Member, 'id' | 'regionId' | 'createdAt' | 'updatedAt' | 'updatedByUid'>
  >,
  existingMembers: Member[],
  actorUid: string,
  verifyUnknownIds = false
): Promise<{ created: number; updated: number }> {
  const existingById = new Map(existingMembers.map((m) => [m.id, m]));
  const validRows = rows.filter((r) => isValidBDMobile(normalizeMobile(r.mobile)));

  // If caller did not have full region visibility (e.g., district-scoped view), verify existence for unknown IDs
  if (verifyUnknownIds) {
    const unknownIds = validRows
      .map((r) => `mem_${normalizeMobile(r.mobile)}`)
      .filter((id) => !existingById.has(id));
    for (let i = 0; i < unknownIds.length; i += 50) {
      const slice = unknownIds.slice(i, i + 50);
      const snaps = await Promise.all(
        slice.map((id) => getDoc(doc(db, 'regions', regionId, 'members', id)).catch(() => null))
      );
      for (const snap of snaps) {
        if (snap && snap.exists()) {
          existingById.set(snap.id, snap.data() as Member);
        }
      }
    }
  }

  let created = 0;
  let updated = 0;

  const CHUNK_SIZE = 350;
  for (let i = 0; i < validRows.length; i += CHUNK_SIZE) {
    const chunk = validRows.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);

    for (const row of chunk) {
      const mobile = normalizeMobile(row.mobile);
      const memberId = `mem_${mobile}`;
      const ref = doc(db, 'regions', regionId, 'members', memberId);
      const payload = {
        id: memberId,
        regionId,
        serialNo: clampString(row.serialNo || '', 40),
        writNo: clampString(row.writNo || '', 80),
        name: clampString(row.name, 160),
        designation: clampString(row.designation || '', 160),
        workplace: clampString(row.workplace || '', 240),
        mobile,
        whatsappMobile: clampString(normalizeMobile(row.whatsappMobile) || mobile, 20),
        email: clampString(row.email || '', 150),
        district: clampString(row.district, 80),
        upazila: clampString(row.upazila || '', 80),
        homeDistrict: clampString(row.homeDistrict || '', 80),
        openingBalance: toSafeInt(row.openingBalance, 0, 10000000),
        status: row.status || 'active',
        notes: clampString(row.notes || '', 500),
        updatedAt: serverTimestamp(),
        updatedByUid: actorUid,
      };

      if (existingById.has(memberId)) {
        batch.update(ref, payload);
        updated += 1;
      } else {
        batch.set(ref, {
          ...payload,
          createdAt: serverTimestamp(),
        });
        created += 1;
      }
    }

    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `regions/${regionId}/members`);
    }
  }

  return { created, updated };
}

export async function loadRegionCycles(regionId: string): Promise<InstallmentCycle[]> {
  const path = `regions/${regionId}/cycles`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(100)));
    return snap.docs
      .map((d) => d.data() as InstallmentCycle)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveInstallmentCycle(
  regionId: string,
  input: {
    id?: string;
    title: string;
    amountPerMember: number;
    dueDate: string;
    description?: string;
    isActive: boolean;
  },
  actorUid: string
): Promise<InstallmentCycle> {
  const cycleId = input.id || generateSafeId('cyc', 10);
  const path = `regions/${regionId}/cycles/${cycleId}`;
  const ref = doc(db, 'regions', regionId, 'cycles', cycleId);

  try {
    const existingSnap = await getDoc(ref);
    const data = {
      id: cycleId,
      regionId,
      title: clampString(input.title, 160),
      amountPerMember: toSafeInt(input.amountPerMember, 1, 1000000),
      dueDate: input.dueDate,
      description: clampString(input.description || '', 400),
      isActive: Boolean(input.isActive),
      updatedAt: serverTimestamp(),
    };

    if (existingSnap.exists()) {
      await updateDoc(ref, data);
    } else {
      await setDoc(ref, {
        ...data,
        createdByUid: actorUid,
        createdAt: serverTimestamp(),
      });
    }
    return { ...data, createdByUid: actorUid } as InstallmentCycle;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function loadRegionPayments(
  regionId: string,
  profile: AuthContextProfile
): Promise<PaymentEntry[]> {
  const path = `regions/${regionId}/payments`;
  try {
    const canSeeAllDistricts =
      profile.isSuperAdmin ||
      profile.staffUser?.role === 'central_staff' ||
      profile.staffUser?.canViewAllRegions ||
      profile.staffUser?.role === 'regional_admin' ||
      profile.staffUser?.role === 'treasurer' ||
      profile.staffUser?.canViewAllDistricts;

    const constraints: QueryConstraint[] = canSeeAllDistricts
      ? []
      : [where('memberDistrict', '==', profile.staffUser?.assignedDistrict || '__none__')];

    const list = await fetchAllPaginated<PaymentEntry>(path, constraints, 500, 20);
    return list.sort((a, b) => b.paymentDate.localeCompare(a.paymentDate));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function recordPayment(
  regionId: string,
  input: {
    member: Member;
    cycleId: string;
    cycleTitle: string;
    amount: number;
    receiptNo: string;
    paymentMethod: PaymentEntry['paymentMethod'];
    paymentDate: string;
    note?: string;
  },
  existingPayments: PaymentEntry[],
  actor: AuthContextProfile
): Promise<PaymentEntry> {
  const cleanReceipt = clampString(input.receiptNo, 64);
  if (
    existingPayments.some(
      (p) => p.receiptNo.toLowerCase() === cleanReceipt.toLowerCase() && p.entryType === 'payment'
    )
  ) {
    throw new Error(`রসিদ নম্বর "${cleanReceipt}" ইতোমধ্যে ব্যবহৃত হয়েছে। ডুপ্লিকেট রসিদ অনুমোদিত নয়।`);
  }

  const paymentId = generateSafeId('pay', 12);
  const lockId = makeLedgerLockId('rcpt', cleanReceipt);
  const path = `regions/${regionId}/payments/${paymentId}`;
  const payload: PaymentEntry = {
    id: paymentId,
    regionId,
    memberId: input.member.id,
    memberName: clampString(input.member.name, 160),
    memberMobile: input.member.mobile,
    memberDistrict: clampString(input.member.district, 80),
    cycleId: clampString(input.cycleId, 128),
    cycleTitle: clampString(input.cycleTitle, 160),
    amount: toSafeInt(input.amount, 1, 10000000),
    entryType: 'payment',
    receiptNo: cleanReceipt,
    paymentMethod: input.paymentMethod,
    paymentDate: input.paymentDate,
    note: clampString(input.note || '', 400),
    recordedByUid: actor.uid,
    recordedByName: clampString(actor.staffUser?.name || actor.email || 'অ্যাডমিন', 120),
    createdAt: serverTimestamp(),
  };

  try {
    await runTransaction(db, async (tx) => {
      const lockRef = doc(db, 'regions', regionId, 'receiptLocks', lockId);
      const lockSnap = await tx.get(lockRef);
      if (lockSnap.exists()) {
        throw new Error(`রসিদ নম্বর "${cleanReceipt}" ইতোমধ্যে ব্যবহৃত হয়েছে। ডুপ্লিকেট রসিদ অনুমোদিত নয়।`);
      }
      const payRef = doc(db, 'regions', regionId, 'payments', paymentId);
      tx.set(lockRef, {
        id: lockId,
        regionId,
        refNo: cleanReceipt,
        targetId: paymentId,
        createdByUid: actor.uid,
        createdAt: serverTimestamp(),
      });
      tx.set(payRef, payload);
    });
    return payload;
  } catch (err) {
    if (err instanceof Error && err.message.includes('ডুপ্লিকেট রসিদ')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function reversePayment(
  regionId: string,
  originalPayment: PaymentEntry,
  reason: string,
  actor: AuthContextProfile
): Promise<PaymentEntry> {
  if (originalPayment.entryType === 'reversal') {
    throw new Error('রিভার্সাল এন্ট্রিকে পুনরায় রিভার্সাল করা যাবে না।');
  }
  const reversalId = `rev_${originalPayment.id}`;
  const path = `regions/${regionId}/payments/${reversalId}`;
  const payload: PaymentEntry = {
    id: reversalId,
    regionId,
    memberId: originalPayment.memberId,
    memberName: originalPayment.memberName,
    memberMobile: originalPayment.memberMobile,
    memberDistrict: originalPayment.memberDistrict,
    cycleId: originalPayment.cycleId,
    cycleTitle: originalPayment.cycleTitle,
    amount: -Math.abs(toSafeInt(originalPayment.amount, 1, 10000000)),
    entryType: 'reversal',
    reversedPaymentId: originalPayment.id,
    reversalReason: clampString(reason, 300),
    receiptNo: `REV-${originalPayment.receiptNo}`.slice(0, 64),
    paymentMethod: originalPayment.paymentMethod,
    paymentDate: originalPayment.paymentDate,
    note: `সংশোধন/রিভার্সাল: ${clampString(reason, 280)}`,
    recordedByUid: actor.uid,
    recordedByName: clampString(actor.staffUser?.name || actor.email || 'অ্যাডমিন', 120),
    createdAt: serverTimestamp(),
  };

  try {
    await runTransaction(db, async (tx) => {
      const revRef = doc(db, 'regions', regionId, 'payments', reversalId);
      const revSnap = await tx.get(revRef);
      if (revSnap.exists()) {
        throw new Error('এই জমার রসিদটি ইতোমধ্যে রিভার্সাল করা হয়েছে।');
      }
      tx.set(revRef, payload);
    });
    return payload;
  } catch (err) {
    if (err instanceof Error && err.message.includes('ইতোমধ্যে রিভার্সাল')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function loadRegionExpenses(regionId: string): Promise<ExpenseEntry[]> {
  const path = `regions/${regionId}/expenses`;
  try {
    const list = await fetchAllPaginated<ExpenseEntry>(path, [], 500, 20);
    return list.sort((a, b) => b.expenseDate.localeCompare(a.expenseDate));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function recordExpense(
  regionId: string,
  input: {
    scope: ExpenseScope;
    district?: string;
    voucherNo: string;
    category: ExpenseEntry['category'];
    title: string;
    amount: number;
    expenseDate: string;
    paidTo?: string;
    note?: string;
  },
  availableScopeCash: number,
  allowNegativeBalance: boolean,
  existingExpenses: ExpenseEntry[],
  actor: AuthContextProfile
): Promise<ExpenseEntry> {
  const amount = toSafeInt(input.amount, 1, 50000000);
  if (input.scope === 'district' && !clampString(input.district || '', 80)) {
    throw new Error('জেলা পর্যায়ের ব্যয়ের জন্য দায়িত্বপ্রাপ্ত জেলা নির্বাচন করুন।');
  }
  if (!allowNegativeBalance && amount > availableScopeCash) {
    const scopeLabel =
      input.scope === 'district' ? `${input.district} জেলা তহবিল` : 'অঞ্চল তহবিল';
    throw new Error(
      `অননুমোদিত ওভারড্রাফট প্রতিরোধ: ${scopeLabel}-এর বর্তমান নগদ ব্যালেন্স (৳ ${availableScopeCash.toLocaleString('en-US')}) এর চেয়ে বেশি ব্যয় করা যাবে না। (প্রয়োজনে অ্যাডমিন সেটিংস থেকে নেগেটিভ ব্যালেন্স চালু করুন।)`
    );
  }
  const cleanVoucher = clampString(input.voucherNo, 64);
  if (
    existingExpenses.some(
      (e) => e.voucherNo.toLowerCase() === cleanVoucher.toLowerCase()
    )
  ) {
    throw new Error(`ভাউচার নম্বর "${cleanVoucher}" ইতোমধ্যে ব্যবহৃত হয়েছে।`);
  }

  const expenseId = generateSafeId('exp', 12);
  const lockId = makeLedgerLockId('vch', cleanVoucher);
  const path = `regions/${regionId}/expenses/${expenseId}`;
  const payload: ExpenseEntry = {
    id: expenseId,
    regionId,
    scope: input.scope,
    ...(input.scope === 'district' ? { district: clampString(input.district || '', 80) } : {}),
    voucherNo: cleanVoucher,
    category: input.category,
    title: clampString(input.title, 200),
    amount,
    expenseDate: input.expenseDate,
    paidTo: clampString(input.paidTo || '', 160),
    note: clampString(input.note || '', 400),
    isReversed: false,
    recordedByUid: actor.uid,
    recordedByName: clampString(actor.staffUser?.name || actor.email || 'অ্যাডমিন', 120),
    createdAt: serverTimestamp(),
  };

  try {
    await runTransaction(db, async (tx) => {
      const lockRef = doc(db, 'regions', regionId, 'voucherLocks', lockId);
      const lockSnap = await tx.get(lockRef);
      if (lockSnap.exists()) {
        throw new Error(`ভাউচার নম্বর "${cleanVoucher}" ইতোমধ্যে ব্যবহৃত হয়েছে।`);
      }
      const expRef = doc(db, 'regions', regionId, 'expenses', expenseId);
      tx.set(lockRef, {
        id: lockId,
        regionId,
        refNo: cleanVoucher,
        targetId: expenseId,
        createdByUid: actor.uid,
        createdAt: serverTimestamp(),
      });
      tx.set(expRef, payload);
    });
    return payload;
  } catch (err) {
    if (err instanceof Error && err.message.includes('ইতোমধ্যে ব্যবহৃত হয়েছে')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function reverseExpense(
  regionId: string,
  expenseId: string,
  reason: string,
  actor: AuthContextProfile
): Promise<void> {
  const path = `regions/${regionId}/expenses/${expenseId}`;
  try {
    await updateDoc(doc(db, 'regions', regionId, 'expenses', expenseId), {
      isReversed: true,
      reversalReason: clampString(reason, 300),
      reversedByUid: actor.uid,
      reversedByName: clampString(actor.staffUser?.name || actor.email || 'অ্যাডমিন', 120),
      reversedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// --- Three-Tier Fund Transfers (District -> Region -> Central) ---

export async function loadRegionFundTransfers(regionId: string): Promise<FundTransfer[]> {
  const path = `regions/${regionId}/fundTransfers`;
  try {
    const list = await fetchAllPaginated<FundTransfer>(path, [], 500, 20);
    return list.sort((a, b) => b.transferDate.localeCompare(a.transferDate));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function recordFundTransfer(
  regionId: string,
  regionName: string,
  input: {
    direction: TransferDirection;
    fromDistrict?: string;
    transferNo: string;
    amount: number;
    transferDate: string;
    paymentMethod: FundTransfer['paymentMethod'];
    note?: string;
  },
  availableBalance: number,
  allowNegativeBalance: boolean,
  existingTransfers: FundTransfer[],
  actor: AuthContextProfile
): Promise<FundTransfer> {
  const amount = toSafeInt(input.amount, 1, 50000000);
  if (input.direction === 'district_to_region' && !clampString(input.fromDistrict || '', 80)) {
    throw new Error('জেলা → অঞ্চল স্থানান্তরের জন্য জেলা নির্বাচন করুন।');
  }
  if (!allowNegativeBalance && amount > availableBalance) {
    const sourceLabel =
      input.direction === 'district_to_region'
        ? `${input.fromDistrict} জেলার নগদ ব্যালেন্স`
        : `${regionName}-এর নগদ ব্যালেন্স`;
    throw new Error(
      `${sourceLabel} (৳ ${availableBalance.toLocaleString('en-US')}) এর চেয়ে বেশি অর্থ স্থানান্তর করা যাবে না।`
    );
  }
  const cleanTransferNo = clampString(input.transferNo, 64);
  if (
    existingTransfers.some(
      (t) => t.transferNo.toLowerCase() === cleanTransferNo.toLowerCase()
    )
  ) {
    throw new Error(`স্থানান্তর রেফারেন্স নম্বর "${cleanTransferNo}" ইতোমধ্যে ব্যবহৃত হয়েছে।`);
  }

  const transferId = generateSafeId('trf', 12);
  const lockId = makeLedgerLockId('trf', cleanTransferNo);
  const path = `regions/${regionId}/fundTransfers/${transferId}`;
  const payload: FundTransfer = {
    id: transferId,
    regionId,
    regionName: clampString(regionName, 120),
    direction: input.direction,
    ...(input.direction === 'district_to_region'
      ? { fromDistrict: clampString(input.fromDistrict || '', 80) }
      : {}),
    transferNo: cleanTransferNo,
    amount,
    transferDate: input.transferDate,
    paymentMethod: input.paymentMethod,
    note: clampString(input.note || '', 400),
    isReversed: false,
    recordedByUid: actor.uid,
    recordedByName: clampString(actor.staffUser?.name || actor.email || 'অ্যাডমিন', 120),
    createdAt: serverTimestamp(),
  };

  try {
    await runTransaction(db, async (tx) => {
      const lockRef = doc(db, 'regions', regionId, 'transferLocks', lockId);
      const lockSnap = await tx.get(lockRef);
      if (lockSnap.exists()) {
        throw new Error(`স্থানান্তর রেফারেন্স নম্বর "${cleanTransferNo}" ইতোমধ্যে ব্যবহৃত হয়েছে।`);
      }
      const trfRef = doc(db, 'regions', regionId, 'fundTransfers', transferId);
      tx.set(lockRef, {
        id: lockId,
        regionId,
        refNo: cleanTransferNo,
        targetId: transferId,
        createdByUid: actor.uid,
        createdAt: serverTimestamp(),
      });
      tx.set(trfRef, payload);
    });
    return payload;
  } catch (err) {
    if (err instanceof Error && err.message.includes('ইতোমধ্যে ব্যবহৃত হয়েছে')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function reverseFundTransfer(
  regionId: string,
  transferId: string,
  reason: string,
  actor: AuthContextProfile
): Promise<void> {
  const path = `regions/${regionId}/fundTransfers/${transferId}`;
  try {
    await updateDoc(doc(db, 'regions', regionId, 'fundTransfers', transferId), {
      isReversed: true,
      reversalReason: clampString(reason, 300),
      reversedByUid: actor.uid,
      reversedByName: clampString(actor.staffUser?.name || actor.email || 'অ্যাডমিন', 120),
      reversedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// --- Central Welfare Fund Ledger & Settings ---

export async function loadCentralSettings(): Promise<CentralSettings> {
  try {
    const snap = await getDoc(doc(db, 'settings', 'central'));
    if (snap.exists()) {
      return snap.data() as CentralSettings;
    }
  } catch {
    // Default safe settings when not yet created or unpermitted
  }
  return {
    id: 'central',
    allowNegativeBalance: false,
    updatedByUid: '',
    updatedByName: '',
  };
}

export async function updateCentralAllowNegativeBalance(
  allowNegativeBalance: boolean,
  actor: AuthContextProfile
): Promise<CentralSettings> {
  const payload: CentralSettings = {
    id: 'central',
    allowNegativeBalance,
    updatedByUid: actor.uid,
    updatedByName: clampString(actor.staffUser?.name || actor.email || 'সুপার অ্যাডমিন', 120),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'settings', 'central'), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'settings/central');
  }
}

export async function loadCentralEntries(): Promise<CentralEntry[]> {
  const path = 'centralEntries';
  try {
    const list = await fetchAllPaginated<CentralEntry>(path, [], 500, 20);
    return list.sort((a, b) => b.entryDate.localeCompare(a.entryDate));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function recordCentralEntry(
  input: {
    entryType: CentralEntry['entryType'];
    category: CentralEntry['category'];
    voucherNo: string;
    title: string;
    amount: number;
    entryDate: string;
    targetArea?: string;
    partyName?: string;
    paymentMethod?: CentralEntry['paymentMethod'];
    note?: string;
  },
  currentCentralBalance: number,
  allowNegativeBalance: boolean,
  existingEntries: CentralEntry[],
  actor: AuthContextProfile
): Promise<CentralEntry> {
  const amount = toSafeInt(input.amount, 1, 100000000);
  if (input.entryType === 'expense' && !allowNegativeBalance && amount > currentCentralBalance) {
    throw new Error(
      `অননুমোদিত ওভারড্রাফট প্রতিরোধ: কেন্দ্রীয় তহবিলের বর্তমান ব্যালেন্স (৳ ${currentCentralBalance.toLocaleString('en-US')}) এর চেয়ে বেশি ব্যয় করা যাবে না।`
    );
  }
  const cleanVoucher = clampString(input.voucherNo, 64);
  if (
    existingEntries.some((e) => e.voucherNo.toLowerCase() === cleanVoucher.toLowerCase())
  ) {
    throw new Error(`কেন্দ্রীয় ভাউচার/রেফারেন্স নম্বর "${cleanVoucher}" ইতোমধ্যে ব্যবহৃত হয়েছে।`);
  }

  const entryId = generateSafeId('cnt', 12);
  const lockId = makeLedgerLockId('cnt', cleanVoucher);
  const payload: CentralEntry = {
    id: entryId,
    entryType: input.entryType,
    category: input.category,
    voucherNo: cleanVoucher,
    title: clampString(input.title, 200),
    amount,
    entryDate: input.entryDate,
    targetArea: clampString(input.targetArea || '', 160),
    partyName: clampString(input.partyName || '', 160),
    paymentMethod: input.paymentMethod || 'bank',
    note: clampString(input.note || '', 400),
    isReversed: false,
    recordedByUid: actor.uid,
    recordedByName: clampString(actor.staffUser?.name || actor.email || 'কেন্দ্রীয় প্যানেল', 120),
    createdAt: serverTimestamp(),
  };

  try {
    await runTransaction(db, async (tx) => {
      const lockRef = doc(db, 'centralLocks', lockId);
      const lockSnap = await tx.get(lockRef);
      if (lockSnap.exists()) {
        throw new Error(`কেন্দ্রীয় ভাউচার/রেফারেন্স নম্বর "${cleanVoucher}" ইতোমধ্যে ব্যবহৃত হয়েছে।`);
      }
      const entryRef = doc(db, 'centralEntries', entryId);
      tx.set(lockRef, {
        id: lockId,
        refNo: cleanVoucher,
        targetId: entryId,
        createdByUid: actor.uid,
        createdAt: serverTimestamp(),
      });
      tx.set(entryRef, payload);
    });
    return payload;
  } catch (err) {
    if (err instanceof Error && err.message.includes('ইতোমধ্যে ব্যবহৃত হয়েছে')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.CREATE, `centralEntries/${entryId}`);
  }
}

export async function reverseCentralEntry(
  entryId: string,
  reason: string,
  actor: AuthContextProfile
): Promise<void> {
  const path = `centralEntries/${entryId}`;
  try {
    await updateDoc(doc(db, 'centralEntries', entryId), {
      isReversed: true,
      reversalReason: clampString(reason, 300),
      reversedByUid: actor.uid,
      reversedByName: clampString(actor.staffUser?.name || actor.email || 'কেন্দ্রীয় প্যানেল', 120),
      reversedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function loadStaffUsers(
  profile: AuthContextProfile,
  regionId: string
): Promise<StaffUser[]> {
  const path = 'users';
  try {
    let q;
    if (profile.isSuperAdmin) {
      q = query(collection(db, path), limit(200));
    } else if (profile.staffUser?.role === 'regional_admin') {
      q = query(collection(db, path), where('assignedRegionId', '==', regionId), limit(100));
    } else {
      return [];
    }
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as StaffUser);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createStaffUserAccount(
  input: {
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
  },
  actor: AuthContextProfile
): Promise<StaffUser> {
  const mobile = normalizeMobile(input.mobile);
  if (!isValidBDMobile(mobile)) {
    throw new Error('সঠিক ১১ ডিজিটের মোবাইল নম্বর দিন।');
  }

  if (!input.password || input.password.trim().length < 6) {
    throw new Error('অন্তত ৬ অক্ষরের পাসওয়ার্ড দিন (অথবা গুগল ইমেইল ও অস্থায়ী পাসওয়ার্ড সেট করুন)।');
  }

  return createStaffAuthWithCommit(
    mobile,
    input.password.trim(),
    input.customGoogleEmail,
    async ({ uid, email }) => {
      const payload: StaffUser = {
        uid,
        mobile,
        email,
        name: clampString(input.name, 120),
        designation: clampString(input.designation || '', 120),
        role: input.role,
        assignedRegionId: input.assignedRegionId,
        assignedDistrict: clampString(input.assignedDistrict || '', 80),
        canViewAllRegions: actor.isSuperAdmin ? input.canViewAllRegions : false,
        canViewAllDistricts: input.canViewAllDistricts,
        permissions: input.permissions,
        isActive: true,
        createdByUid: actor.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      try {
        await setDoc(doc(db, 'users', uid), payload);
        return payload;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
      }
    }
  );
}

export async function updateStaffUser(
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
): Promise<void> {
  const path = `users/${targetUser.uid}`;
  try {
    await updateDoc(doc(db, 'users', targetUser.uid), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createExpiringReportToken(
  input: {
    region: Region;
    member: Member;
    openingBalance: number;
    totalRequired: number;
    totalPaid: number;
    balanceDue: number;
    installments: TokenInstallmentLine[];
    durationHours: number;
  },
  actorUid: string
): Promise<ReportToken> {
  const tokenId = generateSafeId('rpt', 24);
  const path = `reportTokens/${tokenId}`;
  const hours = Math.max(0.5, Math.min(720, Number(input.durationHours) || 24));
  const expiresAt = Timestamp.fromDate(new Date(Date.now() + hours * 3600 * 1000));

  const payload: ReportToken = {
    tokenId,
    regionId: input.region.id,
    regionName: input.region.nameBn,
    regionAddress: input.region.address || '',
    memberId: input.member.id,
    memberName: input.member.name,
    maskedMobile: maskMobile(input.member.mobile),
    writNo: input.member.writNo || '',
    serialNo: input.member.serialNo || '',
    district: input.member.district,
    upazila: input.member.upazila || '',
    openingBalance: toSafeInt(input.openingBalance, 0, 10000000),
    totalRequired: toSafeInt(input.totalRequired, 0, 10000000),
    totalPaid: toSafeInt(input.totalPaid, 0, 10000000),
    balanceDue: Math.round(input.balanceDue),
    installments: input.installments.slice(0, 30),
    durationHours: hours,
    expiresAt,
    revoked: false,
    createdByUid: actorUid,
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'reportTokens', tokenId), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fetchPublicReportToken(tokenId: string): Promise<{
  status: 'valid' | 'expired' | 'invalid';
  token?: ReportToken;
}> {
  if (!BLUEPRINT_LIMITS.idRegex.test(tokenId) || tokenId.length < 16) {
    return { status: 'invalid' };
  }
  try {
    const snap = await getDoc(doc(db, 'reportTokens', tokenId));
    if (!snap.exists()) {
      return { status: 'expired' };
    }
    const data = snap.data() as ReportToken;
    const expDate =
      data.expiresAt &&
      typeof data.expiresAt === 'object' &&
      'toDate' in data.expiresAt
        ? (data.expiresAt as { toDate: () => Date }).toDate()
        : new Date(0);
    if (data.revoked || expDate.getTime() <= Date.now()) {
      return { status: 'expired' };
    }
    return { status: 'valid', token: data };
  } catch {
    return { status: 'expired' };
  }
}

export async function loadRegionReportTokens(regionId: string): Promise<ReportToken[]> {
  const path = 'reportTokens';
  try {
    const snap = await getDocs(
      query(collection(db, path), where('regionId', '==', regionId), limit(150))
    );
    return snap.docs
      .map((d) => d.data() as ReportToken)
      .sort((a, b) => {
        const ta =
          a.createdAt && typeof a.createdAt === 'object' && 'toDate' in a.createdAt
            ? (a.createdAt as { toDate: () => Date }).toDate().getTime()
            : 0;
        const tb =
          b.createdAt && typeof b.createdAt === 'object' && 'toDate' in b.createdAt
            ? (b.createdAt as { toDate: () => Date }).toDate().getTime()
            : 0;
        return tb - ta;
      });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function revokeReportToken(tokenId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'reportTokens', tokenId), { revoked: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `reportTokens/${tokenId}`);
  }
}

export async function createExpiringCentralReportToken(
  input: {
    title: string;
    recipientNote?: string;
    dateStart?: string;
    dateEnd?: string;
    includeSummary: boolean;
    includeNationalCash: boolean;
    includeRegions: boolean;
    includeTransfers: boolean;
    includeCentralIncome: boolean;
    includeCentralExpenses: boolean;
    receivedFromRegions: number;
    centralDirectIncome: number;
    centralExpenses: number;
    centralNetBalance: number;
    totalCountryCollected: number;
    totalDistrictsCashHeld: number;
    totalRegionsCashHeld: number;
    totalCountryDue: number;
    regionRows: CentralReportRegionRow[];
    transferRows: CentralReportTransferRow[];
    incomeRows: CentralReportEntryRow[];
    expenseRows: CentralReportEntryRow[];
    durationHours: number;
  },
  actor: AuthContextProfile
): Promise<CentralReportToken> {
  const tokenId = generateSafeId('crpt', 24);
  const path = `centralReportTokens/${tokenId}`;
  const hours = Math.max(0.5, Math.min(720, Number(input.durationHours) || 24));
  const expiresAt = Timestamp.fromDate(new Date(Date.now() + hours * 3600 * 1000));

  const payload: CentralReportToken = {
    tokenId,
    title: clampString(input.title || 'কেন্দ্রীয় তহবিল ও হিসাব বিবরণী', 200),
    recipientNote: clampString(input.recipientNote || '', 160),
    dateStart: clampString(input.dateStart || '', 10),
    dateEnd: clampString(input.dateEnd || '', 10),
    includeSummary: Boolean(input.includeSummary),
    includeNationalCash: Boolean(input.includeNationalCash),
    includeRegions: Boolean(input.includeRegions),
    includeTransfers: Boolean(input.includeTransfers),
    includeCentralIncome: Boolean(input.includeCentralIncome),
    includeCentralExpenses: Boolean(input.includeCentralExpenses),
    receivedFromRegions: Math.round(input.receivedFromRegions),
    centralDirectIncome: Math.round(input.centralDirectIncome),
    centralExpenses: Math.round(input.centralExpenses),
    centralNetBalance: Math.round(input.centralNetBalance),
    totalCountryCollected: Math.round(input.totalCountryCollected),
    totalDistrictsCashHeld: Math.round(input.totalDistrictsCashHeld),
    totalRegionsCashHeld: Math.round(input.totalRegionsCashHeld),
    totalCountryDue: Math.round(input.totalCountryDue),
    regionRows: input.regionRows.slice(0, 30),
    transferRows: input.transferRows.slice(0, 100),
    incomeRows: input.incomeRows.slice(0, 100),
    expenseRows: input.expenseRows.slice(0, 100),
    durationHours: hours,
    expiresAt,
    revoked: false,
    createdByUid: actor.uid,
    createdByName: clampString(actor.staffUser?.name || actor.email || 'কেন্দ্রীয় প্যানেল', 120),
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'centralReportTokens', tokenId), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fetchPublicCentralReportToken(tokenId: string): Promise<{
  status: 'valid' | 'expired' | 'invalid';
  token?: CentralReportToken;
}> {
  if (!BLUEPRINT_LIMITS.idRegex.test(tokenId) || tokenId.length < 20) {
    return { status: 'invalid' };
  }
  try {
    const snap = await getDoc(doc(db, 'centralReportTokens', tokenId));
    if (!snap.exists()) {
      return { status: 'expired' };
    }
    const data = snap.data() as CentralReportToken;
    const expDate =
      data.expiresAt &&
      typeof data.expiresAt === 'object' &&
      'toDate' in data.expiresAt
        ? (data.expiresAt as { toDate: () => Date }).toDate()
        : new Date(0);
    if (data.revoked || expDate.getTime() <= Date.now()) {
      return { status: 'expired' };
    }
    return { status: 'valid', token: data };
  } catch {
    return { status: 'expired' };
  }
}

export async function loadCentralReportTokens(): Promise<CentralReportToken[]> {
  const path = 'centralReportTokens';
  try {
    const snap = await getDocs(query(collection(db, path), limit(150)));
    return snap.docs
      .map((d) => d.data() as CentralReportToken)
      .sort((a, b) => {
        const ta =
          a.createdAt && typeof a.createdAt === 'object' && 'toDate' in a.createdAt
            ? (a.createdAt as { toDate: () => Date }).toDate().getTime()
            : 0;
        const tb =
          b.createdAt && typeof b.createdAt === 'object' && 'toDate' in b.createdAt
            ? (b.createdAt as { toDate: () => Date }).toDate().getTime()
            : 0;
        return tb - ta;
      });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function revokeCentralReportToken(tokenId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'centralReportTokens', tokenId), { revoked: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `centralReportTokens/${tokenId}`);
  }
}

// --- SuperAdmin Test/Wrong Data Cleanup & Reset Center ---

export type CleanupCategory =
  | 'members'
  | 'payments'
  | 'expenses'
  | 'fundTransfers'
  | 'cycles'
  | 'auditLogs'
  | 'reportTokens'
  | 'central';

async function deleteRefsInBatches(refs: DocumentReference[]): Promise<number> {
  if (refs.length === 0) return 0;
  let deleted = 0;
  const CHUNK = 350;
  for (let i = 0; i < refs.length; i += CHUNK) {
    const slice = refs.slice(i, i + CHUNK);
    if (slice.length === 1) {
      await deleteDoc(slice[0]);
    } else {
      const batch = writeBatch(db);
      for (const r of slice) batch.delete(r);
      await batch.commit();
    }
    deleted += slice.length;
  }
  return deleted;
}

function docCreatedBeforeISO(createdAt: unknown, cutoffDate?: string): boolean {
  if (!cutoffDate) return true;
  if (!createdAt || typeof createdAt !== 'object' || !('toDate' in createdAt)) return true;
  const d = (createdAt as { toDate: () => Date }).toDate();
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
  return iso <= cutoffDate;
}

export async function superAdminCleanupData(options: {
  scope: 'region' | 'district' | 'central';
  regionId?: string;
  district?: string;
  categories: CleanupCategory[];
  cutoffDate?: string;
}): Promise<{ deletedDocs: number }> {
  let deletedDocs = 0;
  const cutoff = options.cutoffDate?.trim() || undefined;
  const cats = new Set(options.categories);

  try {
    if (options.scope === 'central' || cats.has('central')) {
      const entrySnaps = await getDocs(collection(db, 'centralEntries'));
      const targetEntryIds = new Set<string>();
      const entryRefs: DocumentReference[] = [];
      for (const d of entrySnaps.docs) {
        const data = d.data() as CentralEntry;
        if (!cutoff || data.entryDate <= cutoff) {
          entryRefs.push(d.ref);
          targetEntryIds.add(d.id);
        }
      }
      deletedDocs += await deleteRefsInBatches(entryRefs);

      const lockSnaps = await getDocs(collection(db, 'centralLocks'));
      const lockRefs = lockSnaps.docs
        .filter((d) => targetEntryIds.has((d.data() as { targetId?: string }).targetId || ''))
        .map((d) => d.ref);
      deletedDocs += await deleteRefsInBatches(lockRefs);
    }

    if (
      (options.scope === 'region' || options.scope === 'district') &&
      options.regionId
    ) {
      const rId = options.regionId;
      const dist = options.scope === 'district' ? options.district?.trim() : undefined;

      if (cats.has('payments')) {
        const qRef = dist
          ? query(collection(db, 'regions', rId, 'payments'), where('memberDistrict', '==', dist))
          : collection(db, 'regions', rId, 'payments');
        const snap = await getDocs(qRef);
        const deletedIds = new Set<string>();
        const refs: DocumentReference[] = [];
        for (const d of snap.docs) {
          const data = d.data() as PaymentEntry;
          if (!cutoff || data.paymentDate <= cutoff) {
            refs.push(d.ref);
            deletedIds.add(d.id);
          }
        }
        deletedDocs += await deleteRefsInBatches(refs);

        const lockSnap = await getDocs(collection(db, 'regions', rId, 'receiptLocks'));
        const lockRefs = lockSnap.docs
          .filter((d) => !cutoff && !dist ? true : deletedIds.has((d.data() as { targetId?: string }).targetId || ''))
          .map((d) => d.ref);
        deletedDocs += await deleteRefsInBatches(lockRefs);
      }

      if (cats.has('expenses')) {
        const qRef = dist
          ? query(collection(db, 'regions', rId, 'expenses'), where('district', '==', dist))
          : collection(db, 'regions', rId, 'expenses');
        const snap = await getDocs(qRef);
        const deletedIds = new Set<string>();
        const refs: DocumentReference[] = [];
        for (const d of snap.docs) {
          const data = d.data() as ExpenseEntry;
          if (!cutoff || data.expenseDate <= cutoff) {
            refs.push(d.ref);
            deletedIds.add(d.id);
          }
        }
        deletedDocs += await deleteRefsInBatches(refs);

        const lockSnap = await getDocs(collection(db, 'regions', rId, 'voucherLocks'));
        const lockRefs = lockSnap.docs
          .filter((d) => !cutoff && !dist ? true : deletedIds.has((d.data() as { targetId?: string }).targetId || ''))
          .map((d) => d.ref);
        deletedDocs += await deleteRefsInBatches(lockRefs);
      }

      if (cats.has('fundTransfers')) {
        const qRef = dist
          ? query(collection(db, 'regions', rId, 'fundTransfers'), where('fromDistrict', '==', dist))
          : collection(db, 'regions', rId, 'fundTransfers');
        const snap = await getDocs(qRef);
        const deletedIds = new Set<string>();
        const refs: DocumentReference[] = [];
        for (const d of snap.docs) {
          const data = d.data() as FundTransfer;
          if (!cutoff || data.transferDate <= cutoff) {
            refs.push(d.ref);
            deletedIds.add(d.id);
          }
        }
        deletedDocs += await deleteRefsInBatches(refs);

        const lockSnap = await getDocs(collection(db, 'regions', rId, 'transferLocks'));
        const lockRefs = lockSnap.docs
          .filter((d) => !cutoff && !dist ? true : deletedIds.has((d.data() as { targetId?: string }).targetId || ''))
          .map((d) => d.ref);
        deletedDocs += await deleteRefsInBatches(lockRefs);
      }

      if (cats.has('members')) {
        const qRef = dist
          ? query(collection(db, 'regions', rId, 'members'), where('district', '==', dist))
          : collection(db, 'regions', rId, 'members');
        const snap = await getDocs(qRef);
        const refs = snap.docs
          .filter((d) => docCreatedBeforeISO((d.data() as Member).createdAt, cutoff))
          .map((d) => d.ref);
        deletedDocs += await deleteRefsInBatches(refs);
      }

      if (cats.has('cycles') && !dist) {
        const snap = await getDocs(collection(db, 'regions', rId, 'cycles'));
        const refs = snap.docs
          .filter((d) => docCreatedBeforeISO((d.data() as InstallmentCycle).createdAt, cutoff))
          .map((d) => d.ref);
        deletedDocs += await deleteRefsInBatches(refs);
      }

      if (cats.has('auditLogs') && !dist) {
        const snap = await getDocs(collection(db, 'regions', rId, 'auditLogs'));
        const refs = snap.docs
          .filter((d) => docCreatedBeforeISO((d.data() as AuditLog).createdAt, cutoff))
          .map((d) => d.ref);
        deletedDocs += await deleteRefsInBatches(refs);
      }

      if (cats.has('reportTokens')) {
        const snap = await getDocs(
          query(collection(db, 'reportTokens'), where('regionId', '==', rId))
        );
        const refs = snap.docs
          .filter((d) => {
            const data = d.data() as ReportToken;
            if (dist && data.district !== dist) return false;
            return docCreatedBeforeISO(data.createdAt, cutoff);
          })
          .map((d) => d.ref);
        deletedDocs += await deleteRefsInBatches(refs);
      }
    }

    return { deletedDocs };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, options.regionId ? `regions/${options.regionId}` : 'centralEntries');
  }
}
