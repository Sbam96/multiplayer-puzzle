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
function pgConfig(url, passwordOverride) {
  const m = /^postgres(?:ql)?:\/\/([^:/]+):(.*)@([^@/:?]+)(?::(\d+))?(?:\/([^?]*))?(?:\?.*)?$/.exec(String(url).trim());
  if (!m) return { connectionString: url };
  const dec = s => { try { return decodeURIComponent(s); } catch { return s; } };
  return { user: dec(m[1]), password: passwordOverride || dec(m[2]), host: m[3], port: Number(m[4] || 5432), database: dec(m[5] || 'postgres') };
}

class PgStore {
  constructor(url) {
    const { Pool } = require('pg');
    const cfg = pgConfig(url, process.env.DATABASE_PASSWORD);
    const local = /^(localhost|127\.0\.0\.1)$/.test(cfg.host || '') || /localhost|127\.0\.0\.1|\/tmp|host=\//.test(cfg.connectionString || '');
    this.pool = new Pool({ ...cfg, ssl: local ? false : { rejectUnauthorized: false }, max: 5 });
  }
  async init() {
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
