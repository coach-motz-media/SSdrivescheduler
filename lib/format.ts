/** "2026-12-05" -> "Sat, Dec 5" (no time-zone shifting) */
export function fmtDate(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day, 12)).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** "16:15:00" -> "4:15 PM" */
export function fmtTime(t: string): string {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

export function fmtRange(start: string, end: string): string {
  return `${fmtTime(start)}–${fmtTime(end)}`;
}

export const PREF_LABEL: Record<string, string> = {
  any: "No preference",
  F: "Prefers a female partner",
  M: "Prefers a male partner",
};

export const STATUS_LABEL: Record<string, string> = {
  signup: "Sign-up open",
  ranking: "Group choices open",
  closed: "Closed",
};

/** Parse "2026-12-05", "12/5/2026" or "12/5/26" into "YYYY-MM-DD". */
export function parseDate(s: string): string | null {
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (m) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1], +m[2]);
  return null;
}

function iso(y: number, mo: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Parse "4:15 PM", "4:15pm", "16:15" or "9" into "HH:MM:00". */
export function parseTime(s: string): string | null {
  const m = s.trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/);
  if (!m) return null;
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  const ap = m[3];
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap.startsWith("p") && h !== 12) h += 12;
    if (ap.startsWith("a") && h === 12) h = 0;
  } else if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:00`;
}

/** Parse pasted spreadsheet rows: Group name, date, start time, end time (comma or tab separated). */
export function parseDriveRows(text: string): {
  rows: { group: string; drive_date: string; start_time: string; end_time: string }[];
  errors: string[];
} {
  const rows: { group: string; drive_date: string; start_time: string; end_time: string }[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const parts = line.split(line.includes("\t") ? "\t" : ",").map((p) => p.trim());
    if (i === 0 && /group/i.test(parts[0]) && !parseDate(parts[1] ?? "")) return; // header row
    const [group, date, start, end] = parts;
    const d = parseDate(date ?? "");
    const st = parseTime(start ?? "");
    const en = parseTime(end ?? "");
    if (!group || !d || !st || !en) {
      errors.push(`Line ${i + 1}: "${line.trim().slice(0, 60)}"`);
      return;
    }
    if (en <= st) {
      errors.push(`Line ${i + 1}: end time is not after start time`);
      return;
    }
    rows.push({ group: group.slice(0, 80), drive_date: d, start_time: st, end_time: en });
  });
  return { rows, errors };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Like parseDate, but the year is optional ("12/10", "Dec 10"). A missing year
 *  means the next time that date comes around (allowing up to 60 days back). */
export function parseDateLoose(s: string, today = new Date()): string | null {
  const full = parseDate(s);
  if (full) return full;
  const t = s.trim().toLowerCase().replace(/(st|nd|rd|th)\b/g, "").replace(/,/g, " ");
  let mo = 0, d = 0, y = 0;
  let m = t.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (m) { mo = +m[1]; d = +m[2]; }
  m = m ?? null;
  const named = t.match(/^(?:[a-z]+day\s+)?([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:\s+(\d{4}))?$/);
  if (!mo && named && MONTHS.includes(named[1])) {
    mo = MONTHS.indexOf(named[1]) + 1; d = +named[2]; y = named[3] ? +named[3] : 0;
  }
  if (!mo) return null;
  if (!y) {
    const base = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - 60 * 864e5;
    y = today.getFullYear();
    if (Date.UTC(y, mo - 1, d) < base) y += 1;
  }
  return parseDate(`${y}-${mo}-${d}`);
}

/** "3:45-5:45 PM" -> ["15:45:00","17:45:00"]. A start with no AM/PM takes the end's. */
export function parseTimeRange(text: string): [string, string] | null {
  const m = text.trim().match(/^(\d{1,2}(?::\d{2})?)\s*(am|pm|a|p)?\s*(?:-|–|—|to)\s*(\d{1,2}(?::\d{2})?)\s*(am|pm|a|p)?$/i);
  if (!m) return null;
  const endAp = m[4] ?? "";
  let start = parseTime(m[1] + (m[2] ?? endAp));
  const end = parseTime(m[3] + endAp);
  if (start && end && !m[2] && start >= end) start = parseTime(m[1] + "am");
  return start && end && end > start ? [start, end] : null;
}

/** A list of dates, comma or line separated, each optionally with its own time:
 *  "12/10, 12/11, Sat 12/19 9-11 AM". Returns sorted, without duplicates. */
export function parseDateList(text: string, defaultStart: string, defaultEnd: string) {
  const out: { drive_date: string; start_time: string; end_time: string }[] = [];
  const errors: string[] = [];
  for (const raw of text.split(/[\n,;]+/)) {
    const item = raw.trim();
    if (!item) continue;
    const tm = item.match(/^(.*?)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm|a|p)?\s*(?:-|–|—|to)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm|a|p)?)$/i);
    const datePart = (tm ? tm[1] : item).replace(/^(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\.?\s+/i, "");
    const date = parseDateLoose(datePart);
    const range = tm ? parseTimeRange(tm[2]) : [defaultStart, defaultEnd];
    if (!date || !range || !range[0] || !range[1]) {
      errors.push(item);
      continue;
    }
    if (!out.some((o) => o.drive_date === date && o.start_time === range[0])) {
      out.push({ drive_date: date, start_time: range[0], end_time: range[1] });
    }
  }
  out.sort((a, b) => (a.drive_date + a.start_time).localeCompare(b.drive_date + b.start_time));
  return { drives: out, errors };
}

/** Next "Option N" (or "Group N") name after the ones a class already has. */
export function nextGroupName(existing: string[]): string {
  const word = existing.some((n) => /^option\b/i.test(n)) || existing.length === 0 ? "Option" : (existing[0].match(/^[A-Za-z]+/)?.[0] ?? "Group");
  const nums = existing.map((n) => parseInt(n.replace(/\D+/g, ""), 10)).filter((n) => Number.isFinite(n));
  return `${word} ${nums.length ? Math.max(...nums) + 1 : 1}`;
}
