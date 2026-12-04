// A tiny local stand-in for Supabase, for tests and offline development.
// It speaks just enough of the Auth (GoTrue) and REST (PostgREST rpc) protocols for
// @supabase/supabase-js, and runs every rpc against a local PostgreSQL database
// as the "authenticated" role with the caller's JWT claims, so row-level security applies.
//
//   node tests/backend/mock-supabase.mjs        (port 54321, database sadhanasetu_test)
//
// Every one-time code is 123456. Never use this outside your own computer.
import http from 'node:http';
import crypto from 'node:crypto';
import pg from 'pg';

const PORT = Number(process.env.MOCK_SUPABASE_PORT || 54321);
const pool = new pg.Pool({ database: process.env.PGDATABASE_TEST || 'sadhanasetu_test' });
pool.on('error', () => undefined); // connections are dropped when the test database is recreated
const CODE = '123456';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwtFor = (u) => {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: u.id, email: u.email || '', phone: u.phone || '', role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600, session_id: crypto.randomUUID() };
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.${crypto.createHmac('sha256', 'mock').update(b64(claims)).digest('base64url')}`;
};
const claimsOf = (req) => {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  try { const c = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()); return c.sub ? c : null; } catch { return null; }
};
const userJson = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, phone: u.phone || '', app_metadata: { provider: 'email' }, user_metadata: {}, created_at: u.created_at });
const session = (u) => ({ access_token: jwtFor(u), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r-' + u.id, user: userJson(u) });

async function findOrCreate(email) {
  const r = await pool.query('insert into auth.users(email) values ($1) on conflict (email) do update set email = excluded.email returning *', [email.trim().toLowerCase()]);
  return r.rows[0];
}
const sigCache = new Map();
async function signature(fn) {
  if (sigCache.has(fn)) return sigCache.get(fn);
  const r = await pool.query(`select p.proargnames as names, array(select format_type(t, null) from unnest(p.proargtypes) t) as types, format_type(p.prorettype, null) as ret
                              from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [fn]);
  const v = r.rows[0] || null; sigCache.set(fn, v); return v;
}
async function rpc(fn, body, claims) {
  const sig = await signature(fn);
  if (!sig) return [404, { message: `Could not find the function public.${fn}`, code: 'PGRST202' }];
  const names = (sig.names || []).slice(0, sig.types.length);
  const given = names.filter(n => body[n] !== undefined);
  const params = given.map(n => (typeof body[n] === 'object' && body[n] !== null ? JSON.stringify(body[n]) : body[n]));
  const call = `select to_jsonb(public.${fn}(${given.map((n, i) => `${n} => $${i + 1}::${sig.types[names.indexOf(n)]}`).join(', ')})) as v`;
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims || {})]);
    await c.query(`set local role ${claims ? 'authenticated' : 'anon'}`);
    const r = await c.query(call, params);
    await c.query('commit');
    return [200, sig.ret === 'void' ? null : r.rows[0].v];
  } catch (e) {
    await c.query('rollback').catch(() => {});
    return [e.code === '42501' ? 403 : 400, { message: e.message, code: e.code, details: e.detail || null, hint: e.hint || null }];
  } finally { c.release(); }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  let raw = ''; for await (const ch of req) raw += ch;
  const body = raw ? JSON.parse(raw) : {};
  const url = new URL(req.url, 'http://x');
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
  try {
    if (url.pathname === '/auth/v1/otp') return body.email ? send(200, {}) : send(400, { msg: 'Only email codes are supported here' });
    if (url.pathname === '/auth/v1/verify') {
      if (body.token !== CODE) return send(403, { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' });
      return send(200, session(await findOrCreate(body.email)));
    }
    if (url.pathname === '/auth/v1/token') {
      const g = url.searchParams.get('grant_type');
      if (g === 'password') {
        // Passwords are bcrypt hashes in encrypted_password, as in Supabase.
        const r = await pool.query(`select * from auth.users where email = lower($1)
                                    and coalesce(encrypted_password, '') <> '' and encrypted_password = extensions.crypt($2, encrypted_password)`, [body.email || '', body.password || '']);
        const u = r.rows[0];
        if (!u) return send(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        return send(200, session(u));
      }
      if (g === 'refresh_token') {
        const r = await pool.query('select * from auth.users where id::text = $1', [String(body.refresh_token || '').slice(2)]);
        return r.rows[0] ? send(200, session(r.rows[0])) : send(400, { msg: 'Invalid refresh token' });
      }
    }
    if (url.pathname === '/auth/v1/user') {
      const c = claimsOf(req); if (!c) return send(401, { msg: 'Not signed in' });
      if (req.method === 'PUT' && body.password) await pool.query(`update auth.users set encrypted_password = extensions.crypt($2, extensions.gen_salt('bf')) where id = $1`, [c.sub, body.password]);
      const r = await pool.query('select * from auth.users where id = $1', [c.sub]);
      return send(200, userJson(r.rows[0]));
    }
    if (url.pathname === '/auth/v1/logout') return send(204);
    const m = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/);
    if (m) { const [code, out] = await rpc(m[1], body, claimsOf(req)); return send(code, out); }
    send(404, { msg: 'Not available in the mock: ' + url.pathname });
  } catch (e) { send(500, { msg: e.message }); }
});
server.listen(PORT, () => console.log(`Mock Supabase on http://localhost:${PORT} (every code is ${CODE})`));
