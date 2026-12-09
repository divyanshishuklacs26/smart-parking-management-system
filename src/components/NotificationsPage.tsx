import { useState } from 'react';
import { Bell, CheckCheck, Clock, RefreshCw } from 'lucide-react';
import { formatDateTime } from '../lib/api';
import type { NotificationItem, UserProfile } from '../types/parking';

interface NotificationsPageProps {
  user: UserProfile | null;
  notifications: NotificationItem[];
  unreadCount: number;
  loading: boolean;
  onRefresh: () => void;
  onMarkAllRead: () => void;
  onOpenAuth: () => void;
}

export function NotificationsPage({
  user,
  notifications,
  unreadCount,
  loading,
  onRefresh,
  onMarkAllRead,
  onOpenAuth,
}: NotificationsPageProps) {
  const [filter, setFilter] = useState<'all' | 'reminder' | 'activity'>('all');

  const filtered = notifications.filter((n) =>
    filter === 'all' ? true : n.category === filter
  );

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-950 font-display">
            Parking Alerts &amp; Activity Feed
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Live reservation reminders and campus gate activity events.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          {user && unreadCount > 0 && (
            <button
              type="button"
              onClick={onMarkAllRead}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 transition-colors"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>Mark All Read ({unreadCount})</span>
            </button>
          )}
        </div>
      </div>

      {!user && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs text-slate-700">
            Sign in as a driver to receive personal reservation reminders and track unread alerts.
          </p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 shrink-0"
          >
            Sign In
          </button>
        </div>
      )}

      <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
        {(['all', 'reminder', 'activity'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setFilter(tab)}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              filter === tab
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab === 'all'
              ? `All (${notifications.length})`
              : tab === 'reminder'
              ? 'My Reminders'
              : 'Lot Activity'}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <Bell className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="text-sm font-medium text-slate-700">No notifications in this view.</p>
            <p className="text-xs text-slate-500 mt-1">
              Updates appear here whenever slots are booked, checked in, or released.
            </p>
          </div>
        ) : (
          filtered.map((item) => (
            <div
              key={item.id}
              className={`px-5 py-4 flex items-start justify-between gap-4 transition-colors ${
                item.unread ? 'bg-blue-50/30' : 'hover:bg-slate-50/70'
              }`}
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-950">{item.title}</span>
                  {item.unread && (
                    <span className="text-[11px] font-semibold text-blue-700">New</span>
                  )}
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">{item.message}</p>
                <div className="flex items-center gap-2 text-[11px] text-slate-500 pt-0.5">
                  <Clock className="w-3 h-3 shrink-0" />
                  <span className="font-mono tabular-nums">{formatDateTime(item.createdAt)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{item.entityId}</span>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
