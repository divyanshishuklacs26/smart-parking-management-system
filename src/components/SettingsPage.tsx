import { useEffect, useState } from 'react';
import { Save, ShieldCheck, LogOut, User } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { UserProfile } from '../types/parking';

interface SettingsPageProps {
  user: UserProfile | null;
  token: string | null;
  onProfileUpdated: (user: UserProfile) => void;
  onOpenAuth: (mode?: 'driver-login' | 'driver-register' | 'attendant') => void;
  onSignOut: () => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function SettingsPage({
  user,
  token,
  onProfileUpdated,
  onOpenAuth,
  onSignOut,
  onNotify,
}: SettingsPageProps) {
  const [name, setName] = useState(user?.name || '');
  const [vehicleNumber, setVehicleNumber] = useState(user?.vehicleNumber || '');
  const [vehicleType, setVehicleType] = useState(user?.vehicleType || 'Sedan');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (user) {
      setName(user.name);
      setVehicleNumber(user.vehicleNumber);
      setVehicleType(user.vehicleType || 'Sedan');
    }
  }, [user]);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!token) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ user: UserProfile }>(
        '/api/auth/profile',
        {
          method: 'PATCH',
          body: JSON.stringify({ name, vehicleNumber, vehicleType }),
        },
        token
      );
      onProfileUpdated(res.user);
      onNotify('success', 'Profile and default vehicle preferences saved.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  }

  if (!user || !token) {
    return (
      <div className="max-w-lg mx-auto rounded-xl border border-slate-200 bg-white p-8 text-center">
        <User className="w-9 h-9 text-blue-700 mx-auto mb-3" />
        <h2 className="text-lg font-bold text-slate-950 font-display">Account Settings</h2>
        <p className="mt-2 text-sm text-slate-600">
          Sign in to manage your driver profile, default vehicle registration, and role permissions.
        </p>
        <div className="mt-6 flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => onOpenAuth('driver-login')}
            className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 transition-colors"
          >
            Sign In / Register
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-950 font-display">
          Profile &amp; Vehicle Settings
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Defaults set here automatically pre-fill new campus parking reservations.
        </p>
      </div>

      <form
        onSubmit={handleSaveProfile}
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Display Name</label>
            <input
              type="text"
              required
              minLength={2}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Campus Email</label>
            <input
              type="email"
              disabled
              value={user.email}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500 cursor-not-allowed"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Default Vehicle Plate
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
              Default Vehicle Type
            </label>
            <select
              value={vehicleType}
              onChange={(e) => setVehicleType(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            >
              <option value="Sedan">Sedan</option>
              <option value="SUV">SUV</option>
              <option value="EV">EV</option>
              <option value="Compact">Compact</option>
              <option value="Motorcycle">Motorcycle</option>
            </select>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-4">
          <span className="text-xs text-slate-500">
            Active Role: <strong className="text-slate-800 capitalize">{user.role}</strong>
          </span>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save Changes'}</span>
          </button>
        </div>
      </form>

      <div className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-950">Role &amp; Session Access</h3>
          <p className="text-xs text-slate-500 mt-1">
            Switch between Driver and Attendant credentials or end your current session.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onOpenAuth(user.role === 'attendant' ? 'driver-login' : 'attendant')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-blue-700" />
            <span>
              {user.role === 'attendant' ? 'Switch to Driver Sign In' : 'Attendant Sign In'}
            </span>
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  );
}
