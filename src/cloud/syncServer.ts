import type { PostgrestError } from '@supabase/supabase-js';

import type { SyncRow } from '@/data/sync';

import { getSupabase } from './supabase';
import { SyncError, type SyncServer } from './sync';

// The real cloud for sync: the Supabase tables from supabase/migrations/. RLS limits every
// request to the signed-in account's own rows.

/** Turns a failed request into a SyncError. The message is dropped: it can quote row data. */
function fail(error: PostgrestError, status: number): never {
  const code = error.code || String(status);
  if (status === 0) throw new SyncError('offline', code); // the request never got an answer
  if (status === 401 || status === 403 || code === 'PGRST301' || code === '42501') throw new SyncError('auth', code);
  if (status >= 500) throw new SyncError('server', code);
  throw new SyncError('unknown', code);
}

export const supabaseServer: SyncServer = {
  async upsert(table, key, rows) {
    const { data, error, status } = await getSupabase().from(table).upsert(rows, { onConflict: key }).select(key);
    if (error) fail(error, status);
    return (data as unknown as SyncRow[]).map((r) => String(r[key]));
  },

  async pull(table, key, after, limit) {
    let query = getSupabase().from(table).select('*').order('server_updated_at').order(key).limit(limit);
    if (after) {
      // Quoted: timestamps contain "." and ":", which PostgREST filters otherwise treat as syntax.
      const at = `"${after.at}"`;
      query = query.or(`server_updated_at.gt.${at},and(server_updated_at.eq.${at},${key}.gt.${after.key})`);
    }
    const { data, error, status } = await query;
    if (error) fail(error, status);
    return data as SyncRow[];
  },

  async fetch(table, key, keys) {
    const { data, error, status } = await getSupabase().from(table).select('*').in(key, keys);
    if (error) fail(error, status);
    return data as SyncRow[];
  },

  async hasData() {
    const { data, error, status } = await getSupabase().from('trackers').select('id').is('deleted_at', null).limit(1);
    if (error) fail(error, status);
    return data.length > 0;
  },
};
