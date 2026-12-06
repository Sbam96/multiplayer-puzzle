// Storage layer: Postgres (e.g. Supabase) when DATABASE_URL is set, otherwise a local JSON folder.
// Games are cached in memory and written through on every change, so a sleeping server loses nothing.
const fs = require('fs');
const path = require('path');

class FileStore {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, 'games'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
  }
  async init() {}
  async getGame(id) {
    try { return JSON.parse(await fs.promises.readFile(path.join(this.dir, 'games', safe(id) + '.json'), 'utf8')); }
    catch { return null; }
  }
  async saveGame(game) {
    const file = path.join(this.dir, 'games', safe(game.id) + '.json');
    const tmp = file + '.tmp';
    await fs.promises.writeFile(tmp, JSON.stringify(game));
    await fs.promises.rename(tmp, file);
  }
  async saveImage(id, buf) { await fs.promises.writeFile(path.join(this.dir, 'images', safe(id) + '.jpg'), buf); }
  async deleteImage(id) { await fs.promises.rm(path.join(this.dir, 'images', safe(id) + '.jpg'), { force: true }); }
  async listPlaying() {
    const out = [];
    for (const f of await fs.promises.readdir(path.join(this.dir, 'games'))) {
      if (!f.endsWith('.json')) continue;
      try { const g = JSON.parse(await fs.promises.readFile(path.join(this.dir, 'games', f), 'utf8')); if (g.status === 'playing') out.push(g.id); } catch {}
    }
    return out;
  }
  async getImage(id) {
    try { return await fs.promises.readFile(path.join(this.dir, 'images', safe(id) + '.jpg')); } catch { return null; }
  }
  async getMeta(key) {
    try { return JSON.parse(await fs.promises.readFile(path.join(this.dir, 'meta-' + safe(key) + '.json'), 'utf8')); } catch { return null; }
  }
  async setMeta(key, value) { await fs.promises.writeFile(path.join(this.dir, 'meta-' + safe(key) + '.json'), JSON.stringify(value)); }
}

// Reads a postgres://user:password@host:port/db string without tripping over symbols in the password
// (@ # / [ ] etc). If DATABASE_PASSWORD is set, it wins over whatever is in the string, so a
// "[YOUR-PASSWORD]" placeholder left in the string is fine.
// Accepts the formats Supabase's Connect panel offers: a postgresql:// string (also inside quotes,
// after "DATABASE_URL=", or as JDBC with ?user=&password=), or "host=... user=... password=..." pairs.
function pgConfig(raw, passwordOverride) {
  const dec = s => { try { return decodeURIComponent(s); } catch { return s; } };
  let s = String(raw || '').trim().replace(/^DATABASE_URL\s*=\s*/i, '').trim();
  if (/^(['"]).*\1$/s.test(s)) s = s.slice(1, -1).trim();
  const at = s.search(/postgres(?:ql)?:\/\//i);
  // also accept the string with its "postgresql://" start missing: user:password@host:port/db
  const bare = at < 0 && /^[^\s@/]+:.*@[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/|$)/i.test(s);
  if (at >= 0 || bare) {
    let rest = bare ? s : s.slice(at).replace(/^postgres(?:ql)?:\/\//i, '');
    if (/^[^@]*['"]\s*$/.test(rest) || /['"]$/.test(rest)) rest = rest.replace(/['"]+\s*$/, ''); // e.g. psql "postgresql://..."
    const cut = rest.lastIndexOf('@');
    const creds = cut >= 0 ? rest.slice(0, cut) : '';
    const where = cut >= 0 ? rest.slice(cut + 1) : rest;
    const m = /^([^/:?\s]+)(?::(\d+))?(?:\/([^?\s]*))?(?:\?(\S*))?/.exec(where);
    if (m && m[1]) {
      const q = new URLSearchParams(m[4] || '');
      const ci = creds.indexOf(':');
      const user = ci >= 0 ? creds.slice(0, ci) : creds;
      const pass = ci >= 0 ? creds.slice(ci + 1) : '';
      return { user: dec(user || q.get('user') || 'postgres'), password: passwordOverride || dec(pass || q.get('password') || ''), host: m[1], port: Number(m[2] || 5432), database: dec(m[3] || 'postgres') };
    }
  }
  // "host=... user=..." or "host: ... user: ..." pairs
  const kv = {};
  for (const [, k, v] of s.matchAll(/(\w+)\s*[=:]\s*('(?:[^'\\]|\\.)*'|"[^"]*"|[^\s,;]+)/g)) kv[k.toLowerCase()] = v.replace(/^['"]|['"]$/g, '');
  const host = kv.host || kv.hostname || kv.server;
  if (host) return { user: kv.user || kv.username || 'postgres', password: passwordOverride || kv.password || '', host, port: Number(kv.port || 5432), database: kv.dbname || kv.database || kv.db || 'postgres' };
  // separate pieces on one line, e.g. "aws-0-eu-west-2.pooler.supabase.com 5432 postgres postgres.abcd"
  const words = s.split(/[\s,;|]+/).filter(Boolean);
  const hostWord = words.find(w => /^[a-z0-9-]+(\.[a-z0-9-]+)+\.[a-z]{2,}$/i.test(w) && /supabase|pooler|postgres|db\./i.test(w));
  if (hostWord) {
    const others = words.filter(w => w !== hostWord);
    const port = others.find(w => /^\d{2,5}$/.test(w));
    const user = others.find(w => /^postgres\.[a-z0-9]+$/i.test(w)) || 'postgres';
    return { user, password: passwordOverride || '', host: hostWord, port: Number(port || 5432), database: 'postgres' };
  }
  return null;
}

class PgStore {
  constructor(url) {
    const { Pool } = require('pg');
    const cfg = pgConfig(url, process.env.DATABASE_PASSWORD);
    if (!cfg) {
      const v = String(url || '').trim();
      throw new Error(`DATABASE_URL isn't a database connection string. It should start with postgresql:// (Supabase → Connect → Session pooler). ` +
        `What's there: ${v.length} characters; ` + [
          /^['"]/.test(v) && 'starts with a quote mark', /\s/.test(v) && 'contains spaces', v.includes('://') ? 'has ://' : 'no ://',
          v.includes('@') ? 'has @' : 'no @', /supabase/i.test(v) ? 'mentions supabase' : 'no supabase address', /pooler/i.test(v) && 'mentions pooler',
          /^https?:/i.test(v) && 'looks like a web address (the project URL, not the database string)'].filter(Boolean).join(', ') + '.');
    }
    if (cfg.password && /^\[.*\]$/.test(cfg.password)) throw new Error('DATABASE_URL still has the [YOUR-PASSWORD] placeholder. Put your database password in its place, or set DATABASE_PASSWORD.');
    const local = /^(localhost|127\.0\.0\.1)$/.test(cfg.host);
    console.log(`Database: ${cfg.user}@${cfg.host}:${cfg.port}/${cfg.database}`); // never logs the password
    this.cfg = cfg;
    this.Pool = Pool;
    this.pool = new Pool({ ...cfg, ssl: local ? false : { rejectUnauthorized: false }, max: 5, connectionTimeoutMillis: 10000 });
  }

  // Supabase's "direct connection" address (db.<project>.supabase.co) only works over IPv6, which
  // Render can't use. If that's what we were given, find the project's session pooler instead.
  async connect() {
    try { await this.pool.query('select 1'); return; }
    catch (err) {
      const m = /^db\.([a-z0-9]+)\.supabase\.co$/i.exec(this.cfg.host || '');
      if (!m || !/ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timeout/i.test(err.code + ' ' + err.message)) throw err;
      const ref = m[1];
      const seen = new Map(); // error message -> first pooler host that gave it
      console.log('The direct Supabase address is not reachable from here (IPv6 only). Looking for your project\'s session pooler…');
      await this.pool.end().catch(() => {});
      const regions = ['eu-west-2', 'eu-west-1', 'eu-west-3', 'eu-central-1', 'eu-central-2', 'eu-north-1', 'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2',
        'ca-central-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'ap-northeast-2', 'ap-south-1', 'sa-east-1'];
      for (const region of regions) for (const prefix of ['aws-0', 'aws-1']) {
        const host = `${prefix}-${region}.pooler.supabase.com`;
        const pool = new this.Pool({ host, port: 5432, user: `postgres.${ref}`, password: this.cfg.password, database: this.cfg.database, ssl: { rejectUnauthorized: false }, max: 5, connectionTimeoutMillis: 6000 });
        try {
          await pool.query('select 1');
          this.pool = pool;
          console.log(`Connected through the session pooler: postgres.${ref}@${host}:5432. To skip this search, set DATABASE_URL to the Session pooler string.`);
          return;
        } catch (e) {
          await pool.end().catch(() => {});
          if (/password authentication failed/i.test(e.message)) throw new Error('Found your Supabase project, but the database password was refused. Check DATABASE_PASSWORD (or the password in DATABASE_URL).');
          if (!seen.has(e.message)) seen.set(e.message, host); // "Tenant or user not found" = wrong region, keep looking
        }
      }
      throw new Error('Could not reach your Supabase database. In Supabase, click Connect, copy the "Session pooler" string, and put it in DATABASE_URL on Render. ' +
        'Pooler replies: ' + [...seen].slice(0, 4).map(([msg, h]) => `${h}: ${msg}`).join(' | '));
    }
  }

  async init() {
    await this.connect();
    await this.pool.query(`
      create table if not exists puzzle_games (id text primary key, data jsonb not null, updated_at timestamptz default now());
      create table if not exists puzzle_images (id text primary key, image bytea not null);
      create table if not exists puzzle_meta (key text primary key, value jsonb not null);`);
  }
  async getGame(id) {
    const r = await this.pool.query('select data from puzzle_games where id=$1', [id]);
    return r.rows[0] ? r.rows[0].data : null;
  }
  async saveGame(game) {
    await this.pool.query(
      `insert into puzzle_games (id, data, updated_at) values ($1, $2, now())
       on conflict (id) do update set data = excluded.data, updated_at = now()`, [game.id, game]);
  }
  async saveImage(id, buf) {
    await this.pool.query('insert into puzzle_images (id, image) values ($1,$2) on conflict (id) do update set image=excluded.image', [id, buf]);
  }
  async deleteImage(id) { await this.pool.query('delete from puzzle_images where id=$1', [id]); }
  async listPlaying() {
    const r = await this.pool.query("select id from puzzle_games where data->>'status' = 'playing'");
    return r.rows.map(x => x.id);
  }
  async getImage(id) {
    const r = await this.pool.query('select image from puzzle_images where id=$1', [id]);
    return r.rows[0] ? r.rows[0].image : null;
  }
  async getMeta(key) {
    const r = await this.pool.query('select value from puzzle_meta where key=$1', [key]);
    return r.rows[0] ? r.rows[0].value : null;
  }
  async setMeta(key, value) {
    await this.pool.query('insert into puzzle_meta (key, value) values ($1,$2) on conflict (key) do update set value=excluded.value', [key, value]);
  }
}

function safe(id) { return String(id).replace(/[^a-zA-Z0-9_-]/g, ''); }

function createStore() {
  if (process.env.DATABASE_URL) return new PgStore(process.env.DATABASE_URL);
  return new FileStore(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
}

module.exports = { createStore, pgConfig };
