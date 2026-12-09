import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let adminClient: SupabaseClient | null = null;
let anonClient: SupabaseClient | null = null;
let cachedConfigKey = '';

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() &&
      process.env.SUPABASE_ANON_KEY?.trim() &&
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

function currentConfigKey(): string {
  return `${process.env.SUPABASE_URL?.trim() ?? ''}|${process.env.SUPABASE_ANON_KEY?.trim() ?? ''}|${
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? ''
  }`;
}

/**
 * Server-side Supabase Admin client (uses SUPABASE_SERVICE_ROLE_KEY strictly on server).
 * Never expose SUPABASE_SERVICE_ROLE_KEY to browser code.
 */
export function getSupabaseAdmin(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  const key = currentConfigKey();
  if (!adminClient || cachedConfigKey !== key) {
    cachedConfigKey = key;
    anonClient = null;
    adminClient = createClient(
      process.env.SUPABASE_URL!.trim(),
      process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(),
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      }
    );
  }
  return adminClient;
}

export function getSupabaseAnon(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL?.trim();
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return null;
  const key = currentConfigKey();
  if (!anonClient || cachedConfigKey !== key) {
    cachedConfigKey = key;
    adminClient = null;
    anonClient = createClient(url, anonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }
  return anonClient;
}

/**
 * User-scoped Supabase client forwarding the caller's Supabase Auth JWT so RLS & auth.uid() RPCs
 * enforce caller identity natively inside PostgreSQL.
 */
export function getSupabaseUserClient(accessToken: string): SupabaseClient | null {
  const url = process.env.SUPABASE_URL?.trim();
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey || !accessToken) return null;
  return createClient(url, anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}
