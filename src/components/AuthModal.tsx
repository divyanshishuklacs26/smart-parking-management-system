import { useEffect, useState } from 'react';
import { X, ShieldCheck, Car } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { UserProfile } from '../types/parking';

interface AuthModalProps {
  open: boolean;
  initialMode?: 'driver-login' | 'driver-register' | 'attendant' | 'admin';
  onClose: () => void;
  onAuthenticated: (token: string, user: UserProfile) => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function AuthModal({
  open,
  initialMode = 'driver-login',
  onClose,
  onAuthenticated,
  onNotify,
}: AuthModalProps) {
  const [mode, setMode] = useState<'driver-login' | 'driver-register' | 'attendant' | 'admin'>(
    initialMode
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Driver fields
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [vehicleType, setVehicleType] = useState('Sedan');
  const [studentId, setStudentId] = useState('');
  const [phone, setPhone] = useState('');

  // Attendant & Admin status
  const [attendantStatus, setAttendantStatus] = useState<{
    hasPasscodeEnv: boolean;
    hasClaimedAttendant: boolean;
  } | null>(null);
  const [adminStatus, setAdminStatus] = useState<{
    hasPasscodeEnv: boolean;
    hasClaimedAdmin: boolean;
  } | null>(null);
  const [passcode, setPasscode] = useState('');

  useEffect(() => {
    setMode(initialMode);
    setError(null);
  }, [initialMode, open]);

  useEffect(() => {
    if (!open) return;
    if (mode === 'attendant') {
      apiFetch<{ hasPasscodeEnv: boolean; hasClaimedAttendant: boolean }>(
        '/api/auth/attendant/status'
      )
        .then(setAttendantStatus)
        .catch(() => setAttendantStatus({ hasPasscodeEnv: false, hasClaimedAttendant: false }));
    } else if (mode === 'admin') {
      apiFetch<{ hasPasscodeEnv: boolean; hasClaimedAdmin: boolean }>('/api/auth/admin/status')
        .then(setAdminStatus)
        .catch(() => setAdminStatus({ hasPasscodeEnv: false, hasClaimedAdmin: false }));
    }
  }, [open, mode]);

  if (!open) return null;

  async function handleDemoDriver() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/demo-driver', {
        method: 'POST',
      });
      onAuthenticated(res.token, res.user);
      onNotify('success', `Signed in as demo driver ${res.user.name}.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start demo session.');
    } finally {
      setLoading(false);
    }
  }

  async function handleDriverSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const endpoint = mode === 'driver-register' ? '/api/auth/register' : '/api/auth/login';
      const body =
        mode === 'driver-register'
          ? { name, email, password, vehicleNumber, vehicleType, studentId, phone }
          : { email, password };
      const res = await apiFetch<{ token: string; user: UserProfile }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      onAuthenticated(res.token, res.user);
      onNotify('success', `Welcome, ${res.user.name}.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleAttendantSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const isClaim =
        attendantStatus && !attendantStatus.hasPasscodeEnv && !attendantStatus.hasClaimedAttendant;
      const endpoint = isClaim ? '/api/auth/attendant/claim' : '/api/auth/attendant/login';
      const payload = attendantStatus?.hasPasscodeEnv
        ? { passcode }
        : isClaim
        ? { name, email, password }
        : { email, password };

      const res = await apiFetch<{ token: string; user: UserProfile }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onAuthenticated(res.token, res.user);
      onNotify('success', `Attendant console unlocked for ${res.user.name}.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Attendant sign-in failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleAdminSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const isClaim = adminStatus && !adminStatus.hasPasscodeEnv && !adminStatus.hasClaimedAdmin;
      const endpoint = isClaim ? '/api/auth/admin/claim' : '/api/auth/admin/login';
      const payload = adminStatus?.hasPasscodeEnv
        ? { passcode }
        : isClaim
        ? { name, email, password }
        : { email, password };

      const res = await apiFetch<{ token: string; user: UserProfile }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onAuthenticated(res.token, res.user);
      onNotify('success', `Administrator access unlocked for ${res.user.name}.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Administrator sign-in failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleResetPassword() {
    if (!email.trim()) {
      setError('Enter your campus email address first to receive a password reset link.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await apiFetch<{ sent: boolean }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim() }),
      });
      onNotify('success', `Password reset instructions sent to ${email.trim()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send password reset email.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <h2 id="auth-modal-title" className="text-base font-semibold text-slate-900">
            CampusPark Account Access
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 p-1 rounded-md"
            aria-label="Close sign-in dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6">
          <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 rounded-lg mb-5">
            <button
              type="button"
              onClick={() => {
                setMode('driver-login');
                setError(null);
              }}
              className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'driver-login'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('driver-register');
                setError(null);
              }}
              className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'driver-register'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Register
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('attendant');
                setError(null);
              }}
              className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'attendant'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Attendant
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('admin');
                setError(null);
              }}
              className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'admin'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Admin
            </button>
          </div>

          {error && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {error}
            </div>
          )}

          {mode === 'driver-login' || mode === 'driver-register' ? (
            <>
              <form onSubmit={handleDriverSubmit} className="space-y-3.5">
                {mode === 'driver-register' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Rohan Sharma"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Campus Email
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="student@campus.edu"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-slate-700">
                      Password
                    </label>
                    {mode === 'driver-login' && (
                      <button
                        type="button"
                        onClick={handleResetPassword}
                        disabled={loading}
                        className="text-xs text-blue-700 hover:text-blue-800 font-medium"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>

                {mode === 'driver-register' && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Student / Staff ID
                        </label>
                        <input
                          type="text"
                          value={studentId}
                          onChange={(e) => setStudentId(e.target.value)}
                          placeholder="CS-2026-041"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Phone (Optional)
                        </label>
                        <input
                          type="tel"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          placeholder="+91 98765 43210"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Vehicle Plate (Optional)
                        </label>
                        <input
                          type="text"
                          value={vehicleNumber}
                          onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                          placeholder="KA-05-MJ-4821"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Vehicle Type
                        </label>
                        <select
                          value={vehicleType}
                          onChange={(e) => setVehicleType(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:border-blue-600 focus:outline-none"
                        >
                          <option value="Sedan">Sedan</option>
                          <option value="SUV">SUV</option>
                          <option value="EV">EV</option>
                          <option value="Compact">Compact</option>
                          <option value="Motorcycle">Motorcycle</option>
                        </select>
                      </div>
                    </div>
                  </>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60 transition-colors"
                >
                  {loading
                    ? 'Please wait...'
                    : mode === 'driver-register'
                    ? 'Create Driver Account'
                    : 'Sign In'}
                </button>
              </form>

              <div className="mt-4 pt-4 border-t border-slate-200">
                <button
                  type="button"
                  onClick={handleDemoDriver}
                  disabled={loading}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-medium text-blue-800 hover:bg-blue-100 transition-colors"
                >
                  <Car className="w-4 h-4" />
                  <span>Continue as Demo Driver (Aarav Mehta)</span>
                </button>
                <p className="mt-2 text-xs text-slate-500 text-center">
                  Instant campus driver session with sample reservations for quick demonstration.
                </p>
              </div>
            </>
          ) : mode === 'attendant' ? (
            <form onSubmit={handleAttendantSubmit} className="space-y-3.5">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
                <div>
                  {attendantStatus?.hasPasscodeEnv
                    ? 'Enter the configured campus attendant passcode to unlock gate operations.'
                    : attendantStatus?.hasClaimedAttendant
                    ? 'Sign in with your claimed parking attendant email and password.'
                    : 'First-time setup: create the primary parking attendant operator account for this campus lot.'}
                </div>
              </div>

              {attendantStatus?.hasPasscodeEnv ? (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Attendant Passcode
                  </label>
                  <input
                    type="password"
                    required
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder="Enter attendant passcode"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
              ) : (
                <>
                  {!attendantStatus?.hasClaimedAttendant && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Attendant Name
                      </label>
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. Gate Attendant Desk"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Attendant Email
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="attendant@campus.edu"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </>
              )}

              <button
                type="submit"
                disabled={loading || !attendantStatus}
                className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
              >
                {loading
                  ? 'Verifying...'
                  : attendantStatus &&
                    !attendantStatus.hasPasscodeEnv &&
                    !attendantStatus.hasClaimedAttendant
                  ? 'Claim Attendant Account & Enter'
                  : 'Unlock Attendant Console'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleAdminSubmit} className="space-y-3.5">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
                <div>
                  {adminStatus?.hasPasscodeEnv
                    ? 'Enter the configured campus administrator passcode to manage zones, slots, and user roles.'
                    : adminStatus?.hasClaimedAdmin
                    ? 'Sign in with your administrator email and password.'
                    : 'First-time setup: create the primary campus parking administrator account.'}
                </div>
              </div>

              {adminStatus?.hasPasscodeEnv ? (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Administrator Passcode
                  </label>
                  <input
                    type="password"
                    required
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder="Enter administrator passcode"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
              ) : (
                <>
                  {!adminStatus?.hasClaimedAdmin && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Administrator Name
                      </label>
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. Campus Parking Admin"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Administrator Email
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="admin@campus.edu"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </>
              )}

              <button
                type="submit"
                disabled={loading || !adminStatus}
                className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
              >
                {loading
                  ? 'Verifying...'
                  : adminStatus && !adminStatus.hasPasscodeEnv && !adminStatus.hasClaimedAdmin
                  ? 'Claim Admin Account & Enter'
                  : 'Sign In as Administrator'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
