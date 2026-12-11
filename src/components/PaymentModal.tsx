import React, { useState } from 'react';
import { X } from 'lucide-react';
import {
  InstallmentCycle,
  Member,
  MEMBER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PaymentEntry,
  PaymentMethod,
} from '../types';
import { formatBDT, formatFriendlyError, generateSafeId, todayISO, toSafeInt } from '../utils/format';

interface PaymentModalProps {
  regionName: string;
  members: Member[];
  cycles: InstallmentCycle[];
  initialMemberId?: string;
  onSave: (input: {
    member: Member;
    cycleId: string;
    cycleTitle: string;
    amount: number;
    receiptNo: string;
    paymentMethod: PaymentMethod;
    paymentDate: string;
    note?: string;
  }) => Promise<PaymentEntry>;
  onClose: () => void;
}

export const PaymentModal: React.FC<PaymentModalProps> = ({
  regionName,
  members,
  cycles,
  initialMemberId,
  onSave,
  onClose,
}) => {
  const activeCycles = cycles.filter((c) => c.isActive);
  const [memberId, setMemberId] = useState(initialMemberId || members[0]?.id || '');
  const [cycleId, setCycleId] = useState(activeCycles[0]?.id || 'general');
  const [amount, setAmount] = useState(
    String(activeCycles[0]?.amountPerMember || 2000)
  );
  const [receiptNo, setReceiptNo] = useState(`MR-${generateSafeId('', 6).toUpperCase()}`);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('bkash');
  const [paymentDate, setPaymentDate] = useState(todayISO());
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleCycleChange = (newId: string) => {
    setCycleId(newId);
    const found = activeCycles.find((c) => c.id === newId);
    if (found) {
      setAmount(String(found.amountPerMember));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const member = members.find((m) => m.id === memberId);
    if (!member) {
      setError('সদস্য নির্বাচন করুন।');
      return;
    }
    const amt = toSafeInt(amount, 0, 10000000);
    if (amt <= 0) {
      setError('সঠিক জমার পরিমাণ (৳) লিখুন।');
      return;
    }
    if (!receiptNo.trim()) {
      setError('রসিদ নম্বর আবশ্যক।');
      return;
    }

    const cycleObj = activeCycles.find((c) => c.id === cycleId);
    const cycleTitle = cycleObj ? cycleObj.title : 'মামলার কিস্তি / সাধারণ জমা';

    setSaving(true);
    try {
      await onSave({
        member,
        cycleId,
        cycleTitle,
        amount: amt,
        receiptNo: receiptNo.trim(),
        paymentMethod,
        paymentDate,
        note: note.trim(),
      });
      onClose();
    } catch (err: unknown) {
      setError(formatFriendlyError(err, 'জমা সংরক্ষণ করা যায়নি।'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">কিস্তি জমা এন্ট্রি</h3>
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

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">সদস্য নির্বাচন</label>
            <select
              value={memberId}
              onChange={(e) => setMemberId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
            >
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.mobile}) — {m.district}
                  {m.status !== 'active' ? ` [${MEMBER_STATUS_LABELS[m.status]}]` : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">কিস্তি চক্র</label>
            <select
              value={cycleId}
              onChange={(e) => handleCycleChange(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
            >
              {activeCycles.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} ({formatBDT(c.amountPerMember)})
                </option>
              ))}
              <option value="general">সাধারণ / অগ্রিম কিস্তি জমা</option>
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                জমার পরিমাণ (টাকা)
              </label>
              <input
                type="number"
                min={1}
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                রসিদ নম্বর (ডুপ্লিকেট প্রতিরোধ)
              </label>
              <input
                type="text"
                required
                value={receiptNo}
                onChange={(e) => setReceiptNo(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">পরিশোধের মাধ্যম</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                {Object.entries(PAYMENT_METHOD_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">তারিখ</label>
              <input
                type="date"
                required
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">মন্তব্য / TrxID</label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="যেমন: bKash TrxID বা ব্যাংক রেফারেন্স"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
            />
          </div>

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
              {saving ? 'সংরক্ষণ হচ্ছে...' : 'জমা নিশ্চিত করুন'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
