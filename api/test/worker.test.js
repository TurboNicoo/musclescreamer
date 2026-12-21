// Lokale tests van de Worker — geen netwerk: KV en push-dienst zijn nagebootst.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import * as ece from "http_ece";
import worker, { encryptPayload, cron, zonedTs, localParts } from "../src/worker.js";

class FakeKV {
  constructor() { this.m = new Map(); }
  async get(k, type) { const v = this.m.get(k); if (v == null) return null; return type === "json" ? JSON.parse(v) : v; }
  async put(k, v) { this.m.set(k, v); }
  async delete(k) { this.m.delete(k); }
}
function makeEnv() {
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url");
  return { KV: new FakeKV(), TOKEN: "t".repeat(43), VAPID_PUBLIC: pub, VAPID_PRIVATE_JWK: JSON.stringify(jwk), VAPID_SUB: "https://example.test/" };
}
const B = "https://api.test";
const call = (env, path, opt = {}) => worker.fetch(new Request(B + path, {
  method: opt.method || "GET",
  headers: { "Content-Type": "application/json", ...(opt.auth === false ? {} : { Authorization: "Bearer " + env.TOKEN }), ...(opt.headers || {}) },
  body: opt.body ? JSON.stringify(opt.body) : undefined,
}), env);
const mcp = async (env, method, params, id = 1) => (await (await call(env, "/mcp/" + env.TOKEN, { method: "POST", auth: false, body: { jsonrpc: "2.0", id, method, params } })).json());

test("push-payload is te ontsleutelen door de ontvanger (RFC 8291)", async () => {
  const ua = crypto.createECDH("prime256v1"); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const body = await encryptPayload(ua.getPublicKey().toString("base64url"), auth.toString("base64url"), new TextEncoder().encode('{"title":"hoi"}'));
  const plain = ece.decrypt(Buffer.from(body), { version: "aes128gcm", privateKey: ua, authSecret: auth.toString("base64url") });
  assert.equal(plain.toString(), '{"title":"hoi"}');
});

test("zonder of met verkeerde code geen toegang", async () => {
  const env = makeEnv();
  assert.equal((await call(env, "/api/ping", { auth: false })).status, 401);
  assert.equal((await call(env, "/api/ping", { headers: { Authorization: "Bearer fout" } })).status, 401);
  assert.equal((await call(env, "/api/ping")).status, 200);
  assert.equal((await call(env, "/mcp/fout", { method: "POST", auth: false, body: {} })).status, 404);
});

test("CORS alleen voor de app", async () => {
  const env = makeEnv();
  const ok = await call(env, "/api/ping", { method: "OPTIONS", headers: { Origin: "https://turbonicoo.github.io" } });
  assert.equal(ok.headers.get("Access-Control-Allow-Origin"), "https://turbonicoo.github.io");
  const bad = await call(env, "/api/ping", { method: "OPTIONS", headers: { Origin: "https://evil.test" } });
  assert.equal(bad.headers.get("Access-Control-Allow-Origin"), null);
});

test("eten van de app opslaan, ophalen en verwijderen", async () => {
  const env = makeEnv();
  const e = { id: "abc", ts: Date.now(), date: "2026-12-21", time: "12:30", name: "Kwark", items: [{ name: "Kwark", grams: 250, kcal: 150, p: 22, c: 9, f: 0 }], src: "hand" };
  assert.equal((await call(env, "/api/food", { method: "POST", body: e })).status, 200);
  let r = await (await call(env, "/api/food?from=2026-12-01")).json();
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].kcal, 150);
  await call(env, "/api/food/abc", { method: "DELETE" });
  r = await (await call(env, "/api/food?from=2026-12-01")).json();
  assert.equal(r.entries.length, 0);
  assert.equal((await call(env, "/api/food", { method: "POST", body: { name: "x" } })).status, 400);
});

test("MCP: initialize, tools, eten loggen via DOT en dagoverzicht", async () => {
  const env = makeEnv();
  const today = localParts("Europe/Amsterdam").date;
  await call(env, "/api/state", { method: "POST", body: { tz: "Europe/Amsterdam", fast: { on: true, start: "20:00", end: "12:00" },
    days: [{ date: today, weekday: "Maandag", planned: { type: "kracht", title: "Fullbody A" }, strength: [], cardio: [], steps: 6000, stepsTarget: 5000,
      energy: { base: 2200, steps: 100, cardio: 0, strength: 300, total: 2600, target: 2100, protein: 184, goal: "af" } }],
    training: { program: { id: "opbouw", name: "Opbouw — Fullbody", currentWeek: 1 }, weeks: [], exerciseNames: ["Leg press (feet high)"] } } });
  const init = await mcp(env, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert.equal(init.result.serverInfo.name, "muscle-screamer");
  const note = await call(env, "/mcp/" + env.TOKEN, { method: "POST", auth: false, body: { jsonrpc: "2.0", method: "notifications/initialized" } });
  assert.equal(note.status, 202);
  const tl = await mcp(env, "tools/list", {});
  assert.ok(tl.result.tools.some((t) => t.name === "log_meal"));
  assert.ok(tl.result.tools.some((t) => t.name === "adjust_exercise"));
  const lm = await mcp(env, "tools/call", { name: "log_meal", arguments: { meal_name: "Lunch", time: "13:00",
    items: [{ name: "Volkoren brood", grams: 70, kcal: 170, protein_g: 7, carbs_g: 28, fat_g: 2 }, { name: "Eieren", grams: 100, kcal: 143, protein_g: 12.6, carbs_g: 0.7, fat_g: 9.5 }] } });
  assert.equal(lm.result.isError, false);
  assert.equal(lm.result.structuredContent.logged.kcal, 313);
  assert.match(lm.result.content[0].text, /nog 1787 kcal/);
  const early = await mcp(env, "tools/call", { name: "log_meal", arguments: { time: "09:00", items: [{ name: "Banaan", grams: 120, kcal: 105, protein_g: 1.3, carbs_g: 27, fat_g: 0.4 }] } });
  assert.match(early.result.content[0].text, /vastenvenster/);
  const ds = await mcp(env, "tools/call", { name: "get_day_summary", arguments: {} });
  assert.equal(ds.result.structuredContent.eaten.kcal, 418);
  const food = await (await call(env, "/api/food?from=" + today)).json();
  assert.equal(food.entries.length, 2);
  assert.equal(food.entries[0].src, "dot");
});

test("MCP: training inzien en bijstellen, onbekende oefening geweigerd, terugdraaien", async () => {
  const env = makeEnv();
  await call(env, "/api/state", { method: "POST", body: { tz: "Europe/Amsterdam", days: [],
    training: { program: { id: "opbouw", name: "Opbouw", currentWeek: 2 }, weeks: [], exerciseNames: ["Leg press (feet high)"] } } });
  const tp = await mcp(env, "tools/call", { name: "get_training_plan", arguments: {} });
  assert.equal(tp.result.structuredContent.training.program.id, "opbouw");
  const bad = await mcp(env, "tools/call", { name: "adjust_exercise", arguments: { exercise_name: "Squat", changes: { sets: 2 }, reason: "x" } });
  assert.equal(bad.result.isError, true);
  const ok = await mcp(env, "tools/call", { name: "adjust_exercise", arguments: { exercise_name: "Leg press (feet high)", changes: { sets: 2, rpe: "6" }, reason: "knie gevoelig" } });
  assert.equal(ok.result.isError, false);
  assert.equal(ok.result.structuredContent.fromWeek, 2);
  const c = await mcp(env, "tools/call", { name: "adjust_cardio_plan", arguments: { run_step: 3, bike_next_run: true, reason: "vocht in knie" } });
  assert.equal(c.result.structuredContent.changes.runLevel, 2);
  let list = await (await call(env, "/api/adjust")).json();
  assert.equal(list.list.length, 2);
  await mcp(env, "tools/call", { name: "undo_adjustment", arguments: { id: ok.result.structuredContent.id } });
  list = await (await call(env, "/api/adjust")).json();
  assert.equal(list.list.length, 1);
});

test("tijdzone: 12:00 in Amsterdam", () => {
  const ts = zonedTs("Europe/Amsterdam", "2026-12-21", "12:00");
  assert.equal(new Date(ts).toISOString(), "2026-12-21T11:00:00.000Z");
  const s = zonedTs("Europe/Amsterdam", "2027-07-01", "12:00");
  assert.equal(new Date(s).toISOString(), "2027-07-01T10:00:00.000Z");
});

test("cron stuurt om 12:00 en 19:30 één melding, niet dubbel", async () => {
  const env = makeEnv();
  const ua = crypto.createECDH("prime256v1"); ua.generateKeys();
  const sub = { endpoint: "https://push.example.test/abc", keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") } };
  await call(env, "/api/push", { method: "POST", body: { sub, fast: { on: true, start: "20:00", end: "12:00" }, tz: "Europe/Amsterdam" } });
  const sent = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push({ url, init }); return new Response(null, { status: 201 }); };
  try {
    assert.deepEqual(await cron(env, new Date("2026-12-21T10:55:00Z")), []);
    const a = await cron(env, new Date("2026-12-21T11:00:20Z"));
    assert.deepEqual(a, [["eten", 201]]);
    assert.deepEqual(await cron(env, new Date("2026-12-21T11:02:00Z")), []);
    const b = await cron(env, new Date("2026-12-21T18:30:10Z"));
    assert.deepEqual(b, [["sluit", 201]]);
    assert.equal(sent.length, 2);
    assert.match(sent[0].init.headers.Authorization, /^vapid t=.+, k=/);
    globalThis.fetch = async () => new Response(null, { status: 410 });
    await cron(env, new Date("2026-12-22T11:01:00Z"));
    assert.deepEqual(await env.KV.get("push:index", "json"), []);
  } finally { globalThis.fetch = orig; }
});

test("metingen en voedingsdoelen: DOT schrijft, app leest en overschrijft", async () => {
  const env = makeEnv();
  const tool = async (name, args) => (await mcp(env, "tools/call", { name, arguments: args })).result;
  const tl = (await mcp(env, "tools/list", {})).result.tools.map((t) => t.name);
  for (const n of ["log_measurement", "get_measurements", "set_nutrition_targets"]) assert.ok(tl.includes(n), n);
  // meting van DOT
  let r = await tool("log_measurement", { date: "2026-12-14", weight_kg: 95.4, waist_cm: 104, body_fat_pct: 27.1, note: "weegschaal" });
  assert.equal(r.isError, false);
  r = await tool("log_measurement", { date: "2026-12-21", weight_kg: 94.2, muscle_mass_kg: 66.3 });
  assert.equal(r.isError, false);
  assert.equal((await tool("log_measurement", { weight_kg: 900 })).isError, true);
  assert.equal((await tool("log_measurement", { note: "alleen notitie" })).isError, true);
  const m = (await call(env, "/api/measure").then((x) => x.json())).measure;
  assert.equal(m["2026-12-14"].waist_cm, 104);
  assert.equal(m["2026-12-21"].by, "DOT");
  const g = (await tool("get_measurements", { days: 3650 })).structuredContent;
  assert.equal(g.measurements.length, 2);
  assert.equal(g.trend.latest.weight_kg.value, 94.2);
  assert.equal(g.trend.sinceStart.weight_kg, -1.2);
  // app past aan en wist
  await call(env, "/api/measure", { method: "POST", body: { date: "2026-12-21", entry: { weight_kg: 94.0, waist_cm: 102.5 } } });
  let m2 = (await call(env, "/api/measure").then((x) => x.json())).measure;
  assert.equal(m2["2026-12-21"].weight_kg, 94);
  assert.equal(m2["2026-12-21"].by, "app");
  await call(env, "/api/measure", { method: "POST", body: { date: "2026-12-14", entry: null } });
  m2 = (await call(env, "/api/measure").then((x) => x.json())).measure;
  assert.equal(m2["2026-12-14"], undefined);
  // doelen
  assert.equal((await tool("set_nutrition_targets", { kcal: 900, protein_g: 170 })).isError, true);
  r = await tool("set_nutrition_targets", { kcal: 2100, protein_g: 170, carbs_g: 220, fat_g: 60, reason: "start" });
  assert.equal(r.isError, false);
  let t = await call(env, "/api/targets").then((x) => x.json());
  assert.equal(t.targets.kcal, 2100); assert.equal(t.targets.by, "DOT");
  const day = (await tool("get_day_summary", {})).structuredContent;
  assert.equal(day.targets.kcal, 2100); assert.equal(day.remaining.carbs_g, 220);
  await call(env, "/api/targets", { method: "POST", body: { targets: { kcal: 2200, protein_g: 175, carbs_g: "", fat_g: 65 } } });
  t = await call(env, "/api/targets").then((x) => x.json());
  assert.equal(t.targets.by, "jij"); assert.equal(t.targets.carbs_g, null);
  await tool("set_nutrition_targets", { reset: true });
  t = await call(env, "/api/targets").then((x) => x.json());
  assert.equal(t.targets, null);
});

test("herstelcheck, dag compleet, dubbel-check, maaltijd corrigeren en geschiedenis", async () => {
  const env = makeEnv();
  const tool = async (name, args) => (await mcp(env, "tools/call", { name, arguments: args })).result;
  const today = localParts("Europe/Amsterdam").date;
  // dubbel-check
  const it = [{ name: "Kwark", grams: 250, kcal: 160, protein_g: 25, carbs_g: 10, fat_g: 1 }];
  const a = (await tool("log_meal", { meal_name: "Kwark", items: it, time: "12:30" })).structuredContent;
  const dup = (await tool("log_meal", { meal_name: "Kwark", items: it, time: "12:40" })).structuredContent;
  assert.ok(dup.duplicateOf);
  const forced = (await tool("log_meal", { meal_name: "Kwark", items: it, time: "12:40", force: true })).structuredContent;
  assert.ok(forced.logged);
  // corrigeren
  const id = a.logged.id;
  const up = (await tool("update_meal", { id, items: [{ name: "Kwark", grams: 400, kcal: 256, protein_g: 40, carbs_g: 16, fat_g: 2 }] })).structuredContent;
  assert.equal(up.meal.kcal, 256); assert.equal(up.before.kcal, 160);
  assert.equal(up.day.eaten.kcal, 256 + 160);
  // herstel
  assert.equal((await tool("log_recovery", { sleep_quality: 9 })).isError, true);
  await tool("log_recovery", { sleep_hours: 6.5, sleep_quality: 3, energy: 2, pain: { knie: 4 }, pain_moment: "ochtend" });
  await call(env, "/api/wellness", { method: "POST", body: { date: "2026-12-20", entry: { sleep_hours: 8, energy: 4 } } });
  const w = await call(env, "/api/wellness").then((x) => x.json());
  assert.equal(w.wellness[today].pain.knie, 4); assert.equal(w.wellness["2026-12-20"].by, "app");
  const day = (await tool("get_day_summary", {})).structuredContent;
  assert.equal(day.recovery.energy, 2); assert.equal(day.foodLogComplete, false);
  // dag compleet + gemiddelden
  await tool("set_food_log_complete", {});
  const wk = (await tool("get_week_summary", {})).structuredContent;
  assert.equal(wk.nutrition7d.completeDays, 1); assert.equal(wk.nutrition7d.avg.kcal, 416);
  assert.ok(wk.recovery7d.length >= 1);
  await call(env, "/api/fooddone", { method: "POST", body: { date: today, complete: false } });
  assert.equal((await tool("get_week_summary", {})).structuredContent.nutrition7d.completeDays, 0);
  // geschiedenis uit de app-state
  await call(env, "/api/state", { method: "POST", body: { days: [], history: [{ date: today, exercise: "Leg press (feet high)", sets: "60kg×12, 60kg×12" }, { date: today, exercise: "Lat pulldown", sets: "40kg×12" }] } });
  const h = (await tool("get_exercise_history", { exercise: "leg press" })).structuredContent;
  assert.equal(h.sessions.length, 1);
});

test("werkrooster, pijn per moment en één sessie aanpassen", async () => {
  const env = makeEnv();
  const tool = async (name, args) => (await mcp(env, "tools/call", { name, arguments: args })).result;
  const today = localParts("Europe/Amsterdam").date;
  assert.equal((await tool("set_work_schedule", { shifts: [{ date: today, type: "zwemmen" }] })).isError, true);
  await tool("set_work_schedule", { shifts: [{ date: today, type: "nacht", start: "23:00", end: "7:00" }], sleep_window: { from: "23:30", to: "07:00" } });
  const ws = (await tool("get_work_schedule", {})).structuredContent;
  assert.equal(ws.shifts[0].end, "07:00"); assert.equal(ws.sleepWindow.from, "23:30");
  const day = (await tool("get_day_summary", {})).structuredContent;
  assert.equal(day.workShift.type, "nacht");
  await call(env, "/api/schedule", { method: "POST", body: { shifts: { [today]: null } } });
  assert.equal((await tool("get_work_schedule", {})).structuredContent.shifts.length, 0);
  // pijn per moment
  await tool("log_recovery", { pain: { knie: 2 }, pain_moment: "ochtend" });
  await tool("log_recovery", { pain: { knie: 5, onderarm: 1 }, pain_moment: "na training" });
  const w = (await tool("get_day_summary", {})).structuredContent.recovery;
  assert.equal(w.pain.knie, 5); assert.equal(w.painBy.ochtend.knie, 2);
  // sessie
  await call(env, "/api/state", { method: "POST", body: { days: [], training: { program: { id: "opbouw", currentWeek: 1 }, exerciseNames: ["Leg press"], nextSession: { week: 1, dayIndex: 1, label: "Fullbody B" } } } });
  const sw = (await tool("adjust_session", { action: "swap_exercise", exercise_name: "Leg press", replace_with: "Spanish squat", reason: "knie" })).structuredContent;
  assert.equal(sw.day, 1); assert.equal(sw.toWeek, 1); assert.ok(sw.oneSession);
  const mv = (await tool("adjust_session", { action: "move", from_date: "2026-12-21", to_date: "2026-12-22", reason: "nachtdienst" })).structuredContent;
  assert.equal(mv.type, "move");
  assert.equal((await tool("adjust_session", { action: "swap_exercise", exercise_name: "Bestaat niet", replace_with: "x", reason: "x" })).isError, true);
});

test("nachtrust: wektijd → bedtijd-meldingen en avondvraag", async () => {
  const env = makeEnv();
  const ua = crypto.createECDH("prime256v1"); ua.generateKeys();
  const sub = { endpoint: "https://push.example.test/zz", keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") } };
  await call(env, "/api/push", { method: "POST", body: { sub, fast: { on: false }, tz: "Europe/Amsterdam" } });
  await call(env, "/api/sleep", { method: "POST", body: { date: "2026-12-21", wake: "06:30" } });
  const r = (await mcp(env, "tools/call", { name: "set_wake_time", arguments: { wake: "05:15", night_of: "2026-12-23", sleep_need_hours: 7.5 } })).result.structuredContent;
  assert.equal(r.bedtime, "21:45");
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 201 });
  try {
    // 7,5 u: bed 23:00, melding 22:30 lokaal = 21:30Z
    assert.deepEqual(await cron(env, new Date("2026-12-21T21:30:30Z")), [["slaap30:2026-12-21", 201]]);
    assert.deepEqual(await cron(env, new Date("2026-12-21T22:00:30Z")), [["slaap:2026-12-21", 201]]);
    assert.deepEqual(await cron(env, new Date("2026-12-21T22:01:30Z")), []);
    // geen plan voor 22-12 → om 20:30 de vraag
    assert.deepEqual(await cron(env, new Date("2026-12-22T19:31:00Z")), [["slaapvraag:2026-12-22", 201]]);
    // na middernacht naar bed (wekker 10:00 → bed 02:30)
    await call(env, "/api/sleep", { method: "POST", body: { date: "2026-12-24", wake: "10:00" } });
    assert.deepEqual(await cron(env, new Date("2026-12-25T01:30:10Z")), [["slaap:2026-12-24", 201]]);
  } finally { globalThis.fetch = orig; }
});

test("verplaatsen: botsingen vooraf (dry_run) en stand-by-oproep", async () => {
  const env = makeEnv();
  const tool = async (name, args) => (await mcp(env, "tools/call", { name, arguments: args })).result;
  await call(env, "/api/state", { method: "POST", body: { days: [], upcoming: [
    { date: "2026-12-23", type: "kracht", title: "Fullbody B" }, { date: "2026-12-24", type: "run", title: "Hardlopen" },
    { date: "2026-12-25", type: "kracht", title: "Fullbody C" }, { date: "2026-12-26", type: "rest", title: "Rustdag" } ] } });
  await tool("set_work_schedule", { shifts: [{ date: "2026-12-23", type: "nacht", start: "23:00", end: "07:00" }, { date: "2026-12-26", type: "standby" }], sleep_windows: [{ date: "2026-12-24", from: "08:00", to: "14:00" }] });
  const d = (await tool("adjust_session", { action: "move", from_date: "2026-12-23", to_date: "2026-12-24", dry_run: true, reason: "x" })).structuredContent;
  assert.equal(d.saved, false);
  assert.ok(d.conflicts.some((c) => c.includes("na een nachtdienst")));
  assert.ok(d.conflicts.some((c) => c.includes("herstelslaap")));
  assert.ok(d.conflicts.some((c) => c.includes("Fullbody C")));
  assert.equal((await call(env, "/api/adjust").then((r) => r.json())).list.length, 0);
  const s = (await tool("adjust_session", { action: "move", from_date: "2026-12-23", to_date: "2026-12-26", dry_run: true, reason: "x" })).structuredContent;
  assert.ok(s.conflicts.some((c) => c.includes("stand-by")));
  await call(env, "/api/schedule", { method: "POST", body: { shifts: { "2026-12-26": { type: "laat", start: "15:00", end: "23:00", wasStandby: true } } } });
  assert.equal((await tool("get_work_schedule", {})).structuredContent.shifts.find((x) => x.date === "2026-12-26").wasStandby, true);
});

test("gedeelde gym-agenda: alleen titel + tijd, eigen sleutel", async () => {
  const env = makeEnv();
  const tool = async (name, args) => (await mcp(env, "tools/call", { name, arguments: args })).result;
  const today = localParts("Europe/Amsterdam").date;
  const d1 = new Date(today + "T12:00:00Z"); d1.setUTCDate(d1.getUTCDate() + 2); const ds = d1.toISOString().slice(0, 10);
  await call(env, "/api/state", { method: "POST", body: { tz: "Europe/Amsterdam", days: [], upcoming: [{ date: ds, type: "kracht", title: "Fullbody B" }], training: { averageMinutes: { strength: 55 } } } });
  assert.equal((await tool("plan_training_time", { sessions: [{ date: ds, start: "25:00" }] })).isError, true);
  const r = (await tool("plan_training_time", { sessions: [{ date: ds, start: "9:30" }] })).structuredContent;
  assert.equal(r.sessions[0].minutes, 55);
  // zonder sleutel geen agenda; de MCP-sleutel werkt ook niet
  assert.equal((await call(env, "/cal/x.ics", { auth: false })).status, 404);
  assert.equal((await call(env, "/cal/" + env.TOKEN + ".ics", { auth: false })).status, 404);
  const { token } = await call(env, "/api/caltoken").then((x) => x.json());
  assert.notEqual(token, env.TOKEN);
  const ics = await call(env, `/cal/${token}.ics`, { auth: false }).then((x) => x.text());
  assert.match(ics, /SUMMARY:🏋️ Gym — Fullbody B/);
  assert.match(ics, /\r\nEND:VCALENDAR\r\n$/);
  assert.ok(!/DESCRIPTION|ATTENDEE|LOCATION/.test(ics));
  // eigen tijd vanuit de app, en wissen
  await call(env, "/api/slots", { method: "POST", body: { date: ds, start: "18:00", minutes: 45 } });
  assert.match(await call(env, `/cal/${token}.ics`, { auth: false }).then((x) => x.text()), /DTSTART:\d{8}T170000Z/);
  await call(env, "/api/slots", { method: "POST", body: { date: ds } });
  assert.ok(!/VEVENT/.test(await call(env, `/cal/${token}.ics`, { auth: false }).then((x) => x.text())));
  // sleutel vernieuwen maakt de oude link ongeldig
  const n = await call(env, "/api/caltoken", { method: "POST" }).then((x) => x.json());
  assert.equal((await call(env, `/cal/${token}.ics`, { auth: false })).status, 404);
  assert.equal((await call(env, `/cal/${n.token}.ics`, { auth: false })).status, 200);
});

test("verplaatsing is meteen zichtbaar in het schema, ook vóór de app synct", async () => {
  const env = makeEnv();
  const tool = async (name, args) => (await mcp(env, "tools/call", { name, arguments: args })).result;
  await call(env, "/api/state", { method: "POST", body: { days: [], upcoming: [
    { date: "2026-12-27", type: "rest", title: "Rustdag" }, { date: "2026-12-28", type: "kracht", title: "Fullbody A" } ] } });
  await tool("adjust_session", { action: "move", from_date: "2026-12-28", to_date: "2026-12-27", reason: "dienst" });
  const up = (await tool("get_training_plan", {})).structuredContent.upcoming;
  assert.equal(up.find((x) => x.date === "2026-12-27").title, "Fullbody A");
  assert.equal(up.find((x) => x.date === "2026-12-28").type, "rest");
  // zodra de app het verwerkt heeft, niet dubbel toepassen
  await call(env, "/api/state", { method: "POST", body: { days: [], upcoming: [
    { date: "2026-12-27", type: "kracht", title: "Fullbody A", movedFrom: "2026-12-28" }, { date: "2026-12-28", type: "rest", title: "Fullbody A → zondag", moved: "2026-12-27" } ] } });
  const up2 = (await tool("get_training_plan", {})).structuredContent.upcoming;
  assert.equal(up2.find((x) => x.date === "2026-12-27").title, "Fullbody A");
  assert.ok(!up2.some((x) => x.pendingInApp));
});

test("nachtdienst met einddatum, hersteldag, trainingsvensters en logstatus", async () => {
  const env = makeEnv();
  const tool = async (name, args) => (await mcp(env, "tools/call", { name, arguments: args })).result;
  await call(env, "/api/state", { method: "POST", body: { days: [], upcoming: [{ date: "2026-12-24", type: "kracht", title: "Fullbody C" }] } });
  await tool("set_work_schedule", { shifts: [{ date: "2026-12-23", type: "nacht", start: "23:00", end: "07:00" }, { date: "2026-12-24", type: "vrij" }] });
  const d = (await tool("get_day_summary", { date: "2026-12-24" })).structuredContent;
  assert.equal(d.recoveryAfterNight.nightShiftDate, "2026-12-23");
  assert.match(d.foodLogStatus, /niets gelogd/);
  const ws = (await tool("get_work_schedule", {})).structuredContent.shifts;
  const n = ws.find((x) => x.date === "2026-12-23" && x.type === "nacht");
  if (n) assert.equal(n.endDate, "2026-12-24");
  // vensters: voorstel van DOT, bevestiging in de app
  assert.equal((await tool("set_training_windows", { days: [{ date: "2026-12-27", blocks: [{ start: "11:00", end: "10:00" }] }] })).isError, true);
  await tool("set_training_windows", { days: [{ date: "2026-12-27", blocks: [{ start: "10:30", end: "11:30" }] }, { date: "2026-12-26", unavailable: true }] });
  let w = (await tool("get_training_windows", { from: "2026-12-24", days: 4 })).structuredContent;
  assert.equal(w.days[0].recoveryAfterNight.nightShiftDate, "2026-12-23");
  assert.equal(w.days[0].planned.title, "Fullbody C");
  assert.equal(w.days[2].availability, "kan niet");
  assert.equal(w.days[3].availability.status, "voorstel (niet bevestigd)");
  assert.match(w.days[1].availability, /onbekend/);
  await call(env, "/api/avail", { method: "POST", body: { date: "2026-12-27", blocks: [{ start: "10:30", end: "11:30" }] } });
  w = (await tool("get_training_windows", { from: "2026-12-27", days: 1 })).structuredContent;
  assert.equal(w.days[0].availability.status, "bevestigd door Nico");
  assert.equal((await call(env, "/api/avail", { method: "POST", body: { date: "x" } })).status, 400);
});

test("geen wekker nodig: geen bedtijdmeldingen en geen avondvraag", async () => {
  const env = makeEnv();
  const tool = async (name, args) => (await mcp(env, "tools/call", { name, arguments: args })).result;
  await call(env, "/api/sleep", { method: "POST", body: { date: "2026-12-24", noAlarm: true } });
  const d = (await tool("get_day_summary", { date: "2026-12-24" })).structuredContent;
  assert.equal(d.sleepPlanTonight.noAlarm, true);
  const u = (await tool("get_day_summary", { date: "2026-12-25" })).structuredContent;
  assert.match(u.sleepPlanTonight, /onbekend/);
  await tool("set_wake_time", { no_alarm: true, night_of: "2026-12-26" });
  const sl = await call(env, "/api/sleep").then((x) => x.json());
  assert.equal(sl.plans["2026-12-26"].noAlarm, true);
});

test("overslaan: redenen met context en patronen voor DOT", async () => {
  const env = makeEnv();
  const tool = async (name, args) => (await mcp(env, "tools/call", { name, arguments: args })).result;
  const near = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
  await tool("set_work_schedule", { shifts: [{ date: near(3), type: "nacht", start: "23:00", end: "07:00" }] });
  await call(env, "/api/state", { method: "POST", body: { days: [], skips: [
    { date: near(2), type: "kracht", code: "moe", reason: "Moe / slecht geslapen" },
    { date: near(9), type: "run", code: "tijd", reason: "Geen tijd — kinderen" },
    { date: near(400), type: "kracht", code: "ziek", reason: "Ziek" } ] } });
  const r = (await tool("get_skip_patterns", {})).structuredContent;
  assert.equal(r.total, 2);
  assert.equal(r.byReason.moe, 1);
  assert.equal(r.afterNightShift, 1);
  assert.equal(r.skips.find((x) => x.code === "moe").shiftDayBefore, "nacht");
});
