import type { DerivedSlotStatus, ReservationStatus, SlotType } from '../types/parking';

export function SlotStatusLabel({ status }: { status: DerivedSlotStatus }) {
  const config: Record<DerivedSlotStatus, { label: string; textClass: string; dotClass: string }> = {
    available: {
      label: 'Available',
      textClass: 'text-emerald-700',
      dotClass: 'bg-emerald-600',
    },
    occupied: {
      label: 'Occupied',
      textClass: 'text-red-700',
      dotClass: 'bg-red-600',
    },
    reserved: {
      label: 'Reserved',
      textClass: 'text-amber-700',
      dotClass: 'bg-amber-500',
    },
    maintenance: {
      label: 'Maintenance',
      textClass: 'text-slate-600',
      dotClass: 'bg-slate-400',
    },
  };

  const c = config[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${c.textClass}`}>
      <span className={`w-2 h-2 rounded-sm ${c.dotClass}`} aria-hidden="true" />
      <span>{c.label}</span>
    </span>
  );
}

export function ReservationStatusLabel({ status }: { status: ReservationStatus }) {
  const config: Record<ReservationStatus, { label: string; textClass: string }> = {
    reserved: { label: 'Reserved', textClass: 'text-amber-700' },
    checked_in: { label: 'Checked In', textClass: 'text-red-700' },
    completed: { label: 'Completed', textClass: 'text-emerald-700' },
    cancelled: { label: 'Cancelled', textClass: 'text-slate-500' },
    expired: { label: 'Expired', textClass: 'text-slate-500' },
  };
  const c = config[status];
  return <span className={`text-xs font-semibold ${c.textClass}`}>{c.label}</span>;
}

export function formatSlotType(type: SlotType): string {
  switch (type) {
    case 'ev':
      return 'EV Charging';
    case 'accessible':
      return 'Accessible';
    case 'compact':
      return 'Compact';
    default:
      return 'Standard';
  }
}
