import { headers } from "next/headers";
import { db, loadGroups, loadInstructors, shortName, type ClassRow, type GroupRow, type Instructor, type StudentRow } from "@/lib/db";
import { fmtDate, fmtRange } from "@/lib/format";
import { calendarLinks } from "@/lib/ics";
import { buildClassCsv } from "@/lib/csv";
import { emailConfigured, escHtml, officeEmail, sendEmail } from "@/lib/email";
import { loadConflicts, tbdSet } from "@/lib/tbd";

const school = () => process.env.NEXT_PUBLIC_SCHOOL_NAME || "Drivers Ed";

export async function siteUrl(): Promise<string> {
  if (process.env.NEXT_PUBLIC_SITE_URL) return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
}

const sortDrives = (d: GroupRow["drives"]) => [...d].sort((a, b) => (a.drive_date + a.start_time).localeCompare(b.drive_date + b.start_time));

const btn = (href: string, label: string, primary = false) =>
  `<a href="${escHtml(href)}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:700;${
    primary ? "background:#f5c400;color:#17181a" : "background:#eeeeea;color:#17181a"
  }">${escHtml(label)}</a>`;

function studentEmail(s: StudentRow, cls: ClassRow, g: GroupRow, inst: Map<string, Instructor>, partners: string[], base: string, tbd: Set<string>) {
  const page = `${base}/s/${s.token}`;
  const cal = calendarLinks(`${page}/calendar.ics`);
  const office = cls.office_phone || process.env.NEXT_PUBLIC_OFFICE_PHONE || "";
  const drives = sortDrives(g.drives);
  const rows = drives
    .map((d, i) => {
      const who = d.instructor_id ? inst.get(d.instructor_id) : undefined;
      if (d.id && tbd.has(d.id)) {
        return {
          html: `<tr><td style="padding:8px 10px;border-top:1px solid #e2e2dc;font-weight:700;white-space:nowrap">${i + 1}. To be determined</td><td colspan="2" style="padding:8px 10px;border-top:1px solid #e2e2dc;color:#596068">${escHtml(fmtDate(d.drive_date))} has a conflict. The office will set a new date and let you know.</td></tr>`,
          text: `${i + 1}. To be determined (${fmtDate(d.drive_date)} has a conflict; the office will set a new date)`,
        };
      }
      return {
        html: `<tr><td style="padding:8px 10px;border-top:1px solid #e2e2dc;font-weight:700;white-space:nowrap">${i + 1}. ${escHtml(fmtDate(d.drive_date))}</td><td style="padding:8px 10px;border-top:1px solid #e2e2dc;white-space:nowrap">${escHtml(fmtRange(d.start_time, d.end_time))}</td><td style="padding:8px 10px;border-top:1px solid #e2e2dc">${who ? `${escHtml(shortName(who.name))}${who.phone ? `<br><span style="color:#596068">${escHtml(who.phone)}</span>` : ""}` : '<span style="color:#596068">To be announced</span>'}</td></tr>`,
        text: `${i + 1}. ${fmtDate(d.drive_date)}  ${fmtRange(d.start_time, d.end_time)}${who ? `  (instructor: ${shortName(who.name)}${who.phone ? `, ${who.phone}` : ""})` : ""}`,
      };
    });
  const subject = `Your drive schedule: ${g.name} (${cls.name})`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#17181a;max-width:600px">
  <div style="background:#22252a;color:#f2f2ee;padding:16px 20px;border-radius:12px 12px 0 0;border-bottom:6px solid #f5c400">
    <div style="font-size:14px;opacity:.8">${escHtml(school())}</div>
    <div style="font-size:24px;font-weight:800">${escHtml(s.first_name)}'s drive schedule</div>
  </div>
  <div style="padding:16px 20px;border:1px solid #e2e2dc;border-top:0;border-radius:0 0 12px 12px">
    <p style="margin:0 0 6px"><b>${escHtml(g.name)}</b>${partners.length ? ` · Driving partner: ${escHtml(partners.join(", "))}` : ""}</p>
    ${cls.location ? `<p style="margin:0 0 10px"><b>Meet at:</b> ${escHtml(cls.location)}</p>` : ""}
    <table style="border-collapse:collapse;width:100%;font-size:15px"><tr><th align="left" style="padding:6px 10px;color:#596068;font-size:13px">Date</th><th align="left" style="padding:6px 10px;color:#596068;font-size:13px">Time</th><th align="left" style="padding:6px 10px;color:#596068;font-size:13px">Instructor</th></tr>${rows.map((r) => r.html).join("")}</table>
    <p style="margin:16px 0 4px;font-weight:700">Add these drives to your phone's calendar</p>
    ${btn(cal.google, "Google Calendar", true)}${btn(cal.download, "iPhone / Apple Calendar")}
    <p style="margin:8px 0 0">${btn(page, "View my schedule online")}</p>
    <p style="margin:16px 0 0;font-size:14px;color:#596068">Bring your instruction permit to every drive. Questions about drive times? Call your driving instructor first.${office ? ` Drivers Ed office: ${escHtml(office)}.` : ""} Keep this email: it's your schedule.</p>
  </div></div>`;
  const text = [
    `${s.first_name}'s drive schedule – ${school()}`,
    `${g.name} (${cls.name})${partners.length ? ` – driving partner: ${partners.join(", ")}` : ""}`,
    cls.location ? `Meet at: ${cls.location}` : "",
    "",
    ...rows.map((r) => r.text),
    "",
    `View online: ${page}`,
    `Add to Google Calendar: ${cal.google}`,
    `Add to iPhone/Apple Calendar: ${cal.download}`,
    "",
    "Bring your instruction permit to every drive. Questions about drive times? Call your driving instructor first.",
    office ? `Drivers Ed office: ${office}` : "",
  ]
    .filter((l, i, a) => l !== "" || a[i - 1] !== "")
    .join("\n");
  return { subject, html, text };
}

/** Email every placed student in a class who hasn't been emailed since their last change. */
export async function notifyPending(classId: string, base?: string): Promise<{ sent: number; failed: number; off?: boolean }> {
  if (!emailConfigured()) return { sent: 0, failed: 0, off: true };
  const { data: pending, error } = await db()
    .from("placements")
    .select("student_id, group_id, students!inner(*)")
    .is("notified_at", null)
    .eq("students.class_id", classId)
    .limit(40);
  if (error || !pending?.length) return { sent: 0, failed: 0 };
  const origin = base ?? (await siteUrl());
  const { data: cls } = await db().from("classes").select("*").eq("id", classId).single<ClassRow>();
  if (!cls) return { sent: 0, failed: 0 };
  const groups = await loadGroups(classId);
  const inst = new Map(((await loadInstructors()) ?? []).map((i) => [i.id, i]));
  const { data: all } = await db()
    .from("placements")
    .select("student_id, group_id, students(first_name, last_name)")
    .in("group_id", [...new Set(pending.map((p) => p.group_id as string))]);
  const conflicts = await loadConflicts(groups.flatMap((g) => g.drives.map((d) => d.id)).filter(Boolean) as string[]);

  let sent = 0, failed = 0;
  for (const p of pending) {
    const s = (Array.isArray(p.students) ? p.students[0] : p.students) as StudentRow;
    const g = groups.find((x) => x.id === p.group_id);
    if (!s || !g) continue;
    const partners = (all ?? [])
      .filter((x) => x.group_id === p.group_id && x.student_id !== s.id)
      .map((x) => (Array.isArray(x.students) ? x.students[0] : x.students) as { first_name: string; last_name: string } | null)
      .filter(Boolean)
      .map((x) => shortName(`${x!.first_name} ${x!.last_name}`));
    const ids = (all ?? []).filter((x) => x.group_id === p.group_id).map((x) => x.student_id as string);
    const mail = studentEmail(s, cls, g, inst, partners, origin, tbdSet(g.drives, ids, conflicts));
    const r = await sendEmail({ to: [s.parent_email], cc: s.student_email ? [s.student_email] : [], ...mail });
    if (r.ok) {
      sent++;
      await db().from("placements").update({ notified_at: new Date().toISOString() }).eq("student_id", s.id);
    } else failed++;
  }
  return { sent, failed };
}

/** Email the office the full schedule (with the CSV attached). */
export async function emailOfficeSchedule(classId: string, reason: "filled" | "manual", base?: string) {
  if (!emailConfigured()) return { ok: false, error: "Email is not set up" };
  const origin = base ?? (await siteUrl());
  const { data: cls } = await db().from("classes").select("*").eq("id", classId).single<ClassRow>();
  if (!cls) return { ok: false, error: "Class not found" };
  const groups = await loadGroups(classId);
  const inst = new Map(((await loadInstructors()) ?? []).map((i) => [i.id, i]));
  const { data: placed } = await db()
    .from("placements")
    .select("group_id, student_id, students!inner(first_name, last_name, phone, class_id)")
    .eq("students.class_id", classId);
  const conflicts = await loadConflicts(groups.flatMap((g) => g.drives.map((d) => d.id)).filter(Boolean) as string[]);
  const kidsIn = (gid: string) =>
    (placed ?? [])
      .filter((p) => p.group_id === gid)
      .map((p) => (Array.isArray(p.students) ? p.students[0] : p.students) as { first_name: string; last_name: string; phone: string | null });

  const cards = groups
    .map((g) => {
      const drives = sortDrives(g.drives);
      const names = [...new Set(drives.map((d) => (d.instructor_id ? inst.get(d.instructor_id)?.name : "") ?? ""))].filter(Boolean);
      const kids = kidsIn(g.id);
      const tbd = tbdSet(g.drives, (placed ?? []).filter((p) => p.group_id === g.id).map((p) => p.student_id as string), conflicts);
      return `<div style="border:1px solid #e2e2dc;border-radius:10px;padding:10px 14px;margin:0 0 10px">
        <div style="font-weight:800;font-size:17px;border-bottom:3px solid #f5c400;padding-bottom:4px;margin-bottom:6px">${escHtml(g.name)}${names.length ? ` <span style="font-weight:400;font-size:14px">· ${escHtml(names.join(", "))}</span>` : ""}</div>
        <div>${kids.length ? kids.map((k) => `${escHtml(k.first_name)} ${escHtml(k.last_name)}${k.phone ? ` – ${escHtml(k.phone)}` : ""}`).join("<br>") : '<span style="color:#596068">Open</span>'}</div>
        <div style="margin-top:6px;color:#333">${drives.map((d) => (d.id && tbd.has(d.id) ? `<b>TBD</b> <s>${escHtml(fmtDate(d.drive_date))}</s>` : `${escHtml(fmtDate(d.drive_date))} ${escHtml(fmtRange(d.start_time, d.end_time))}`)).join("<br>")}</div>
      </div>`;
    })
    .join("");
  const { csv, filename } = await buildClassCsv(cls, origin);
  const filled = (placed ?? []).length;
  const subject = `${reason === "filled" ? "Schedule filled" : "Schedule"}: ${cls.name} (${filled} students)`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#17181a;max-width:680px">
    <h2 style="margin:0 0 6px">${escHtml(cls.name)}${reason === "filled" ? " is full" : ""}</h2>
    <p style="margin:0 0 12px">${filled} students in ${groups.length} groups. The full roster is attached as a spreadsheet.</p>
    <p>${btn(`${origin}/admin/${cls.id}/print`, "Open printable schedule", true)}${btn(`${origin}/admin/${cls.id}`, "Open class in the app")}</p>
    ${cards}</div>`;
  const text = `${cls.name}: ${filled} students in ${groups.length} groups.\nPrintable schedule: ${origin}/admin/${cls.id}/print\nRoster attached (${filename}).`;
  return sendEmail({ to: [officeEmail()], subject, html, text, attachments: [{ filename, content: csv, contentType: "text/csv" }] });
}

/** Once every seat is filled, email the office (once). Re-arms if seats open up again. */
export async function checkFilled(classId: string, base?: string) {
  const { data: cls } = await db().from("classes").select("*").eq("id", classId).single<ClassRow & { filled_notified_at?: string | null }>();
  if (!cls || !("filled_notified_at" in cls)) return;
  const { count: groupsN } = await db().from("groups").select("id", { count: "exact", head: true }).eq("class_id", classId);
  const { count: placedN } = await db().from("placements").select("student_id, students!inner(class_id)", { count: "exact", head: true }).eq("students.class_id", classId);
  const seats = (groupsN ?? 0) * cls.seats_per_group;
  const full = seats > 0 && (placedN ?? 0) >= seats;
  if (full && !cls.filled_notified_at) {
    const r = await emailOfficeSchedule(classId, "filled", base);
    if (r.ok) await db().from("classes").update({ filled_notified_at: new Date().toISOString() }).eq("id", classId);
  } else if (!full && cls.filled_notified_at) {
    await db().from("classes").update({ filled_notified_at: null }).eq("id", classId);
  }
}

/** After anything that may place or move students. Never throws. */
export async function afterPlacementChange(classId: string) {
  try {
    const base = await siteUrl();
    await notifyPending(classId, base);
    await checkFilled(classId, base);
  } catch (e) {
    console.error("afterPlacementChange", e);
  }
}
