"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { passwordOk, requireAdmin, signIn, signOut } from "@/lib/auth";
import { parseDateList, parseDateLoose, parseDriveRows, parseTime } from "@/lib/format";
import { afterPlacementChange, emailOfficeSchedule, notifyPending } from "@/lib/notify";
import { emailConfigured, officeEmail } from "@/lib/email";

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
  const first = await db().from("classes").update({ ...basic, ...extra }).eq("id", id);
  if (first.error) {
    const second = await db().from("classes").update(basic).eq("id", id);
    if (second.error) err(id, "Could not save settings.");
    msg(id, "Settings saved. Location and office phone need the instructor setup SQL (0002) to be run first.");
  }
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
  await afterPlacementChange(id);
  msg(id, `Student moved.${emailConfigured() ? " Their family was emailed the new schedule." : ""}`);
}

export async function unplaceStudent(id: string, studentId: string) {
  await requireAdmin();
  await db().from("placements").delete().eq("student_id", studentId);
  const { data: filled } = await db().rpc("fill_waitlist", { p_class: id });
  await afterPlacementChange(id);
  msg(id, `Student removed from their group.${filled ? ` ${filled} waitlisted student(s) placed automatically.` : ""}`);
}

export async function deleteStudent(id: string, studentId: string) {
  await requireAdmin();
  await db().from("students").delete().eq("id", studentId).eq("class_id", id);
  const { data: filled } = await db().rpc("fill_waitlist", { p_class: id });
  await afterPlacementChange(id);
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
  if (error) err(id, "Could not assign instructors. Has the latest setup SQL been run?");
  const r = data as { groups?: number; full_groups?: number; drives: number; covered: number; tbd?: number; unfilled?: number };
  const tbd = r.tbd ?? r.unfilled ?? 0;
  msg(
    id,
    r.groups !== undefined
      ? `Each group now has one instructor. ${r.full_groups} of ${r.groups} groups have all their drives covered; ${tbd} drive${tbd === 1 ? " is" : "s are"} TBD (the instructor or a student can't make that date). Your hand-picked instructors were kept.`
      : `Instructors assigned: ${r.covered} of ${r.drives} drives covered. Your manual picks were kept.`
  );
}

export async function rescheduleDrive(id: string, driveId: string, fd: FormData) {
  await requireAdmin();
  const date = parseDateLoose(String(fd.get("date") ?? ""));
  const start = parseTime(String(fd.get("start") ?? ""));
  const end = parseTime(String(fd.get("end") ?? ""));
  if (!date) err(id, "Enter the new date, like 12/22.");
  if (!start || !end || end <= start) err(id, "Enter a start and end time (end after start).");
  const { data, error } = await db().rpc("reschedule_drive", { p_drive: driveId, p_date: date, p_start: start, p_end: end });
  if (error) err(id, "Could not reschedule. Has the latest setup SQL (0004) been run?");
  const r = data as { status: string; message?: string; instructor_kept?: boolean };
  if (r.status !== "ok") err(id, r.message ?? "Could not reschedule.");
  // Let the families know the new date.
  const { data: d } = await db().from("drives").select("group_id").eq("id", driveId).single();
  if (d?.group_id) {
    await db().from("placements").update({ notified_at: null }).eq("group_id", d.group_id as string);
    await afterPlacementChange(id);
  }
  msg(id, `Drive moved to the new date${r.instructor_kept ? " with the same instructor" : ". The group's instructor isn't free then, so pick one for that drive"}.${emailConfigured() ? " The families were emailed the updated schedule." : ""}`);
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

export async function setGroupInstructor(id: string, groupId: string, fd: FormData) {
  await requireAdmin();
  const v = String(fd.get("instructor_id") ?? "");
  const { data, error } = await db().rpc("set_group_instructor", { p_group: groupId, p_instructor: v || null });
  if (error) err(id, "Could not set the instructor. Has the latest setup SQL (0003) been run?");
  const r = data as { set: number; skipped: string[] };
  if (!v) msg(id, "Instructor cleared from every drive in that group.");
  msg(
    id,
    r.skipped.length
      ? `Instructor set for ${r.set} drive(s). Skipped ${r.skipped.join(", ")}: they're already driving another group at that time, so those dates kept their current instructor.`
      : `Instructor set for all ${r.set} drives in that group.`
  );
}


// ---------- Faster group entry ----------

async function insertGroup(classId: string, name: string, drives: { drive_date: string; start_time: string; end_time: string }[]) {
  const { data: existing } = await db().from("groups").select("id, sort").eq("class_id", classId).ilike("name", name).maybeSingle();
  let groupId = existing?.id as string | undefined;
  if (!groupId) {
    const { data: maxRow } = await db().from("groups").select("sort").eq("class_id", classId).order("sort", { ascending: false }).limit(1).maybeSingle();
    const sort = parseInt(name.replace(/\D+/g, ""), 10) || ((maxRow?.sort as number | undefined) ?? 0) + 1;
    const { data: made, error } = await db().from("groups").insert({ class_id: classId, name, sort }).select("id").single();
    if (error || !made) return { error: "Could not create the group." };
    groupId = made.id as string;
  }
  if (drives.length) {
    const { error } = await db().from("drives").insert(drives.map((d) => ({ ...d, group_id: groupId })));
    if (error) return { error: "Could not save the drive dates." };
  }
  return { groupId };
}

/** One form = one whole group: name, time, and all its dates. */
export async function addGroupQuick(id: string, fd: FormData) {
  await requireAdmin();
  const name = String(fd.get("name") ?? "").trim().slice(0, 80);
  const start = parseTime(String(fd.get("start") ?? ""));
  const end = parseTime(String(fd.get("end") ?? ""));
  const keep = `t=${encodeURIComponent(String(fd.get("start") ?? ""))}-${encodeURIComponent(String(fd.get("end") ?? ""))}`;
  if (!name) redirect(`/admin/${id}?${keep}&error=${encodeURIComponent("Give the group a name, like Option 7.")}#add-group`);
  if (!start || !end || end <= start) redirect(`/admin/${id}?${keep}&error=${encodeURIComponent("Enter a start and end time (end after start).")}#add-group`);
  const { drives, errors } = parseDateList(String(fd.get("dates") ?? ""), start, end);
  if (errors.length) redirect(`/admin/${id}?${keep}&error=${encodeURIComponent(`Nothing was added. These dates didn't make sense: ${errors.slice(0, 5).join(", ")}`)}#add-group`);
  if (!drives.length) redirect(`/admin/${id}?${keep}&error=${encodeURIComponent("Add at least one date.")}#add-group`);
  const r = await insertGroup(id, name, drives);
  if (r.error) redirect(`/admin/${id}?${keep}&error=${encodeURIComponent(r.error)}#add-group`);
  redirect(`/admin/${id}?${keep}&msg=${encodeURIComponent(`${name} added with ${drives.length} drive${drives.length === 1 ? "" : "s"}. The form is ready for the next one.`)}#add-group`);
}

/** Copy a group's dates into a new group, optionally at a different time. */
export async function copyGroup(id: string, groupId: string, fd: FormData) {
  await requireAdmin();
  const name = String(fd.get("name") ?? "").trim().slice(0, 80);
  if (!name) err(id, "Give the new group a name.");
  const start = parseTime(String(fd.get("start") ?? ""));
  const end = parseTime(String(fd.get("end") ?? ""));
  if ((start || end) && (!start || !end || end <= start)) err(id, "Enter both a start and an end time (end after start), or leave both blank to keep the same times.");
  const { data: src } = await db().from("drives").select("drive_date, start_time, end_time").eq("group_id", groupId);
  if (!src?.length) err(id, "That group has no dates to copy.");
  const drives = src.map((d) => ({ drive_date: d.drive_date as string, start_time: start ?? (d.start_time as string), end_time: end ?? (d.end_time as string) }));
  const r = await insertGroup(id, name, drives);
  if (r.error) err(id, r.error);
  msg(id, `${name} created with the same ${drives.length} dates${start ? " at the new time" : ""}.`);
}

export async function addDrive(id: string, groupId: string, fd: FormData) {
  await requireAdmin();
  const start = parseTime(String(fd.get("start") ?? ""));
  const end = parseTime(String(fd.get("end") ?? ""));
  if (!start || !end || end <= start) err(id, "Enter a start and end time for the new drive.");
  const { drives, errors } = parseDateList(String(fd.get("dates") ?? ""), start, end);
  if (errors.length || !drives.length) err(id, `Couldn't read that date${errors.length ? `: ${errors.join(", ")}` : ""}.`);
  const { error } = await db().from("drives").insert(drives.map((d) => ({ ...d, group_id: groupId })));
  if (error) err(id, "Could not add the drive.");
  msg(id, `Added ${drives.length} drive${drives.length === 1 ? "" : "s"}.`);
}

export async function deleteDrive(id: string, driveId: string) {
  await requireAdmin();
  await db().from("drives").delete().eq("id", driveId);
  msg(id, "Drive removed.");
}


// ---------- Emails ----------

export async function resendStudentEmail(id: string, studentId: string) {
  await requireAdmin();
  if (!emailConfigured()) err(id, "Email isn't set up yet. See the Emails box on this page.");
  const { error } = await db().from("placements").update({ notified_at: null }).eq("student_id", studentId);
  if (error) err(id, "Could not resend. Has the latest setup SQL (0003) been run?");
  const r = await notifyPending(id);
  if (r.failed) err(id, "The email didn't go through. Check the parent email address.");
  msg(id, "Schedule emailed to the family.");
}

/** Re-send every placed family their schedule (e.g. after instructors are assigned). */
export async function emailAllFamilies(id: string) {
  await requireAdmin();
  if (!emailConfigured()) err(id, "Email isn't set up yet. See the Emails box on this page.");
  const { data: rows } = await db().from("placements").select("student_id, students!inner(class_id)").eq("students.class_id", id);
  const ids = (rows ?? []).map((r) => r.student_id as string);
  if (!ids.length) err(id, "Nobody is placed yet.");
  const { error } = await db().from("placements").update({ notified_at: null }).in("student_id", ids);
  if (error) err(id, "Could not send. Has the latest setup SQL (0003) been run?");
  let sent = 0, failed = 0;
  for (let i = 0; i < 5; i++) {
    const r = await notifyPending(id);
    sent += r.sent;
    failed += r.failed;
    if (!r.sent) break;
  }
  msg(id, `Emailed ${sent} famil${sent === 1 ? "y" : "ies"} their schedule.${failed ? ` ${failed} didn't go through (check those email addresses).` : ""}`);
}

export async function emailOffice(id: string) {
  await requireAdmin();
  const r = await emailOfficeSchedule(id, "manual");
  if (!r.ok) err(id, `Couldn't email the office: ${r.error ?? "unknown error"}.`);
  msg(id, `Schedule emailed to ${officeEmail()}.`);
}
