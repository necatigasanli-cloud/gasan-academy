// GASAN ACADEMY API (Cloudflare Worker + D1)
const SCHEMA = [
`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, surname TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, nkey TEXT)`,
`CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER, role TEXT NOT NULL, exp INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS exams(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT DEFAULT '', subject TEXT DEFAULT '', duration_min INTEGER NOT NULL DEFAULT 30, pass_percent INTEGER NOT NULL DEFAULT 50, start_at INTEGER, end_at INTEGER, attempts_limit INTEGER NOT NULL DEFAULT 1, audience TEXT NOT NULL DEFAULT 'both', status TEXT NOT NULL DEFAULT 'draft', results_mode TEXT NOT NULL DEFAULT 'instant', created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS questions(id INTEGER PRIMARY KEY AUTOINCREMENT, exam_id INTEGER NOT NULL, type TEXT NOT NULL, text TEXT NOT NULL, image_url TEXT DEFAULT '', options TEXT NOT NULL DEFAULT '[]', correct TEXT NOT NULL DEFAULT '[]', points REAL NOT NULL DEFAULT 1, pos INTEGER NOT NULL DEFAULT 0)`,
`CREATE INDEX IF NOT EXISTS q_exam ON questions(exam_id)`,
`CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY AUTOINCREMENT, exam_id INTEGER NOT NULL, user_id INTEGER NOT NULL, started_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, submitted_at INTEGER, score REAL DEFAULT 0, max_score REAL DEFAULT 0, status TEXT NOT NULL DEFAULT 'in_progress', published INTEGER NOT NULL DEFAULT 0)`,
`CREATE INDEX IF NOT EXISTS a_user ON attempts(user_id)`,
`CREATE INDEX IF NOT EXISTS a_exam ON attempts(exam_id)`,
`CREATE TABLE IF NOT EXISTS answers(attempt_id INTEGER NOT NULL, question_id INTEGER NOT NULL, answer TEXT NOT NULL DEFAULT 'null', points REAL, feedback TEXT DEFAULT '', PRIMARY KEY(attempt_id, question_id))`,
`CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT DEFAULT '')`,
`CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, from_admin INTEGER NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0)`,
`CREATE INDEX IF NOT EXISTS m_user ON messages(user_id)`,
`CREATE TABLE IF NOT EXISTS requests(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, surname TEXT NOT NULL, contact TEXT DEFAULT '', text TEXT DEFAULT '', at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0)`,
`CREATE TABLE IF NOT EXISTS fails(ip TEXT NOT NULL, at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS rooms(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, owner_id INTEGER NOT NULL, title TEXT NOT NULL, live INTEGER NOT NULL DEFAULT 0, img_ver INTEGER NOT NULL DEFAULT 0, image TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS room_members(room_id INTEGER NOT NULL, user_id INTEGER NOT NULL, last_seen INTEGER NOT NULL DEFAULT 0, in_call INTEGER NOT NULL DEFAULT 0, call_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(room_id,user_id))`,
`CREATE TABLE IF NOT EXISTS signals(id INTEGER PRIMARY KEY AUTOINCREMENT, room_id INTEGER NOT NULL, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL)`,
`CREATE INDEX IF NOT EXISTS sg_to ON signals(room_id,to_id)`,
`CREATE TABLE IF NOT EXISTS room_shares(id INTEGER PRIMARY KEY AUTOINCREMENT, room_id INTEGER NOT NULL, user_id INTEGER NOT NULL, image TEXT NOT NULL, at INTEGER NOT NULL)`,
];
let ready = false;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS", "Access-Control-Max-Age": "86400" };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS } });
const E = (m, s = 400) => J({ error: m }, s);
const now = () => Date.now();
const AL = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function rnd(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return a; }
function mkCode() { const a = rnd(8); let s = ""; for (const b of a) s += AL[b % AL.length]; return "GA-" + s.slice(0, 4) + "-" + s.slice(4); }
const nk = (n, s) => (n + "|" + s).toLocaleLowerCase("az").replace(/\s+/g, " ");
function mkToken() { return [...rnd(32)].map(b => b.toString(16).padStart(2, "0")).join(""); }
const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
function safeEq(a, b) { a = String(a); b = String(b); let r = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) r |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return r === 0; }
async function log(env, actor, action, detail) { await env.DB.prepare("INSERT INTO logs(at,actor,action,detail) VALUES(?,?,?,?)").bind(now(), actor, action, clean(detail, 300)).run(); }
async function tooMany(env, ip) { await env.DB.prepare("DELETE FROM fails WHERE at<?").bind(now() - 600000).run(); const r = await env.DB.prepare("SELECT COUNT(*) c FROM fails WHERE ip=?").bind(ip).first(); return r.c >= 10; }
async function addFail(env, ip) { await env.DB.prepare("INSERT INTO fails(ip,at) VALUES(?,?)").bind(ip, now()).run(); }
async function auth(req, env) {
  const h = req.headers.get("Authorization") || ""; const t = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!t) return null;
  const s = await env.DB.prepare("SELECT * FROM sessions WHERE token=? AND exp>?").bind(t, now()).first();
  if (!s) return null;
  if (s.role === "admin") return { role: "admin", id: 0, name: "Administrator" };
  const u = await env.DB.prepare("SELECT id,name,surname,role,active FROM users WHERE id=?").bind(s.user_id).first();
  if (!u || !u.active) return null;
  return u;
}
async function body(req) { try { return await req.json(); } catch (e) { return {}; } }
function qPublic(q) { return { id: q.id, type: q.type, text: q.text, image_url: q.image_url, options: JSON.parse(q.options), points: q.points }; }

// ---- yoxlama ----
function gradeAuto(q, ans) {
  if (q.type === "open") return null;
  const c = JSON.parse(q.correct); let a = ans;
  if (a == null) return 0;
  if (q.type === "single" || q.type === "tf") return (Array.isArray(a) ? a[0] : a) === c[0] ? q.points : 0;
  if (q.type === "multi") { if (!Array.isArray(a)) return 0; const x = [...new Set(a)].sort().join(","), y = [...c].sort().join(","); return x === y ? q.points : 0; }
  return 0;
}
async function finalize(env, at) {
  if (at.status !== "in_progress") return at;
  const qs = (await env.DB.prepare("SELECT * FROM questions WHERE exam_id=?").bind(at.exam_id).all()).results;
  const ans = (await env.DB.prepare("SELECT * FROM answers WHERE attempt_id=?").bind(at.id).all()).results;
  const map = {}; ans.forEach(a => map[a.question_id] = a);
  let score = 0, max = 0, open = false; const st = [];
  for (const q of qs) {
    max += q.points; const a = map[q.id]; const val = a ? JSON.parse(a.answer) : null;
    const g = gradeAuto(q, val);
    if (g === null) { if (val != null && String(val).trim() !== "") open = true; else st.push(env.DB.prepare("INSERT OR REPLACE INTO answers(attempt_id,question_id,answer,points,feedback) VALUES(?,?,?,?,?)").bind(at.id, q.id, "null", 0, "")); }
    else { score += g; st.push(env.DB.prepare("INSERT OR REPLACE INTO answers(attempt_id,question_id,answer,points,feedback) VALUES(?,?,?,?,?)").bind(at.id, q.id, a ? a.answer : "null", g, "")); }
  }
  const ex = await env.DB.prepare("SELECT results_mode FROM exams WHERE id=?").bind(at.exam_id).first();
  const status = open ? "pending_grading" : "graded";
  const pub = (!open && ex && ex.results_mode === "instant") ? 1 : 0;
  const r = await env.DB.prepare("UPDATE attempts SET status=?,submitted_at=?,score=?,max_score=?,published=? WHERE id=? AND status='in_progress'").bind(status, Math.min(now(), at.ends_at), score, max, pub, at.id).run();
  if (r.meta && r.meta.changes === 0) return await env.DB.prepare("SELECT * FROM attempts WHERE id=?").bind(at.id).first();
  if (st.length) await env.DB.batch(st);
  return await env.DB.prepare("SELECT * FROM attempts WHERE id=?").bind(at.id).first();
}
async function recalc(env, attemptId) {
  const at = await env.DB.prepare("SELECT * FROM attempts WHERE id=?").bind(attemptId).first();
  const qs = (await env.DB.prepare("SELECT id,type FROM questions WHERE exam_id=?").bind(at.exam_id).all()).results;
  const ans = (await env.DB.prepare("SELECT * FROM answers WHERE attempt_id=?").bind(attemptId).all()).results;
  const m = {}; ans.forEach(a => m[a.question_id] = a);
  let score = 0, pend = false;
  for (const q of qs) { const a = m[q.id]; if (a && a.points != null) score += a.points; else if (q.type === "open" && a && a.answer !== "null") pend = true; }
  return { score, pend };
}
function resultView(at, ex) {
  const pct = at.max_score ? Math.round(at.score / at.max_score * 1000) / 10 : 0;
  return { id: at.id, exam_id: at.exam_id, exam_title: ex ? ex.title : "", status: at.status, published: !!at.published, submitted_at: at.submitted_at, started_at: at.started_at,
    ...(at.published ? { score: at.score, max_score: at.max_score, percent: pct, passed: ex ? pct >= ex.pass_percent : null, pass_percent: ex ? ex.pass_percent : null } : {}) };
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (!env.DB) return E("Verilənlər bazası qoşulmayıb", 500);
    try {
      if (!ready) { await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s))); ready = true; }
      const url = new URL(req.url), p = url.pathname.replace(/\/+$/, ""), m = req.method;
      const ip = req.headers.get("CF-Connecting-IP") || "x";
      if (p === "" || p === "/") return J({ ok: true, name: "GASAN ACADEMY API" });

      // ---- ictimai ----
      if (p === "/api/register" && m === "POST") {
        const b = await body(req); const name = clean(b.name, 40), surname = clean(b.surname, 40), role = b.role === "teacher" ? "teacher" : "student";
        if (name.length < 2 || surname.length < 2) return E("Ad və soyadı düzgün yazın.");
        if (await tooMany(env, ip)) return E("Çox cəhd edildi. Bir az sonra yenidən yoxlayın.", 429);
        const dup = await env.DB.prepare("SELECT id FROM users WHERE nkey=?").bind(nk(name, surname)).first();
        if (dup) { await addFail(env, ip); return E("Bu ad və soyad artıq qeydiyyatdadır. Kodunuzu itirmisinizsə, administratorla əlaqə saxlayın."); }
        let code = mkCode();
        for (let i = 0; i < 5; i++) { const x = await env.DB.prepare("SELECT id FROM users WHERE code=?").bind(code).first(); if (!x) break; code = mkCode(); }
        await env.DB.prepare("INSERT INTO users(code,name,surname,role,active,created_at,nkey) VALUES(?,?,?,?,1,?,?)").bind(code, name, surname, role, now(), nk(name, surname)).run();
        await addFail(env, ip); // qeydiyyat sürətini də məhdudlaşdır
        return J({ code, name, surname, role });
      }
      if (p === "/api/forgot" && m === "POST") {
        const b = await body(req); const name = clean(b.name, 40), surname = clean(b.surname, 40), contact = clean(b.contact, 80), text = clean(b.text, 500);
        if (name.length < 2 || surname.length < 2) return E("Ad və soyadı yazın.");
        if (contact.length < 5) return E("Sizinlə əlaqə üçün telefon nömrəsi və ya e-poçt yazın.");
        if (await tooMany(env, ip)) return E("Çox cəhd edildi. Bir az sonra yenidən yoxlayın.", 429);
        await addFail(env, ip);
        await env.DB.prepare("INSERT INTO requests(name,surname,contact,text,at) VALUES(?,?,?,?,?)").bind(name, surname, contact, text, now()).run();
        return J({ ok: true });
      }
      if (p === "/api/login" && m === "POST") {
        const b = await body(req); const code = clean(b.code, 30).toUpperCase().replace(/\s+/g, "");
        if (await tooMany(env, ip)) return E("Çox səhv cəhd. 10 dəqiqə sonra yenidən yoxlayın.", 429);
        const u = await env.DB.prepare("SELECT id,name,surname,role,active FROM users WHERE code=?").bind(code.startsWith("GA-") ? code : "GA-" + code).first();
        if (!u) { await addFail(env, ip); return E("Kod yanlışdır."); }
        if (!u.active) return E("Hesab dayandırılıb. Administratorla əlaqə saxlayın.", 403);
        const t = mkToken(); await env.DB.prepare("INSERT INTO sessions(token,user_id,role,exp) VALUES(?,?,?,?)").bind(t, u.id, u.role, now() + 7 * 864e5).run();
        return J({ token: t, user: { name: u.name, surname: u.surname, role: u.role } });
      }
      if (p === "/api/admin/login" && m === "POST") {
        if (!env.ADMIN_PASSWORD) return E("Administrator şifrəsi quraşdırılmayıb.", 500);
        if (await tooMany(env, ip)) return E("Çox səhv cəhd. 10 dəqiqə sonra yenidən yoxlayın.", 429);
        const b = await body(req);
        if (!safeEq(b.password || "", env.ADMIN_PASSWORD)) { await addFail(env, ip); return E("Şifrə yanlışdır.", 401); }
        const t = mkToken(); await env.DB.prepare("INSERT INTO sessions(token,user_id,role,exp) VALUES(?,?,?,?)").bind(t, null, "admin", now() + 12 * 3600e3).run();
        await log(env, "admin", "login", ""); return J({ token: t, user: { name: "Administrator", surname: "", role: "admin" } });
      }

      const me = await auth(req, env);
      if (!me) return E("Giriş tələb olunur.", 401);
      if (p === "/api/me") return J({ user: me });
      if (p === "/api/logout" && m === "POST") { const h = req.headers.get("Authorization").slice(7); await env.DB.prepare("DELETE FROM sessions WHERE token=?").bind(h).run(); return J({ ok: true }); }

      // ================= ADMIN =================
      if (p.startsWith("/api/admin/")) {
        if (me.role !== "admin") return E("İcazə yoxdur.", 403);
        const seg = p.split("/").slice(3); const b = ["POST", "PUT", "PATCH"].includes(m) ? await body(req) : {};
        if (seg[0] === "stats") {
          const c = async (q) => (await env.DB.prepare(q).first()).c;
          return J({ users: await c("SELECT COUNT(*) c FROM users"), teachers: await c("SELECT COUNT(*) c FROM users WHERE role='teacher'"), students: await c("SELECT COUNT(*) c FROM users WHERE role='student'"),
            exams: await c("SELECT COUNT(*) c FROM exams"), published: await c("SELECT COUNT(*) c FROM exams WHERE status='published'"), attempts: await c("SELECT COUNT(*) c FROM attempts WHERE status!='in_progress'"), pending: await c("SELECT COUNT(*) c FROM attempts WHERE status='pending_grading'"),
            unread: await c("SELECT COUNT(*) c FROM messages WHERE from_admin=0 AND seen=0"), requests: await c("SELECT COUNT(*) c FROM requests WHERE done=0"),
            logs: (await env.DB.prepare("SELECT at,action,detail FROM logs ORDER BY id DESC LIMIT 8").all()).results });
        }
        if (seg[0] === "users") {
          if (!seg[1] && m === "GET") return J({ users: (await env.DB.prepare("SELECT id,code,name,surname,role,active,created_at FROM users ORDER BY id DESC LIMIT 500").all()).results });
          if (!seg[1] && m === "POST") {
            const name = clean(b.name, 40), surname = clean(b.surname, 40), role = ["teacher", "student"].includes(b.role) ? b.role : "student";
            if (name.length < 2 || surname.length < 2) return E("Ad və soyadı yazın.");
            const code = mkCode(); await env.DB.prepare("INSERT INTO users(code,name,surname,role,active,created_at,nkey) VALUES(?,?,?,?,1,?,?)").bind(code, name, surname, role, now(), nk(name, surname)).run();
            await log(env, "admin", "user.create", name + " " + surname); return J({ code });
          }
          const id = +seg[1];
          if (m === "PATCH") {
            if (b.active != null) await env.DB.prepare("UPDATE users SET active=? WHERE id=?").bind(b.active ? 1 : 0, id).run();
            if (b.role && ["teacher", "student"].includes(b.role)) await env.DB.prepare("UPDATE users SET role=? WHERE id=?").bind(b.role, id).run();
            let code = null; if (b.newcode) { code = mkCode(); await env.DB.prepare("UPDATE users SET code=? WHERE id=?").bind(code, id).run(); await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(id).run(); }
            if (b.active === false || b.active === 0) await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(id).run();
            await log(env, "admin", "user.update", "#" + id); return J({ ok: true, code });
          }
          if (m === "DELETE") {
            await env.DB.prepare("DELETE FROM answers WHERE attempt_id IN (SELECT id FROM attempts WHERE user_id=?)").bind(id).run();
            await env.DB.prepare("DELETE FROM attempts WHERE user_id=?").bind(id).run(); await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(id).run(); await env.DB.prepare("DELETE FROM users WHERE id=?").bind(id).run();
            await log(env, "admin", "user.delete", "#" + id); return J({ ok: true });
          }
        }
        if (seg[0] === "exams") {
          const fields = (x) => ({ title: clean(x.title, 120), description: clean(x.description, 1000), subject: clean(x.subject, 60), duration: Math.max(1, Math.min(600, +x.duration_min || 30)), pass: Math.max(0, Math.min(100, +x.pass_percent || 50)),
            start: x.start_at ? +x.start_at : null, end: x.end_at ? +x.end_at : null, lim: Math.max(1, Math.min(20, +x.attempts_limit || 1)), aud: ["teacher", "student", "both"].includes(x.audience) ? x.audience : "both", st: ["draft", "published", "closed"].includes(x.status) ? x.status : "draft", rm: x.results_mode === "manual" ? "manual" : "instant" });
          if (!seg[1] && m === "GET") return J({ exams: (await env.DB.prepare("SELECT e.*, (SELECT COUNT(*) FROM questions q WHERE q.exam_id=e.id) qn, (SELECT COALESCE(SUM(points),0) FROM questions q WHERE q.exam_id=e.id) pts FROM exams e ORDER BY id DESC").all()).results });
          if (!seg[1] && m === "POST") { const f = fields(b); if (!f.title) return E("Başlıq yazın.");
            const r = await env.DB.prepare("INSERT INTO exams(title,description,subject,duration_min,pass_percent,start_at,end_at,attempts_limit,audience,status,results_mode,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(f.title, f.description, f.subject, f.duration, f.pass, f.start, f.end, f.lim, f.aud, "draft", f.rm, now()).run();
            await log(env, "admin", "exam.create", f.title); return J({ id: r.meta.last_row_id }); }
          const id = +seg[1];
          if (seg[2] === "questions") {
            if (m === "GET") return J({ questions: (await env.DB.prepare("SELECT * FROM questions WHERE exam_id=? ORDER BY pos,id").bind(id).all()).results.map(q => ({ ...q, options: JSON.parse(q.options), correct: JSON.parse(q.correct) })) });
            if (m === "POST") {
              const type = ["single", "multi", "tf", "open"].includes(b.type) ? b.type : "single"; const text = clean(b.text, 2000); if (!text) return E("Sual mətnini yazın.");
              let opts = type === "tf" ? ["Doğru", "Yanlış"] : (Array.isArray(b.options) ? b.options.map(o => clean(o, 300)).filter(Boolean).slice(0, 10) : []);
              let cor = Array.isArray(b.correct) ? b.correct.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < opts.length) : [];
              if (type !== "open") { if (opts.length < 2) return E("Ən azı 2 variant yazın."); if (!cor.length) return E("Düzgün cavabı seçin."); if (type !== "multi") cor = cor.slice(0, 1); } else { opts = []; cor = []; }
              const img = /^https:\/\//.test(b.image_url || "") ? clean(b.image_url, 500) : "";
              const pos = ((await env.DB.prepare("SELECT COALESCE(MAX(pos),0) p FROM questions WHERE exam_id=?").bind(id).first()).p) + 1;
              if (b.id) { await env.DB.prepare("UPDATE questions SET type=?,text=?,image_url=?,options=?,correct=?,points=? WHERE id=? AND exam_id=?").bind(type, text, img, JSON.stringify(opts), JSON.stringify(cor), Math.max(0.5, +b.points || 1), +b.id, id).run(); }
              else await env.DB.prepare("INSERT INTO questions(exam_id,type,text,image_url,options,correct,points,pos) VALUES(?,?,?,?,?,?,?,?)").bind(id, type, text, img, JSON.stringify(opts), JSON.stringify(cor), Math.max(0.5, +b.points || 1), pos).run();
              await log(env, "admin", "question.save", "exam#" + id); return J({ ok: true });
            }
            if (m === "DELETE") { await env.DB.prepare("DELETE FROM questions WHERE id=? AND exam_id=?").bind(+url.searchParams.get("qid"), id).run(); return J({ ok: true }); }
          }
          if (seg[2] === "attempts" && m === "GET") return J({ attempts: (await env.DB.prepare("SELECT a.id,a.status,a.score,a.max_score,a.published,a.submitted_at,u.name,u.surname,u.role FROM attempts a JOIN users u ON u.id=a.user_id WHERE a.exam_id=? AND a.status!='in_progress' ORDER BY a.id DESC").bind(id).all()).results });
          if (m === "PUT") { const f = fields(b); if (!f.title) return E("Başlıq yazın.");
            if (f.st === "published") { const n = (await env.DB.prepare("SELECT COUNT(*) c FROM questions WHERE exam_id=?").bind(id).first()).c; if (!n) return E("Dərc etmək üçün ən azı 1 sual əlavə edin."); }
            await env.DB.prepare("UPDATE exams SET title=?,description=?,subject=?,duration_min=?,pass_percent=?,start_at=?,end_at=?,attempts_limit=?,audience=?,status=?,results_mode=? WHERE id=?").bind(f.title, f.description, f.subject, f.duration, f.pass, f.start, f.end, f.lim, f.aud, f.st, f.rm, id).run();
            await log(env, "admin", "exam.update", f.title + " [" + f.st + "]"); return J({ ok: true }); }
          if (m === "DELETE") { await env.DB.prepare("DELETE FROM answers WHERE attempt_id IN (SELECT id FROM attempts WHERE exam_id=?)").bind(id).run(); await env.DB.prepare("DELETE FROM attempts WHERE exam_id=?").bind(id).run(); await env.DB.prepare("DELETE FROM questions WHERE exam_id=?").bind(id).run(); await env.DB.prepare("DELETE FROM exams WHERE id=?").bind(id).run(); await log(env, "admin", "exam.delete", "#" + id); return J({ ok: true }); }
        }
        if (seg[0] === "attempts" && seg[1]) {
          const id = +seg[1];
          if (m === "GET") {
            const at = await env.DB.prepare("SELECT a.*,u.name,u.surname FROM attempts a JOIN users u ON u.id=a.user_id WHERE a.id=?").bind(id).first(); if (!at) return E("Tapılmadı.", 404);
            const qs = (await env.DB.prepare("SELECT * FROM questions WHERE exam_id=? ORDER BY pos,id").bind(at.exam_id).all()).results;
            const an = (await env.DB.prepare("SELECT * FROM answers WHERE attempt_id=?").bind(id).all()).results; const mm = {}; an.forEach(a => mm[a.question_id] = a);
            return J({ attempt: at, items: qs.map(q => ({ id: q.id, type: q.type, text: q.text, points: q.points, options: JSON.parse(q.options), correct: JSON.parse(q.correct), answer: mm[q.id] ? JSON.parse(mm[q.id].answer) : null, got: mm[q.id] ? mm[q.id].points : null, feedback: mm[q.id] ? mm[q.id].feedback : "" })) });
          }
          if (m === "POST" && seg[2] === "grade") {
            const at = await env.DB.prepare("SELECT * FROM attempts WHERE id=?").bind(id).first(); if (!at || at.status === "in_progress") return E("İmtahan hələ bitməyib.");
            for (const g of (b.grades || [])) { const q = await env.DB.prepare("SELECT points,type FROM questions WHERE id=? AND exam_id=?").bind(+g.qid, at.exam_id).first(); if (!q || q.type !== "open") continue;
              const pts = Math.max(0, Math.min(q.points, +g.points || 0)); await env.DB.prepare("UPDATE answers SET points=?,feedback=? WHERE attempt_id=? AND question_id=?").bind(pts, clean(g.feedback, 500), id, +g.qid).run(); }
            const r = await recalc(env, id); await env.DB.prepare("UPDATE attempts SET score=?,status=? WHERE id=?").bind(r.score, r.pend ? "pending_grading" : "graded", id).run();
            await log(env, "admin", "attempt.grade", "#" + id); return J({ ok: true, score: r.score, pending: r.pend });
          }
          if (m === "POST" && seg[2] === "publish") { await env.DB.prepare("UPDATE attempts SET published=? WHERE id=? AND status!='in_progress' AND status!='pending_grading'").bind(b.published === false ? 0 : 1, id).run(); await log(env, "admin", "attempt.publish", "#" + id); return J({ ok: true }); }
        }
        if (seg[0] === "publish-exam" && m === "POST") { await env.DB.prepare("UPDATE attempts SET published=1 WHERE exam_id=? AND status='graded'").bind(+seg[1]).run(); await log(env, "admin", "exam.publish_results", "#" + seg[1]); return J({ ok: true }); }
        if (seg[0] === "chats") {
          if (!seg[1]) return J({ chats: (await env.DB.prepare("SELECT u.id,u.name,u.surname,u.role,(SELECT text FROM messages WHERE user_id=u.id ORDER BY id DESC LIMIT 1) last,(SELECT at FROM messages WHERE user_id=u.id ORDER BY id DESC LIMIT 1) last_at,(SELECT COUNT(*) FROM messages WHERE user_id=u.id AND from_admin=0 AND seen=0) unread FROM users u WHERE EXISTS(SELECT 1 FROM messages WHERE user_id=u.id) ORDER BY last_at DESC").all()).results });
          const uid = +seg[1];
          if (m === "GET") { await env.DB.prepare("UPDATE messages SET seen=1 WHERE user_id=? AND from_admin=0").bind(uid).run(); return J({ messages: (await env.DB.prepare("SELECT id,from_admin,text,at FROM messages WHERE user_id=? ORDER BY id").bind(uid).all()).results }); }
          if (m === "POST") { const t = clean(b.text, 1000); if (!t) return E("Mesaj yazın."); const u = await env.DB.prepare("SELECT id FROM users WHERE id=?").bind(uid).first(); if (!u) return E("İstifadəçi tapılmadı.", 404); await env.DB.prepare("INSERT INTO messages(user_id,from_admin,text,at,seen) VALUES(?,1,?,?,0)").bind(uid, t, now()).run(); return J({ ok: true }); }
        }
        if (seg[0] === "requests") {
          if (m === "GET") { const rows = (await env.DB.prepare("SELECT * FROM requests ORDER BY done,id DESC LIMIT 100").all()).results; for (const r of rows) { const u = await env.DB.prepare("SELECT id,role,active FROM users WHERE nkey=?").bind(nk(r.name, r.surname)).first(); r.user_id = u ? u.id : null; r.role = u ? u.role : null; } return J({ requests: rows }); }
          if (m === "POST" && seg[1]) { const r = await env.DB.prepare("SELECT * FROM requests WHERE id=?").bind(+seg[1]).first(); if (!r) return E("Tapılmadı.", 404); let code = null;
            if (b.newcode) { const u = await env.DB.prepare("SELECT id FROM users WHERE nkey=?").bind(nk(r.name, r.surname)).first(); if (!u) return E("Bu ad və soyadla istifadəçi tapılmadı."); code = mkCode(); await env.DB.prepare("UPDATE users SET code=? WHERE id=?").bind(code, u.id).run(); await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(u.id).run(); await log(env, "admin", "request.newcode", r.name + " " + r.surname); }
            await env.DB.prepare("UPDATE requests SET done=1 WHERE id=?").bind(r.id).run(); return J({ ok: true, code }); }
          if (m === "DELETE" && seg[1]) { await env.DB.prepare("DELETE FROM requests WHERE id=?").bind(+seg[1]).run(); return J({ ok: true }); }
        }
        if (seg[0] === "logs") return J({ logs: (await env.DB.prepare("SELECT at,actor,action,detail FROM logs ORDER BY id DESC LIMIT 100").all()).results });
        return E("Tapılmadı.", 404);
      }

      // ================= İSTİFADƏÇİ =================
      if (me.role === "admin") return E("Bu bölmə istifadəçilər üçündür.", 403);
      if (p === "/api/exams" && m === "GET") {
        const t = now();
        const rows = (await env.DB.prepare("SELECT e.id,e.title,e.description,e.subject,e.duration_min,e.pass_percent,e.start_at,e.end_at,e.attempts_limit,e.audience,(SELECT COUNT(*) FROM questions q WHERE q.exam_id=e.id) qn, (SELECT COUNT(*) FROM attempts a WHERE a.exam_id=e.id AND a.user_id=?) used, (SELECT id FROM attempts a WHERE a.exam_id=e.id AND a.user_id=? AND a.status='in_progress' AND a.ends_at>? LIMIT 1) running FROM exams e WHERE e.status='published' AND (e.audience='both' OR e.audience=?) ORDER BY e.id DESC").bind(me.id, me.id, t, me.role).all()).results;
        return J({ now: t, exams: rows.map(r => ({ ...r, state: r.start_at && t < r.start_at ? "soon" : (r.end_at && t > r.end_at ? "ended" : "open") })) });
      }
      let mt;
      if ((mt = p.match(/^\/api\/exams\/(\d+)\/start$/)) && m === "POST") {
        const ex = await env.DB.prepare("SELECT * FROM exams WHERE id=? AND status='published'").bind(+mt[1]).first(); const t = now();
        if (!ex || !(ex.audience === "both" || ex.audience === me.role)) return E("İmtahan tapılmadı.", 404);
        if (ex.start_at && t < ex.start_at) return E("İmtahan hələ başlamayıb."); if (ex.end_at && t > ex.end_at) return E("İmtahanın vaxtı bitib.");
        let at = await env.DB.prepare("SELECT * FROM attempts WHERE exam_id=? AND user_id=? AND status='in_progress'").bind(ex.id, me.id).first();
        if (at && at.ends_at <= t) { await finalize(env, at); at = null; }
        if (!at) {
          const used = (await env.DB.prepare("SELECT COUNT(*) c FROM attempts WHERE exam_id=? AND user_id=?").bind(ex.id, me.id).first()).c;
          if (used >= ex.attempts_limit) return E("Cəhd limiti bitib.");
          const qn = (await env.DB.prepare("SELECT COUNT(*) c FROM questions WHERE exam_id=?").bind(ex.id).first()).c; if (!qn) return E("İmtahanda sual yoxdur.");
          const ends = Math.min(t + ex.duration_min * 60000, ex.end_at || Infinity);
          const r = await env.DB.prepare("INSERT INTO attempts(exam_id,user_id,started_at,ends_at,status) VALUES(?,?,?,?,'in_progress')").bind(ex.id, me.id, t, ends).run();
          at = await env.DB.prepare("SELECT * FROM attempts WHERE id=?").bind(r.meta.last_row_id).first();
        }
        const qs = (await env.DB.prepare("SELECT * FROM questions WHERE exam_id=? ORDER BY pos,id").bind(ex.id).all()).results.map(qPublic);
        const an = (await env.DB.prepare("SELECT question_id,answer FROM answers WHERE attempt_id=?").bind(at.id).all()).results; const saved = {}; an.forEach(a => saved[a.question_id] = JSON.parse(a.answer));
        return J({ attempt_id: at.id, title: ex.title, ends_at: at.ends_at, now: t, questions: qs, saved });
      }
      if ((mt = p.match(/^\/api\/attempts\/(\d+)\/(answer|submit)$/)) && m === "POST") {
        const at = await env.DB.prepare("SELECT * FROM attempts WHERE id=? AND user_id=?").bind(+mt[1], me.id).first(); if (!at) return E("Tapılmadı.", 404);
        if (mt[2] === "answer") {
          if (at.status !== "in_progress" || now() > at.ends_at + 3000) return E("İmtahan bitib.", 409);
          const b = await body(req); const q = await env.DB.prepare("SELECT id,type,options FROM questions WHERE id=? AND exam_id=?").bind(+b.qid, at.exam_id).first(); if (!q) return E("Sual tapılmadı.");
          let a = b.answer; const n = JSON.parse(q.options).length;
          if (q.type === "open") a = a == null ? null : clean(a, 5000);
          else if (q.type === "multi") a = Array.isArray(a) ? [...new Set(a.map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < n))] : null;
          else a = Number.isInteger(+a) && a !== null && a !== "" && +a >= 0 && +a < n ? +a : null;
          await env.DB.prepare("INSERT OR REPLACE INTO answers(attempt_id,question_id,answer,points,feedback) VALUES(?,?,?,NULL,'')").bind(at.id, q.id, JSON.stringify(a)).run(); return J({ ok: true });
        }
        const done = await finalize(env, at); const ex = await env.DB.prepare("SELECT title,pass_percent FROM exams WHERE id=?").bind(at.exam_id).first(); return J({ result: resultView(done, ex) });
      }
      if (p === "/api/chat" && m === "GET") { await env.DB.prepare("UPDATE messages SET seen=1 WHERE user_id=? AND from_admin=1").bind(me.id).run(); return J({ messages: (await env.DB.prepare("SELECT id,from_admin,text,at FROM messages WHERE user_id=? ORDER BY id").bind(me.id).all()).results }); }
      if (p === "/api/chat/unread" && m === "GET") return J({ n: (await env.DB.prepare("SELECT COUNT(*) c FROM messages WHERE user_id=? AND from_admin=1 AND seen=0").bind(me.id).first()).c });
      if (p === "/api/chat" && m === "POST") { const b = await body(req); const t = clean(b.text, 1000); if (!t) return E("Mesaj yazın.");
        const c = (await env.DB.prepare("SELECT COUNT(*) c FROM messages WHERE user_id=? AND from_admin=0 AND at>?").bind(me.id, now() - 60000).first()).c; if (c >= 10) return E("Çox tez göndərirsiniz. Bir az gözləyin.", 429);
        await env.DB.prepare("INSERT INTO messages(user_id,from_admin,text,at,seen) VALUES(?,0,?,?,0)").bind(me.id, t, now()).run(); return J({ ok: true }); }
      // ---- dərs otaqları ----
      if (p === "/api/rooms" && m === "GET") {
        const rows = (await env.DB.prepare("SELECT r.id,r.code,r.title,r.live,r.owner_id,u.name||' '||u.surname AS owner FROM rooms r JOIN room_members rm ON rm.room_id=r.id AND rm.user_id=? JOIN users u ON u.id=r.owner_id ORDER BY r.live DESC, r.id DESC").bind(me.id).all()).results;
        return J({ rooms: rows.map(r => ({ ...r, mine: r.owner_id === me.id })) });
      }
      if (p === "/api/rooms" && m === "POST") {
        const b = await body(req); const title = clean(b.title, 80); if (title.length < 2) return E("Dərsin adını yazın.");
        const cnt = (await env.DB.prepare("SELECT COUNT(*) c FROM rooms WHERE owner_id=?").bind(me.id).first()).c; if (cnt >= 30) return E("Otaq limiti dolub. Köhnə otaqları silin.");
        let code = ""; for (let i = 0; i < 6; i++) { const a = rnd(6); code = [...a].map(x => AL[x % AL.length]).join(""); if (!(await env.DB.prepare("SELECT id FROM rooms WHERE code=?").bind(code).first())) break; }
        const r = await env.DB.prepare("INSERT INTO rooms(code,owner_id,title,created_at) VALUES(?,?,?,?)").bind(code, me.id, title, now()).run();
        await env.DB.prepare("INSERT INTO room_members(room_id,user_id,last_seen) VALUES(?,?,?)").bind(r.meta.last_row_id, me.id, now()).run();
        return J({ id: r.meta.last_row_id, code });
      }
      if (p === "/api/rooms/join" && m === "POST") {
        const b = await body(req); const code = clean(b.code, 12).toUpperCase().replace(/[\s-]+/g, "");
        if (await tooMany(env, ip)) return E("Çox cəhd edildi. Bir az sonra yenidən yoxlayın.", 429);
        const r = await env.DB.prepare("SELECT id,title FROM rooms WHERE code=?").bind(code).first();
        if (!r) { await addFail(env, ip); return E("Otaq tapılmadı. Kodu yoxlayın."); }
        await env.DB.prepare("INSERT OR IGNORE INTO room_members(room_id,user_id,last_seen) VALUES(?,?,?)").bind(r.id, me.id, now()).run();
        return J({ id: r.id, title: r.title });
      }
      let rm;
      if ((rm = p.match(/^\/api\/rooms\/(\d+)(?:\/(\w+))?$/))) {
        const rid = +rm[1], act = rm[2] || "";
        const room = await env.DB.prepare("SELECT * FROM rooms WHERE id=?").bind(rid).first();
        const mem = room && await env.DB.prepare("SELECT * FROM room_members WHERE room_id=? AND user_id=?").bind(rid, me.id).first();
        if (!room || !mem) return E("Otaq tapılmadı.", 404);
        const owner = room.owner_id === me.id, t = now();
        if (!act && m === "DELETE") {
          if (owner) { for (const q of ["DELETE FROM room_shares WHERE room_id=?", "DELETE FROM signals WHERE room_id=?", "DELETE FROM room_members WHERE room_id=?", "DELETE FROM rooms WHERE id=?"]) await env.DB.prepare(q).bind(rid).run(); }
          else await env.DB.prepare("DELETE FROM room_members WHERE room_id=? AND user_id=?").bind(rid, me.id).run();
          return J({ ok: true });
        }
        if (act === "state" && m === "GET") {
          await env.DB.prepare("UPDATE room_members SET last_seen=? WHERE room_id=? AND user_id=?").bind(t, rid, me.id).run();
          const ps = (await env.DB.prepare("SELECT rm.user_id id,u.name||' '||u.surname name,rm.in_call,rm.call_at FROM room_members rm JOIN users u ON u.id=rm.user_id WHERE rm.room_id=? AND rm.last_seen>?").bind(rid, t - 20000).all()).results;
          const ow = await env.DB.prepare("SELECT name||' '||surname n FROM users WHERE id=?").bind(room.owner_id).first();
          return J({ id: rid, title: room.title, code: room.code, live: !!room.live, owner_id: room.owner_id, owner: ow ? ow.n : "", mine: owner, img_ver: room.img_ver, me: me.id, pending: owner ? (await env.DB.prepare("SELECT COUNT(*) c FROM room_shares WHERE room_id=?").bind(rid).first()).c : 0, peers: ps.map(x => ({ id: x.id, name: x.name, in_call: !!x.in_call && true, call_at: x.call_at })) });
        }
        if (act === "live" && m === "POST") { if (!owner) return E("Yalnız otaq sahibi.", 403); const b = await body(req); await env.DB.prepare("UPDATE rooms SET live=? WHERE id=?").bind(b.on ? 1 : 0, rid).run(); if (!b.on) { await env.DB.prepare("UPDATE room_members SET in_call=0 WHERE room_id=?").bind(rid).run(); await env.DB.prepare("DELETE FROM signals WHERE room_id=?").bind(rid).run(); } return J({ ok: true }); }
        if (act === "image" && m === "GET") return J({ image: room.image, v: room.img_ver });
        if (act === "image" && m === "POST") {
          if (!owner) return E("Yalnız otaq sahibi.", 403); const b = await body(req); const im = String(b.image || "");
          if (im && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(im)) return E("Şəkil formatı düzgün deyil.");
          if (im.length > 700000) return E("Şəkil çox böyükdür.");
          await env.DB.prepare("UPDATE rooms SET image=?, img_ver=img_ver+1 WHERE id=?").bind(im, rid).run(); return J({ ok: true });
        }
        if (act === "share" && m === "POST") {
          if (owner) return E("Otaq sahibi şəkli birbaşa göndərir.", 400); if (!room.live) return E("Dərs hələ başlamayıb.", 409);
          const b = await body(req); const im = String(b.image || "");
          if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(im)) return E("Şəkil formatı düzgün deyil.");
          if (im.length > 700000) return E("Şəkil çox böyükdür.");
          await env.DB.prepare("DELETE FROM room_shares WHERE room_id=? AND user_id=?").bind(rid, me.id).run();
          await env.DB.prepare("INSERT INTO room_shares(room_id,user_id,image,at) VALUES(?,?,?,?)").bind(rid, me.id, im, t).run(); return J({ ok: true });
        }
        if (act === "shares" && m === "GET") {
          if (!owner) return E("Yalnız otaq sahibi.", 403);
          const sid = +url.searchParams.get("sid") || 0;
          if (sid) { const x = await env.DB.prepare("SELECT s.id,s.image,u.name||' '||u.surname name FROM room_shares s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.room_id=?").bind(sid, rid).first(); return x ? J(x) : E("Tapılmadı.", 404); }
          return J({ shares: (await env.DB.prepare("SELECT s.id,u.name||' '||u.surname name,s.at FROM room_shares s JOIN users u ON u.id=s.user_id WHERE s.room_id=? ORDER BY s.id").bind(rid).all()).results });
        }
        if (act === "decide" && m === "POST") {
          if (!owner) return E("Yalnız otaq sahibi.", 403); const b = await body(req);
          const x = await env.DB.prepare("SELECT id,image FROM room_shares WHERE id=? AND room_id=?").bind(+b.sid, rid).first(); if (!x) return E("Sorğu tapılmadı.", 404);
          if (b.ok) await env.DB.prepare("UPDATE rooms SET image=?, img_ver=img_ver+1 WHERE id=?").bind(x.image, rid).run();
          await env.DB.prepare("DELETE FROM room_shares WHERE id=?").bind(x.id).run(); return J({ ok: true });
        }
        if (act === "call" && m === "POST") { const b = await body(req); if (b.in && !room.live) return E("Dərs hələ başlamayıb.", 409);
          await env.DB.prepare("UPDATE room_members SET in_call=?, call_at=?, last_seen=? WHERE room_id=? AND user_id=?").bind(b.in ? 1 : 0, b.in ? t : 0, t, rid, me.id).run(); return J({ ok: true }); }
        if (act === "signal" && m === "POST") {
          const b = await body(req); const to = +b.to, d = JSON.stringify(b.data || {});
          if (d.length > 20000) return E("Böyükdür.");
          const ok = await env.DB.prepare("SELECT 1 x FROM room_members WHERE room_id=? AND user_id=?").bind(rid, to).first(); if (!ok) return E("İstifadəçi tapılmadı.");
          await env.DB.prepare("INSERT INTO signals(room_id,from_id,to_id,data,at) VALUES(?,?,?,?,?)").bind(rid, me.id, to, d, t).run(); return J({ ok: true });
        }
        if (act === "signals" && m === "GET") {
          const after = +url.searchParams.get("after") || 0;
          await env.DB.prepare("DELETE FROM signals WHERE at<?").bind(t - 120000).run();
          const rows = (await env.DB.prepare("SELECT id,from_id,data FROM signals WHERE room_id=? AND to_id=? AND id>? ORDER BY id LIMIT 100").bind(rid, me.id, after).all()).results;
          return J({ signals: rows.map(r => ({ id: r.id, from: r.from_id, data: JSON.parse(r.data) })) });
        }
        return E("Tapılmadı.", 404);
      }
      if (p === "/api/attempts" && m === "GET") {
        const rows = (await env.DB.prepare("SELECT a.*, e.title, e.pass_percent FROM attempts a JOIN exams e ON e.id=a.exam_id WHERE a.user_id=? AND a.status!='in_progress' ORDER BY a.id DESC").bind(me.id).all()).results;
        return J({ attempts: rows.map(r => resultView(r, { title: r.title, pass_percent: r.pass_percent })) });
      }
      return E("Tapılmadı.", 404);
    } catch (e) { return E("Server xətası.", 500); }
  }
};
