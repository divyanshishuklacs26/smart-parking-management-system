import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, Check, Download, QrCode, ShieldAlert } from 'lucide-react';
import { formatDateTime } from '../lib/api';
import { ReservationStatusLabel } from './StatusLabel';
import type { ReservationRecord } from '../types/parking';

interface QrPassCardProps {
  reservation: ReservationRecord;
  compact?: boolean;
}

export function QrPassCard({ reservation, compact = false }: QrPassCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    if (!reservation.qrToken) return;

    QRCode.toDataURL(reservation.qrToken, {
      width: 240,
      margin: 2,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });

    return () => {
      active = false;
    };
  }, [reservation.qrToken]);

  async function handleCopyToken() {
    try {
      await navigator.clipboard.writeText(reservation.qrToken);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in restricted context
    }
  }

  function handleDownload() {
    if (!qrDataUrl) return;
    const link = document.createElement('a');
    link.href = qrDataUrl;
    link.download = `CampusPark-${reservation.id}.png`;
    link.click();
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-5">
      <div className="flex flex-col sm:flex-row items-center sm:items-start gap-5">
        <div className="rounded-xl border border-slate-200 bg-white p-3 shrink-0 flex items-center justify-center w-[164px] h-[164px]">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`QR verification pass for reservation ${reservation.id}`}
              className="w-full h-full object-contain"
            />
          ) : (
            <QrCode className="w-10 h-10 text-slate-300" />
          )}
        </div>

        <div className="flex-1 min-w-0 space-y-2.5 text-center sm:text-left">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
            <span className="font-mono text-sm font-bold text-slate-950">{reservation.id}</span>
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <ReservationStatusLabel status={reservation.status} />
          </div>

          {!compact && (
            <div className="text-xs text-slate-600 space-y-1">
              <p>
                Slot <strong className="font-mono text-slate-900">{reservation.slotLabel}</strong> ·{' '}
                {reservation.zoneLabel}
              </p>
              <p className="font-mono tabular-nums">
                {reservation.vehicleNumber} · {formatDateTime(reservation.startAt)} —{' '}
                {formatDateTime(reservation.endAt)}
              </p>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] font-mono text-slate-700 break-all">
            {reservation.qrToken}
          </div>

          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
            <button
              type="button"
              onClick={handleCopyToken}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copied ? 'Copied Pass Code' : 'Copy Pass Code'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownload}
              disabled={!qrDataUrl}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download QR</span>
            </button>
          </div>

          <p className="flex items-start justify-center sm:justify-start gap-1.5 text-[11px] text-slate-500 pt-1">
            <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
            <span>
              Gate Verification Pass only — displaying this QR code does not mark your vehicle
              checked in. The parking attendant must verify and check you in at the gate.
            </span>
          </p>
        </div>
      </div>
    </div>
  );
}
