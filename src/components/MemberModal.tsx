import React, { useMemo, useState } from 'react';
import { ArrowRightLeft, X } from 'lucide-react';
import { Member, MemberStatus, Region } from '../types';
import { BD_DISTRICTS, getMergedDistrictOptions } from '../utils/bdDistricts';
import {
  formatBDT,
  formatFriendlyError,
  hasExtraMobileDigits,
  isValidBDMobile,
  normalizeMobile,
  toSafeInt,
} from '../utils/format';

interface MemberModalProps {
  regionId: string;
  regionName: string;
  initialMember: Member | null;
  isSuperAdmin?: boolean;
  regions?: Region[];
  memberTotalPaid?: number;
  onTransferMember?: (destRegionId: string) => Promise<void>;
  onClose: () => void;
  onSave: (
    data: Omit<Member, 'id' | 'regionId' | 'createdAt' | 'updatedAt' | 'updatedByUid'> & {
      id?: string;
    }
  ) => Promise<void>;
}

export const MemberModal: React.FC<MemberModalProps> = ({
  regionId,
  regionName,
  initialMember,
  isSuperAdmin = false,
  regions = [],
  memberTotalPaid = 0,
  onTransferMember,
  onClose,
  onSave,
}) => {
  const [serialNo, setSerialNo] = useState(initialMember?.serialNo || '');
  const [writNo, setWritNo] = useState(initialMember?.writNo || 'Writ Petition No 10621 of 2024');
  const [name, setName] = useState(initialMember?.name || '');
  const [designation, setDesignation] = useState(initialMember?.designation || '');
  const [workplace, setWorkplace] = useState(initialMember?.workplace || '');
  const [mobile, setMobile] = useState(initialMember?.mobile || '');
  const [whatsappMobile, setWhatsappMobile] = useState(initialMember?.whatsappMobile || '');
  const [email, setEmail] = useState(initialMember?.email || '');
  const [district, setDistrict] = useState(initialMember?.district || '');
  const [upazila, setUpazila] = useState(initialMember?.upazila || '');
  const [homeDistrict, setHomeDistrict] = useState(initialMember?.homeDistrict || '');
  const [openingBalance, setOpeningBalance] = useState(
    String(initialMember?.openingBalance ?? 0)
  );
  const [status, setStatus] = useState<MemberStatus>(initialMember?.status || 'active');
  const [notes, setNotes] = useState(initialMember?.notes || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // SuperAdmin cross-region transfer state
  const otherRegions = useMemo(
    () => regions.filter((r) => r.id !== regionId && r.isActive !== false),
    [regions, regionId]
  );
  const [transferDestId, setTransferDestId] = useState<string>(otherRegions[0]?.id || '');
  const [transferring, setTransferring] = useState(false);

  const districtOptions = useMemo(
    () => getMergedDistrictOptions([initialMember?.district]),
    [initialMember?.district]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (hasExtraMobileDigits(mobile)) {
      setError('মোবাইল নম্বরে ১১ ডিজিটের বেশি অঙ্ক রয়েছে। সঠিক ১১ ডিজিটের নম্বর দিন (যেমন: 017XXXXXXXX)।');
      return;
    }
    const normMob = normalizeMobile(mobile);
    if (!name.trim()) {
      setError('সদস্যের নাম আবশ্যক।');
      return;
    }
    if (!isValidBDMobile(normMob)) {
      setError('সঠিক ১১ ডিজিটের মোবাইল নম্বর দিন (যেমন: 017XXXXXXXX)।');
      return;
    }
    if (whatsappMobile.trim()) {
      if (hasExtraMobileDigits(whatsappMobile) || !isValidBDMobile(normalizeMobile(whatsappMobile))) {
        setError('হোয়াটসঅ্যাপ নম্বরটি সঠিক ১১ ডিজিটের হতে হবে (ফাঁকা রাখলে মূল মোবাইল নম্বর ব্যবহৃত হবে)।');
        return;
      }
    }
    if (!district.trim()) {
      setError('কর্মস্থল জেলা নির্বাচন করুন।');
      return;
    }
    setSaving(true);
    try {
      await onSave({
        id: initialMember?.id,
        serialNo: serialNo.trim(),
        writNo: writNo.trim(),
        name: name.trim(),
        designation: designation.trim(),
        workplace: workplace.trim(),
        mobile: normMob,
        whatsappMobile: normalizeMobile(whatsappMobile) || normMob,
        email: email.trim(),
        district: district.trim(),
        upazila: upazila.trim(),
        homeDistrict: homeDistrict.trim(),
        openingBalance: toSafeInt(openingBalance, 0, 10000000),
        status,
        notes: notes.trim(),
      });
      onClose();
    } catch (err: unknown) {
      setError(formatFriendlyError(err, 'সংরক্ষণ করা যায়নি।'));
    } finally {
      setSaving(false);
    }
  };

  const handleCrossRegionTransfer = async () => {
    if (!onTransferMember || !transferDestId) return;
    setError('');
    setTransferring(true);
    try {
      await onTransferMember(transferDestId);
      onClose();
    } catch (err: unknown) {
      setError(formatFriendlyError(err, 'অঞ্চল বদলি সম্পন্ন করা যায়নি।'));
    } finally {
      setTransferring(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-xl my-8">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              {initialMember ? 'সদস্যের তথ্য সংশোধন' : 'নতুন সদস্য যোগ করুন'}
            </h3>
            <p className="text-xs text-slate-500">{regionName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">রিট সিরিয়াল নং</label>
              <input
                type="text"
                value={serialNo}
                onChange={(e) => setSerialNo(e.target.value)}
                placeholder="যেমন: 80"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">রিট পিটিশন নম্বর</label>
              <input
                type="text"
                value={writNo}
                onChange={(e) => setWritNo(e.target.value)}
                placeholder="Writ Petition No 10621 of 2024"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                সদস্যের পূর্ণ নাম <span className="text-red-600">*</span>
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="যেমন: মো: সাইদুর রহমান"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">পদবি</label>
              <input
                type="text"
                value={designation}
                onChange={(e) => setDesignation(e.target.value)}
                placeholder="যেমন: উপজেলা একাডেমিক সুপারভাইজার / সহকারী"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">বর্তমান কর্মস্থল / অফিস</label>
            <input
              type="text"
              value={workplace}
              onChange={(e) => setWorkplace(e.target.value)}
              placeholder="উপজেলা/থানা মাধ্যমিক শিক্ষা অফিস বা আঞ্চলিক কার্যালয়"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                মোবাইল নম্বর (ইউনিক আইডি) <span className="text-red-600">*</span>
              </label>
              <input
                type="text"
                required
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
                placeholder="017XXXXXXXX"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num focus:border-teal-600 focus:outline-none"
              />
              {initialMember && (
                <p className="text-[10px] text-slate-500 mt-0.5">
                  নম্বর পরিবর্তন করলেও পূর্বের সকল জমার হিসাব অক্ষুণ্ণ থাকবে।
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">হোয়াটসঅ্যাপ নম্বর</label>
              <input
                type="text"
                value={whatsappMobile}
                onChange={(e) => setWhatsappMobile(e.target.value)}
                placeholder="একই হলে ফাঁকা রাখুন"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Email Address</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                কর্মস্থল জেলা (৬৪ জেলা) <span className="text-red-600">*</span>
              </label>
              <select
                required
                value={district}
                onChange={(e) => setDistrict(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                <option value="">-- জেলা নির্বাচন করুন --</option>
                {districtOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">উপজেলা / থানা</label>
              <input
                type="text"
                value={upazila}
                onChange={(e) => setUpazila(e.target.value)}
                placeholder="যেমন: বিরামপুর"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">নিজ জেলা</label>
              <input
                type="text"
                list="bd-home-districts"
                value={homeDistrict}
                onChange={(e) => setHomeDistrict(e.target.value)}
                placeholder="যেমন: রংপুর"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
              <datalist id="bd-home-districts">
                {BD_DISTRICTS.map((d) => (
                  <option key={d} value={d} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                পূর্বের মোট জমা / প্রারম্ভিক ব্যালেন্স (৳)
              </label>
              <input
                type="number"
                min={0}
                value={openingBalance}
                onChange={(e) => setOpeningBalance(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">সদস্য স্ট্যাটাস</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as MemberStatus)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                <option value="active">সক্রিয় (কিস্তি প্রযোজ্য)</option>
                <option value="transferred">বদলি (কিস্তি স্থগিত)</option>
                <option value="inactive">স্থগিত / অব্যাহতিপ্রাপ্ত</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">মন্তব্য (ঐচ্ছিক)</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="অতিরিক্ত কোনো তথ্য"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
            />
          </div>

          {isSuperAdmin && initialMember && onTransferMember && otherRegions.length > 0 && (
            <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3.5 space-y-2">
              <p className="text-xs font-semibold text-teal-900 flex items-center gap-1.5">
                <ArrowRightLeft className="w-3.5 h-3.5" />
                <span>অন্য অঞ্চল / অফিসে সদস্য বদলি (সুপার অ্যাডমিন)</span>
              </p>
              <p className="text-[11px] text-slate-600">
                বদলি করলে বর্তমান অঞ্চলে স্ট্যাটাস &quot;বদলি&quot; হবে এবং মোট জমা ({formatBDT(memberTotalPaid)}) নতুন অঞ্চলে প্রারম্ভিক জমা হিসেবে যুক্ত হবে।
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={transferDestId}
                  onChange={(e) => setTransferDestId(e.target.value)}
                  className="flex-1 min-w-[180px] rounded-lg border border-teal-300 bg-white px-3 py-1.5 text-xs"
                >
                  {otherRegions.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.nameBn} ({r.code})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={transferring || !transferDestId}
                  onClick={handleCrossRegionTransfer}
                  className="rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-60 cursor-pointer"
                >
                  {transferring ? 'বদলি হচ্ছে...' : 'অঞ্চল বদলি করুন'}
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-teal-700 px-5 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-60 cursor-pointer"
            >
              {saving ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
