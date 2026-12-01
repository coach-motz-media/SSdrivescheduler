import { db, loadGroups, type ClassRow, type Instructor } from "@/lib/db";
import { buildIcs, icsResponse, type IcsEvent } from "@/lib/ics";
import { loadConflicts, tbdSet } from "@/lib/tbd";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[0-9a-f]{32}$/.test(token)) return new Response("Not found", { status: 404 });
  const { data: me } = await db().from("instructors").select("*").eq("token", token).eq("active", true).maybeSingle<Instructor>();
  if (!me) return new Response("Not found", { status: 404 });

  const { data: clsData } = await db().from("classes").select("*").neq("status", "closed");
  const classes = (clsData ?? []) as ClassRow[];
  const events: IcsEvent[] = [];

  for (const c of classes) {
    const groups = await loadGroups(c.id);
    const mineGroups = groups.filter((g) => g.drives.some((d) => d.instructor_id === me.id));
    if (!mineGroups.length) continue;
    const { data: placed } = await db()
      .from("placements")
      .select("group_id, student_id, students(first_name, last_name, phone, parent_name)")
      .in("group_id", mineGroups.map((g) => g.id));
    const office = c.office_phone || process.env.NEXT_PUBLIC_OFFICE_PHONE || "";
    const conflicts = await loadConflicts(mineGroups.flatMap((g) => g.drives.map((d) => d.id)).filter(Boolean) as string[]);
    for (const g of mineGroups) {
      const placedIds = (placed ?? []).filter((p) => p.group_id === g.id).map((p) => (p as { student_id?: string }).student_id ?? "");
      const kids = (placed ?? [])
        .filter((p) => p.group_id === g.id)
        .map((p) => (Array.isArray(p.students) ? p.students[0] : p.students) as { first_name: string; last_name: string; phone: string | null; parent_name: string | null } | null)
        .filter(Boolean) as { first_name: string; last_name: string; phone: string | null; parent_name: string | null }[];
      const tbd = tbdSet(g.drives, placedIds, conflicts);
      g.drives.forEach((d, i) => {
        if (d.instructor_id !== me.id || (d.id && tbd.has(d.id))) return;
        events.push({
          uid: `${d.id}-${me.id}@drivers-ed-scheduler`,
          date: d.drive_date,
          start: d.start_time,
          end: d.end_time,
          summary: `Drive: ${g.name}${kids.length ? ` – ${kids.map((k) => k.first_name).join(" & ")}` : ""}`,
          location: c.location,
          description: [
            `${c.name}, ${g.name}, drive ${i + 1} of ${g.drives.length}`,
            ...kids.map((k, n) => `Student ${n + 1}: ${k.first_name} ${k.last_name}${k.phone ? `, ${k.phone}` : ""}${k.parent_name ? ` (parent: ${k.parent_name})` : ""}`),
            kids.length ? null : "No students placed yet",
            c.location ? `Location: ${c.location}` : null,
            office ? `Office: ${office}` : null,
            `Your schedule: ${new URL(req.url).origin}/i/${token}`,
          ]
            .filter(Boolean)
            .join("\n"),
        });
      });
    }
  }
  return icsResponse(buildIcs(`Drives – ${me.name}`, events), "my-drives.ics");
}
