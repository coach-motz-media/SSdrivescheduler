import { notFound } from "next/navigation";
import { db, loadGroups, type ClassRow, type Instructor } from "@/lib/db";
import { fmtDate, fmtRange } from "@/lib/format";
import CheckAll from "@/components/CheckAll";
import CalendarButtons from "@/components/CalendarButtons";
import Link from "next/link";
import { headers } from "next/headers";
import { saveAvailability } from "./actions";

export const dynamic = "force-dynamic";

type Slot = { key: string; date: string; start: string; end: string; driveIds: string[]; groups: string[] };

export default async function InstructorPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const { token } = await params;
  const { saved, error } = await searchParams;
  if (!/^[0-9a-f]{32}$/.test(token)) notFound();

  const h = await headers();
  const base = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const { data: me } = await db().from("instructors").select("*").eq("token", token).eq("active", true).maybeSingle<Instructor>();
  if (!me) notFound();

  const { data: clsData } = await db().from("classes").select("*").neq("status", "closed").order("created_at");
  const classes = (clsData ?? []) as ClassRow[];
  const groupsByClass = await Promise.all(classes.map((c) => loadGroups(c.id)));

  const { data: availRows } = await db().from("instructor_availability").select("drive_id").eq("instructor_id", me.id);
  const mine = new Set((availRows ?? []).map((r) => r.drive_id as string));

  // My schedule: every drive assigned to me in an open class.
  type MyDrive = { date: string; start: string; end: string; group: string; groupId: string; className: string };
  const myDrives: MyDrive[] = [];
  classes.forEach((c, ci) =>
    groupsByClass[ci].forEach((g) =>
      g.drives.forEach((d) => {
        if (d.instructor_id === me.id) myDrives.push({ date: d.drive_date, start: d.start_time, end: d.end_time, group: g.name, groupId: g.id, className: c.name });
      })
    )
  );
  myDrives.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));

  const groupIds = [...new Set(myDrives.map((d) => d.groupId))];
  const { data: placed } = groupIds.length
    ? await db().from("placements").select("group_id, students(first_name, last_name, phone)").in("group_id", groupIds)
    : { data: [] };
  const studentsIn = (gid: string) =>
    (placed ?? [])
      .filter((p) => p.group_id === gid)
      .map((p) => (Array.isArray(p.students) ? p.students[0] : p.students) as { first_name: string; last_name: string; phone: string | null } | null)
      .filter(Boolean)
      .map((s) => `${s!.first_name} ${s!.last_name}${s!.phone ? ` (${s!.phone})` : ""}`);

  // Availability: one checkbox per time slot (several groups can drive at the same time).
  const slotsByClass = classes.map((c, ci) => {
    const map = new Map<string, Slot>();
    groupsByClass[ci].forEach((g) =>
      g.drives.forEach((d) => {
        if (!d.id) return;
        const key = `${d.drive_date}|${d.start_time}|${d.end_time}`;
        const s = map.get(key) ?? { key, date: d.drive_date, start: d.start_time, end: d.end_time, driveIds: [], groups: [] };
        s.driveIds.push(d.id);
        s.groups.push(g.name);
        map.set(key, s);
      })
    );
    return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
  });

  return (
    <div className="narrow" style={{ maxWidth: 820 }}>
      <h1>Hi {me.name.split(" ")[0]}</h1>
      <p className="lede">Check every drive time you can work, then save. The office uses this to assign instructors automatically. Bookmark this page: it&apos;s your private link.</p>
      {saved && <p className="notice good" role="status">Saved. Thanks!</p>}
      {error && <p className="notice bad" role="alert">{error}</p>}

      <h2>Your drives</h2>
      {myDrives.length > 0 && (
        <>
          <div className="bar"><Link className="btn go" href={`/i/${token}/schedule`}>Open my printable schedule</Link></div>
          <CalendarButtons url={`${base}/i/${token}/calendar.ics`} label="Put your drives on your phone's calendar" />
        </>
      )}
      {myDrives.length === 0 ? (
        <p className="small">No drives assigned to you yet.</p>
      ) : (
        <ul className="drv box">
          {myDrives.map((d, i) => (
            <li key={i}>
              <b>{fmtDate(d.date)}</b>
              <span>
                <span className="nowrap">{fmtRange(d.start, d.end)}</span> · {d.group}
                {classes.length > 1 ? ` · ${d.className}` : ""}
                <br /><span className="small">{studentsIn(d.groupId).join(" & ") || "No students placed yet"}</span>
              </span>
            </li>
          ))}
        </ul>
      )}

      <h2>When can you drive?</h2>
      {classes.length === 0 || slotsByClass.every((s) => s.length === 0) ? (
        <p className="small">No drive times are posted right now.</p>
      ) : (
        <form action={saveAvailability.bind(null, token, classes.map((c) => c.id))}>
          {classes.map((c, ci) =>
            slotsByClass[ci].length === 0 ? null : (
              <fieldset key={c.id} data-checkgroup={c.id} className="box" style={{ border: 0 }}>
                <div className="bar" style={{ justifyContent: "space-between", margin: "0 0 8px" }}>
                  <h3 style={{ margin: 0 }}>{c.name}</h3>
                  <CheckAll group={c.id} />
                </div>
                {slotsByClass[ci].map((s) => (
                  <label key={s.key} style={{ display: "flex", gap: 10, alignItems: "center", padding: "6px 0", borderTop: "1px dashed var(--line)", fontWeight: 400 }}>
                    <input
                      type="checkbox"
                      name="slot"
                      value={s.driveIds.join(",")}
                      defaultChecked={s.driveIds.some((id) => mine.has(id))}
                      style={{ width: 22, height: 22, minHeight: 0, margin: 0, flex: "none" }}
                    />
                    <span>
                      <b className="nowrap">{fmtDate(s.date)}</b> <span className="nowrap">{fmtRange(s.start, s.end)}</span>
                      <br /><span className="small">{s.groups.length === 1 ? s.groups[0] : `${s.groups.length} groups: ${s.groups.join(", ")}`}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )
          )}
          <div className="sticky">
            <button className="go" type="submit">Save my availability</button>
          </div>
        </form>
      )}
    </div>
  );
}
