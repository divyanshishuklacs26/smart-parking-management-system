import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  LogIn,
  LogOut,
  QrCode,
  Search,
  AlertCircle,
  RotateCcw,
} from 'lucide-react';
import { apiFetch, formatDateTime } from '../lib/api';
import { ReservationStatusLabel, formatSlotType } from './StatusLabel';
import type { QrVerificationResponse } from '../types/parking';

interface QrScannerPanelProps {
  token: string;
  onActionCompleted: () => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function QrScannerPanel({
  token,
  onActionCompleted,
  onNotify,
}: QrScannerPanelProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  const [cameraSupported] = useState(
    () => typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)
  );
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [manualInput, setManualInput] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [result, setResult] = useState<QrVerificationResponse | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setScanning(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const verifyPayload = useCallback(
    async (payload: { qrPayload?: string; reservationId?: string }) => {
      setVerifying(true);
      setVerifyError(null);
      try {
        const res = await apiFetch<QrVerificationResponse>(
          '/api/reservations/verify-qr',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          },
          token
        );
        setResult(res);
        onNotify(
          'success',
          `Verified reservation ${res.reservation.id} (${res.reservation.vehicleNumber}).`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Verification failed.';
        setVerifyError(msg);
        setResult(null);
        onNotify('error', msg);
      } finally {
        setVerifying(false);
      }
    },
    [token, onNotify]
  );

  async function startCamera() {
    setCameraError(null);
    setVerifyError(null);

    if (!cameraSupported) {
      setCameraError(
        'Camera access is not supported in this browser. Use the manual Reservation ID or QR pass lookup below.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      setScanning(true);

      // Attach stream after render cycle
      requestAnimationFrame(() => {
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        videoRef.current.setAttribute('playsinline', 'true');
        videoRef.current.play().catch(() => {});

        const scanFrame = () => {
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (!video || !canvas || !streamRef.current) return;

          if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
                inversionAttempts: 'dontInvert',
              });
              if (decoded && decoded.data) {
                stopCamera();
                verifyPayload({ qrPayload: decoded.data });
                return;
              }
            }
          }
          rafRef.current = requestAnimationFrame(scanFrame);
        };

        rafRef.current = requestAnimationFrame(scanFrame);
      });
    } catch (err) {
      stopCamera();
      const msg =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access or use manual lookup below.'
          : 'Unable to access camera device. Use manual Reservation ID or QR code lookup below.';
      setCameraError(msg);
    }
  }

  function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = manualInput.trim();
    if (!cleaned) return;

    if (cleaned.startsWith('CPQR.') || cleaned.startsWith('{')) {
      verifyPayload({ qrPayload: cleaned });
    } else {
      verifyPayload({ reservationId: cleaned.toUpperCase() });
    }
  }

  async function handleGateAction(action: 'check-in' | 'check-out') {
    if (!result) return;
    setActionBusy(true);
    try {
      const body =
        action === 'check-in' && result.method === 'qr_token'
          ? { qrToken: result.reservation.qrToken }
          : {};

      await apiFetch(
        `/api/reservations/${encodeURIComponent(result.reservation.id)}/${action}`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        },
        token
      );

      onNotify(
        'success',
        action === 'check-in'
          ? `Checked in ${result.reservation.vehicleNumber} at slot ${result.reservation.slotLabel}.`
          : `Checked out ${result.reservation.vehicleNumber} and released slot ${result.reservation.slotLabel}.`
      );

      // Re-verify to refresh state cleanly from backend
      await verifyPayload({ reservationId: result.reservation.id });
      onActionCompleted();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gate operation failed.';
      setVerifyError(msg);
      onNotify('error', msg);
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Camera Scanner + Manual Lookup Fallback */}
      <div className="lg:col-span-6 space-y-5">
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-950 font-display flex items-center gap-2">
                <QrCode className="w-4 h-4 text-blue-700" />
                <span>Camera QR Scanner</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Point the gate camera at a driver&apos;s CampusPark QR pass.
              </p>
            </div>
            {scanning ? (
              <button
                type="button"
                onClick={stopCamera}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
              >
                <CameraOff className="w-3.5 h-3.5" />
                <span>Stop Camera</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={startCamera}
                disabled={!cameraSupported}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Start Camera Scanner</span>
              </button>
            )}
          </div>

          {cameraError && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
              {cameraError}
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-slate-950 overflow-hidden aspect-[4/3] relative flex items-center justify-center">
            {scanning ? (
              <>
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                  <div className="w-48 h-48 rounded-xl border-2 border-blue-400/90 shadow-sm" />
                </div>
              </>
            ) : (
              <div className="text-center px-6">
                <QrCode className="w-10 h-10 text-slate-600 mx-auto mb-2" />
                <p className="text-xs font-medium text-slate-300">
                  Camera preview inactive
                </p>
                <p className="text-[11px] text-slate-500 mt-1">
                  Click &ldquo;Start Camera Scanner&rdquo; or use the manual lookup fallback below.
                </p>
              </div>
            )}
            <canvas ref={canvasRef} className="hidden" />
          </div>
        </div>

        {/* Manual Lookup / Paste Fallback */}
        <form
          onSubmit={handleManualSubmit}
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-3"
        >
          <h3 className="text-sm font-semibold text-slate-950 font-display">
            Manual Reservation ID or QR Pass Code Lookup
          </h3>
          <p className="text-xs text-slate-500">
            Fallback when a camera is unavailable: enter a Reservation ID (e.g.{' '}
            <span className="font-mono text-slate-700">RES-2026-1005</span>) or paste a{' '}
            <span className="font-mono text-slate-700">CPQR...</span> pass code.
          </p>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                required
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="RES-2026-1005 or CPQR.RES-..."
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={verifying}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
            >
              {verifying ? 'Verifying...' : 'Verify Pass'}
            </button>
          </div>
        </form>
      </div>

      {/* Right: Verified Reservation Details & Gate Actions */}
      <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-base font-semibold text-slate-950 font-display">
              Gate Verification Result
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Explicit attendant check-in is required; scanning alone never completes check-in.
            </p>
          </div>
          {result && (
            <button
              type="button"
              onClick={() => {
                setResult(null);
                setVerifyError(null);
              }}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          )}
        </div>

        {verifyError && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{verifyError}</span>
          </div>
        )}

        {!result ? (
          <div className="py-14 text-center">
            <QrCode className="w-10 h-10 text-slate-300 mx-auto mb-3" />
            <p className="text-sm font-medium text-slate-700">Awaiting QR Scan or Lookup</p>
            <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
              Scan a driver&apos;s QR code or enter a Reservation ID to verify booking validity and
              unlock Check In / Check Out controls.
            </p>
          </div>
        ) : (
          <div className="mt-5 space-y-5">
            <div
              className={`rounded-lg border px-4 py-3 text-xs flex items-start gap-2.5 ${
                result.canCheckIn
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : result.canCheckOut
                  ? 'border-blue-200 bg-blue-50 text-blue-900'
                  : 'border-slate-200 bg-slate-50 text-slate-700'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {result.method === 'qr_token'
                    ? 'Cryptographic QR Token Verified'
                    : 'Verified via Reservation ID Lookup'}
                </p>
                <p className="mt-0.5 leading-relaxed">{result.statusMessage}</p>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2.5 text-xs">
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Reservation ID</span>
                <span className="font-mono font-bold text-slate-950">{result.reservation.id}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Current Status</span>
                <ReservationStatusLabel status={result.reservation.status} />
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Assigned Slot</span>
                <span className="font-medium text-slate-900 text-right">
                  <strong className="font-mono">{result.reservation.slotLabel}</strong> (
                  {formatSlotType(result.reservation.slotType)}) · {result.reservation.zoneLabel}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Driver</span>
                <span className="font-medium text-slate-900">{result.reservation.driverName}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Vehicle</span>
                <span className="font-mono text-slate-900">
                  {result.reservation.vehicleNumber} ({result.reservation.vehicleType})
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Scheduled Window</span>
                <span className="font-mono tabular-nums text-slate-900 text-right">
                  {formatDateTime(result.reservation.startAt)} —{' '}
                  {formatDateTime(result.reservation.endAt)}
                </span>
              </div>
              {result.reservation.visit && (
                <div className="flex justify-between gap-3 pt-2 border-t border-slate-200">
                  <span className="text-slate-500">Gate Visit Record</span>
                  <span className="font-mono tabular-nums text-slate-900 text-right">
                    In: {formatDateTime(result.reservation.visit.enteredAt)}
                    {result.reservation.visit.exitedAt
                      ? ` · Out: ${formatDateTime(result.reservation.visit.exitedAt)}`
                      : ' (Active)'}
                  </span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                disabled={!result.canCheckIn || actionBusy}
                onClick={() => handleGateAction('check-in')}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
              >
                <LogIn className="w-4 h-4" />
                <span>{actionBusy && result.canCheckIn ? 'Checking In...' : 'Check In'}</span>
              </button>

              <button
                type="button"
                disabled={!result.canCheckOut || actionBusy}
                onClick={() => handleGateAction('check-out')}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
              >
                <LogOut className="w-4 h-4" />
                <span>
                  {actionBusy && result.canCheckOut ? 'Checking Out...' : 'Check Out & Release'}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
