import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { db, loadGroups, loadInstructors, loadPlacements, type ClassRow, type GroupRow, type StudentRow } from "@/lib/db";
import { isAdmin } from "@/lib/auth";
import { fmtDate, fmtRange } from "@/lib/format";
import PrintButton from "@/components/PrintButton";
import { loadConflicts, tbdSet } from "@/lib/tbd";

export const dynamic = "force-dynamic";

const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekday = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return WEEKDAY[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()];
};
function pattern(drives: GroupRow["drives"]): string {
  const days = [...new Set(drives.map((d) => weekday(d.drive_date)))];
  const times = [...new Set(drives.map((d) => fmtRange(d.start_time, d.end_time)))];
  return `${days.length === 1 ? `${days[0]}s` : days.join(" / ")}${times.length === 1 ? `, ${times[0]}` : ""}`;
}

export default async function PrintSchedule({ params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) redirect("/admin");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { data: cls } = await db().from("classes").select("*").eq("id", id).maybeSingle<ClassRow>();
  if (!cls) notFound();

  const [groups, instructors, { data: sData }] = await Promise.all([
    loadGroups(id),
    loadInstructors(),
    db().from("students").select("*").eq("class_id", id),
  ]);
  const students = (sData ?? []) as StudentRow[];
  const placements = await loadPlacements(students.map((s) => s.id));
  const byId = new Map(students.map((s) => [s.id, s]));
  const inst = new Map((instructors ?? []).map((i) => [i.id, i]));
  const office = cls.office_phone || process.env.NEXT_PUBLIC_OFFICE_PHONE || "";
  const conflicts = await loadConflicts(groups.flatMap((g) => g.drives.map((d) => d.id)).filter(Boolean) as string[]);

  // A group's main instructor = whoever has the most of its drives.
  const mainOf = (g: GroupRow) => {
    const c = new Map<string, number>();
    g.drives.forEach((d) => d.instructor_id && c.set(d.instructor_id, (c.get(d.instructor_id) ?? 0) + 1));
    return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  };
  const sections = new Map<string, GroupRow[]>();
  groups.forEach((g) => {
    const k = mainOf(g);
    sections.set(k, [...(sections.get(k) ?? []), g]);
  });
  const order = [...sections.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : (inst.get(a)?.name ?? "").localeCompare(inst.get(b)?.name ?? "")));

  return (
    <div className="sched">
      <div className="noprint">
        <p className="small"><Link href={`/admin/${id}`}>← Back to {cls.name}</Link></p>
        <div className="bar"><PrintButton /></div>
      </div>
      <h1>{cls.name}: drive groups</h1>
      <div className="meta">
        {cls.location && <p><b>Meet at:</b> {cls.location}</p>}
        {office && <p><b>Office:</b> {office}</p>}
        <p><b>{placements.length}</b> students in <b>{groups.length}</b> groups</p>
      </div>
      <p className="small">Questions about drive times? Call your driving instructor first.</p>

      {order.map((k) => {
        const who = k ? inst.get(k) : undefined;
        return (
          <section key={k || "none"} style={{ breakBefore: "page" }}>
            <h2>{who ? `Instructor: ${who.name}${who.phone ? ` · ${who.phone}` : ""}` : "No instructor yet"}</h2>
            <div className="cards">
              {sections.get(k)!.map((g) => {
                const kids = placements.filter((p) => p.group_id === g.id).map((p) => byId.get(p.student_id)).filter(Boolean) as StudentRow[];
                const tbd = tbdSet(g.drives, kids.map((x) => x.id), conflicts);
                return (
                  <article key={g.id} className="card">
                    <header><h3>{g.name}</h3><span>{g.drives.length ? pattern(g.drives) : ""}</span></header>
                    <ol className="kids">
                      {kids.length === 0 && <li className="small">Open (no students yet)</li>}
                      {kids.map((s) => (
                        <li key={s.id}>
                          <b>{s.first_name} {s.last_name}</b>
                          <span>{s.phone ?? <span className="small">no phone</span>}</span>
                        </li>
                      ))}
                    </ol>
                    <ul className="dates">
                      {g.drives.map((d, i) => (
                        <li key={i}>
                          {d.id && tbd.has(d.id) ? (
                            <><b>TBD</b> <span><s>{fmtDate(d.drive_date)}</s> · needs a new date</span></>
                          ) : (
                            <>
                              <b>{fmtDate(d.drive_date)}</b> <span>{fmtRange(d.start_time, d.end_time)}</span>
                              {d.instructor_id !== k && d.instructor_id && <span className="small"> · {inst.get(d.instructor_id)?.name}</span>}
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
