import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

/** Server-only Supabase client using the service role key. Never import this from a client component. */
export function db(): SupabaseClient {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

export type ClassStatus = "signup" | "ranking" | "closed";

export type ClassRow = {
  id: string;
  name: string;
  status: ClassStatus;
  seats_per_group: number;
  min_ranks: number;
  created_at: string;
  location?: string | null;
  office_phone?: string | null;
};

export type Drive = {
  id?: string;
  drive_date: string;
  start_time: string;
  end_time: string;
  instructor_id?: string | null;
  assign_method?: "auto" | "manual" | null;
};

export type Instructor = { id: string; name: string; email: string | null; phone: string | null; token: string; active: boolean };

export type GroupRow = { id: string; name: string; sort: number; drives: Drive[] };

export type StudentRow = {
  id: string;
  class_id: string;
  token: string;
  first_name: string;
  last_name: string;
  student_email: string | null;
  parent_name: string | null;
  parent_email: string;
  phone: string | null;
  gender: "F" | "M";
  partner_pref: "any" | "F" | "M";
  ranked_at: string | null;
  created_at: string;
};

export type Placement = { student_id: string; group_id: string; rank_got: number | null; method: "auto" | "manual"; notified_at?: string | null };

/** Groups for a class with their drives sorted by date and time. Works before the
 *  instructor setup SQL (0002) has been run, just without instructor details. */
export async function loadGroups(classId: string): Promise<GroupRow[]> {
  const run = (cols: string) =>
    db().from("groups").select(`id, name, sort, drives(${cols})`).eq("class_id", classId).order("sort").order("name");
  const full = await run("id, drive_date, start_time, end_time, instructor_id, assign_method");
  let data = full.data as unknown as GroupRow[] | null;
  let error = full.error;
  if (error) {
    const basic = await run("id, drive_date, start_time, end_time");
    data = basic.data as unknown as GroupRow[] | null;
    error = basic.error;
  }
  if (error) throw error;
  return (data ?? []).map((g) => ({
    ...g,
    drives: [...(g.drives ?? [])].sort((a, b) => (a.drive_date + a.start_time).localeCompare(b.drive_date + b.start_time)),
  }));
}

/** All instructors, or null if the instructor setup SQL hasn't been run yet. */
export async function loadInstructors(): Promise<Instructor[] | null> {
  const { data, error } = await db().from("instructors").select("id, name, email, phone, token, active").order("name");
  if (error) return null;
  return (data ?? []) as Instructor[];
}

/** "Dana Hayes" -> "Dana H." for students and families. */
export function shortName(name: string): string {
  const [first, ...rest] = name.trim().split(/\s+/);
  return rest.length ? `${first} ${rest[rest.length - 1].charAt(0)}.` : first;
}

/** All placements for the given students. */
export async function loadPlacements(studentIds: string[]): Promise<Placement[]> {
  if (studentIds.length === 0) return [];
  const out: Placement[] = [];
  for (let i = 0; i < studentIds.length; i += 300) {
    const ids = studentIds.slice(i, i + 300);
    const full = await db().from("placements").select("student_id, group_id, rank_got, method, notified_at").in("student_id", ids);
    let rows = (full.data ?? null) as unknown as Placement[] | null;
    let error = full.error;
    if (error) {
      const basic = await db().from("placements").select("student_id, group_id, rank_got, method").in("student_id", ids);
      rows = (basic.data ?? null) as unknown as Placement[] | null;
      error = basic.error;
    }
    if (error) throw error;
    out.push(...(rows ?? []));
  }
  return out;
}
