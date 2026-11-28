"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function saveAvailability(token: string, classIds: string[], fd: FormData) {
  if (!/^[0-9a-f]{32}$/.test(token)) redirect("/");
  const drives = fd
    .getAll("slot")
    .flatMap((v) => String(v).split(","))
    .filter((id) => UUID.test(id))
    .slice(0, 5000);
  const classes = classIds.filter((id) => UUID.test(id));
  const { data, error } = await db().rpc("save_availability", { p_token: token, p_classes: classes, p_drives: drives });
  const res = data as { status: string; message?: string } | null;
  if (error || !res || res.status !== "ok") {
    redirect(`/i/${token}?error=${encodeURIComponent(res?.message ?? "Could not save. Please try again.")}`);
  }
  redirect(`/i/${token}?saved=1`);
}
