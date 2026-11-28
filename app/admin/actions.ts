"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { passwordOk, requireAdmin, signIn, signOut } from "@/lib/auth";
import { parseDriveRows } from "@/lib/format";

function msg(id: string, text: string): never {
  redirect(`/admin/${id}?msg=${encodeURIComponent(text)}`);
}
function err(id: string, text: string): never {
  redirect(`/admin/${id}?error=${encodeURIComponent(text)}`);
}
const num = (v: FormDataEntryValue | null, lo: number, hi: number, dflt: number) => {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

export async function login(fd: FormData) {
  if (!passwordOk(String(fd.get("password") ?? ""))) redirect("/admin?error=" + encodeURIComponent("Wrong password."));
  await signIn();
  redirect("/admin");
}

export async function logout() {
  await signOut();
  redirect("/admin");
}

export async function createClass(fd: FormData) {
  await requireAdmin();
  const name = String(fd.get("name") ?? "").trim().slice(0, 100);
  if (!name) redirect("/admin?error=" + encodeURIComponent("Give the class a name."));
  const { data, error } = await db()
    .from("classes")
    .insert({ name, seats_per_group: num(fd.get("seats"), 1, 10, 2), min_ranks: num(fd.get("min_ranks"), 1, 20, 3) })
    .select("id")
    .single();
  if (error || !data) redirect("/admin?error=" + encodeURIComponent("Could not create the class."));
  redirect(`/admin/${data.id}`);
}

export async function updateClass(id: string, fd: FormData) {
  await requireAdmin();
  const name = String(fd.get("name") ?? "").trim().slice(0, 100);
  const basic = { ...(name ? { name } : {}), seats_per_group: num(fd.get("seats"), 1, 10, 2), min_ranks: num(fd.get("min_ranks"), 1, 20, 3) };
  const extra = {
    location: String(fd.get("location") ?? "").trim().slice(0, 200) || null,
    office_phone: String(fd.get("office_phone") ?? "").trim().slice(0, 30) || null,
  };
  let { error } = await db().from("classes").update({ ...basic, ...extra }).eq("id", id);
  if (error) {
    ({ error } = await db().from("classes").update(basic).eq("id", id));
    if (!error) msg(id, "Settings saved. Location and office phone need the instructor setup SQL (0002) to be run first.");
  }
  if (error) err(id, "Could not save settings.");
  msg(id, "Settings saved.");
}

export async function setStatus(id: string, status: "signup" | "ranking" | "closed") {
  await requireAdmin();
  if (!["signup", "ranking", "closed"].includes(status)) err(id, "Unknown status.");
  if (status === "ranking") {
    const { count } = await db().from("groups").select("id", { count: "exact", head: true }).eq("class_id", id);
    if (!count) err(id, "Add groups before opening group choices.");
  }
  await db().from("classes").update({ status }).eq("id", id);
  revalidatePath(`/admin/${id}`);
  msg(id, status === "ranking" ? "Group choices are open. Students can now rank groups from their links." : status === "closed" ? "Class closed." : "Sign-up reopened.");
}

export async function addGroups(id: string, fd: FormData) {
  await requireAdmin();
  const { rows, errors } = parseDriveRows(String(fd.get("rows") ?? ""));
  if (errors.length) err(id, `Nothing was added. Fix these lines: ${errors.slice(0, 5).join("; ")}`);
  if (!rows.length) err(id, "Paste at least one line.");

  const { data: existing } = await db().from("groups").select("id, name, sort").eq("class_id", id);
  const byName = new Map((existing ?? []).map((g) => [g.name.toLowerCase(), g.id as string]));
  let sort = Math.max(0, ...(existing ?? []).map((g) => g.sort as number));
  const newNames = [...new Set(rows.map((r) => r.group))].filter((n) => !byName.has(n.toLowerCase()));
  if (newNames.length) {
    const { data: made, error } = await db()
      .from("groups")
      .insert(newNames.map((name) => ({ class_id: id, name, sort: parseInt(name.replace(/\D+/g, ""), 10) || ++sort })))
      .select("id, name");
    if (error) err(id, "Could not create groups.");
    (made ?? []).forEach((g) => byName.set(g.name.toLowerCase(), g.id));
  }
  const { error } = await db()
    .from("drives")
    .insert(rows.map((r) => ({ group_id: byName.get(r.group.toLowerCase()), drive_date: r.drive_date, start_time: r.start_time, end_time: r.end_time })));
  if (error) err(id, "Could not save drive times.");
  msg(id, `Added ${rows.length} drive time${rows.length === 1 ? "" : "s"} across ${new Set(rows.map((r) => r.group)).size} group(s).`);
}

export async function deleteGroup(id: string, groupId: string) {
  await requireAdmin();
  const { count } = await db().from("placements").select("student_id", { count: "exact", head: true }).eq("group_id", groupId);
  if (count) err(id, "Move the students out of that group before deleting it.");
  await db().from("groups").delete().eq("id", groupId).eq("class_id", id);
  msg(id, "Group deleted.");
}

export async function moveStudent(id: string, studentId: string, fd: FormData) {
  await requireAdmin();
  const groupId = String(fd.get("group_id") ?? "");
  if (!groupId) err(id, "Choose a group.");
  const { data, error } = await db().rpc("move_student", { p_student: studentId, p_group: groupId, p_force: fd.get("force") === "on" });
  if (error) err(id, "Could not move the student.");
  const res = data as { status: string; message?: string };
  if (res.status !== "ok") err(id, res.message ?? "Could not move the student.");
  msg(id, "Student moved.");
}

export async function unplaceStudent(id: string, studentId: string) {
  await requireAdmin();
  await db().from("placements").delete().eq("student_id", studentId);
  const { data: filled } = await db().rpc("fill_waitlist", { p_class: id });
  msg(id, `Student removed from their group.${filled ? ` ${filled} waitlisted student(s) placed automatically.` : ""}`);
}

export async function deleteStudent(id: string, studentId: string) {
  await requireAdmin();
  await db().from("students").delete().eq("id", studentId).eq("class_id", id);
  const { data: filled } = await db().rpc("fill_waitlist", { p_class: id });
  msg(id, `Student deleted.${filled ? ` ${filled} waitlisted student(s) placed automatically.` : ""}`);
}

// ---------- Instructors ----------

function backToInstructors(q: string): never {
  redirect(`/admin/instructors?${q}`);
}

export async function createInstructor(fd: FormData) {
  await requireAdmin();
  const name = String(fd.get("name") ?? "").trim().slice(0, 80);
  if (!name) backToInstructors("error=" + encodeURIComponent("Enter the instructor's name."));
  const { error } = await db().from("instructors").insert({
    name,
    email: String(fd.get("email") ?? "").trim().slice(0, 120) || null,
    phone: String(fd.get("phone") ?? "").trim().slice(0, 30) || null,
  });
  if (error) backToInstructors("error=" + encodeURIComponent("Could not add the instructor. Has the instructor setup SQL been run?"));
  backToInstructors("msg=" + encodeURIComponent(`${name} added. Send them their availability link.`));
}

export async function setInstructorActive(instructorId: string, active: boolean) {
  await requireAdmin();
  await db().from("instructors").update({ active }).eq("id", instructorId);
  if (!active) await db().from("drives").update({ instructor_id: null, assign_method: null }).eq("instructor_id", instructorId).eq("assign_method", "auto");
  backToInstructors("msg=" + encodeURIComponent(active ? "Instructor turned back on." : "Instructor turned off and removed from their auto-assigned drives."));
}

export async function deleteInstructor(instructorId: string) {
  await requireAdmin();
  await db().from("instructors").delete().eq("id", instructorId);
  backToInstructors("msg=" + encodeURIComponent("Instructor deleted. Their drives are open again."));
}

export async function autoAssignInstructors(id: string) {
  await requireAdmin();
  const { data, error } = await db().rpc("assign_instructors", { p_class: id });
  if (error) err(id, "Could not assign instructors. Has the instructor setup SQL been run?");
  const r = data as { drives: number; covered: number; unfilled: number };
  msg(id, `Instructors assigned: ${r.covered} of ${r.drives} drives covered${r.unfilled ? `, ${r.unfilled} still need someone` : ""}. Your manual picks were kept.`);
}

export async function setDriveInstructor(id: string, driveId: string, fd: FormData) {
  await requireAdmin();
  const v = String(fd.get("instructor_id") ?? "");
  const { data, error } = await db().rpc("set_drive_instructor", { p_drive: driveId, p_instructor: v || null });
  if (error) err(id, "Could not change the instructor.");
  const res = data as { status: string; message?: string };
  if (res.status !== "ok") err(id, res.message ?? "Could not change the instructor.");
  msg(id, v ? "Instructor set for that drive." : "Drive cleared.");
}
