/*===========================================================
  LOAD PHOTOS — read-only customer viewer for dock appointment photos (v1.0.0)
  Reads appt_appointments / appt_photos + private bucket "dock-photos" (written by the Dock Appointments app).
  Nobody can change or delete photos here.

  POST JSON { action, token?, ... }
    login       { email, password }            customer sign-in   -> { ok, token, name, company, kind, role, must_change }
    team_login  { name, pin }                  LWH dock team (same name + PIN as the dock app)
    me / logout
    change_pw   { old, new }                   customers only
    search      { from, to, dir, q, damage, limit, offset } -> { ok, total, items:[load + photos, damage, thumbs:[url]] }
    load        { id }                         -> { ok, load, photos:[{id,kind,note,taken_by,taken_at,url,thumb,archived}] }
    log         { appt_id?, what, detail? }    zip / print / zip_many / photo — for the activity list
    users       (LWH admin)                    -> { ok, users }
    user_save   { user:{id?,name,email,company,active,password?} } (LWH admin)
    activity    (LWH team)                     -> { ok, items }
  verify_jwt = false: it does its own sign-in check. Customer-safe fields only (no driver phone, contact info, team notes).
===========================================================*/
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const ALLOWED = ["https://arc.photos.logisticswarehouse.net", "https://nbr1hawgfan.github.io", "http://localhost:8766", "http://localhost:8080"];
const BUCKET = "dock-photos";
const TTL = 60 * 60 * 2;

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

function cors(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin && ALLOWED.includes(origin) ? origin : ALLOWED[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, apikey, authorization",
    "Vary": "Origin",
  };
}
const json = (b: unknown, o: string | null) =>
  new Response(JSON.stringify(b), { status: 200, headers: { ...cors(o), "Content-Type": "application/json", "Cache-Control": "no-store" } });

type Who = { kind: "customer" | "team"; id: number; name: string; company: string; role: string; must_change: boolean };

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw error;
  return data;
}

async function sign(paths: string[]) {
  const uniq = [...new Set(paths.filter(Boolean))];
  const out = new Map<string, string>();
  for (let i = 0; i < uniq.length; i += 500) {
    const { data } = await db.storage.from(BUCKET).createSignedUrls(uniq.slice(i, i + 500), TTL);
    (data || []).forEach((d) => d.signedUrl && d.path && out.set(d.path, d.signedUrl));
  }
  return out;
}

async function log(me: Who, action: string, appt_id: number | null, detail: unknown) {
  await db.from("lp_views").insert({ who: me.name, company: me.company, kind: me.kind, action, appt_id, detail: detail ?? null });
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ ok: false, message: "Method not allowed" }, origin);
  try {
    const b = await req.json().catch(() => ({}));
    const action = String(b.action || "");

    if (action === "login") return json(await rpc("lp_login", { p_email: String(b.email || ""), p_pw: String(b.password || "") }), origin);
    if (action === "team_login") return json(await rpc("lp_team_login", { p_name: String(b.name || ""), p_pin: String(b.pin || "") }), origin);

    const token = String(b.token || "");
    const me = (token.length >= 20 ? await rpc("lp_who", { p_token: token }) : null) as Who | null;
    if (!me) return json({ ok: false, error: "signed_out", message: "Please sign in." }, origin);

    if (action === "me") return json({ ok: true, me }, origin);
    if (action === "logout") { await rpc("lp_logout", { p_token: token }); return json({ ok: true }, origin); }
    if (action === "change_pw") {
      if (me.kind !== "customer") return json({ ok: false, message: "LWH team members change their PIN in the dock app." }, origin);
      return json(await rpc("lp_change_pw", { p_user: me.id, p_old: String(b.old || ""), p_new: String(b.new || "") }), origin);
    }
    if (me.must_change) return json({ ok: false, error: "must_change", message: "Please set a new password first." }, origin);

    if (action === "search") {
      const f = b.filters || {};
      const r = await rpc("lp_search", { p: {
        from: String(f.from || ""), to: String(f.to || ""), dir: String(f.dir || ""), q: String(f.q || "").slice(0, 60),
        damage: !!f.damage, limit: Number(f.limit) || 60, offset: Number(f.offset) || 0 } });
      if (!r.ok) return json(r, origin);
      // deno-lint-ignore no-explicit-any
      const items = (r.items || []) as any[];
      const urls = await sign(items.flatMap((x) => x.thumbs || []));
      items.forEach((x) => { x.thumbs = (x.thumbs || []).map((p: string) => urls.get(p)).filter(Boolean); });
      if (!f.offset) await log(me, "search", null, { from: r.from, to: r.to, dir: f.dir || "", q: f.q || "", damage: !!f.damage, found: r.total });
      return json(r, origin);
    }

    if (action === "load") {
      const id = Number(b.id);
      if (!Number.isSafeInteger(id)) return json({ ok: false, message: "Bad load." }, origin);
      const r = await rpc("lp_load", { p_id: id });
      if (!r.ok) return json(r, origin);
      // deno-lint-ignore no-explicit-any
      const photos = (r.photos || []) as any[];
      const urls = await sign(photos.flatMap((p) => [p.path, p.thumb_path]));
      r.photos = photos.map((p) => ({
        id: p.id, kind: p.kind, note: p.note, taken_by: p.taken_by, taken_at: p.taken_at, w: p.w, h: p.h, archived: !!p.archived,
        url: p.path ? urls.get(p.path) || null : null,
        thumb: (p.thumb_path && urls.get(p.thumb_path)) || (p.path ? urls.get(p.path) || null : null),
      }));
      await log(me, "load", id, { photos: photos.length });
      return json(r, origin);
    }

    if (action === "log") {
      const what = String(b.what || "").slice(0, 20);
      if (!["zip", "zip_many", "print", "photo"].includes(what)) return json({ ok: false }, origin);
      const id = Number(b.appt_id);
      await log(me, what, Number.isSafeInteger(id) && id > 0 ? id : null, b.detail ?? null);
      return json({ ok: true }, origin);
    }

    if (me.kind !== "team") return json({ ok: false, message: "Not allowed." }, origin);

    if (action === "activity") return json({ ok: true, items: await rpc("lp_activity", { p_limit: Number(b.limit) || 300 }) }, origin);

    if (me.role !== "admin") return json({ ok: false, message: "Only LWH dock admins can manage customer logins." }, origin);
    if (action === "users") {
      const { data, error } = await db.from("lp_users").select("id, name, email, company, active, must_change, created_at, created_by, last_login").order("company").order("name");
      if (error) throw error;
      return json({ ok: true, users: data }, origin);
    }
    if (action === "user_save") return json(await rpc("lp_user_save", { p: b.user || {}, p_by: me.name }), origin);

    return json({ ok: false, message: "Unknown action" }, origin);
  } catch (e) {
    console.error(e);
    return json({ ok: false, message: "Something went wrong. Try again." }, origin);
  }
});
