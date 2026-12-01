import { db, type ClassRow } from "@/lib/db";
import { isAdmin } from "@/lib/auth";
import { buildClassCsv } from "@/lib/csv";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return new Response("Not signed in", { status: 401 });
  const { id } = await params;
  const { data: cls } = await db().from("classes").select("*").eq("id", id).maybeSingle<ClassRow>();
  if (!cls) return new Response("Not found", { status: 404 });
  const { csv, filename } = await buildClassCsv(cls, new URL(req.url).origin);
  return new Response(csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"` },
  });
}
