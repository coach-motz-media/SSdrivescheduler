import { db, loadGroups, loadInstructors, loadPlacements, type ClassRow, type StudentRow } from "@/lib/db";
import { fmtDate, fmtRange } from "@/lib/format";
import { loadConflicts, tbdSet } from "@/lib/tbd";

const cell = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return `"${s.replace(/"/g, '""')}"`;
};

/** The class roster as a CSV (used by Download CSV and the office email). */
export async function buildClassCsv(cls: ClassRow, origin: string): Promise<{ csv: string; filename: string }> {
  const groups = await loadGroups(cls.id);
  const { data } = await db().from("students").select("*").eq("class_id", cls.id).order("last_name");
  const students = (data ?? []) as StudentRow[];
  const placements = new Map((await loadPlacements(students.map((s) => s.id))).map((p) => [p.student_id, p]));
  const instName = new Map(((await loadInstructors()) ?? []).map((i) => [i.id, i.name]));
  const maxDrives = Math.max(0, ...groups.map((g) => g.drives.length));
  const conflicts = await loadConflicts(groups.flatMap((g) => g.drives.map((d) => d.id)).filter(Boolean) as string[]);
  const tbdByGroup = new Map(groups.map((g) => [g.id, tbdSet(g.drives, students.filter((s) => placements.get(s.id)?.group_id === g.id).map((s) => s.id), conflicts)]));

  const rows: unknown[][] = [[
    "Group", "Last name", "First name", "Phone", "Parent name", "Parent email", "Student email", "Gender", "Partner preference",
    "Status", "Choice #", ...Array.from({ length: maxDrives }, (_, i) => `Drive ${i + 1}`), "Private link",
  ]];
  const sorted = [...students].sort((a, b) => {
    const ga = groups.findIndex((g) => g.id === placements.get(a.id)?.group_id);
    const gb = groups.findIndex((g) => g.id === placements.get(b.id)?.group_id);
    return (ga < 0 ? 1e6 : ga) - (gb < 0 ? 1e6 : gb) || a.last_name.localeCompare(b.last_name);
  });
  for (const s of sorted) {
    const p = placements.get(s.id);
    const g = p ? groups.find((x) => x.id === p.group_id) : undefined;
    rows.push([
      g?.name ?? "", s.last_name, s.first_name, s.phone, s.parent_name, s.parent_email, s.student_email, s.gender, s.partner_pref,
      p ? "Placed" : s.ranked_at ? "Waitlist" : "Not ranked", p?.rank_got ?? "",
      ...Array.from({ length: maxDrives }, (_, i) => {
        const d = g?.drives[i];
        if (!d) return "";
        if (d.id && g && tbdByGroup.get(g.id)?.has(d.id)) return `TBD (was ${fmtDate(d.drive_date)})`;
        const who = d.instructor_id ? instName.get(d.instructor_id) : "";
        return `${fmtDate(d.drive_date)} ${fmtRange(d.start_time, d.end_time)}${who ? ` (${who})` : ""}`;
      }),
      `${origin}/s/${s.token}`,
    ]);
  }
  return {
    csv: "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n"),
    filename: `${cls.name.replace(/[^\w-]+/g, "-").toLowerCase() || "class"}.csv`,
  };
}
