// Builds docs/events.json for the Ingenium website.
//
// Sources:
//   1. The committee's public Google Calendars (iCal feeds) -> event title, date, time, place, description
//   2. The Ingenium Linktree -> sign-up / ticket links, matched to events by title
//
// No npm packages needed. Runs on Node 18+ (uses built-in fetch).

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

// ---------- Settings ----------
const CALENDARS = [
  "8164b2f3a207f882535edba8ff010c67d81b94c3902d838583f2570ff7314d68@group.calendar.google.com",
  "653c311676bb33332089584402a3f6b972285a82397adc0c9979bf2a286028df@group.calendar.google.com",
];
const LINKTREE_URL = "https://linktr.ee/UCLIngenium";
const OUTPUT = process.env.OUTPUT || "docs/events.json";
const TZ = "Europe/London";
const DAYS_AHEAD = 180;     // how far into the future to list events
const PAST_DAYS = 365;      // how far back to include past events (for the "Past" tab)

// Category for the website filters. The committee can force one by writing
// "Category: Workshops" (or Technical talks / Hackathons / Socials) in the event description.
// Otherwise it is guessed from keywords in the title and description.
const CATEGORIES = [
  ["Hackathons", /hackathon|\bhack\b|futuremakers|game ?jam|competition|challenge/i],
  ["Technical talks", /\btalks?\b|techtalk|speaker|panel|lecture|seminar|fireside|keynote|industry night|q&a/i],
  ["Workshops", /workshop|tutorial|training|bootcamp|\bcad\b|fusion|soldering|masterclass|hands-on|crash course/i],
  ["Socials", /social|mixer|meet ?(&|and) ?greet|drinks|pub|party|dinner|games night|christmas|picnic|karaoke|bowling/i],
];
function categorise(title, description) {
  const forced = description.match(/category:\s*(workshops?|technical talks?|talks?|hackathons?|socials?)/i);
  if (forced) {
    const f = forced[1].toLowerCase();
    if (f.startsWith("work")) return "Workshops";
    if (f.includes("talk")) return "Technical talks";
    if (f.startsWith("hack")) return "Hackathons";
    if (f.startsWith("social")) return "Socials";
  }
  for (const [name, re] of CATEGORIES) if (re.test(title)) return name;
  for (const [name, re] of CATEGORIES) if (re.test(description)) return name;
  return "Other";
}

// Domains that count as a sign-up / ticket link
const SIGNUP_DOMAINS = [
  "cirql.uk", "forms.gle", "docs.google.com/forms", "forms.cloud.microsoft", "forms.office.com",
  "fixr.co", "eventbrite.", "studentsunionucl.org/events", "tickettailor.com", "luma.com", "lu.ma",
];

// ---------- iCal parsing ----------
export function parseICS(text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { cur = { EXDATE: [] }; continue; }
    if (line === "END:VEVENT") { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const m = line.match(/^([A-Z-]+)((?:;[^:]*)?):(.*)$/);
    if (!m) continue;
    const [, name, rawParams, value] = m;
    const params = {};
    for (const p of rawParams.split(";").filter(Boolean)) {
      const [k, v] = p.split("=");
      params[k] = (v || "").replace(/^"|"$/g, "");
    }
    if (name === "EXDATE") {
      for (const v of value.split(",")) cur.EXDATE.push({ value: v, params });
    } else {
      cur[name] = { value, params };
    }
  }
  return events;
}

const unescapeText = (s = "") =>
  s.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");

// Offset (ms) of a time zone at a given UTC instant
function tzOffset(utcMs, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value])
  );
  const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUTC - Math.floor(utcMs / 1000) * 1000;
}

// Wall-clock time in a zone (given as a fake-UTC ms number) -> real UTC ms
function wallToUtc(wallMs, tz) {
  let guess = wallMs - tzOffset(wallMs, tz);
  guess = wallMs - tzOffset(guess, tz);
  return guess;
}
const utcToWall = (utcMs, tz) => utcMs + tzOffset(utcMs, tz);

// Parse an iCal date property into { wall, tz, allDay }
// wall = wall-clock time in `tz`, stored as a fake-UTC ms number (so we can add days without DST problems)
function parseDate(prop) {
  if (!prop) return null;
  const v = prop.value.trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h = "00", mi = "00", s = "00", z] = m;
  const fake = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  if (!m[4] || prop.params.VALUE === "DATE") return { wall: fake, tz: TZ, allDay: true };
  if (z) return { wall: utcToWall(fake, TZ), tz: TZ, allDay: false };
  return { wall: fake, tz: prop.params.TZID || TZ, allDay: false };
}

const DAY = 86400000;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

// Expand a recurring event into wall-clock start times between `fromWall` and `toWall`
function expandRRule(rruleText, start, fromWall, toWall) {
  const r = Object.fromEntries(rruleText.split(";").map((p) => p.split("=")));
  const freq = r.FREQ;
  const interval = +(r.INTERVAL || 1);
  const count = r.COUNT ? +r.COUNT : Infinity;
  let until = Infinity;
  if (r.UNTIL) {
    const u = parseDate({ value: r.UNTIL, params: {} });
    until = u.allDay ? u.wall + DAY - 1 : u.wall;
  }
  const out = [];
  let n = 0;
  const push = (t) => {
    if (t < start.wall) return true;
    if (t > until || n >= count) return false;
    n++;
    if (t >= fromWall && t <= toWall) out.push(t);
    return true;
  };

  for (let i = 0; i < 2000; i++) {
    let batch = [];
    if (freq === "DAILY") batch = [start.wall + i * interval * DAY];
    else if (freq === "WEEKLY") {
      const weekStart = start.wall + i * interval * 7 * DAY;
      const days = r.BYDAY ? r.BYDAY.split(",").map((d) => WEEKDAYS.indexOf(d.slice(-2))) : [new Date(start.wall).getUTCDay()];
      const startDow = new Date(weekStart).getUTCDay();
      batch = days.map((dow) => weekStart + ((dow - startDow + 7) % 7) * DAY).sort((a, b) => a - b);
    } else if (freq === "MONTHLY") {
      const d = new Date(start.wall);
      const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + i * interval, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
      if (new Date(t).getUTCDate() === d.getUTCDate()) batch = [t];
    } else if (freq === "YEARLY") {
      const d = new Date(start.wall);
      batch = [Date.UTC(d.getUTCFullYear() + i * interval, d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes())];
    } else {
      return [start.wall];
    }
    let keepGoing = true;
    for (const t of batch) if (!push(t)) { keepGoing = false; break; }
    if (!keepGoing || (batch.length && batch[0] > toWall)) break;
  }
  return out;
}

// ---------- Formatting ----------
function isoWithOffset(utcMs, tz) {
  const off = tzOffset(utcMs, tz);
  const wall = new Date(utcMs + off).toISOString().slice(0, 19);
  const sign = off >= 0 ? "+" : "-";
  const a = Math.abs(off) / 60000;
  return `${wall}${sign}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}
const fmt = (utcMs, opts) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...opts }).format(new Date(utcMs));

// Pull links out of a (possibly HTML) Google Calendar description, return plain text + links
function cleanDescription(raw) {
  const links = [];
  let text = unescapeText(raw);
  text = text.replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, (_, href, label) => { links.push(href); return label; });
  text = text.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, "");
  text = text.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')]+/g)) links.push(m[0]);
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), links: [...new Set(links)] };
}

const isSignupLink = (url) => SIGNUP_DOMAINS.some((d) => url.includes(d));

// ---------- Title matching (calendar event <-> Linktree button) ----------
const STOPWORDS = new Set([
  "ticket", "tickets", "sign", "up", "signup", "form", "register", "registration", "apply", "application",
  "here", "link", "the", "a", "an", "to", "for", "and", "of", "ingenium", "ucl", "book", "now", "rsvp",
]);
const tokens = (s) =>
  s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w && !STOPWORDS.has(w) && !/^\d+$/.test(w));

function matchScore(eventTitle, linkTitle) {
  const a = new Set(tokens(eventTitle));
  const b = new Set(tokens(linkTitle));
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return common / Math.min(a.size, b.size);
}

// ---------- Linktree ----------
async function fetchLinktree() {
  try {
    const res = await fetch(LINKTREE_URL, { headers: { "User-Agent": "Mozilla/5.0 (Ingenium events bot)" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const links = [];
    const next = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (next) {
      const walk = (o) => {
        if (!o || typeof o !== "object") return;
        if (typeof o.url === "string" && typeof o.title === "string" && /^https?:/.test(o.url)) {
          links.push({ title: o.title, url: o.url });
        }
        for (const v of Object.values(o)) walk(v);
      };
      walk(JSON.parse(next[1]));
    }
    const unique = [...new Map(links.map((l) => [l.url, l])).values()].filter((l) => isSignupLink(l.url));
    console.log(`Linktree: ${unique.length} sign-up links found`);
    return unique;
  } catch (err) {
    console.warn(`Linktree skipped: ${err.message}`);
    return [];
  }
}

// ---------- Calendar ----------
async function fetchCalendar(id) {
  const url = `https://calendar.google.com/calendar/ical/${encodeURIComponent(id)}/public/basic.ics`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Calendar ${id.slice(0, 8)}…: HTTP ${res.status}`);
  return res.text();
}

export function buildEvents(icsTexts, linktreeLinks, nowMs = Date.now()) {
  const fromUtc = nowMs - PAST_DAYS * DAY;
  const toUtc = nowMs + DAYS_AHEAD * DAY;
  const out = [];

  for (const ics of icsTexts) {
    const vevents = parseICS(ics);
    // Single-instance edits of recurring events (RECURRENCE-ID) replace the generated instance
    const overridden = new Set();
    for (const e of vevents) {
      if (e["RECURRENCE-ID"] && e.UID) {
        const r = parseDate(e["RECURRENCE-ID"]);
        if (r) overridden.add(`${e.UID.value}|${wallToUtc(r.wall, r.tz)}`);
      }
    }

    for (const e of vevents) {
      if (e.STATUS?.value === "CANCELLED") continue;
      const start = parseDate(e.DTSTART);
      if (!start) continue;
      const end = parseDate(e.DTEND) || { ...start, wall: start.wall + (start.allDay ? DAY : 3600000) };
      const duration = end.wall - start.wall;
      const excluded = new Set(e.EXDATE.map((x) => { const d = parseDate(x); return d ? wallToUtc(d.wall, d.tz) : null; }));

      let starts;
      if (e.RRULE && !e["RECURRENCE-ID"]) {
        const pad = 2 * DAY;
        starts = expandRRule(e.RRULE.value, start, utcToWall(fromUtc, start.tz) - duration - pad, utcToWall(toUtc, start.tz) + pad);
      } else {
        starts = [start.wall];
      }

      for (const wall of starts) {
        const startUtc = start.allDay ? wallToUtc(wall, TZ) : wallToUtc(wall, start.tz);
        const endUtc = start.allDay ? wallToUtc(wall + duration, TZ) : wallToUtc(wall + duration, start.tz);
        if (endUtc < fromUtc || startUtc > toUtc) continue;
        if (excluded.has(startUtc)) continue;
        if (!e["RECURRENCE-ID"] && e.UID && overridden.has(`${e.UID.value}|${startUtc}`)) continue;

        const title = unescapeText(e.SUMMARY?.value || "Untitled event").trim();
        const { text: description, links } = cleanDescription(e.DESCRIPTION?.value || "");

        // Sign-up link: 1) the event's own URL field, 2) a sign-up link in the description, 3) best Linktree match
        let signupUrl = e.URL?.value && /^https?:/.test(e.URL.value) ? e.URL.value : null;
        let signupSource = signupUrl ? "calendar" : null;
        if (!signupUrl) {
          const fromDesc = links.find(isSignupLink);
          if (fromDesc) { signupUrl = fromDesc; signupSource = "calendar"; }
        }
        if (!signupUrl && linktreeLinks.length) {
          const best = linktreeLinks
            .map((l) => ({ ...l, score: matchScore(title, l.title) }))
            .sort((a, b) => b.score - a.score)[0];
          if (best && best.score >= 0.6) { signupUrl = best.url; signupSource = "linktree"; }
        }

        const sameDay = fmt(startUtc, { dateStyle: "short" }) === fmt(endUtc - 1, { dateStyle: "short" });
        out.push({
          id: `${e.UID?.value || title}-${startUtc}`,
          title,
          start: start.allDay ? new Date(wall).toISOString().slice(0, 10) : isoWithOffset(startUtc, TZ),
          end: start.allDay ? new Date(wall + duration).toISOString().slice(0, 10) : isoWithOffset(endUtc, TZ),
          allDay: start.allDay,
          // Ready-to-show text, already in UK time
          day: fmt(startUtc, { day: "numeric" }),
          month: fmt(startUtc, { month: "short" }),
          dateLabel: fmt(startUtc, { weekday: "short", day: "numeric", month: "short" }),
          timeLabel: start.allDay
            ? duration > DAY
              ? `Until ${fmt(endUtc - DAY, { weekday: "short", day: "numeric", month: "short" })}`
              : "All day"
            : sameDay
              ? `${fmt(startUtc, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}–${fmt(endUtc, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`
              : `${fmt(startUtc, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} – ${fmt(endUtc, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`,
          location: unescapeText(e.LOCATION?.value || "").trim(),
          category: categorise(title, description),
          description: description.replace(/^\s*category:.*$/gim, "").trim(),
          signupUrl,
          signupSource,
          _sort: startUtc,
        });
      }
    }
  }

  out.sort((a, b) => a._sort - b._sort);
  // Same event on both calendars -> keep one
  const seen = new Set();
  return out.filter((e) => {
    const key = `${e.title.toLowerCase()}|${e._sort}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(({ _sort, ...rest }) => rest);
}

// ---------- Main ----------
async function main() {
  const [linktree, ...calendars] = await Promise.all([
    fetchLinktree(),
    ...CALENDARS.map((id) => fetchCalendar(id).catch((err) => { console.warn(err.message); return null; })),
  ]);
  const icsTexts = calendars.filter(Boolean);
  if (!icsTexts.length) throw new Error("No calendar could be read — leaving the existing events.json untouched.");

  const events = buildEvents(icsTexts, linktree);
  console.log(`${events.length} events (past ${PAST_DAYS} days + next ${DAYS_AHEAD} days)`);
  for (const e of events) console.log(`  ${e.dateLabel} ${e.timeLabel}  [${e.category}] ${e.title}${e.signupUrl ? `  [sign-up: ${e.signupSource}]` : ""}`);

  // Only rewrite the file when the events actually changed (avoids a commit every run)
  let previous = null;
  try { previous = JSON.parse(await readFile(OUTPUT, "utf8")); } catch {}
  if (previous && JSON.stringify(previous.events) === JSON.stringify(events)) {
    console.log("No changes.");
    return;
  }
  await mkdir(dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, JSON.stringify({ updatedAt: new Date().toISOString(), events }, null, 2) + "\n");
  console.log(`Wrote ${OUTPUT}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
