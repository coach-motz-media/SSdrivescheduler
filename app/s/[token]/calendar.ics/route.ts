import { db, loadGroups, loadInstructors, shortName, type ClassRow, type StudentRow } from "@/lib/db";
import { buildIcs, icsResponse, type IcsEvent } from "@/lib/ics";
import { loadConflicts, tbdSet } from "@/lib/tbd";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[0-9a-f]{32}$/.test(token)) return new Response("Not found", { status: 404 });

  const { data: s } = await db().from("students").select("*").eq("token", token).maybeSingle<StudentRow>();
  if (!s) return new Response("Not found", { status: 404 });
  const { data: cls } = await db().from("classes").select("*").eq("id", s.class_id).single<ClassRow>();
  const { data: p } = await db().from("placements").select("group_id").eq("student_id", s.id).maybeSingle<{ group_id: string }>();

  const events: IcsEvent[] = [];
  if (cls && p) {
    const group = (await loadGroups(cls.id)).find((g) => g.id === p.group_id);
    const instructors = new Map(((await loadInstructors()) ?? []).map((i) => [i.id, i]));
    const { data: mates } = await db().from("placements").select("students(first_name, last_name)").eq("group_id", p.group_id).neq("student_id", s.id);
    const partners = (mates ?? [])
      .map((m) => (Array.isArray(m.students) ? m.students[0] : m.students) as { first_name: string; last_name: string } | null)
      .filter(Boolean)
      .map((x) => shortName(`${x!.first_name} ${x!.last_name}`));
    const office = cls.office_phone || process.env.NEXT_PUBLIC_OFFICE_PHONE || "";
    const page = `${new URL(req.url).origin}/s/${token}`;

    const { data: ids } = await db().from("placements").select("student_id").eq("group_id", p.group_id);
    const tbd = tbdSet(group?.drives ?? [], (ids ?? []).map((x) => x.student_id as string), await loadConflicts((group?.drives ?? []).map((d) => d.id).filter(Boolean) as string[]));
    const tbdCount = tbd.size;
    group?.drives.forEach((d, i) => {
      if (d.id && tbd.has(d.id)) return;
      const inst = d.instructor_id ? instructors.get(d.instructor_id) : undefined;
      events.push({
        uid: `${d.id ?? `${p.group_id}-${i}`}-${s.id}@drivers-ed-scheduler`,
        date: d.drive_date,
        start: d.start_time,
        end: d.end_time,
        summary: `Drivers Ed drive ${i + 1} of ${group.drives.length} (${group.name})`,
        location: cls.location,
        description: [
          inst ? `Instructor: ${inst.name}${inst.phone ? `, ${inst.phone}` : ""}` : "Instructor: to be announced",
          partners.length ? `Driving partner: ${partners.join(", ")}` : null,
          cls.location ? `Meet at: ${cls.location}` : null,
          tbdCount ? `${tbdCount} drive${tbdCount === 1 ? " is" : "s are"} still to be determined. The office will set new dates.` : null,
          "Bring your instruction permit.",
          "Questions about drive times? Call your driving instructor first.",
          office ? `Drivers Ed office: ${office}` : null,
          `Your schedule: ${page}`,
        ]
          .filter(Boolean)
          .join("\n"),
      });
    });
  }
  return icsResponse(buildIcs(`Drivers Ed – ${s.first_name}`, events), "drivers-ed-drives.ics");
}
