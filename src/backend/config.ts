// Where the live database is. Both values are public by design: the publishable key only lets
// a browser call the API, and row-level security in the database decides what each person sees.
// Override them with VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY (see .env.example).
export const SUPABASE_URL: string = import.meta.env.VITE_SUPABASE_URL || 'https://tfzyalleffglrftwmahy.supabase.co';
export const SUPABASE_KEY: string = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_fUHnNDkAOO-_DOvzSjra6w_adn08KKs';

export type Mode = 'live' | 'demo';
const MODE_KEY = 'sadhanasetu-mode';
/** The app runs against the live database unless someone chose to explore the demo. */
export function getMode(): Mode {
  try { return localStorage.getItem(MODE_KEY) === 'demo' ? 'demo' : 'live'; } catch { return 'live'; }
}
export function setMode(m: Mode) {
  try { localStorage.setItem(MODE_KEY, m); } catch { /* ignore */ }
  location.hash = '';
  location.reload();
}
