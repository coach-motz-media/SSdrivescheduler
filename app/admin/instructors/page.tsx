import Link from "next/link";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { db, loadInstructors } from "@/lib/db";
import { isAdmin } from "@/lib/auth";
import ConfirmButton from "@/components/ConfirmButton";
import { createInstructor, deleteInstructor, setInstructorActive } from "../actions";

export const dynamic = "force-dynamic";

export default async function InstructorsPage({ searchParams }: { searchParams: Promise<{ msg?: string; error?: string }> }) {
  if (!(await isAdmin())) redirect("/admin");
  const { msg, error } = await searchParams;
  const instructors = await loadInstructors();
  const h = await headers();
  const base = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;

  if (instructors === null) {
    return (
      <div className="narrow">
        <p className="small"><Link href="/admin">← All classes</Link></p>
        <h1>Instructors</h1>
        <p className="notice bad">Instructor features need a one-time database update. In Supabase, run <code>supabase/migrations/0002_instructors.sql</code> in the SQL Editor, then refresh this page.</p>
      </div>
    );
  }

  const counts = await Promise.all(
    instructors.map(async (i) => {
      const [a, d] = await Promise.all([
        db().from("instructor_availability").select("drive_id", { count: "exact", head: true }).eq("instructor_id", i.id),
        db().from("drives").select("id", { count: "exact", head: true }).eq("instructor_id", i.id),
      ]);
      return { avail: a.count ?? 0, drives: d.count ?? 0 };
    })
  );

  return (
    <div>
      <p className="small"><Link href="/admin">← All classes</Link></p>
      <h1>Instructors</h1>
      <p className="lede">
        Each instructor gets a private link to check off the drive times they can work, and to see their own schedule.
        Then use <b>Auto-assign instructors</b> on a class page.
      </p>
      {msg && <p className="notice good" role="status">{msg}</p>}
      {error && <p className="notice bad" role="alert">{error}</p>}

      {instructors.length === 0 ? (
        <p className="box">No instructors yet. Add your first one below.</p>
      ) : (
        <div className="scroll">
          <table className="stack">
            <thead><tr><th>Instructor</th><th>Contact</th><th>Times available</th><th>Drives assigned</th><th>Availability link</th><th></th></tr></thead>
            <tbody>
              {instructors.map((i, n) => (
                <tr key={i.id} style={i.active ? undefined : { opacity: 0.55 }}>
                  <td><b>{i.name}</b>{!i.active && <> <span className="pill">Off</span></>}</td>
                  <td className="small">{i.email}{i.phone ? <><br />{i.phone}</> : null}</td>
                  <td>{counts[n].avail}</td>
                  <td>{counts[n].drives}</td>
                  <td><a className="small" href={`${base}/i/${i.token}`}>Availability</a> · <a className="small" href={`${base}/i/${i.token}/schedule`}>Schedule</a><br /><code className="small">{base}/i/{i.token}</code></td>
                  <td>
                    <div className="inline">
                      <form action={setInstructorActive.bind(null, i.id, !i.active)}>
                        <button className="x" type="submit">{i.active ? "Turn off" : "Turn on"}</button>
                      </form>
                      <form action={deleteInstructor.bind(null, i.id)}>
                        <ConfirmButton question={`Delete ${i.name}? Their drives become open again.`}>Delete</ConfirmButton>
                      </form>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Add an instructor</h2>
      <form action={createInstructor} className="box">
        <div className="row">
          <label>Name<input name="name" required /></label>
          <label>Email<input name="email" type="email" /></label>
          <label>Phone<input name="phone" type="tel" /></label>
        </div>
        <button className="go" type="submit">Add instructor</button>
      </form>
    </div>
  );
}
