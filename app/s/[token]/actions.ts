"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { afterPlacementChange } from "@/lib/notify";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SubmitResult = { status: "placed" | "waitlist" | "error"; message?: string; rank?: number };

export async function submitRanks(token: string, groupIds: string[], cantMake: string[] = []): Promise<SubmitResult> {
  if (typeof token !== "string" || !/^[0-9a-f]{32}$/.test(token)) return { status: "error", message: "This link is not valid." };
  if (!Array.isArray(groupIds) || groupIds.length > 200 || !groupIds.every((g) => typeof g === "string" && UUID.test(g))) {
    return { status: "error", message: "Please choose your groups again." };
  }
  const conflicts = Array.isArray(cantMake) ? cantMake.filter((d) => typeof d === "string" && UUID.test(d)).slice(0, 500) : [];
  await db().rpc("save_student_conflicts", { p_token: token, p_drives: conflicts }); // no-op before setup SQL 0004
  const { data, error } = await db().rpc("submit_rankings", { p_token: token, p_groups: groupIds });
  if (error) return { status: "error", message: "Something went wrong. Please try again." };
  const result = data as SubmitResult;
  if (result.status === "placed") {
    const { data: st } = await db().from("students").select("class_id").eq("token", token).maybeSingle();
    if (st?.class_id) await afterPlacementChange(st.class_id as string);
  }
  revalidatePath(`/s/${token}`);
  return result;
}
