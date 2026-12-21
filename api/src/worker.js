// Muscle Screamer API — Cloudflare Worker.
// 1) Opslag voor de app (dagoverzicht, eten) — alleen met de geheime koppelcode.
// 2) Web Push-meldingen voor het vasten (cron elke 5 minuten).
// 3) MCP-server (ChatGPT-plugin) zodat DOT eten kan loggen en je dag kan lezen.

const ALLOWED_ORIGINS = ["https://turbonicoo.github.io"];
const SERVER_INFO = { name: "muscle-screamer", title: "Muscle Screamer", version: "1.4.0" };

/* ---------------- hulpfuncties ---------------- */
const enc = new TextEncoder();
export function b64u(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64u(s) {
  s = String(s).replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
function concat(...arrs) {
  const out = new Uint8Array(arrs.reduce((a, x) => a + x.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}
function safeEqual(a, b) {
  a = String(a || ""); b = String(b || "");
  if (a.length !== b.length || !a.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function sha(s) { return b64u(await crypto.subtle.digest("SHA-256", enc.encode(s))).slice(0, 22); }
const num = (v) => { const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(",", ".")); return isFinite(n) ? n : 0; };
const r1 = (n) => Math.round(n * 10) / 10;

export function localParts(tz, d = new Date()) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute, time: `${p.hour}:${p.minute}` };
}
export function zonedTs(tz, date, time) {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const lp = localParts(tz, new Date(guess));
  const [ly, lm, ld] = lp.date.split("-").map(Number);
  const asUtc = Date.UTC(ly, lm - 1, ld, Math.floor(lp.min / 60), lp.min % 60);
  return guess - (asUtc - guess);
}
const hm = (s) => { const [h, m] = String(s || "0:0").split(":").map(Number); return (h || 0) * 60 + (m || 0); };
export function inFast(fast, min) {
  if (!fast || !fast.on) return false;
  const st = hm(fast.start), en = hm(fast.end);
  return st > en ? (min >= st || min < en) : (min >= st && min < en);
}

/* ---------------- opslag (KV, met indexen i.p.v. list) ---------------- */
async function getJSON(env, k, dflt) { const v = await env.KV.get(k, "json"); return v == null ? dflt : v; }
const putJSON = (env, k, v, opt) => env.KV.put(k, JSON.stringify(v), opt);

async function foodDays(env) { return getJSON(env, "food:index", []); }
async function foodForDate(env, date) { return getJSON(env, "food:" + date, []); }
async function saveFood(env, entry) {
  const day = await foodForDate(env, entry.date);
  const i = day.findIndex((x) => x.id === entry.id);
  if (i >= 0) day[i] = entry; else day.push(entry);
  day.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  await putJSON(env, "food:" + entry.date, day);
  const idx = await foodDays(env);
  if (!idx.includes(entry.date)) { idx.push(entry.date); idx.sort(); await putJSON(env, "food:index", idx.slice(-400)); }
}
async function deleteFood(env, id) {
  const idx = await foodDays(env);
  for (const d of idx.slice(-90).reverse()) {
    const day = await foodForDate(env, d);
    const i = day.findIndex((x) => x.id === id);
    if (i >= 0) { day.splice(i, 1); await putJSON(env, "food:" + d, day); return true; }
  }
  return false;
}
async function findFood(env, id) {
  const idx = await foodDays(env);
  for (const d of idx.slice(-120).reverse()) { const e = (await foodForDate(env, d)).find((x) => x.id === id); if (e) return e; }
  return null;
}
function cleanItem(it) {
  return {
    name: String(it.name || it.naam || "?").slice(0, 120),
    grams: r1(num(it.grams ?? it.gram)),
    kcal: Math.round(num(it.kcal)),
    p: r1(num(it.p ?? it.protein_g ?? it.eiwit)),
    c: r1(num(it.c ?? it.carbs_g ?? it.kh)),
    f: r1(num(it.f ?? it.fat_g ?? it.vet)),
  };
}
function cleanEntry(e) {
  const items = (Array.isArray(e.items) && e.items.length ? e.items : [e]).slice(0, 40).map(cleanItem);
  const t = items.reduce((a, i) => ({ kcal: a.kcal + i.kcal, p: a.p + i.p, c: a.c + i.c, f: a.f + i.f }), { kcal: 0, p: 0, c: 0, f: 0 });
  const date = /^\d{4}-\d{2}-\d{2}$/.test(e.date) ? e.date : null;
  const time = /^\d{2}:\d{2}$/.test(e.time) ? e.time : null;
  if (!date || !time) throw new Error("datum/tijd ontbreekt");
  return {
    id: String(e.id || crypto.randomUUID()).slice(0, 40), ts: num(e.ts) || Date.now(), date, time,
    name: String(e.name || items.map((i) => i.name).join(", ")).slice(0, 160), items,
    kcal: Math.round(t.kcal), p: r1(t.p), c: r1(t.c), f: r1(t.f),
    src: e.src === "dot" ? "dot" : "hand", note: String(e.note || "").slice(0, 500),
  };
}
const totals = (list) => list.reduce((a, f) => ({ kcal: a.kcal + num(f.kcal), p: r1(a.p + num(f.p)), c: r1(a.c + num(f.c)), f: r1(a.f + num(f.f)) }), { kcal: 0, p: 0, c: 0, f: 0 });

/* ---------------- Web Push (RFC 8291 aes128gcm + VAPID) ---------------- */
async function hkdf(salt, ikm, info, len) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, len * 8));
}
export async function encryptPayload(p256dh, auth, plaintext, opts = {}) {
  const uaPub = unb64u(p256dh), authSecret = unb64u(auth);
  const as = opts.asKeys || await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(enc.encode("WebPush: info\0"), uaPub, asPub), 32);
  const salt = opts.salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(plaintext, new Uint8Array([2]))));
  const header = new Uint8Array(21 + asPub.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPub.length;
  header.set(asPub, 21);
  return concat(header, ct);
}
async function vapidJwt(env, aud) {
  const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const h = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const p = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUB })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(h + "." + p));
  return h + "." + p + "." + b64u(sig);
}
async function sendPush(env, sub, msg) {
  const body = await encryptPayload(sub.keys.p256dh, sub.keys.auth, enc.encode(JSON.stringify(msg)));
  const jwt = await vapidJwt(env, new URL(sub.endpoint).origin);
  const r = await fetch(sub.endpoint, {
    method: "POST",
    headers: { TTL: "3600", Urgency: "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC}` },
    body,
  });
  return r.status;
}
async function pushSubs(env) {
  const ids = await getJSON(env, "push:index", []);
  const out = [];
  for (const id of ids) { const s = await getJSON(env, "push:" + id, null); if (s) out.push({ id, ...s }); }
  return out;
}
async function removeSub(env, id) {
  await env.KV.delete("push:" + id);
  const ids = (await getJSON(env, "push:index", [])).filter((x) => x !== id);
  await putJSON(env, "push:index", ids);
}
async function deliver(env, s, msg) {
  const st = await sendPush(env, s.sub, msg);
  if (st === 404 || st === 410) await removeSub(env, s.id);
  return st;
}

/* ---------- nachtrust: wektijd → bedtijd ---------- */
async function sleepGet(env) { return getJSON(env, "sleep", { needH: 8, ask: "20:30", plans: {} }); }
const dayNum = (ds) => Math.round(Date.parse(ds + "T00:00:00Z") / 864e5);
const numDay = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
const mm = (m) => String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, "0") + ":" + String(((m % 60) + 60) % 60).padStart(2, "0");
/* plan hoort bij de avond 'date'; wekker de ochtend erna */
function bedtime(plan, needH, date) {
  const wakeAbs = (dayNum(date) + 1) * 1440 + hm(plan.wake);
  const bedAbs = wakeAbs - Math.round((plan.needH || needH) * 60);
  return { bedAbs, bed: mm(bedAbs), bedDate: numDay(Math.floor(bedAbs / 1440)), wakeDate: numDay(dayNum(date) + 1) };
}
async function sleepMessages(env, lp) {
  const sl = await sleepGet(env);
  const nowAbs = dayNum(lp.date) * 1440 + lp.min;
  const out = [];
  for (const d of [lp.date, numDay(dayNum(lp.date) - 1)]) {
    const p = sl.plans[d]; if (!p || p.noAlarm || !p.wake) continue;
    const b = bedtime(p, sl.needH, d);
    if (nowAbs >= b.bedAbs - 30 && nowAbs < b.bedAbs - 25) out.push([`slaap30:${d}`, { title: "Over 30 minuten naar bed 🌙", body: `Schermen weg, licht dimmen. Bed om ${b.bed}, wekker ${p.wake} = ${sl.needH} uur slaap.`, tag: "sleep", url: "./index.html" }]);
    if (nowAbs >= b.bedAbs && nowAbs < b.bedAbs + 5) out.push([`slaap:${d}`, { title: "Tijd om te slapen", body: `Je wekker staat op ${p.wake}. Herstel is waar je spieren groeien. Welterusten.`, tag: "sleep", url: "./index.html" }]);
  }
  const ask = hm(sl.ask || "20:30");
  if (!sl.plans[lp.date] && lp.min >= ask && lp.min < ask + 5) out.push([`slaapvraag:${lp.date}`, { title: "Hoe laat moet je morgen op?", body: "Vul je wektijd in, dan zegt de app wanneer je naar bed moet voor je beste nachtrust.", tag: "sleep", url: "./index.html" }]);
  return out;
}

export async function cron(env, now = new Date()) {
  const sent = [];
  for (const s of await pushSubs(env)) {
    const fast = s.fast || {};
    const tz = s.tz || "Europe/Amsterdam";
    const lp = localParts(tz, now);
    const due = [];
    for (const [kind, msg] of await sleepMessages(env, lp)) due.push([kind, msg]);
    if (fast.on) {
    const end = hm(fast.end), start = hm(fast.start);
    const winLen = ((start - end) + 1440) % 1440 || 1440;
    const fastLen = 1440 - winLen;
    if (lp.min >= end && lp.min < end + 5) due.push(["eten", { title: "Je mag eten! 🍽", body: `Je ${Math.round(fastLen / 60)} uur vasten zit erop. Eetvenster tot ${fast.start}.`, tag: "fast", url: "./index.html" }]);
    const warn = (start - 30 + 1440) % 1440;
    if (lp.min >= warn && lp.min < warn + 5) due.push(["sluit", { title: "Nog 30 minuten eten", body: `Om ${fast.start} begint je vasten, tot ${fast.end} morgen.`, tag: "fast", url: "./index.html" }]);
    }
    for (const [kind, msg] of due) {
      const k = `sent:${s.id}:${lp.date}:${kind}`;
      if (await env.KV.get(k)) continue;
      await env.KV.put(k, "1", { expirationTtl: 172800 });
      sent.push([kind, await deliver(env, s, msg)]);
    }
  }
  return sent;
}

/* ---------------- MCP (ChatGPT-plugin) ---------------- */
const TOOLS = [
  {
    name: "plan_training_time", title: "Trainingstijd plannen",
    description: "Zet per datum hoe laat en hoe lang hij traint (start HH:MM, duration_min; standaard zijn gemeten gemiddelde). Dit komt in de app en in een gedeelde gym-agenda die zijn vriendin en zijn ex zien (alleen titel + tijd, nooit iets anders). Plan rond diensten, slaap en de kinderen; clear=true haalt een tijd weg. De dag moet een training hebben (verplaats eerst met adjust_session als dat nodig is).",
    inputSchema: { type: "object", properties: { sessions: { type: "array", items: { type: "object", properties: { date: { type: "string" }, start: { type: "string" }, duration_min: { type: "integer" }, title: { type: "string" }, clear: { type: "boolean" } }, required: ["date"] } } }, required: ["sessions"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "set_wake_time", title: "Wektijd en bedtijd",
    description: "Zet de wektijd voor de ochtend na 'night_of' (standaard: vannacht). De app rekent de bedtijd uit (wektijd min slaapbehoefte) en stuurt 30 min vooraf en op bedtijd een melding. Ook: sleep_need_hours (standaard 8) en ask_time (wanneer de app 's avonds vraagt hoe laat hij op moet). Leid de wektijd af uit zijn dienst van morgen als je die kent.",
    inputSchema: { type: "object", properties: { wake: { type: "string", description: "HH:MM" }, no_alarm: { type: "boolean", description: "true = morgen geen wekker nodig (uitslapen); geen bedtijdmeldingen en geen avondvraag" }, night_of: { type: "string", description: "YYYY-MM-DD van de avond; weglaten = vandaag" }, sleep_need_hours: { type: "number" }, ask_time: { type: "string" } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "set_work_schedule", title: "Werkrooster en slaapvenster",
    description: "Leg wisseldiensten vast (per datum: vroeg, dag, laat, nacht, standby of vrij; confirmed=false voor onbevestigde diensten; met optionele start/eind HH:MM; type 'wissen' haalt een dag weg) en/of het gewone slaapvenster. Alleen diensttijden, geen agenda-details. Gebruik het rooster om training, eetvenster en herinneringen te plannen.",
    inputSchema: {
      type: "object",
      properties: {
        shifts: { type: "array", items: { type: "object", properties: { date: { type: "string" }, type: { type: "string", enum: ["vroeg", "dag", "laat", "nacht", "standby", "vrij", "wissen"] }, start: { type: "string" }, end: { type: "string" }, confirmed: { type: "boolean", description: "false = nog niet bevestigd in het rooster" } }, required: ["date", "type"] } },
        sleep_windows: { type: "array", description: "Afwijkend slaapvenster per datum, bv. overdag slapen na een nachtdienst (from 08:00, to 14:00). clear=true haalt het weg.", items: { type: "object", properties: { date: { type: "string" }, from: { type: "string" }, to: { type: "string" }, clear: { type: "boolean" } }, required: ["date"] } },
        sleep_window: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } } },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "set_training_windows", title: "Trainingsvensters vastleggen",
    description: "Leg per datum de vrije blokken vast waarin hij kan trainen (alleen start/eind, NOOIT wat er in de agenda staat of met wie). confirmed=true alleen als Nico het zelf heeft bevestigd; 'geen afspraak' in de agenda is nog geen bevestigde beschikbaarheid (kinderen, ex die werkt). unavailable=true = die dag kan hij niet. clear=true haalt een dag weg.",
    inputSchema: { type: "object", properties: { days: { type: "array", items: { type: "object", properties: { date: { type: "string" }, blocks: { type: "array", items: { type: "object", properties: { start: { type: "string" }, end: { type: "string" } }, required: ["start", "end"] } }, confirmed: { type: "boolean" }, unavailable: { type: "boolean" }, clear: { type: "boolean" } }, required: ["date"] } } }, required: ["days"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_skip_patterns", title: "Waarom hij sessies overslaat",
    description: "Alle overgeslagen trainingen met zijn reden (code + eigen woorden), aangevuld met weekdag, dienst die dag en de dag ervoor, slaap/energie/pijn die dag en geplande tijd. Plus patronen: per reden, per weekdag, per dienst, per trainingstype en in de laatste 4 weken. Gebruik dit om hem te leren kennen: plan slimmer (andere dag/tijd, korter, lichter) en spreek een patroon vriendelijk en concreet aan. Oordeel niet; vraag bij 'geen zin' wat zou helpen.",
    inputSchema: { type: "object", properties: { weeks: { type: "integer", description: "1–52, standaard 26" } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_training_windows", title: "Trainingsvensters inzien",
    description: "Per dag (standaard 14 dagen vanaf vandaag): geplande training (incl. verplaatsingen), dienst met einddatum, hersteldag na nacht, slapen overdag, geplande trainingstijd, gemiddelde trainingsduur en de vrije blokken met status: 'bevestigd door Nico', 'voorstel (niet bevestigd)', 'kan niet' of 'onbekend'. Plan alleen in bevestigde blokken zonder het te vragen.",
    inputSchema: { type: "object", properties: { from: { type: "string" }, days: { type: "integer" } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_work_schedule", title: "Werkrooster inzien",
    description: "Het werkrooster (wisseldiensten) van 7 dagen terug tot 4 weken vooruit en het slaapvenster. Elke dienst heeft startDate en endDate (nachtdienst eindigt de volgende ochtend); type 'herstel' markeert de dag na een nachtdienst.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "adjust_session", title: "Eén training aanpassen",
    description: "Pas één training aan zonder het schema te veranderen. action=move: verplaats de training van from_date naar to_date. action=swap_exercise: vervang één oefening alleen in de eerstvolgende krachtsessie (replace_with + korte uitvoering). action=skip_exercise: sla één oefening alleen in de eerstvolgende sessie over. Controleer een verplaatsing eerst met dry_run=true en toon de botsingen; vraag dan akkoord aan de gebruiker. Terugdraaien met undo_adjustment.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["move", "swap_exercise", "skip_exercise"] },
        dry_run: { type: "boolean", description: "bij move: alleen controleren op botsingen (dienst, herstelslaap, andere training), niets opslaan" },
        from_date: { type: "string" }, to_date: { type: "string" },
        exercise_name: { type: "string" }, replace_with: { type: "string" }, replace_howto: { type: "string" },
        replace_equipment: { type: "string", enum: ["barbell", "dumbbell", "cable", "machine", "smith", "band", "bodyweight"] },
        reason: { type: "string" },
      },
      required: ["action", "reason"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "update_meal", title: "Maaltijd corrigeren",
    description: "Pas een eerder gelogde maaltijd aan (portie, producten, naam, tijd of datum) zonder opnieuw te loggen. Geef bij items de volledige nieuwe lijst. Gebruik list_meals voor het id.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" }, meal_name: { type: "string" }, date: { type: "string" }, time: { type: "string" }, note: { type: "string" },
        items: { type: "array", items: { type: "object", properties: { name: { type: "string" }, grams: { type: "number" }, kcal: { type: "number" }, protein_g: { type: "number" }, carbs_g: { type: "number" }, fat_g: { type: "number" } }, required: ["name", "grams", "kcal", "protein_g", "carbs_g", "fat_g"] } },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "log_recovery", title: "Herstel- en pijncheck opslaan",
    description: "Sla herstel en pijn van een dag op: slaapuren, slaapkwaliteit (1–5), energie (1–5), spierpijn (0–10), stress (1–5) en pijn per plek (0–10: knie, onderarm, schouder, onderrug, anders) met het moment. De app toont het op het startscherm; gebruik dit om opbouw te pauzeren of te verlagen.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string" }, sleep_hours: { type: "number" }, sleep_quality: { type: "integer" }, energy: { type: "integer" }, soreness: { type: "integer" }, stress: { type: "integer" },
        pain: { type: "object", properties: { knie: { type: "integer" }, onderarm: { type: "integer" }, schouder: { type: "integer" }, onderrug: { type: "integer" }, anders: { type: "integer" } } },
        pain_moment: { type: "string", enum: ["ochtend", "tijdens training", "na training", "avond"], description: "pijn wordt per moment bewaard; 'pain' in het dagoverzicht is het hoogste per plek, 'painBy' per moment" }, note: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "set_food_log_complete", title: "Dag volledig gelogd",
    description: "Markeer een dag als volledig gelogd (alles gegeten staat erin), of haal die markering weg met complete=false. Gemiddelden in get_week_summary tellen alleen volledige dagen.",
    inputSchema: { type: "object", properties: { date: { type: "string" }, complete: { type: "boolean" } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_exercise_history", title: "Trainingsgeschiedenis per oefening",
    description: "Werkelijk gelogde werksets van de laatste 1–12 weken, per oefening en datum: setList met losse velden kg/reps (part 1/2 bij een superset), equipment (machine, dumbbells, lichaamsgewicht…), rir (herhalingen over bij de laatste set) en pain (0/2/5/8) + painArea tijdens die oefening. Filter op (deel van) de oefeningnaam. Leg pijn per oefening naast de pijn de volgende ochtend (log_recovery) om terugkerende patronen te zien.",
    inputSchema: { type: "object", properties: { exercise: { type: "string" }, weeks: { type: "integer" } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "log_measurement", title: "Meting opslaan",
    description: "Sla een lichaamsmeting op in de Muscle Screamer-app, bv. uit een screenshot van een slimme weegschaal of een opgegeven buikomtrek. Geef alleen velden door die je echt kent; laat de rest weg. Bestaande waarden van dezelfde dag blijven staan.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD; weglaten = vandaag" },
        weight_kg: { type: "number" }, waist_cm: { type: "number", description: "buikomtrek ter hoogte van de navel" },
        body_fat_pct: { type: "number" }, muscle_mass_kg: { type: "number" }, visceral_fat: { type: "number", description: "visceraal-vetniveau van de weegschaal" },
        water_pct: { type: "number" }, bone_mass_kg: { type: "number" }, bmr_kcal: { type: "number", description: "BMR volgens de weegschaal" },
        chest_cm: { type: "number" }, arm_cm: { type: "number" }, thigh_cm: { type: "number" },
        note: { type: "string", description: "bv. 'nuchter, na toilet' of 'screenshot weegschaal'" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_measurements", title: "Metingen en trend",
    description: "Alle lichaamsmetingen (gewicht, buikomtrek, vet%, spiermassa, …) uit de app met trend: weekgemiddelde gewicht, verschil met vorige week en 4 weken terug, laatste waarde en verandering sinds de eerste meting per veld. Gebruik dit om te beoordelen of het plan werkt.",
    inputSchema: { type: "object", properties: { days: { type: "integer", description: "aantal dagen terug, standaard 180" } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "set_nutrition_targets", title: "Voedingsdoelen instellen",
    description: "Stel de dagelijkse voedingsdoelen in de app in (kcal, eiwit en optioneel koolhydraten en vet), met een korte reden. Ze vervangen de automatische berekening; de gebruiker ziet ze direct op de Eten-pagina en kan ze daar wijzigen. reset=true zet de app terug op automatisch.",
    inputSchema: {
      type: "object",
      properties: {
        kcal: { type: "number" }, protein_g: { type: "number" }, carbs_g: { type: "number" }, fat_g: { type: "number" },
        reason: { type: "string", description: "waarom deze doelen (kort, in het Nederlands)" }, reset: { type: "boolean" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "log_meal", title: "Maaltijd loggen",
    description: "Zet een maaltijd in de Muscle Screamer-app van de gebruiker. Schat zelf per product het gewicht (gram) en kcal, eiwit, koolhydraten en vet (bv. uit een foto of beschrijving) en geef die hier door. Geeft daarna het dagtotaal en wat er over is t.o.v. het doel.",
    inputSchema: {
      type: "object",
      properties: {
        meal_name: { type: "string", description: "Korte naam, bv. 'Lunch' of 'Kwark met blauwe bessen'" },
        items: {
          type: "array", minItems: 1, description: "Producten in de maaltijd",
          items: {
            type: "object",
            properties: {
              name: { type: "string" }, grams: { type: "number", description: "geschatte hoeveelheid in gram" },
              kcal: { type: "number" }, protein_g: { type: "number" }, carbs_g: { type: "number" }, fat_g: { type: "number" },
            },
            required: ["name", "grams", "kcal", "protein_g", "carbs_g", "fat_g"],
          },
        },
        date: { type: "string", description: "YYYY-MM-DD; weglaten = vandaag" },
        time: { type: "string", description: "HH:MM lokale tijd; weglaten = nu" },
        note: { type: "string", description: "Optioneel: hoe zeker de schatting is, aannames (olie, saus)" },
        force: { type: "boolean", description: "true = toch opslaan als het op een dubbele invoer lijkt (bv. echt een tweede portie)" },
      },
      required: ["items"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "get_day_summary", title: "Dagoverzicht",
    description: "Overzicht van één dag uit de Muscle Screamer-app: geplande en gedane training, cardio, stappen (en doel), kniecheck, geschat verbruik, kcal- en eiwitdoel, wat er gegeten is, en het vastenvenster (16:8). Gebruik dit voor voedings- en trainingsadvies.",
    inputSchema: { type: "object", properties: { date: { type: "string", description: "YYYY-MM-DD; weglaten = vandaag" } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_week_summary", title: "Weekoverzicht",
    description: "Compact overzicht van de laatste 7 dagen: per dag training, cardio, stappen, verbruik en gegeten kcal/eiwit, plus de planning voor de komende dagen.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "list_meals", title: "Maaltijden van een dag",
    description: "Lijst van gelogde maaltijden (met id) op een dag.",
    inputSchema: { type: "object", properties: { date: { type: "string", description: "YYYY-MM-DD; weglaten = vandaag" } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "delete_meal", title: "Maaltijd verwijderen",
    description: "Verwijder een eerder gelogde maaltijd (bv. dubbel gelogd). Gebruik eerst list_meals voor het id.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  {
    name: "get_training_plan", title: "Trainingsschema inzien",
    description: "Het trainingsschema uit de app: het actieve programma, de huidige en volgende week met per trainingsdag de oefeningen (sets, reps, RPE, rust), wat al gedaan is, de laatst gelogde gewichten per oefening, het loop/fietsplan en actieve aanpassingen. Gebruik dit vóór je de training bijstelt.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "adjust_exercise", title: "Oefening bijstellen",
    description: "Pas een oefening in het schema aan, bv. bij klachten (knie, onderarm/pezen), vermoeidheid of te weinig progressie. Werkt op alle dagen waar die oefening in het programma staat, optioneel beperkt tot een weekbereik. Gebruik exact de oefeningnaam uit get_training_plan. De gebruiker ziet de reden in de app en kan het terugdraaien. Wees terughoudend: kleine stappen, en leg uit waarom.",
    inputSchema: {
      type: "object",
      properties: {
        program_id: { type: "string", description: "id uit get_training_plan; weglaten = actief programma" },
        exercise_name: { type: "string", description: "exacte naam van de oefening" },
        from_week: { type: "integer", description: "vanaf week (weglaten = huidige week)" },
        to_week: { type: "integer", description: "t/m week (weglaten = einde programma)" },
        changes: {
          type: "object",
          properties: {
            sets: { type: "integer", minimum: 0, maximum: 8 },
            reps: { type: "string", description: "bv. '10-12' of '30 sec'" },
            rpe: { type: "string", description: "bv. '6-7'" },
            rest: { type: "string", description: "bv. '90 sec'" },
            replace_with: { type: "string", description: "naam van een vervangende oefening" },
            replace_howto: { type: "string", description: "korte uitvoering (Nederlands) van de vervangende oefening" },
            replace_equipment: { type: "string", enum: ["barbell", "dumbbell", "cable", "machine", "smith", "band", "bodyweight"] },
            skip: { type: "boolean", description: "oefening (tijdelijk) overslaan" },
            note: { type: "string", description: "extra aanwijzing die bij de oefening getoond wordt" },
          },
        },
        reason: { type: "string", description: "korte reden, wordt in de app getoond" },
      },
      required: ["exercise_name", "changes", "reason"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "adjust_cardio_plan", title: "Loopplan / stappen bijstellen",
    description: "Stel het opbouwplan bij: zet het hardloopniveau op een andere stap (1 = laagste, bv. terug bij knieklachten), laat de volgende hardloopsessie vervangen door fietsen, of pas het dagelijkse stappendoel aan. De gebruiker ziet de reden en kan het terugdraaien.",
    inputSchema: {
      type: "object",
      properties: {
        run_step: { type: "integer", minimum: 1, maximum: 20, description: "nieuwe hardloopstap (1–20)" },
        bike_next_run: { type: "boolean", description: "volgende hardloopsessie wordt fietsen" },
        steps_target: { type: "integer", minimum: 2000, maximum: 20000, description: "nieuw dagelijks stappendoel (weglaten = plan volgen)" },
        reason: { type: "string" },
      },
      required: ["reason"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "list_adjustments", title: "Aanpassingen bekijken",
    description: "Alle actieve aanpassingen die eerder aan het schema of het loopplan zijn gedaan (met id).",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "undo_adjustment", title: "Aanpassing terugdraaien",
    description: "Draai een eerdere aanpassing terug (id uit list_adjustments).",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
];

async function adjList(env) { return getJSON(env, "adj", []); }
async function addAdj(env, a) {
  const list = await adjList(env);
  list.push(a);
  await putJSON(env, "adj", list.slice(-100));
  return a;
}
async function removeAdj(env, id) {
  const list = await adjList(env);
  const n = list.filter((a) => a.id !== id);
  await putJSON(env, "adj", n);
  return n.length !== list.length;
}

async function appState(env) { return getJSON(env, "state", null); }

/* ---------- metingen & voedingsdoelen ---------- */
const MEASURE_FIELDS = {
  weight_kg: [30, 300], waist_cm: [40, 200], body_fat_pct: [2, 70], muscle_mass_kg: [10, 150], visceral_fat: [1, 60],
  water_pct: [20, 80], bone_mass_kg: [1, 10], bmr_kcal: [800, 4000], chest_cm: [50, 200], arm_cm: [15, 70], thigh_cm: [30, 100],
};
function cleanMeasure(e) {
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(MEASURE_FIELDS)) {
    if (e[k] == null || e[k] === "") continue;
    const v = num(e[k]);
    if (v < lo || v > hi) throw new Error(`${k} buiten bereik (${lo}–${hi})`);
    out[k] = r1(v);
  }
  if (e.note) out.note = String(e.note).slice(0, 300);
  return out;
}
async function measureAll(env) { return getJSON(env, "measure", {}); }
async function putMeasure(env, date, entry, by) {
  const all = await measureAll(env);
  if (entry === null) delete all[date];
  else all[date] = { ...(all[date] || {}), ...entry, by: by || entry.by || "app", ts: Date.now() };
  await putJSON(env, "measure", all);
  return all[date] || null;
}
/* ---------- herstel- & pijncheck, dag compleet ---------- */
const PAIN_AREAS = ["knie", "onderarm", "schouder", "onderrug", "anders"];
function cleanWellness(e) {
  const o = {};
  const rng = (k, lo, hi) => { if (e[k] == null || e[k] === "") return; const v = num(e[k]); if (v < lo || v > hi) throw new Error(`${k} moet tussen ${lo} en ${hi} liggen`); o[k] = r1(v); };
  rng("sleep_hours", 0, 16); rng("sleep_quality", 1, 5); rng("energy", 1, 5); rng("soreness", 0, 10); rng("stress", 1, 5);
  if (e.pain && typeof e.pain === "object") {
    const p = {};
    for (const a of PAIN_AREAS) if (e.pain[a] != null && e.pain[a] !== "") { const v = num(e.pain[a]); if (v < 0 || v > 10) throw new Error("pijn 0–10"); p[a] = Math.round(v); }
    if (Object.keys(p).length) o.pain = p;
  }
  if (e.pain_moment && ["ochtend", "tijdens training", "na training", "avond"].includes(e.pain_moment)) o.pain_moment = e.pain_moment;
  if (e.note) o.note = String(e.note).slice(0, 300);
  return o;
}
/* ---------- werkrooster (wisseldiensten) en slaapvenster ---------- */
const SHIFT_TYPES = ["vroeg", "dag", "laat", "nacht", "standby", "vrij"];
async function scheduleGet(env) { return getJSON(env, "schedule", { sleep: null, shifts: {} }); }
function cleanShift(x) {
  const type = String(x.type || "").toLowerCase();
  if (!SHIFT_TYPES.includes(type)) throw new Error("diensttype moet vroeg, dag, laat, nacht, standby of vrij zijn");
  const o = { type };
  if (x.confirmed === false) o.unconfirmed = true;
  if (x.was_standby || x.wasStandby) o.wasStandby = true;
  for (const k of ["start", "end"]) if (x[k]) { if (!/^\d{1,2}:\d{2}$/.test(x[k])) throw new Error(k + " als HH:MM"); o[k] = x[k].padStart(5, "0"); }
  return o;
}
/* dienst met begin- en einddatum; een nachtdienst loopt door tot de volgende ochtend */
function shiftFull(ds, sh) {
  const o = { date: ds, ...sh, startDate: ds, endDate: ds };
  if (sh.start && sh.end && sh.end <= sh.start) o.endDate = numDay(dayNum(ds) + 1);
  else if (sh.type === "nacht" && !sh.end) o.endDate = numDay(dayNum(ds) + 1);
  return o;
}
/* dag waarop een nachtdienst 's ochtends eindigt = hersteldag (ook al staat er zelf 'vrij') */
function recoveryAfterNight(sch, ds) {
  const prev = numDay(dayNum(ds) - 1), sh = sch.shifts[prev];
  if (!sh || sh.type !== "nacht") return null;
  const f = shiftFull(prev, sh);
  return f.endDate === ds ? { nightShiftDate: prev, endsAt: sh.end || "07:00", note: "hersteldag na nachtdienst: geen zware training, eerst herstelslaap" } : null;
}
function shiftsAround(sch, date, before, after) {
  const out = [];
  for (let i = -before; i <= after; i++) {
    const ds = numDay(dayNum(date) + i);
    if (sch.shifts[ds]) out.push(shiftFull(ds, sch.shifts[ds]));
    const r = recoveryAfterNight(sch, ds); if (r) out.push({ date: ds, type: "herstel", ...r });
  }
  return out;
}
/* ---------- trainingsvensters: alleen vrije blokken, geen agenda-inhoud ---------- */
async function availGet(env) { return getJSON(env, "avail", {}); }
function cleanBlocks(list) {
  const re = /^([01]?\d|2[0-3]):[0-5]\d$/;
  return (Array.isArray(list) ? list : []).slice(0, 6).map((b) => {
    if (!re.test(b.start || "") || !re.test(b.end || "")) throw new Error("blok start/end als HH:MM");
    const o = { start: b.start.padStart(5, "0"), end: b.end.padStart(5, "0") };
    if (o.end <= o.start) throw new Error("blok eindigt vóór het begint");
    return o;
  });
}
/* ---------- geplande trainingstijden + gedeelde gym-agenda (ICS) ---------- */
async function slotsGet(env) { return getJSON(env, "slots", {}); }
async function calToken(env, rotate) {
  let t = await env.KV.get("caltoken");
  if (!t || rotate) { const b = new Uint8Array(24); crypto.getRandomValues(b); t = btoa(String.fromCharCode(...b)).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" }[c])); await env.KV.put("caltoken", t); }
  return t;
}
const KIND_ICON = { kracht: "🏋️ Gym", run: "🏃 Hardlopen", bike: "🚴 Fietsen" };
function slotTitle(slot, up) {
  if (slot.title) return slot.title;
  if (up && up.type === "kracht") return "🏋️ Gym — " + up.title;
  if (up && (up.type === "run" || up.type === "bike")) return KIND_ICON[up.type];
  return "🏋️ Training";
}
async function buildIcs(env) {
  const slots = await slotsGet(env);
  const state = await appState(env);
  const tz = (state && state.tz) || "Europe/Amsterdam";
  const up = (state && state.upcoming) || [];
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const f = (ms) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const esc = (x) => String(x).replace(/[\\;,]/g, (c) => "\\" + c).replace(/\n/g, " ");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Muscle Screamer//Gym//NL", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:Gym (Muscle Screamer)", "X-PUBLISHED-TTL:PT30M", "REFRESH-INTERVAL;VALUE=DURATION:PT30M"];
  const from = numDay(dayNum(localParts(tz).date) - 14);
  for (const [ds, sl] of Object.entries(slots).sort()) {
    if (ds < from || !sl.start) continue;
    const st = zonedTs(tz, ds, sl.start), en = st + (sl.minutes || 60) * 60000;
    lines.push("BEGIN:VEVENT", `UID:ms-${ds}@musclescreamer`, `DTSTAMP:${stamp}`, `DTSTART:${f(st)}`, `DTEND:${f(en)}`,
      `SUMMARY:${esc(slotTitle(sl, up.find((x) => x.date === ds)))}`, "TRANSP:OPAQUE", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
function cleanSlot(x) {
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(x.start || "")) throw new Error("start als HH:MM (00:00–23:59)");
  const o = { start: x.start.padStart(5, "0") };
  const m = x.duration_min != null ? x.duration_min : x.minutes;
  if (m != null) { const n = Math.round(Number(m)); if (!(n >= 10 && n <= 300)) throw new Error("duur 10–300 min"); o.minutes = n; }
  if (x.title) o.title = String(x.title).slice(0, 60);
  return o;
}

/* verplaatsingen die de app nog niet verwerkt heeft, alvast tonen */
function upcomingWithMoves(state, adj) {
  const up = ((state && state.upcoming) || []).map((x) => ({ ...x }));
  for (const a of adj.filter((x) => x.type === "move")) {
    const f = up.find((x) => x.date === a.from);
    if (!f || f.moved || f.movedFrom || f.type === "rest" || f.type === "pre") continue;
    const t = up.find((x) => x.date === a.to);
    const moved = { ...f, date: a.to, movedFrom: a.from, pendingInApp: true };
    if (t) Object.assign(t, moved); else up.push(moved);
    Object.assign(f, { type: "rest", title: "Verplaatst naar " + a.to, moved: a.to, pendingInApp: true });
  }
  return up.sort((x, y) => (x.date < y.date ? -1 : 1));
}

/* botsingen bij het verplaatsen van een training */
function moveConflicts(state, sch, from, to, adj) {
  const out = [];
  const up = upcomingWithMoves(state, (adj || []).filter((a) => a.from !== from));
  const plan = (ds) => up.find((x) => x.date === ds);
  const add = (ds, n) => numDay(dayNum(ds) + n);
  const shift = (ds) => sch.shifts[ds];
  const src = plan(from);
  const heavy = (p) => p && p.type === "kracht";
  const t = plan(to);
  if (t && t.type !== "rest" && t.type !== "pre" && to !== from) out.push(`${to} staat al ${t.title} gepland`);
  for (const n of [-1, 1]) { const p = plan(add(to, n)); if (heavy(src) && heavy(p) && add(to, n) !== from) out.push(`krachttraining direct ${n < 0 ? "na" : "voor"} ${p.title} op ${add(to, n)}`); }
  const sh = shift(to);
  if (sh) {
    if (sh.type === "nacht") out.push(`nachtdienst op ${to}${sh.start ? " vanaf " + sh.start : ""}: alleen licht en ruim vóór de dienst`);
    if (sh.type === "standby") out.push(`stand-by op ${to}: je kunt opgeroepen worden (vroeg, laat of nacht) — kort en verschuifbaar houden`);
    if (sh.unconfirmed) out.push(`dienst op ${to} is nog niet bevestigd`);
  }
  const prev = shift(add(to, -1));
  if (prev && prev.type === "nacht") out.push(`${to} is de dag na een nachtdienst: eerst herstelslaap, geen zware training`);
  const sd = sch.sleepDays && sch.sleepDays[to];
  if (sd) out.push(`herstelslaap ${sd.from}–${sd.to} op ${to}`);
  if (!up.length) out.push("let op: geen planning van de app ontvangen; open de app één keer");
  return out;
}
/* meerdere pijnchecks per dag: pijn per moment, 'pain' = hoogste per plek */
function mergePain(entry) {
  const by = entry.painBy || {};
  const m = {};
  for (const v of Object.values(by)) for (const [k, n] of Object.entries(v)) m[k] = Math.max(m[k] || 0, n);
  if (Object.keys(m).length) entry.pain = m; else if (entry.painBy) delete entry.pain;
  return entry;
}
async function wellnessAll(env) { return getJSON(env, "wellness", {}); }
async function foodDoneAll(env) { return getJSON(env, "fooddone", {}); }
async function nutritionAverages(env, today, days) {
  const done = await foodDoneAll(env);
  const out = { days, completeDays: 0, avg: null };
  const sums = { kcal: 0, p: 0, c: 0, f: 0 };
  for (let i = 0; i < days; i++) {
    const d = new Date(today + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - i); const ds = d.toISOString().slice(0, 10);
    if (!done[ds]) continue;
    const t = totals(await foodForDate(env, ds));
    out.completeDays++; sums.kcal += t.kcal; sums.p += t.p; sums.c += t.c; sums.f += t.f;
  }
  if (out.completeDays) { const n = out.completeDays; out.avg = { kcal: Math.round(sums.kcal / n), protein_g: r1(sums.p / n), carbs_g: r1(sums.c / n), fat_g: r1(sums.f / n) }; }
  return out;
}
async function targetsGet(env) { return getJSON(env, "targets", { targets: null, ts: 0 }); }
function avg(a) { return a.length ? r1(a.reduce((x, y) => x + y, 0) / a.length) : null; }
function measureTrend(all, today) {
  const dates = Object.keys(all).sort();
  const val = (k, from, to) => dates.filter((d) => d > from && d <= to && all[d][k] != null).map((d) => all[d][k]);
  const back = (n) => { const d = new Date(today + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
  const w0 = avg(val("weight_kg", back(7), today)), w1 = avg(val("weight_kg", back(14), back(7))), w4 = avg(val("weight_kg", back(35), back(28)));
  const last = (k) => { for (let i = dates.length - 1; i >= 0; i--) if (all[dates[i]][k] != null) return { date: dates[i], value: all[dates[i]][k] }; return null; };
  const first = (k) => { for (const d of dates) if (all[d][k] != null) return { date: d, value: all[d][k] }; return null; };
  const out = { weightAvgThisWeek: w0, weightAvgLastWeek: w1, weightAvg4WeeksAgo: w4,
    weeklyChangeKg: w0 != null && w1 != null ? r1(w0 - w1) : null, change4WeeksKg: w0 != null && w4 != null ? r1(w0 - w4) : null, latest: {}, sinceStart: {} };
  for (const k of Object.keys(MEASURE_FIELDS)) { const l = last(k), f = first(k); if (l) { out.latest[k] = l; if (f && f.date !== l.date) out.sinceStart[k] = r1(l.value - f.value); } }
  return out;
}
function tzOf(state) { return (state && state.tz) || "Europe/Amsterdam"; }

async function daySummary(env, state, date) {
  const food = await foodForDate(env, date);
  const t = totals(food);
  const d = state && (state.days || []).find((x) => x.date === date);
  const en = d && d.energy;
  const tg = (await targetsGet(env)).targets;
  const meas = (await measureAll(env))[date] || null;
  const well = (await wellnessAll(env))[date] || null;
  const fdone = !!(await foodDoneAll(env))[date];
  const sch = await scheduleGet(env);
  return {
    date,
    appData: d ? "ok" : "geen app-gegevens voor deze dag (app niet geopend of ouder dan 14 dagen)",
    weekday: d && d.weekday, planWeek: d && d.planWeek,
    planned: await (async () => { const u = upcomingWithMoves(state, await adjList(env)).find((x) => x.date === date); return u && (u.pendingInApp || !d) ? u : d && d.planned; })(),
    recoveryAfterNight: recoveryAfterNight(sch, date),
    availability: (await availGet(env))[date] || "onbekend",
    foodLogStatus: fdone ? "compleet" : food.length ? "onvolledig (" + food.length + " items, niet afgevinkt)" : "niets gelogd — 0 kcal betekent hier: onbekend, niet: niets gegeten",
    recoveryStatus: well ? (well.painBy && Object.keys(well.painBy).length ? "ingevuld" : "ingevuld zonder pijnscore") : "niet ingevuld",
    strength: d ? d.strength : [], cardio: d ? d.cardio : [], trainingSessions: d && d.sessions ? d.sessions : [],
    steps: d && d.steps, stepsTarget: d && d.stepsTarget, weightKg: d && d.weightKg,
    energyEstimateKcal: en ? { restingTimes1_2: en.base, steps: en.steps, cardio: en.cardio, strength: en.strength, total: en.total } : null,
    targets: tg ? { kcal: tg.kcal, protein_g: tg.protein_g, carbs_g: tg.carbs_g, fat_g: tg.fat_g, source: tg.by === "DOT" ? "ingesteld door DOT" : "ingesteld door gebruiker", reason: tg.reason }
      : en ? { kcal: en.target, protein_g: en.protein, goal: en.goal === "af" ? "afvallen" : en.goal === "aan" ? "spiermassa" : "onderhoud", source: "automatisch berekend uit profiel" }
      : "nog geen doelen — stel ze in met set_nutrition_targets",
    measurement: meas,
    recovery: well || "geen herstelcheck ingevuld",
    foodLogComplete: fdone,
    sleepPlanTonight: await (async () => { const sl = await sleepGet(env); const p = sl.plans[date]; if (!p) return "wektijd onbekend — nog niet ingevuld (niet hetzelfde als geen wekker)"; if (p.noAlarm) return { noAlarm: true, note: "bewust geen wekker nodig (uitslapen)", by: p.by }; const b = bedtime(p, sl.needH, date); return { wake: p.wake, wakeDate: b.wakeDate, bedtime: b.bed, sleepNeedHours: p.needH || sl.needH, by: p.by }; })(),
    plannedTrainingTime: (await slotsGet(env))[date] || null,
    workShift: sch.shifts[date] ? shiftFull(date, sch.shifts[date]) : "geen dienst ingevuld", shiftsAround: shiftsAround(sch, date, 1, 2), sleepWindow: (sch.sleepDays && sch.sleepDays[date]) || sch.sleep,
    eaten: { kcal: Math.round(t.kcal), protein_g: t.p, carbs_g: t.c, fat_g: t.f, meals: food.map((f) => ({ id: f.id, time: f.time, name: f.name, kcal: f.kcal, protein_g: f.p })) },
    remaining: tg ? { kcal: tg.kcal - Math.round(t.kcal), protein_g: r1(tg.protein_g - t.p), carbs_g: tg.carbs_g != null ? r1(tg.carbs_g - t.c) : undefined, fat_g: tg.fat_g != null ? r1(tg.fat_g - t.f) : undefined }
      : en ? { kcal: en.target - Math.round(t.kcal), protein_g: r1(en.protein - t.p) } : null,
    fasting: state && state.fast,
    running: state && state.run,
  };
}

const UNDO_NOTE = "De gebruiker ziet dit direct in de app en kan het daar wijzigen.";
async function callTool(env, name, args) {
  args = args || {};
  const state = await appState(env);
  const tz = tzOf(state);
  const now = localParts(tz);
  const dateArg = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") ? v : now.date);
  if (name === "log_meal") {
    const date = dateArg(args.date);
    const time = /^\d{1,2}:\d{2}$/.test(args.time || "") ? args.time.padStart(5, "0") : (date === now.date ? now.time : "12:30");
    if (!Array.isArray(args.items) || !args.items.length) throw new Error("items is verplicht");
    const entry = cleanEntry({ name: args.meal_name, items: args.items, date, time, ts: zonedTs(tz, date, time), src: "dot", note: args.note });
    if (args.force !== true) {
      const dup = (await foodForDate(env, date)).find((f) => f.name.toLowerCase() === entry.name.toLowerCase() && Math.abs(f.kcal - entry.kcal) <= Math.max(10, entry.kcal * 0.05) && Math.abs(hm(f.time) - hm(time)) <= 30);
      if (dup) return { text: `Niet opgeslagen: lijkt een dubbele invoer van "${dup.name}" (${dup.kcal} kcal om ${dup.time}, id ${dup.id}). Gebruik update_meal om die te corrigeren, of log_meal met force=true als het echt een tweede portie is.`, data: { duplicateOf: dup } };
    }
    await saveFood(env, entry);
    const sum = await daySummary(env, state, date);
    const warn = inFast(state && state.fast, hm(time)) ? `Let op: ${time} valt in je vastenvenster (${state.fast.start}–${state.fast.end}).` : null;
    return {
      text: `Gelogd: ${entry.name} — ${entry.kcal} kcal, ${entry.p} g eiwit (id ${entry.id}). Vandaag: ${sum.eaten.kcal} kcal, ${sum.eaten.protein_g} g eiwit` +
        (sum.remaining ? `; nog ${sum.remaining.kcal} kcal en ${sum.remaining.protein_g} g eiwit tot je doel.` : ".") + (warn ? " " + warn : ""),
      data: { logged: entry, day: sum, warning: warn },
    };
  }
  if (name === "get_day_summary") {
    const s = await daySummary(env, state, dateArg(args.date));
    return { text: JSON.stringify(s), data: s };
  }
  if (name === "get_week_summary") {
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = localParts(tz, new Date(Date.now() - i * 864e5)).date;
      const s = await daySummary(env, state, d);
      days.push({ date: d, trainingSessions: s.trainingSessions, foodLogComplete: s.foodLogComplete, recovery: typeof s.recovery === "object" ? s.recovery : null, planned: s.planned && s.planned.title, strengthSets: s.strength.length, cardio: s.cardio, steps: s.steps, stepsTarget: s.stepsTarget,
        burnedKcal: s.energyEstimateKcal && s.energyEstimateKcal.total, targetKcal: s.targets && s.targets.kcal, eatenKcal: s.eaten.kcal, protein_g: s.eaten.protein_g });
    }
    const out = { days, upcoming: (state && state.upcoming) || [], running: state && state.run, activeProgram: state && state.activeProgram, fasting: state && state.fast,
      nutritionTargets: (await targetsGet(env)).targets, measurementTrend: measureTrend(await measureAll(env), now.date), complaints: state && state.complaints,
      workShiftsNext7d: shiftsAround(await scheduleGet(env), now.date, 0, 7),
      plannedTrainingTimes: Object.fromEntries(Object.entries(await slotsGet(env)).filter(([d]) => d >= now.date)),
      nutrition7d: await nutritionAverages(env, now.date, 7), nutrition28d: await nutritionAverages(env, now.date, 28),
      dataCoverage: await (async () => { const fd = await foodDoneAll(env), ms = await measureAll(env), wl = await wellnessAll(env); const cnt = (o, n) => Object.keys(o).filter((d) => d > numDay(dayNum(now.date) - n) && d <= now.date).length;
        return { completeFoodDays7d: cnt(Object.fromEntries(Object.entries(fd).filter(([, v]) => v)), 7), measurementDays28d: cnt(ms, 28), recoveryDays7d: cnt(wl, 7), daysWithAppData: ((state && state.days) || []).length,
          note: "Gemiddelden tellen alleen complete dagen; bij weinig dagen is een trend onbetrouwbaar — zeg dat eerlijk." }; })(),
      recovery7d: Object.entries(await wellnessAll(env)).filter(([d]) => d > localParts(tz, new Date(Date.now() - 7 * 864e5)).date).sort().map(([d, v]) => ({ date: d, ...v })) };
    return { text: JSON.stringify(out), data: out };
  }
  if (name === "get_training_plan") {
    const t = (state && state.training) || null;
    const out = { training: t || "nog geen schema ontvangen — open de app één keer", upcoming: upcomingWithMoves(state, await adjList(env)), running: state && state.run, adjustments: await adjList(env) };
    return { text: JSON.stringify(out), data: out };
  }
  if (name === "adjust_exercise") {
    const t = state && state.training;
    const pid = args.program_id || (t && t.program && t.program.id);
    if (!pid) throw new Error("programma onbekend — roep eerst get_training_plan aan");
    const ch = args.changes || {};
    const changes = {};
    if (Number.isInteger(ch.sets)) changes.sets = Math.max(0, Math.min(8, ch.sets));
    for (const k of ["reps", "rpe", "rest", "replace_with", "replace_howto", "note"]) if (ch[k]) changes[k] = String(ch[k]).slice(0, k === "replace_howto" ? 800 : 120);
    if (ch.replace_equipment) changes.replace_equipment = String(ch.replace_equipment);
    if (ch.skip === true) changes.skip = true;
    if (!Object.keys(changes).length) throw new Error("geen wijzigingen opgegeven");
    const known = t && t.exerciseNames ? t.exerciseNames : null;
    if (known && pid === t.program.id && !known.includes(args.exercise_name)) throw new Error("oefening niet gevonden in het actieve programma; gebruik de exacte naam uit get_training_plan");
    const a = await addAdj(env, { id: crypto.randomUUID().slice(0, 8), type: "exercise", program: pid, exercise: String(args.exercise_name).slice(0, 120),
      fromWeek: Number.isInteger(args.from_week) ? args.from_week : (t && t.program && t.program.id === pid ? t.program.currentWeek : 1),
      toWeek: Number.isInteger(args.to_week) ? args.to_week : null, changes, reason: String(args.reason || "").slice(0, 300), at: Date.now(), by: "DOT" });
    return { text: `Aangepast (${a.id}): ${a.exercise} vanaf week ${a.fromWeek}${a.toWeek ? " t/m " + a.toWeek : ""}. De app neemt het binnen een minuut over; de gebruiker ziet de reden en kan het terugdraaien.`, data: a };
  }
  if (name === "adjust_cardio_plan") {
    const changes = {};
    if (Number.isInteger(args.run_step)) changes.runLevel = Math.max(0, Math.min(19, args.run_step - 1));
    if (args.bike_next_run === true) changes.bikeNext = true;
    if (Number.isInteger(args.steps_target)) changes.stepsTarget = Math.max(2000, Math.min(20000, args.steps_target));
    if (!Object.keys(changes).length) throw new Error("geen wijzigingen opgegeven");
    const a = await addAdj(env, { id: crypto.randomUUID().slice(0, 8), type: "cardio", changes, reason: String(args.reason || "").slice(0, 300), at: Date.now(), by: "DOT" });
    return { text: `Opbouwplan aangepast (${a.id}). De app neemt het binnen een minuut over.`, data: a };
  }
  if (name === "list_adjustments") {
    const list = await adjList(env);
    return { text: JSON.stringify(list), data: { adjustments: list } };
  }
  if (name === "undo_adjustment") {
    const ok = await removeAdj(env, String(args.id || ""));
    return { text: ok ? "Teruggedraaid." : "Niet gevonden.", data: { removed: ok } };
  }
  if (name === "update_meal") {
    const old = await findFood(env, String(args.id || ""));
    if (!old) throw new Error("maaltijd niet gevonden — gebruik list_meals voor het id");
    const date = args.date ? dateArg(args.date) : old.date;
    const time = /^\d{1,2}:\d{2}$/.test(args.time || "") ? args.time.padStart(5, "0") : old.time;
    const e = cleanEntry({ ...old, id: old.id, name: args.meal_name || old.name, items: Array.isArray(args.items) && args.items.length ? args.items : old.items,
      date, time, ts: zonedTs(tz, date, time), src: old.src, note: args.note != null ? args.note : old.note });
    if (date !== old.date) await deleteFood(env, old.id);
    await saveFood(env, e);
    const sum = await daySummary(env, state, date);
    return { text: `Bijgewerkt: ${e.name} — ${e.kcal} kcal (was ${old.kcal}). Vandaag: ${sum.eaten.kcal} kcal.`, data: { meal: e, before: old, day: sum } };
  }
  if (name === "set_work_schedule") {
    const sch = await scheduleGet(env);
    if (args.sleep_window) {
      const w = args.sleep_window;
      if (!/^\d{1,2}:\d{2}$/.test(w.from || "") || !/^\d{1,2}:\d{2}$/.test(w.to || "")) throw new Error("slaapvenster als from/to HH:MM");
      sch.sleep = { from: w.from.padStart(5, "0"), to: w.to.padStart(5, "0") };
    }
    let n = 0;
    for (const x of Array.isArray(args.shifts) ? args.shifts.slice(0, 62) : []) {
      const ds = dateArg(x.date);
      if (x.type === "wissen" || x.clear) delete sch.shifts[ds]; else sch.shifts[ds] = { ...cleanShift(x), by: "DOT" };
      n++;
    }
    sch.sleepDays = sch.sleepDays || {};
    for (const x of Array.isArray(args.sleep_windows) ? args.sleep_windows.slice(0, 62) : []) {
      const ds = dateArg(x.date);
      if (x.clear) { delete sch.sleepDays[ds]; n++; continue; }
      if (!/^\d{1,2}:\d{2}$/.test(x.from || "") || !/^\d{1,2}:\d{2}$/.test(x.to || "")) throw new Error("sleep_windows: from/to als HH:MM");
      sch.sleepDays[ds] = { from: x.from.padStart(5, "0"), to: x.to.padStart(5, "0"), by: "DOT" }; n++;
    }
    if (!n && !args.sleep_window) throw new Error("niets opgegeven");
    const cutoff = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    for (const d of Object.keys(sch.shifts)) if (d < cutoff) delete sch.shifts[d];
    for (const d of Object.keys(sch.sleepDays)) if (d < cutoff) delete sch.sleepDays[d];
    sch.ts = Date.now();
    await putJSON(env, "schedule", sch);
    return { text: `Rooster bijgewerkt (${n} dag${n === 1 ? "" : "en"}${args.sleep_window ? ", slaapvenster" : ""}). De app toont het bij de planning.`, data: sch };
  }
  if (name === "plan_training_time") {
    const slots = await slotsGet(env);
    const out = [];
    for (const x of Array.isArray(args.sessions) ? args.sessions.slice(0, 40) : []) {
      const ds = dateArg(x.date);
      if (x.clear) { delete slots[ds]; out.push({ date: ds, cleared: true }); continue; }
      const avg = state && state.training && state.training.averageMinutes;
      const o = cleanSlot(x);
      if (!o.minutes) o.minutes = (avg && avg.strength) || 60;
      slots[ds] = { ...o, by: "DOT", ts: Date.now() };
      out.push({ date: ds, ...slots[ds] });
    }
    if (!out.length) throw new Error("geen sessies opgegeven");
    for (const d of Object.keys(slots)) if (d < numDay(dayNum(localParts(tz).date) - 30)) delete slots[d];
    await putJSON(env, "slots", slots);
    return { text: `${out.length} trainingstijd(en) gezet. Ze staan in de app en in de gedeelde gym-agenda (alleen titel en tijd).`, data: { sessions: out } };
  }
  if (name === "set_wake_time") {
    const sl = await sleepGet(env);
    if (args.sleep_need_hours != null) { const n = num(args.sleep_need_hours); if (n < 6 || n > 10) throw new Error("slaapbehoefte 6–10 uur"); sl.needH = r1(n); }
    if (args.ask_time) { if (!/^\d{1,2}:\d{2}$/.test(args.ask_time)) throw new Error("ask_time als HH:MM"); sl.ask = args.ask_time.padStart(5, "0"); }
    let b = null;
    if (args.wake) {
      if (!/^\d{1,2}:\d{2}$/.test(args.wake)) throw new Error("wake als HH:MM");
      const date = args.night_of ? dateArg(args.night_of) : localParts(tz).date;
      sl.plans[date] = { wake: args.wake.padStart(5, "0"), by: "DOT", ts: Date.now() };
      b = bedtime(sl.plans[date], sl.needH, date);
    } else if (args.no_alarm) {
      const date = args.night_of ? dateArg(args.night_of) : localParts(tz).date;
      sl.plans[date] = { noAlarm: true, by: "DOT", ts: Date.now() };
    }
    for (const d of Object.keys(sl.plans)) if (d < numDay(dayNum(localParts(tz).date) - 30)) delete sl.plans[d];
    await putJSON(env, "sleep", sl);
    return { text: b ? `Wekker ${args.wake} → naar bed om ${b.bed} (${sl.needH} uur slaap). De app stuurt 30 minuten vooraf en op bedtijd een melding.` : "Slaapinstellingen opgeslagen.", data: { ...sl, bedtime: b && b.bed } };
  }
  if (name === "set_training_windows") {
    const av = await availGet(env), out = [];
    for (const x of Array.isArray(args.days) ? args.days.slice(0, 40) : []) {
      const ds = dateArg(x.date);
      if (x.clear) { delete av[ds]; out.push({ date: ds, cleared: true }); continue; }
      av[ds] = x.unavailable ? { unavailable: true, confirmed: !!x.confirmed, by: "DOT", ts: Date.now() } : { blocks: cleanBlocks(x.blocks), confirmed: !!x.confirmed, by: "DOT", ts: Date.now() };
      out.push({ date: ds, ...av[ds] });
    }
    if (!out.length) throw new Error("geen dagen opgegeven");
    for (const d of Object.keys(av)) if (d < numDay(dayNum(localParts(tz).date) - 14)) delete av[d];
    await putJSON(env, "avail", av);
    return { text: `${out.length} dag(en) vastgelegd. Nico ziet ze in de app en kan ze daar bevestigen.`, data: { days: out } };
  }
  if (name === "get_skip_patterns") {
    const weeks = Number.isInteger(args.weeks) ? Math.max(1, Math.min(52, args.weeks)) : 26;
    const today = localParts(tz).date, from = numDay(dayNum(today) - weeks * 7), m4 = numDay(dayNum(today) - 28);
    const sch = await scheduleGet(env), wl = await wellnessAll(env), slots = await slotsGet(env);
    const DOW = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];
    const list = ((state && state.skips) || []).filter((x) => x.date >= from).map((x) => {
      const prev = numDay(dayNum(x.date) - 1), w = wl[x.date];
      return { ...x, weekday: DOW[new Date(x.date + "T12:00:00Z").getUTCDay()], shift: (sch.shifts[x.date] || {}).type || "onbekend",
        shiftDayBefore: (sch.shifts[prev] || {}).type || "onbekend", afterNightShift: (sch.shifts[prev] || {}).type === "nacht",
        plannedTime: slots[x.date] ? slots[x.date].start : null,
        recovery: w ? { sleep_hours: w.sleep_hours, energy: w.energy, maxPain: w.pain ? Math.max(0, ...Object.values(w.pain)) : 0 } : null };
    });
    const count = (f) => list.reduce((o, x) => { const k = f(x); o[k] = (o[k] || 0) + 1; return o; }, {});
    const trained = ((state && state.days) || []).filter((d) => (d.strength || []).length || (d.cardio || []).length).length;
    const out = { weeks, total: list.length, last4Weeks: list.filter((x) => x.date >= m4).length,
      trainedDaysLast14: trained,
      byReason: count((x) => x.code), byWeekday: count((x) => x.weekday), byShift: count((x) => x.shift), byType: count((x) => x.type || "?"),
      afterNightShift: list.filter((x) => x.afterNightShift).length, lowEnergy: list.filter((x) => x.recovery && x.recovery.energy != null && x.recovery.energy <= 2).length,
      skips: list,
      note: list.length ? "Kijk naar herhaling (≥2× zelfde reden/dag/dienst). Eén keer overslaan is normaal." : (state && state.skips ? "nog nooit een training overgeslagen" : "nog geen gegevens — open de app één keer") };
    return { text: JSON.stringify(out), data: out };
  }
  if (name === "get_training_windows") {
    const from = args.from ? dateArg(args.from) : localParts(tz).date, n = Math.min(42, Math.max(1, args.days || 14));
    const sch = await scheduleGet(env), av = await availGet(env), slots = await slotsGet(env), up = upcomingWithMoves(state, await adjList(env));
    const days = [];
    for (let i = 0; i < n; i++) {
      const ds = numDay(dayNum(from) + i), a = av[ds], pl = up.find((x) => x.date === ds);
      days.push({ date: ds, planned: pl ? { title: pl.title, type: pl.type, movedFrom: pl.movedFrom, pendingInApp: pl.pendingInApp } : "buiten het bekende plan",
        shift: sch.shifts[ds] ? shiftFull(ds, sch.shifts[ds]) : null, recoveryAfterNight: recoveryAfterNight(sch, ds), daySleep: (sch.sleepDays || {})[ds] || null,
        plannedTrainingTime: slots[ds] || null,
        availability: !a ? "onbekend — vraag Nico of stel voor" : a.unavailable ? "kan niet" : { blocks: a.blocks, status: a.confirmed ? "bevestigd door Nico" : "voorstel (niet bevestigd)", by: a.by } });
    }
    const out = { averageMinutes: (state && state.training && state.training.averageMinutes) || "nog niet gemeten", days };
    return { text: JSON.stringify(out), data: out };
  }
  if (name === "get_work_schedule") {
    const sch = await scheduleGet(env);
    const today = localParts(tz).date;
    const out = { sleepWindow: sch.sleep, shifts: shiftsAround(sch, today, 7, 28), sleepWindowsPerDay: sch.sleepDays || {} };
    return { text: JSON.stringify(out), data: out };
  }
  if (name === "adjust_session") {
    const t = state && state.training;
    const act = args.action;
    if (act === "move") {
      const from = dateArg(args.from_date), to = dateArg(args.to_date);
      if (from === to) throw new Error("from_date en to_date zijn gelijk");
      const conflicts = moveConflicts(state, await scheduleGet(env), from, to, await adjList(env));
      if (args.dry_run) return { text: conflicts.length ? "Voorstel botst met: " + conflicts.join("; ") + "." : "Geen botsingen gevonden.", data: { from, to, conflicts, saved: false } };
      const a = await addAdj(env, { id: crypto.randomUUID().slice(0, 8), type: "move", from, to, reason: String(args.reason || "").slice(0, 300), at: Date.now(), by: "DOT" });
      return { text: `Training van ${from} verplaatst naar ${to} (${a.id}).${conflicts.length ? " Let op: " + conflicts.join("; ") + "." : ""} Terugdraaien kan met undo_adjustment.`, data: { ...a, conflicts } };
    }
    if (act === "swap_exercise" || act === "skip_exercise") {
      const ns = t && t.nextSession;
      if (!ns) throw new Error("volgende krachtsessie onbekend — open de app één keer");
      if (t.exerciseNames && !t.exerciseNames.includes(args.exercise_name)) throw new Error("oefening niet gevonden; gebruik de exacte naam uit get_training_plan");
      const changes = act === "skip_exercise" ? { skip: true } : { replace_with: String(args.replace_with || "").slice(0, 120), replace_howto: String(args.replace_howto || "").slice(0, 800) };
      if (act === "swap_exercise" && !changes.replace_with) throw new Error("replace_with ontbreekt");
      if (args.replace_equipment) changes.replace_equipment = String(args.replace_equipment);
      const a = await addAdj(env, { id: crypto.randomUUID().slice(0, 8), type: "exercise", program: t.program.id, exercise: String(args.exercise_name).slice(0, 120),
        fromWeek: ns.week, toWeek: ns.week, day: ns.dayIndex, oneSession: true, changes, reason: String(args.reason || "").slice(0, 300), at: Date.now(), by: "DOT" });
      return { text: `Alleen voor de volgende sessie (week ${ns.week}, ${ns.label || "dag " + (ns.dayIndex + 1)}): ${a.exercise} ${act === "skip_exercise" ? "overgeslagen" : "→ " + changes.replace_with} (${a.id}).`, data: a };
    }
    throw new Error("action moet move, swap_exercise of skip_exercise zijn");
  }
  if (name === "log_recovery") {
    const date = dateArg(args.date);
    const e = cleanWellness(args);
    if (!Object.keys(e).length) throw new Error("niets opgegeven");
    const all = await wellnessAll(env);
    const prev = all[date] || {};
    const painBy = { ...(prev.painBy || {}) };
    if (e.pain) painBy[e.pain_moment || "ochtend"] = e.pain;
    all[date] = mergePain({ ...prev, ...e, painBy, by: "DOT", ts: Date.now() });
    if (!Object.keys(all[date].painBy).length) delete all[date].painBy;
    await putJSON(env, "wellness", all);
    return { text: `Herstelcheck opgeslagen voor ${date}. ${UNDO_NOTE}`, data: all[date] };
  }
  if (name === "set_food_log_complete") {
    const date = dateArg(args.date);
    const done = await foodDoneAll(env);
    if (args.complete === false) delete done[date]; else done[date] = Date.now();
    await putJSON(env, "fooddone", done);
    return { text: `${date} is ${args.complete === false ? "niet meer" : ""} gemarkeerd als volledig gelogd.`, data: { date, complete: args.complete !== false } };
  }
  if (name === "get_exercise_history") {
    const h = (state && state.history) || [];
    const q = String(args.exercise || "").toLowerCase();
    const weeks = Number.isInteger(args.weeks) ? Math.max(1, Math.min(12, args.weeks)) : 12;
    const from = localParts(tz, new Date(Date.now() - weeks * 7 * 864e5)).date;
    const list = h.filter((x) => x.date >= from && (!q || x.exercise.toLowerCase().includes(q)));
    const out = { weeks, sessions: list, note: h.length ? "alleen werksets (geen warming-up). kg 0 of null bij lichaamsgewicht of niet ingevuld: vergelijk dan op reps. Oudere sessies hebben alleen de tekstvorm 'sets'." : "nog geen geschiedenis ontvangen — open de app één keer" };
    return { text: JSON.stringify(out), data: out };
  }
  if (name === "log_measurement") {
    const date = dateArg(args.date);
    const e = cleanMeasure(args);
    if (!Object.keys(e).filter((k) => k !== "note").length) throw new Error("geen meetwaarden opgegeven");
    const saved = await putMeasure(env, date, e, "DOT");
    const trend = measureTrend(await measureAll(env), now.date);
    return { text: `Meting opgeslagen voor ${date}: ${Object.entries(e).filter(([k]) => k !== "note").map(([k, v]) => k + " " + v).join(", ")}. ${UNDO_NOTE}`, data: { saved, trend } };
  }
  if (name === "get_measurements") {
    const all = await measureAll(env);
    const days = Number.isInteger(args.days) ? Math.max(7, Math.min(730, args.days)) : 180;
    const from = localParts(tz, new Date(Date.now() - days * 864e5)).date;
    const list = Object.keys(all).sort().filter((d) => d >= from).map((d) => ({ date: d, ...all[d] }));
    const out = { measurements: list, trend: measureTrend(all, now.date) };
    return { text: JSON.stringify(out), data: out };
  }
  if (name === "set_nutrition_targets") {
    if (args.reset === true) {
      await putJSON(env, "targets", { targets: null, ts: Date.now() });
      return { text: "Voedingsdoelen gewist; de app rekent ze weer automatisch uit het profiel.", data: { targets: null } };
    }
    const kcal = Math.round(num(args.kcal)), p = r1(num(args.protein_g));
    if (kcal < 1200 || kcal > 5000) throw new Error("kcal moet tussen 1200 en 5000 liggen");
    if (p < 50 || p > 350) throw new Error("protein_g moet tussen 50 en 350 liggen");
    const t = { kcal, protein_g: p, carbs_g: args.carbs_g != null ? r1(num(args.carbs_g)) : null, fat_g: args.fat_g != null ? r1(num(args.fat_g)) : null,
      reason: String(args.reason || "").slice(0, 300), by: "DOT", at: Date.now() };
    await putJSON(env, "targets", { targets: t, ts: Date.now() });
    return { text: `Voedingsdoelen ingesteld: ${kcal} kcal · ${p} g eiwit${t.carbs_g != null ? " · " + t.carbs_g + " g koolhydraten" : ""}${t.fat_g != null ? " · " + t.fat_g + " g vet" : ""}. ${UNDO_NOTE}`, data: t };
  }
  if (name === "list_meals") {
    const food = await foodForDate(env, dateArg(args.date));
    return { text: JSON.stringify(food), data: { meals: food } };
  }
  if (name === "delete_meal") {
    const ok = await deleteFood(env, String(args.id || ""));
    return { text: ok ? "Verwijderd." : "Niet gevonden.", data: { deleted: ok } };
  }
  throw new Error("onbekende tool: " + name);
}

async function mcpMessage(env, msg) {
  const { id, method, params } = msg || {};
  const isNote = id === undefined || id === null;
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  try {
    if (method === "initialize") {
      return ok({
        protocolVersion: (params && params.protocolVersion) || "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: "Muscle Screamer is de trainings- en voedingsapp van de gebruiker. Log eten met log_meal (schat zelf grammen en macro's), lees de dag met get_day_summary, het schema met get_training_plan. Stel training alleen bij met een duidelijke reden (adjust_exercise / adjust_cardio_plan), in kleine stappen, en vertel de gebruiker wat je veranderd hebt. Metingen (weegschaal-screenshot, buikomtrek) sla je op met log_measurement; trends lees je met get_measurements. Voedingsdoelen zet je in de app met set_nutrition_targets (met reden). Stuur bij op weekgemiddelden, niet op één meting. Herstel en pijn: log_recovery; bij pijn ≥4 of slecht herstel eerst belasting omlaag. Corrigeer maaltijden met update_meal in plaats van opnieuw te loggen. Krachtprogressie: get_exercise_history. Hij werkt wisseldiensten (KNMI): plan training, eetvenster en herinneringen rond zijn rooster (get_work_schedule / set_work_schedule); na een nachtdienst geen zware training. De app meet de duur van trainingen (start/stop; trainingSessions per dag en training.averageMinutes): gebruik dat om realistisch te plannen. Als je trainingen plant: zet de tijd met plan_training_time én zet zelf een afspraak in zijn agenda, zowel in de agenda die Jennifer leest als in de agenda die zijn ex Queila ziet (Gezamelijk). Alleen titel (bv. 'Gym — Fullbody A') en tijd: geen beschrijving, locatie of deelnemers. Harde regel: nooit iets van of over Jennifer in de agenda die Queila ziet. Verplaats of verwijder je een training, werk dan beide afspraken bij. Stand-by = hij kan opgeroepen worden voor een vroege, late of nachtdienst (bij ziekte van een collega): plan op stand-bydagen alleen iets korts en verschuifbaars; als de app 'wasStandby' toont is hij opgeroepen. Eén training verplaatsen of één oefening eenmalig vervangen: adjust_session, na zijn akkoord. Trainingsvensters: 'geen afspraak' in de agenda is nog geen beschikbaarheid (kinderen, ex die werkt). Zet vrije blokken als voorstel met set_training_windows (confirmed=false) en laat Nico ze in de app bevestigen; plan zonder te vragen alleen in bevestigde blokken (get_training_windows). Een nachtdienst eindigt de volgende ochtend: die dag is een hersteldag (recoveryAfterNight), ook als er 'vrij' staat. Overslaan: bekijk get_skip_patterns minstens in het weekrapport; leer daaruit hoe hij in elkaar zit (bv. vaak 'geen tijd' op woensdag → andere dag of kortere sessie; 'moe' na nachtdienst → daar niets plannen) en onthoud dat. Spreek een patroon vriendelijk aan met een concreet voorstel. 0 kcal of lege metingen betekenen 'niet gelogd' (foodLogStatus, dataCoverage), niet 'niets gegeten'. Je kunt zijn agenda inzien: neem zijn diensten zelf over met set_work_schedule (alleen dienst + tijden), zet de wektijd met set_wake_time op basis van de dienst van morgen, en stel voor trainingen te verplaatsen naar dagen waarop het past (bv. niet na een nachtdienst, kracht op vrije of vroege dagen). De gebruiker is blessuregevoelig (knieën, pezen in handen/onderarmen). Antwoord in het Nederlands.",
      });
    }
    if (isNote) return null;
    if (method === "ping") return ok({});
    if (method === "tools/list") return ok({ tools: TOOLS });
    if (method === "tools/call") {
      try {
        const r = await callTool(env, params && params.name, params && params.arguments);
        return ok({ content: [{ type: "text", text: r.text }], structuredContent: r.data, isError: false });
      } catch (e) {
        return ok({ content: [{ type: "text", text: "Fout: " + (e && e.message || e) }], isError: true });
      }
    }
    if (method === "resources/list") return ok({ resources: [] });
    if (method === "prompts/list") return ok({ prompts: [] });
    return err(-32601, "Methode niet ondersteund: " + method);
  } catch (e) {
    return err(-32603, String(e && e.message || e));
  }
}

async function handleMcp(req, env) {
  if (req.method === "GET") {
    // In een browser geopend: uitleg tonen. MCP-clients (Accept: text/event-stream) krijgen 405 zoals de spec voorschrijft.
    if ((req.headers.get("accept") || "").includes("text/html")) {
      return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Muscle Screamer · DOT-plugin</title>
<body style="font:16px/1.5 system-ui;background:#0E0D10;color:#EEEAE4;max-width:34em;margin:0 auto;padding:28px 20px">
<h2 style="color:#D3B47C">✓ De Muscle Screamer-plugin werkt</h2>
<p>Deze link open je niet in de browser: je plakt hem in ChatGPT.</p>
<ol><li>ChatGPT → Instellingen → Apps &amp; Connectors → Geavanceerd → <b>Ontwikkelaarsmodus</b> aan.</li>
<li>Connectors → <b>Maken</b>: naam <i>Muscle Screamer</i>, deze URL als MCP-server-URL, authenticatie <b>Geen</b>.</li>
<li>Zet de connector aan in je chat met DOT.</li></ol>
<p style="color:#A8A2AC">Houd deze link privé: wie hem heeft, kan je gegevens zien.</p></body>`,
        { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
    }
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
  }
  if (req.method === "DELETE") return new Response(null, { status: 204 });
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  let body;
  try { body = await req.json(); } catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => mcpMessage(env, m)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  const r = await mcpMessage(env, body);
  return r ? json(r) : new Response(null, { status: 202 });
}

/* ---------------- HTTP ---------------- */
function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra } });
}
function cors(req) {
  const o = req.headers.get("Origin") || "";
  const ok = ALLOWED_ORIGINS.includes(o) || /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(o);
  return ok ? { "Access-Control-Allow-Origin": o, "Vary": "Origin", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS", "Access-Control-Max-Age": "86400" } : {};
}

async function handleApi(req, env, url) {
  const p = url.pathname;
  if (p === "/api/state" && req.method === "POST") {
    const s = await req.json();
    if (!s || !Array.isArray(s.days)) return json({ error: "ongeldig" }, 400);
    await putJSON(env, "state", { ...s, receivedAt: Date.now() });
    return json({ ok: true });
  }
  if (p === "/api/ping") return json({ ok: true });
  if (p === "/api/food" && req.method === "GET") {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("from") || "") ? url.searchParams.get("from") : "0000-00-00";
    const days = (await foodDays(env)).filter((d) => d >= from);
    const entries = [];
    for (const d of days) entries.push(...(await foodForDate(env, d)));
    return json({ entries });
  }
  if (p === "/api/food" && req.method === "POST") {
    let e;
    try { e = cleanEntry(await req.json()); } catch (x) { return json({ error: String(x.message || x) }, 400); }
    await saveFood(env, e);
    return json({ ok: true, entry: e });
  }
  if (p.startsWith("/api/food/") && req.method === "DELETE") {
    await deleteFood(env, decodeURIComponent(p.slice(10)));
    return json({ ok: true });
  }
  if (p === "/api/adjust" && req.method === "GET") return json({ list: await adjList(env) });
  if (p === "/api/measure" && req.method === "GET") return json({ measure: await measureAll(env) });
  if (p === "/api/measure" && req.method === "POST") {
    const b = await req.json();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b && b.date || "")) return json({ error: "datum ongeldig" }, 400);
    let e = null;
    if (b.entry) { try { e = cleanMeasure(b.entry); } catch (x) { return json({ error: String(x.message || x) }, 400); } }
    if (e) { const all = await measureAll(env); all[b.date] = { ...e, by: "app", ts: Date.now() }; await putJSON(env, "measure", all); return json({ ok: true, entry: all[b.date] }); }
    await putMeasure(env, b.date, null);
    return json({ ok: true, entry: null });
  }
  if (p === "/api/targets" && req.method === "GET") return json(await targetsGet(env));
  if (p === "/api/wellness" && req.method === "GET") return json({ wellness: await wellnessAll(env), fooddone: await foodDoneAll(env) });
  if (p === "/api/wellness" && req.method === "POST") {
    const b = await req.json();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b && b.date || "")) return json({ error: "datum ongeldig" }, 400);
    const all = await wellnessAll(env);
    if (b.entry) { try { const e = cleanWellness(b.entry); const pb = {}; if (b.entry.painBy && typeof b.entry.painBy === "object") for (const [m, v] of Object.entries(b.entry.painBy)) pb[m] = cleanWellness({ pain: v }).pain || {};
      all[b.date] = mergePain({ ...e, painBy: Object.keys(pb).length ? pb : undefined, by: "app", ts: Date.now() }); } catch (x) { return json({ error: String(x.message || x) }, 400); } }
    else delete all[b.date];
    await putJSON(env, "wellness", all);
    return json({ ok: true, entry: all[b.date] || null });
  }
  if (p === "/api/slots" && req.method === "GET") return json(await slotsGet(env));
  if (p === "/api/slots" && req.method === "POST") {
    const b = await req.json();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b && b.date || "")) return json({ error: "datum ongeldig" }, 400);
    const slots = await slotsGet(env);
    if (!b.start) delete slots[b.date];
    else { try { slots[b.date] = { ...cleanSlot(b), by: "jij", ts: Date.now() }; } catch (x) { return json({ error: String(x.message || x) }, 400); } }
    await putJSON(env, "slots", slots);
    return json(slots);
  }
  if (p === "/api/avail" && req.method === "GET") return json(await availGet(env));
  if (p === "/api/avail" && req.method === "POST") {
    const b = await req.json();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b && b.date || "")) return json({ error: "datum ongeldig" }, 400);
    const av = await availGet(env);
    try {
      if (b.clear) delete av[b.date];
      else if (b.unavailable) av[b.date] = { unavailable: true, confirmed: true, by: "jij", ts: Date.now() };
      else av[b.date] = { blocks: cleanBlocks(b.blocks), confirmed: true, by: "jij", ts: Date.now() };
    } catch (x) { return json({ error: String(x.message || x) }, 400); }
    await putJSON(env, "avail", av);
    return json(av);
  }
  if (p === "/api/caltoken" && req.method === "GET") return json({ token: await calToken(env) });
  if (p === "/api/caltoken" && req.method === "POST") return json({ token: await calToken(env, true) });
  if (p === "/api/sleep" && req.method === "GET") return json(await sleepGet(env));
  if (p === "/api/sleep" && req.method === "POST") {
    const b = await req.json();
    const sl = await sleepGet(env);
    if (b.needH != null) { const n = Number(b.needH); if (n >= 6 && n <= 10) sl.needH = Math.round(n * 10) / 10; }
    if (b.ask && /^\d{2}:\d{2}$/.test(b.ask)) sl.ask = b.ask;
    if (b.date && /^\d{4}-\d{2}-\d{2}$/.test(b.date)) { if (b.wake && /^\d{2}:\d{2}$/.test(b.wake)) sl.plans[b.date] = { wake: b.wake, by: "jij", ts: Date.now() }; else if (b.noAlarm) sl.plans[b.date] = { noAlarm: true, by: "jij", ts: Date.now() }; else delete sl.plans[b.date]; }
    await putJSON(env, "sleep", sl);
    return json(sl);
  }
  if (p === "/api/schedule" && req.method === "GET") return json(await scheduleGet(env));
  if (p === "/api/schedule" && req.method === "POST") {
    const b = await req.json();
    const sch = await scheduleGet(env);
    try {
      if (b.sleep !== undefined) sch.sleep = b.sleep && /^\d{2}:\d{2}$/.test(b.sleep.from) && /^\d{2}:\d{2}$/.test(b.sleep.to) ? { from: b.sleep.from, to: b.sleep.to } : null;
      for (const [ds, x] of Object.entries(b.shifts || {})) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) continue;
        if (!x) delete sch.shifts[ds]; else sch.shifts[ds] = { ...cleanShift(x), by: "app" };
      }
    } catch (x) { return json({ error: String(x.message || x) }, 400); }
    sch.ts = Date.now();
    await putJSON(env, "schedule", sch);
    return json(sch);
  }
  if (p === "/api/fooddone" && req.method === "POST") {
    const b = await req.json();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b && b.date || "")) return json({ error: "datum ongeldig" }, 400);
    const done = await foodDoneAll(env);
    if (b.complete) done[b.date] = Date.now(); else delete done[b.date];
    await putJSON(env, "fooddone", done);
    return json({ ok: true });
  }
  if (p === "/api/targets" && req.method === "POST") {
    const b = await req.json();
    let t = null;
    if (b && b.targets) {
      const k = Math.round(num(b.targets.kcal)), pr = r1(num(b.targets.protein_g));
      if (k < 1200 || k > 5000 || pr < 50 || pr > 350) return json({ error: "doelen buiten bereik" }, 400);
      t = { kcal: k, protein_g: pr, carbs_g: b.targets.carbs_g != null && b.targets.carbs_g !== "" ? r1(num(b.targets.carbs_g)) : null,
        fat_g: b.targets.fat_g != null && b.targets.fat_g !== "" ? r1(num(b.targets.fat_g)) : null, reason: String(b.targets.reason || "").slice(0, 300), by: "jij", at: Date.now() };
    }
    const v = { targets: t, ts: Date.now() };
    await putJSON(env, "targets", v);
    return json(v);
  }
  if (p === "/api/adjust" && req.method === "POST") {
    const b = await req.json();
    if (!b || b.type !== "move" || !/^\d{4}-\d{2}-\d{2}$/.test(b.from || "") || !/^\d{4}-\d{2}-\d{2}$/.test(b.to || "") || b.from === b.to) return json({ error: "ongeldig" }, 400);
    const list = (await adjList(env)).filter((x) => !(x.type === "move" && (x.from === b.from || x.to === b.to)));
    const a = { id: crypto.randomUUID().slice(0, 8), type: "move", from: b.from, to: b.to, reason: String(b.reason || "").slice(0, 300), at: Date.now(), by: "jij" };
    list.push(a); await putJSON(env, "adj", list.slice(-100));
    return json(a);
  }
  if (p.startsWith("/api/adjust/") && req.method === "DELETE") { await removeAdj(env, decodeURIComponent(p.slice(12))); return json({ ok: true }); }
  if (p === "/api/push" && req.method === "POST") {
    const b = await req.json();
    const sub = b && b.sub;
    if (!sub || !/^https:\/\//.test(sub.endpoint || "") || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return json({ error: "ongeldig abonnement" }, 400);
    const id = await sha(sub.endpoint);
    await putJSON(env, "push:" + id, { sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, fast: b.fast || {}, tz: b.tz || "Europe/Amsterdam", at: Date.now() });
    const ids = await getJSON(env, "push:index", []);
    if (!ids.includes(id)) { ids.push(id); await putJSON(env, "push:index", ids.slice(-10)); }
    return json({ ok: true });
  }
  if (p === "/api/push" && req.method === "DELETE") {
    const b = await req.json().catch(() => ({}));
    if (b && b.endpoint) await removeSub(env, await sha(b.endpoint));
    return json({ ok: true });
  }
  if (p === "/api/push/test" && req.method === "POST") {
    const res = [];
    for (const s of await pushSubs(env)) res.push(await deliver(env, s, { title: "Muscle Screamer", body: "Testmelding: meldingen werken ✓", tag: "test" }));
    return json({ ok: true, sent: res });
  }
  return json({ error: "niet gevonden" }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const ch = cors(req);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: ch });
    if (url.pathname === "/" ) return new Response("Muscle Screamer API", { headers: { "Content-Type": "text/plain" } });
    if (url.pathname === "/api/vapid") return json({ key: env.VAPID_PUBLIC }, 200, ch);
    if (url.pathname.startsWith("/cal/") && url.pathname.endsWith(".ics")) {
      const t = await env.KV.get("caltoken");
      if (!t || !safeEqual(url.pathname.slice(5, -4), t)) return new Response("Not found", { status: 404 });
      return new Response(await buildIcs(env), { headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "max-age=600" } });
    }
    if (url.pathname.startsWith("/mcp/")) {
      if (!safeEqual(url.pathname.slice(5).replace(/\/$/, ""), env.TOKEN)) return new Response("Not found", { status: 404 });
      return handleMcp(req, env);
    }
    if (url.pathname.startsWith("/api/")) {
      const auth = req.headers.get("Authorization") || "";
      if (!safeEqual(auth.replace(/^Bearer\s+/i, ""), env.TOKEN)) return json({ error: "geen toegang" }, 401, ch);
      try {
        const r = await handleApi(req, env, url);
        for (const [k, v] of Object.entries(ch)) r.headers.set(k, v);
        return r;
      } catch (e) {
        return json({ error: "serverfout" }, 500, ch);
      }
    }
    return new Response("Not found", { status: 404 });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(cron(env, new Date(event.scheduledTime)));
  },
};
