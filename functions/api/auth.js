// Tài khoản eIELTS lưu trên Cloudflare D1 (binding tên DB) để đăng nhập được trên mọi thiết bị
// và đồng bộ tiến độ. Chưa có DB thì trả "not_configured" và app tự dùng tài khoản lưu trên máy.
// Mật khẩu: trình duyệt băm PBKDF2-SHA256 (120.000 vòng, salt theo email) rồi gửi bản băm; máy chủ băm thêm lần nữa với salt riêng.
// Phiên: token ngẫu nhiên 256 bit, chỉ lưu SHA-256 của nó trong DB, hạn 90 ngày.
const SESSION_DAYS = 90;
const MAX_DATA = 900000;           // ~900 KB tiến độ mỗi tài khoản
const MAX_TRIES = 8;               // sai mật khẩu tối đa trong 15 phút (theo email + IP)
const WINDOW_MS = 15 * 60 * 1000;

function json(o, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
function originOk(request) {
  const o = request.headers.get("origin") || "";
  if (!o) return true;
  return /^https?:\/\/(eielts\.id\.vn|www\.eielts\.id\.vn|[a-z0-9-]+\.pages\.dev|localhost(:\d+)?|127\.0\.0\.1(:\d+)?)$/i.test(o);
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha256(s) { return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))); }
function rnd(n) { return hex(crypto.getRandomValues(new Uint8Array(n))); }
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const EMAIL = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,24}$/;
const HASH = /^[A-Za-z0-9+/=]{40,64}$/;

let ready = false;
async function ensure(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, pw TEXT NOT NULL, created INTEGER NOT NULL, data TEXT, xp INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 0, data_at INTEGER)"),
    db.prepare("CREATE TABLE IF NOT EXISTS sessions (tok TEXT PRIMARY KEY, uid TEXT NOT NULL, exp INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS attempts (k TEXT PRIMARY KEY, n INTEGER NOT NULL, t INTEGER NOT NULL)")
  ]);
  try { await db.prepare("ALTER TABLE users ADD COLUMN av TEXT").run(); } catch (e) {}
  try { await db.prepare("ALTER TABLE users ADD COLUMN code TEXT").run(); } catch (e) {}
  try { await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS users_code ON users(code)").run(); } catch (e) {}
  ready = true;
}

async function newSession(db, uid) {
  const tok = rnd(32), now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE exp < ?").bind(now),
    db.prepare("INSERT INTO sessions (tok, uid, exp) VALUES (?, ?, ?)").bind(await sha256(tok), uid, now + SESSION_DAYS * 86400000)
  ]);
  return tok;
}
async function authUser(db, request) {
  const m = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") || "");
  if (!m) return null;
  const s = await db.prepare("SELECT uid, exp FROM sessions WHERE tok = ?").bind(await sha256(m[1])).first();
  if (!s || s.exp < Date.now()) return null;
  return await db.prepare("SELECT id, email, name, xp, rev, data_at FROM users WHERE id = ?").bind(s.uid).first();
}
async function tooMany(db, key) {
  const r = await db.prepare("SELECT n, t FROM attempts WHERE k = ?").bind(key).first();
  return !!(r && r.n >= MAX_TRIES && Date.now() - r.t < WINDOW_MS);
}
async function fail(db, key) {
  const r = await db.prepare("SELECT n, t FROM attempts WHERE k = ?").bind(key).first(), now = Date.now();
  const n = r && now - r.t < WINDOW_MS ? r.n + 1 : 1;
  await db.prepare("INSERT INTO attempts (k, n, t) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET n = excluded.n, t = excluded.t").bind(key, n, now).run();
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: "not_configured" }, 503);
  if (!originOk(request)) return json({ error: "origin" }, 403);
  let b;
  try { b = await request.json(); } catch (e) { return json({ error: "bad_request" }, 400); }
  const db = env.DB;
  try {
    await ensure(db);
    const act = String(b.action || "");
    const email = String(b.email || "").trim().toLowerCase();

    if (act === "ping") return json({ ok: true });

    if (act === "register") {
      const name = String(b.name || "").trim().slice(0, 40);
      if (!EMAIL.test(email)) return json({ error: "bad_email" }, 400);
      if (name.length < 2) return json({ error: "bad_name" }, 400);
      if (!HASH.test(String(b.h || ""))) return json({ error: "bad_request" }, 400);
      const salt = rnd(16), id = rnd(12);
      try {
        await db.prepare("INSERT INTO users (id, email, name, salt, pw, created) VALUES (?, ?, ?, ?, ?, ?)").bind(id, email, name, salt, await sha256(salt + b.h), Date.now()).run();
      } catch (e) {
        if (/UNIQUE|constraint/i.test(String(e && e.message))) return json({ error: "exists" }, 409);
        throw e;
      }
      return json({ ok: true, token: await newSession(db, id), user: { name, email } });
    }

    if (act === "login") {
      if (!EMAIL.test(email) || !HASH.test(String(b.h || ""))) return json({ error: "bad_request" }, 400);
      const key = "l:" + email + ":" + (request.headers.get("cf-connecting-ip") || "x");
      if (await tooMany(db, key)) return json({ error: "too_many" }, 429);
      const u = await db.prepare("SELECT id, name, email, salt, pw FROM users WHERE email = ?").bind(email).first();
      if (!u) return json({ error: "no_user" }, 404);
      if (!same(u.pw, await sha256(u.salt + b.h))) { await fail(db, key); return json({ error: "bad_password" }, 401); }
      await db.prepare("DELETE FROM attempts WHERE k = ?").bind(key).run();
      return json({ ok: true, token: await newSession(db, u.id), user: { name: u.name, email: u.email } });
    }

    if (act === "recover") {
      const code = String(b.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!/^[A-HJ-NP-Z2-9]{8}$/.test(code)) return json({ error: "bad_code" }, 400);
      const key = "r:" + (request.headers.get("cf-connecting-ip") || "x");
      if (await tooMany(db, key)) return json({ error: "too_many" }, 429);
      const u = await db.prepare("SELECT id, name, xp FROM users WHERE code = ?").bind(code).first();
      if (!u) { await fail(db, key); return json({ error: "no_code" }, 404); }
      await db.prepare("DELETE FROM attempts WHERE k = ?").bind(key).run();
      return json({ ok: true, token: await newSession(db, u.id), user: { name: u.name }, xp: u.xp });
    }

    const me = await authUser(db, request);
    if (!me) return json({ error: "unauthorized" }, 401);

    if (act === "me") return json({ ok: true, user: { name: me.name, email: me.email }, xp: me.xp, rev: me.rev });

    if (act === "top") {
      const rows = (await db.prepare("SELECT name, xp, av FROM users WHERE xp > 0 ORDER BY xp DESC, created ASC LIMIT 30").all()).results || [];
      const rank = (await db.prepare("SELECT COUNT(*) AS c FROM users WHERE xp > ?").bind(me.xp).first()).c + 1;
      const short = (n) => { const w = String(n).trim().split(/\s+/); return w.length > 1 ? w[w.length - 1] + " " + w[0][0] + "." : w[0]; };
      return json({ ok: true, top: rows.map((r) => ({ n: String(r.name).trim(), xp: r.xp, av: r.av || "" })), me: { rank: rank, xp: me.xp, n: String(me.name).trim(), av: (await db.prepare("SELECT av FROM users WHERE id = ?").bind(me.id).first() || {}).av || "" } });
    }

    if (act === "code") {
      const r = await db.prepare("SELECT code FROM users WHERE id = ?").bind(me.id).first();
      if (r && r.code) return json({ ok: true, code: r.code });
      const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      for (let t = 0; t < 8; t++) {
        const rb = crypto.getRandomValues(new Uint8Array(8));
        const code = [...rb].map((x) => A[x % 32]).join("");
        try { await db.prepare("UPDATE users SET code = ? WHERE id = ? AND code IS NULL").bind(code, me.id).run(); } catch (e) { continue; }
        const c = await db.prepare("SELECT code FROM users WHERE id = ?").bind(me.id).first();
        if (c && c.code) return json({ ok: true, code: c.code });
      }
      return json({ error: "server" }, 500);
    }

    if (act === "rename") {
      const name = String(b.name || "").trim().slice(0, 40);
      if (name.length < 2) return json({ error: "bad_name" }, 400);
      await db.prepare("UPDATE users SET name = ? WHERE id = ?").bind(name, me.id).run();
      return json({ ok: true });
    }

    if (act === "logout") {
      const tok = request.headers.get("authorization").slice(7);
      await db.prepare("DELETE FROM sessions WHERE tok = ?").bind(await sha256(tok)).run();
      return json({ ok: true });
    }

    if (act === "delete") {
      await db.batch([
        db.prepare("DELETE FROM sessions WHERE uid = ?").bind(me.id),
        db.prepare("DELETE FROM users WHERE id = ?").bind(me.id)
      ]);
      return json({ ok: true });
    }

    if (act === "get") {
      const r = await db.prepare("SELECT data, xp, rev, data_at FROM users WHERE id = ?").bind(me.id).first();
      return json({ ok: true, data: r.data || null, xp: r.xp, rev: r.rev, at: r.data_at });
    }

    if (act === "put") {
      const data = typeof b.data === "string" ? b.data : "";
      if (!data || data.length > MAX_DATA) return json({ error: "bad_data" }, 400);
      const xp = Math.max(0, Math.min(1e9, parseInt(b.xp, 10) || 0));
      // không cho bản có ít EXP hơn đè lên bản đang lưu, trừ khi người dùng chủ động (force)
      if (!b.force && xp < me.xp) return json({ error: "stale", xp: me.xp, rev: me.rev }, 409);
      const rev = me.rev + 1;
      let av = "";
      try {
        const a = JSON.parse(JSON.parse(data).data.ielts_avatar);
        const pick = a && a.t !== "none" ? (String(a.src || "").length <= 14000 ? a.src : a.thumb) : ""; if (pick && String(pick).length <= 14000 && /^(i-[a-z0-9_-]+\.webp|data:image\/jpeg;base64,[A-Za-z0-9+/=]+)$/.test(pick)) av = pick;
      } catch (e) {}
      await db.prepare("UPDATE users SET data = ?, xp = ?, rev = ?, data_at = ?, av = ? WHERE id = ?").bind(data, xp, rev, Date.now(), av, me.id).run();
      return json({ ok: true, rev });
    }

    return json({ error: "bad_request" }, 400);
  } catch (e) {
    return json({ error: "server" }, 500);
  }
}

export function onRequest() { return json({ error: "method" }, 405); }
