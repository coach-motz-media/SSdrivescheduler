import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { db, loadGroups, type ClassRow, type GroupRow, type Instructor } from "@/lib/db";
import { fmtDate, fmtRange } from "@/lib/format";
import CalendarButtons from "@/components/CalendarButtons";
import PrintButton from "@/components/PrintButton";
import { loadConflicts, tbdSet } from "@/lib/tbd";

export const dynamic = "force-dynamic";

type Kid = { first_name: string; last_name: string; phone: string | null; parent_name: string | null };

const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekday = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return WEEKDAY[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()];
};

/** "Mondays, 3:45–5:45 PM" when a group always drives the same day and time. */
function pattern(g: GroupRow, mine: GroupRow["drives"]): string {
  const days = [...new Set(mine.map((d) => weekday(d.drive_date)))];
  const times = [...new Set(mine.map((d) => fmtRange(d.start_time, d.end_time)))];
  return `${days.length === 1 ? `${days[0]}s` : days.join(" / ")}${times.length === 1 ? `, ${times[0]}` : ""}`;
}

export default async function InstructorSchedule({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[0-9a-f]{32}$/.test(token)) notFound();
  const { data: me } = await db().from("instructors").select("*").eq("token", token).eq("active", true).maybeSingle<Instructor>();
  if (!me) notFound();

  const h = await headers();
  const base = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const { data: clsData } = await db().from("classes").select("*").neq("status", "closed").order("created_at");
  const classes = (clsData ?? []) as ClassRow[];

  const sections: { cls: ClassRow; cards: { g: GroupRow; drives: GroupRow["drives"]; kids: Kid[]; tbd: Set<string> }[] }[] = [];
  for (const c of classes) {
    const groups = (await loadGroups(c.id)).filter((g) => g.drives.some((d) => d.instructor_id === me.id));
    if (!groups.length) continue;
    const { data: placed } = await db()
      .from("placements")
      .select("group_id, student_id, students(first_name, last_name, phone, parent_name)")
      .in("group_id", groups.map((g) => g.id));
    const conflicts = await loadConflicts(groups.flatMap((g) => g.drives.map((d) => d.id)).filter(Boolean) as string[]);
    const cards = groups
      .map((g) => ({
        g,
        tbd: tbdSet(g.drives, (placed ?? []).filter((p) => p.group_id === g.id).map((p) => p.student_id as string), conflicts),
        drives: g.drives.filter((d) => d.instructor_id === me.id),
        kids: (placed ?? [])
          .filter((p) => p.group_id === g.id)
          .map((p) => (Array.isArray(p.students) ? p.students[0] : p.students) as Kid | null)
          .filter(Boolean) as Kid[],
      }))
      .sort((a, b) => (a.drives[0].drive_date + a.drives[0].start_time).localeCompare(b.drives[0].drive_date + b.drives[0].start_time));
    sections.push({ cls: c, cards });
  }
  const total = sections.reduce((n, s) => n + s.cards.reduce((m, c) => m + c.drives.filter((d) => !(d.id && c.tbd.has(d.id))).length, 0), 0);
  const students = sections.reduce((n, s) => n + s.cards.reduce((m, c) => m + c.kids.length, 0), 0);

  return (
    <div className="sched">
      <div className="noprint"><p className="small"><Link href={`/i/${token}`}>← Availability</Link></p></div>
      <h1>{me.name}: drive schedule</h1>
      <p className="lede">
        {total} drives · {students} students{me.phone ? ` · Your phone on file: ${me.phone}` : ""}
      </p>
      <div className="noprint">
        <div className="bar"><PrintButton /></div>
        <CalendarButtons url={`${base}/i/${token}/calendar.ics`} label="Put these drives on your phone's calendar" />
      </div>

      {sections.length === 0 && <p className="box">No drives assigned to you yet.</p>}
      {sections.map(({ cls, cards }) => {
        const office = cls.office_phone || process.env.NEXT_PUBLIC_OFFICE_PHONE || "";
        return (
          <section key={cls.id}>
            <h2>{cls.name}</h2>
            <div className="meta">
              {cls.location && <p><b>Meet at:</b> {cls.location}</p>}
              {office && <p><b>Office:</b> {office}</p>}
              <p className="small">Families are told: questions about drive times, call your driving instructor first.</p>
            </div>
            <div className="cards">
              {cards.map(({ g, drives, kids, tbd }) => (
                <article key={g.id} className="card">
                  <header>
                    <h3>{g.name}</h3>
                    <span>{pattern(g, drives)}</span>
                  </header>
                  <ol className="kids">
                    {kids.length === 0 && <li className="small">No students placed yet</li>}
                    {kids.map((k, i) => (
                      <li key={i}>
                        <b>{k.first_name} {k.last_name}</b>
                        {k.phone ? <a href={`tel:${k.phone.replace(/[^\d+]/g, "")}`}>{k.phone}</a> : <span className="small">no phone</span>}
                        {k.parent_name ? <span className="small">Parent: {k.parent_name}</span> : null}
                      </li>
                    ))}
                  </ol>
                  <ul className="dates">
                    {g.drives.map((d, i) => {
                      const isTbd = d.id ? tbd.has(d.id) : false;
                      const mine = d.instructor_id === me.id;
                      return (
                        <li key={i}>
                          {isTbd ? (
                            <><b>TBD</b> <span><s>{fmtDate(d.drive_date)}</s> · to be rescheduled</span></>
                          ) : mine ? (
                            <><b>{fmtDate(d.drive_date)}</b> <span>{fmtRange(d.start_time, d.end_time)}</span></>
                          ) : (
                            <><b>{fmtDate(d.drive_date)}</b> <span>{fmtRange(d.start_time, d.end_time)} · another instructor</span></>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </article>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
