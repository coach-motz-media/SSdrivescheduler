import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { db, loadGroups, loadInstructors, loadPlacements, type ClassRow, type StudentRow } from "@/lib/db";
import { isAdmin } from "@/lib/auth";
import { fmtDate, fmtRange, nextGroupName, STATUS_LABEL } from "@/lib/format";
import WeeklyFill from "@/components/WeeklyFill";
import { emailConfigured, officeEmail } from "@/lib/email";
import { loadConflicts, tbdReason, tbdSet } from "@/lib/tbd";
import ConfirmButton from "@/components/ConfirmButton";
import { addDrive, addGroupQuick, addGroups, autoAssignInstructors, copyGroup, deleteDrive, emailAllFamilies, emailOffice, rescheduleDrive, resendStudentEmail, deleteGroup, deleteStudent, moveStudent, setDriveInstructor, setGroupInstructor, setStatus, unplaceStudent, updateClass } from "../actions";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f-]{36}$/i;

export default async function ClassPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ msg?: string; error?: string; t?: string }>;
}) {
  if (!(await isAdmin())) redirect("/admin");
  const { id } = await params;
  const { msg, error, t } = await searchParams;
  const [lastStart, lastEnd] = (t ?? "").split("-");
  if (!UUID.test(id)) notFound();

  const { data: cls } = await db().from("classes").select("*").eq("id", id).maybeSingle<ClassRow>();
  if (!cls) notFound();
  const [groups, studentsRes] = await Promise.all([
    loadGroups(id),
    db().from("students").select("*").eq("class_id", id).order("last_name").order("first_name"),
  ]);
  const students = (studentsRes.data ?? []) as StudentRow[];
  const instructors = await loadInstructors();
  const instructorName = new Map((instructors ?? []).map((i) => [i.id, i.name]));
  const allDriveIds = groups.flatMap((g) => g.drives.map((d) => d.id).filter(Boolean)) as string[];
  const availByDrive = new Map<string, Set<string>>();
  if (instructors && allDriveIds.length) {
    for (let i = 0; i < allDriveIds.length; i += 300) {
      const { data: av } = await db().from("instructor_availability").select("drive_id, instructor_id").in("drive_id", allDriveIds.slice(i, i + 300));
      (av ?? []).forEach((r) => {
        const set = availByDrive.get(r.drive_id) ?? new Set<string>();
        set.add(r.instructor_id);
        availByDrive.set(r.drive_id, set);
      });
    }
  }
  const totalDrives = allDriveIds.length;
  const suggestedName = nextGroupName(groups.map((g) => g.name));
  const hhmm = (v?: string) => (v && /^\d{2}:\d{2}/.test(v) ? v.slice(0, 5) : "");
  const placements = await loadPlacements(students.map((s) => s.id));
  const placeOf = new Map(placements.map((p) => [p.student_id, p]));
  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  const inGroup = (gid: string) => students.filter((s) => placeOf.get(s.id)?.group_id === gid);
  const conflicts = await loadConflicts(allDriveIds);
  const studentName = new Map(students.map((s) => [s.id, s.first_name]));
  const tbdByGroup = new Map(groups.map((g) => [g.id, tbdSet(g.drives, students.filter((s) => placeOf.get(s.id)?.group_id === g.id).map((s) => s.id), conflicts)]));
  const tbdTotal = [...tbdByGroup.values()].reduce((n, x) => n + x.size, 0);
  const coveredDrives = groups.reduce((n, g) => n + g.drives.filter((d) => d.instructor_id && !(d.id && tbdByGroup.get(g.id)?.has(d.id))).length, 0);

  const h = await headers();
  const base = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;

  const placed = placements.length;
  const waitlist = students.filter((s) => s.ranked_at && !placeOf.has(s.id));
  const notRanked = students.filter((s) => !s.ranked_at && !placeOf.has(s.id));
  const firstChoice = placements.filter((p) => p.rank_got === 1).length;
  const seats = groups.length * cls.seats_per_group;

  const next: { to: "signup" | "ranking" | "closed"; label: string }[] =
    cls.status === "signup"
      ? [{ to: "ranking", label: "Post schedule and open group choices" }]
      : cls.status === "ranking"
        ? [{ to: "closed", label: "Close the class" }, { to: "signup", label: "Back to sign-up only" }]
        : [{ to: "ranking", label: "Reopen group choices" }];

  return (
    <div>
      <p className="small"><Link href="/admin">← All classes</Link></p>
      <h1>{cls.name}</h1>
      <p className="lede">
        <span className="pill ok">{STATUS_LABEL[cls.status]}</span>{" "}
        {cls.location ? <>Meet at: {cls.location} · </> : null}
        Sign-up page: <code>{base}/</code>
      </p>
      {msg && <p className="notice good" role="status">{msg}</p>}
      {error && <p className="notice bad" role="alert">{error}</p>}

      <div className="stats">
        <div className="stat"><b>{students.length}</b><span>signed up</span></div>
        <div className="stat"><b>{placed}/{seats}</b><span>seats filled</span></div>
        <div className="stat"><b>{placed ? Math.round((firstChoice / placed) * 100) + "%" : "–"}</b><span>got their first choice</span></div>
        <div className="stat"><b>{waitlist.length}</b><span>on the waitlist</span></div>
        <div className="stat"><b>{notRanked.length}</b><span>haven&apos;t ranked yet</span></div>
        {instructors && totalDrives > 0 && (
          <div className="stat"><b>{coveredDrives}/{totalDrives}</b><span>drives set{tbdTotal ? ` · ${tbdTotal} TBD` : ""}</span></div>
        )}
      </div>

      <div className="bar">
        {next.map((n) => (
          <form key={n.to} action={setStatus.bind(null, id, n.to)}>
            <button type="submit" className={n.to === "ranking" ? "go" : ""}>{n.label}</button>
          </form>
        ))}
        <a className="btn" href={`/admin/${id}/export`}>Download CSV</a>
        <Link className="btn" href={`/admin/${id}/print`}>Printable schedule</Link>
      </div>
      {cls.status === "signup" && students.length > 0 && (
        <p className="small">When you open group choices, send each family their private link (it&apos;s in the CSV) so they can rank groups.</p>
      )}

      {waitlist.length > 0 && (
        <div className="box">
          <h2 style={{ marginTop: 0 }}>Waitlist</h2>
          <p className="small">These students ranked only groups that filled. They&apos;re placed automatically when a spot opens, or move them by hand below.</p>
          <p>{waitlist.map((s) => `${s.first_name} ${s.last_name}`).join(", ")}</p>
        </div>
      )}

      <div className="box">
        <h2 style={{ marginTop: 0 }}>Emails</h2>
        {emailConfigured() ? (
          <>
            <p className="small">
              Families get their schedule by email the moment they&apos;re placed, and again if you move them. When every seat is filled,
              the full schedule and a spreadsheet go to {officeEmail()} automatically.
            </p>
            <div className="bar">
              <form action={emailAllFamilies.bind(null, id)}>
                <ConfirmButton className="" question={`Email all ${placed} placed families their current schedule (with instructors)?`}>Email all families their schedule</ConfirmButton>
              </form>
              <form action={emailOffice.bind(null, id)}><button type="submit">Email schedule to office now</button></form>
            </div>
          </>
        ) : (
          <p className="small">
            Email isn&apos;t turned on yet. Once it is, families get their schedule by email when they&apos;re placed, and {officeEmail()} gets the full
            schedule when the class fills. Setup: add GMAIL_USER and GMAIL_APP_PASSWORD in Vercel (see README).
          </p>
        )}
      </div>

      <div className="box">
        <h2 style={{ marginTop: 0 }}>Instructors</h2>
        {instructors === null ? (
          <p className="small">Instructor assignment needs a one-time database update: run <code>supabase/migrations/0002_instructors.sql</code> in Supabase.</p>
        ) : instructors.length === 0 ? (
          <p className="small">No instructors yet. <Link href="/admin/instructors">Add instructors</Link> and send them their availability links.</p>
        ) : (
          <>
            <p className="small">
              Each group keeps one instructor for all its drives: the one who can make the most of its dates, with no one double-booked.
              Any date that instructor or a student in the group can&apos;t make is marked <b>TBD</b> for you to reschedule.
              Instructors you picked by hand stay. {tbdTotal ? `${tbdTotal} drive(s) are TBD right now.` : ""}
            </p>
            <div className="bar">
              <form action={autoAssignInstructors.bind(null, id)}><button className="go" type="submit">Auto-assign instructors</button></form>
              <Link className="btn" href="/admin/instructors">Manage instructors</Link>
            </div>
          </>
        )}
      </div>

      <h2>Groups ({groups.length})</h2>
      {groups.length === 0 && <p className="small">No groups yet. Paste them below.</p>}
      <div className="groups">
        {groups.map((g) => {
          const members = inGroup(g.id);
          const full = members.length >= cls.seats_per_group;
          return (
            <article key={g.id} className="group">
              <header>
                <h3>{g.name}</h3>
                <span className="seats" style={full ? { color: "var(--stop)" } : undefined}>{members.length}/{cls.seats_per_group} filled</span>
              </header>
              {instructors && instructors.length > 0 && g.drives.length > 0 && (
                <form action={setGroupInstructor.bind(null, id, g.id)} className="inline" style={{ background: "var(--card)", padding: "8px 10px", borderRadius: 8 }}>
                  <label className="small" style={{ fontWeight: 700 }} htmlFor={`gi-${g.id}`}>Instructor for all drives</label>
                  <select id={`gi-${g.id}`} name="instructor_id" defaultValue={(() => {
                    const ids = [...new Set(g.drives.map((d) => d.instructor_id ?? ""))];
                    return ids.length === 1 ? ids[0] : "";
                  })()}>
                    <option value="">{g.drives.every((d) => !d.instructor_id) ? "Choose…" : "Clear all / mixed"}</option>
                    {instructors.filter((x) => x.active).map((x) => {
                      const can = g.drives.filter((d) => d.id && availByDrive.get(d.id)?.has(x.id)).length;
                      return <option key={x.id} value={x.id}>{x.name}{can ? ` (available ${can}/${g.drives.length})` : ""}</option>;
                    })}
                  </select>
                  <button className="x go" type="submit">Set group</button>
                </form>
              )}
              <ul className="drv">
                {g.drives.map((d, i) => {
                  const avail = d.id ? availByDrive.get(d.id) : undefined;
                  const notAvail = d.instructor_id && avail && !avail.has(d.instructor_id);
                  return (
                    <li key={i}>
                      <b style={d.id && tbdByGroup.get(g.id)?.has(d.id) ? { textDecoration: "line-through", opacity: 0.6 } : undefined}>{fmtDate(d.drive_date)}</b>
                      <span>
                        <span className="nowrap">{fmtRange(d.start_time, d.end_time)}</span>
                        {d.id && tbdByGroup.get(g.id)?.has(d.id) && (() => {
                          const why = tbdReason(d, inGroup(g.id).map((x) => x.id), conflicts);
                          return (
                            <span className="pill warn" style={{ marginLeft: 6 }}>
                              TBD · {why?.kind === "student" ? `${why.studentIds.map((sid) => studentName.get(sid)).join(" & ")} can't make it` : "instructor can't make it"}
                            </span>
                          );
                        })()}
                        {instructors && d.id && (
                          <form action={setDriveInstructor.bind(null, id, d.id)} className="inline" style={{ marginTop: 4 }}>
                            <select
                              name="instructor_id"
                              defaultValue={d.instructor_id ?? ""}
                              aria-label={`Instructor for ${g.name} on ${fmtDate(d.drive_date)}`}
                              style={!d.instructor_id ? { borderColor: "var(--stop)" } : undefined}
                            >
                              <option value="">{d.instructor_id ? "Clear" : "Needs instructor"}</option>
                              {instructors.filter((x) => x.active || x.id === d.instructor_id).map((x) => (
                                <option key={x.id} value={x.id}>
                                  {x.name}{avail?.has(x.id) ? " ✓" : ""}{d.instructor_id === x.id && d.assign_method === "manual" ? " (set by hand)" : ""}
                                </option>
                              ))}
                            </select>
                            <button className="x" type="submit">Set</button>
                            {notAvail && <span className="small" style={{ color: "var(--stop)" }}>not marked available</span>}
                          </form>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <p className="small" style={{ margin: 0 }}>
                {members.length ? members.map((s) => `${s.first_name} ${s.last_name}${placeOf.get(s.id)?.method === "manual" ? " (moved)" : ""}`).join(" & ") : "Nobody yet"}
              </p>
              <details>
                <summary className="small">Edit dates or copy this group</summary>
                <ul className="drv" style={{ marginTop: 6 }}>
                  {g.drives.map((d) => d.id && (
                    <li key={d.id}>
                      <b>{fmtDate(d.drive_date)}</b>
                      <span>
                        <form action={deleteDrive.bind(null, id, d.id)} className="inline">
                          <span className="nowrap small">{fmtRange(d.start_time, d.end_time)}</span>
                          <ConfirmButton question={`Remove the ${fmtDate(d.drive_date)} drive from ${g.name}?`}>Remove</ConfirmButton>
                        </form>
                        <form action={rescheduleDrive.bind(null, id, d.id)} className="inline" style={{ marginTop: 4 }}>
                          <input name="date" placeholder="New date" aria-label="New date" style={{ minHeight: 34, padding: "4px 8px", fontSize: 14, width: 96 }} />
                          <input name="start" type="time" defaultValue={d.start_time.slice(0, 5)} aria-label="New start" style={{ minHeight: 34, padding: "4px 6px", fontSize: 14 }} />
                          <input name="end" type="time" defaultValue={d.end_time.slice(0, 5)} aria-label="New end" style={{ minHeight: 34, padding: "4px 6px", fontSize: 14 }} />
                          <button className="x" type="submit">Reschedule</button>
                        </form>
                      </span>
                    </li>
                  ))}
                </ul>
                <form action={addDrive.bind(null, id, g.id)} style={{ marginTop: 8 }}>
                  <div className="inline">
                    <input name="dates" placeholder="Add date(s): 12/18" aria-label="Dates to add" style={{ minHeight: 36, padding: "4px 8px", fontSize: 14, width: 150 }} />
                    <input name="start" type="time" defaultValue={g.drives[0]?.start_time.slice(0, 5) ?? "15:45"} aria-label="Start" style={{ minHeight: 36, padding: "4px 8px", fontSize: 14 }} />
                    <input name="end" type="time" defaultValue={g.drives[0]?.end_time.slice(0, 5) ?? "17:45"} aria-label="End" style={{ minHeight: 36, padding: "4px 8px", fontSize: 14 }} />
                    <button className="x" type="submit">Add</button>
                  </div>
                </form>
                <form action={copyGroup.bind(null, id, g.id)} style={{ marginTop: 10 }}>
                  <p className="small" style={{ margin: "0 0 4px" }}>Copy these dates to a new group (leave times blank to keep them):</p>
                  <div className="inline">
                    <input name="name" defaultValue={suggestedName} aria-label="New group name" style={{ minHeight: 36, padding: "4px 8px", fontSize: 14, width: 110 }} />
                    <input name="start" type="time" aria-label="New start time" style={{ minHeight: 36, padding: "4px 8px", fontSize: 14 }} />
                    <input name="end" type="time" aria-label="New end time" style={{ minHeight: 36, padding: "4px 8px", fontSize: 14 }} />
                    <button className="x" type="submit">Copy</button>
                  </div>
                </form>
              </details>
              {members.length === 0 && (
                <form action={deleteGroup.bind(null, id, g.id)}>
                  <ConfirmButton question={`Delete ${g.name} and its drive times?`}>Delete group</ConfirmButton>
                </form>
              )}
            </article>
          );
        })}
      </div>

      <form id="add-group" action={addGroupQuick.bind(null, id)} className="box" style={{ marginTop: 16 }}>
        <h3>Add a group</h3>
        {t !== undefined && msg && <p className="notice good" role="status">{msg}</p>}
        {t !== undefined && error && <p className="notice bad" role="alert">{error}</p>}
        <p className="small">One group at a time: name, time, then all its dates. After you add one, the form keeps the same times for the next.</p>
        <div className="row">
          <label>Group name<input name="name" defaultValue={suggestedName} required /></label>
          <label>Start time<input name="start" type="time" defaultValue={hhmm(lastStart) || "15:45"} required /></label>
          <label>End time<input name="end" type="time" defaultValue={hhmm(lastEnd) || "17:45"} required /></label>
        </div>
        <label htmlFor="dates-input">Dates</label>
        <textarea
          id="dates-input"
          name="dates"
          style={{ minHeight: 90, fontFamily: "inherit", fontSize: 16, width: "100%", marginTop: 4 }}
          placeholder={"12/10, 12/11, 12/19, 12/20, 1/9, 1/10\nThe year is optional. Different time on one date: Sat 12/19 9-11 AM"}
        />
        <WeeklyFill target="dates-input" />
        <div className="bar"><button className="go" type="submit">Add group</button></div>
        <details>
          <summary className="small">Paste many groups from a spreadsheet instead</summary>
          <p className="small">One drive per line: group name, date, start time, end time. Tabs or commas both work.</p>
          <textarea name="rows" form="paste-form" placeholder={"Option 7, 11/30/2026, 3:45 PM, 5:45 PM\nOption 7, 12/7/2026, 3:45 PM, 5:45 PM"} />
          <div className="bar"><button type="submit" form="paste-form">Add pasted rows</button></div>
        </details>
      </form>
      <form id="paste-form" action={addGroups.bind(null, id)} />

      <h2>Students ({students.length})</h2>
      <div className="scroll">
        <table className="stack">
          <thead>
            <tr><th>Student</th><th>Parent contact</th><th>Partner</th><th>Status</th><th>Move to</th><th></th></tr>
          </thead>
          <tbody>
            {students.map((s) => {
              const p = placeOf.get(s.id);
              return (
                <tr key={s.id}>
                  <td>
                    <b>{s.first_name} {s.last_name}</b>{" "}
                    <span className="small">{s.gender === "F" ? "F" : "M"}</span>
                    <br /><a className="small" href={`${base}/s/${s.token}`}>Private link</a>
                  </td>
                  <td className="small">{s.parent_name ? <>{s.parent_name}<br /></> : null}{s.parent_email}{s.phone ? <><br />{s.phone}</> : null}</td>
                  <td className="small">{s.partner_pref === "any" ? "Any" : s.partner_pref === "F" ? "Female" : "Male"}</td>
                  <td>
                    {p ? (
                      <span className="pill ok">{groupName.get(p.group_id)}{p.rank_got ? ` · choice #${p.rank_got}` : ""}</span>
                    ) : s.ranked_at ? (
                      <span className="pill warn">Waitlist</span>
                    ) : (
                      <span className="pill">{cls.status === "signup" ? "Waiting for schedule" : "Hasn't ranked"}</span>
                    )}
                  </td>
                  <td>
                    {groups.length > 0 && (
                      <form action={moveStudent.bind(null, id, s.id)} className="inline">
                        <select name="group_id" defaultValue="" aria-label={`Move ${s.first_name} to group`}>
                          <option value="" disabled>Group…</option>
                          {groups.map((g) => (
                            <option key={g.id} value={g.id}>{g.name} ({inGroup(g.id).length}/{cls.seats_per_group})</option>
                          ))}
                        </select>
                        <label className="small" style={{ fontWeight: 400 }}><input type="checkbox" name="force" style={{ minHeight: 0, width: "auto", display: "inline" }} /> allow over</label>
                        <button className="x" type="submit">Move</button>
                      </form>
                    )}
                  </td>
                  <td>
                    <div className="inline">
                      {p && emailConfigured() && (
                        <form action={resendStudentEmail.bind(null, id, s.id)}>
                          <button className="x" type="submit" title={p.notified_at ? `Last emailed ${new Date(p.notified_at).toLocaleString("en-US", { timeZone: "America/Chicago" })}` : "Not emailed yet"}>
                            {p.notified_at ? "Resend email" : "Send email"}
                          </button>
                        </form>
                      )}
                      {p && (
                        <form action={unplaceStudent.bind(null, id, s.id)}>
                          <ConfirmButton question={`Take ${s.first_name} out of ${groupName.get(p.group_id)}? The spot goes to the waitlist.`}>Unplace</ConfirmButton>
                        </form>
                      )}
                      <form action={deleteStudent.bind(null, id, s.id)}>
                        <ConfirmButton question={`Delete ${s.first_name} ${s.last_name} completely? This can't be undone.`}>Delete</ConfirmButton>
                      </form>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h2>Settings</h2>
      <form action={updateClass.bind(null, id)} className="box">
        <div className="row">
          <label>Class name<input name="name" defaultValue={cls.name} /></label>
          <label>Students per group<input name="seats" type="number" min={1} max={10} defaultValue={cls.seats_per_group} /></label>
          <label>Groups each student must rank<input name="min_ranks" type="number" min={1} max={20} defaultValue={cls.min_ranks} /></label>
        </div>
        <div className="row">
          <label>Where drives start<input name="location" defaultValue={cls.location ?? ""} placeholder="Waukee HS, west side of building, across from the football stadium" /></label>
          <label>Office phone<input name="office_phone" type="tel" defaultValue={cls.office_phone ?? ""} placeholder="515-279-1112" /></label>
        </div>
        <button type="submit">Save settings</button>
      </form>
    </div>
  );
}
