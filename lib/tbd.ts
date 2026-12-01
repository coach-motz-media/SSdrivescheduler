import { db, type Drive } from "@/lib/db";

/** drive_id -> students (ids) who marked that date as one they can't make.
 *  Empty if the TBD setup SQL (0004) hasn't been run. */
export async function loadConflicts(driveIds: string[]): Promise<Map<string, Set<string>>> {
  const map = new Map<string, Set<string>>();
  for (let i = 0; i < driveIds.length; i += 300) {
    const { data, error } = await db().from("student_conflicts").select("student_id, drive_id").in("drive_id", driveIds.slice(i, i + 300));
    if (error) return map;
    (data ?? []).forEach((r) => {
      const s = map.get(r.drive_id as string) ?? new Set<string>();
      s.add(r.student_id as string);
      map.set(r.drive_id as string, s);
    });
  }
  return map;
}

export type TbdReason = null | { kind: "instructor" } | { kind: "student"; studentIds: string[] };

/** A drive is TBD when it has no instructor, or a student in the group can't make it. */
export function tbdReason(d: Drive, groupStudentIds: string[], conflicts: Map<string, Set<string>>): TbdReason {
  const who = d.id ? groupStudentIds.filter((s) => conflicts.get(d.id as string)?.has(s)) : [];
  if (who.length) return { kind: "student", studentIds: who };
  if ("instructor_id" in d && !d.instructor_id) return { kind: "instructor" };
  return null;
}

export const TBD_LABEL = "To be determined";

/** Which drives of a group are TBD. Missing instructors only count once the
 *  group has an instructor at all (before assignment nothing is TBD for that). */
export function tbdSet(drives: Drive[], groupStudentIds: string[], conflicts: Map<string, Set<string>>): Set<string> {
  const anyAssigned = drives.some((d) => d.instructor_id);
  const out = new Set<string>();
  for (const d of drives) {
    const why = tbdReason(d, groupStudentIds, conflicts);
    if (d.id && why && (why.kind === "student" || anyAssigned)) out.add(d.id);
  }
  return out;
}
