// The only place the app talks to Supabase. Every call is a database function (see the
// "App API" section of supabase/schema.sql); the app never reads or writes tables directly.
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL } from './config';

let client: SupabaseClient | null = null;
export function sb(): SupabaseClient {
  if (!client) client = createClient(SUPABASE_URL, SUPABASE_KEY, {
    // 'implicit' so an emailed sign-in link works even when opened on another device or browser.
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit', storageKey: 'sadhanasetu-auth' },
  });
  return client;
}

/** A refusal from the database's permission checks (the action was logged as denied). */
export class Refused extends Error { constructor(msg: string) { super(msg); this.name = 'AccessDenied'; } }

export function friendly(message: string): string {
  if (/Could not find the function|schema cache|PGRST202/i.test(message)) return 'The SadhanaSetu database is not set up yet. Please run the setup steps (docs/SUPABASE_SETUP.md).';
  if (/Failed to fetch|NetworkError|Load failed/i.test(message)) return 'Could not reach the server. Please check your internet connection and try again.';
  if (/JWT|not signed in/i.test(message)) return 'Your session has ended. Please sign in again.';
  return message.replace(/^.*?ERROR:\s*/, '');
}

/** Call a database function. Write functions return null when done or a message when refused. */
export async function call<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await sb().rpc(fn, args);
  if (error) throw new Error(friendly(error.message));
  if (typeof data === 'string' && data && fn !== 'claim_invite') throw new Refused(data);
  return data as T;
}
