import nodemailer from "nodemailer";

/**
 * Sends email through the Street Smarts Gmail account (GMAIL_USER + GMAIL_APP_PASSWORD),
 * or through Resend (RESEND_API_KEY + EMAIL_FROM) if that is set up instead.
 * With neither, nothing is sent and the app keeps working.
 */
export type Mail = {
  to: string[];
  cc?: string[];
  subject: string;
  html: string;
  text: string;
  attachments?: { filename: string; content: string; contentType: string }[];
};

export function emailConfigured(): boolean {
  return Boolean((process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) || (process.env.RESEND_API_KEY && process.env.EMAIL_FROM));
}

export function officeEmail(): string {
  return process.env.OFFICE_EMAIL || "StreetSmartsIowa@gmail.com";
}

const school = () => process.env.NEXT_PUBLIC_SCHOOL_NAME || "Drivers Ed";

let transport: { sendMail: (o: nodemailer.SendMailOptions) => Promise<unknown> } | null = null;

export async function sendEmail(mail: Mail): Promise<{ ok: boolean; error?: string }> {
  const to = mail.to.filter(Boolean);
  if (!to.length) return { ok: false, error: "No email address" };
  try {
    if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
      transport ??= nodemailer.createTransport({
        service: "gmail",
        pool: true,
        auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD.replace(/\s+/g, "") },
      });
      await transport.sendMail({
        from: `"${school()}" <${process.env.GMAIL_USER}>`,
        replyTo: officeEmail(),
        to,
        cc: mail.cc?.filter(Boolean),
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        attachments: mail.attachments,
      });
      return { ok: true };
    }
    if (process.env.RESEND_API_KEY && process.env.EMAIL_FROM) {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: process.env.EMAIL_FROM,
          reply_to: officeEmail(),
          to,
          cc: mail.cc?.filter(Boolean),
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          attachments: mail.attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.content).toString("base64") })),
        }),
      });
      if (!res.ok) return { ok: false, error: `Resend ${res.status}` };
      return { ok: true };
    }
    return { ok: false, error: "Email is not set up" };
  } catch (e) {
    console.error("sendEmail failed", e);
    return { ok: false, error: e instanceof Error ? e.message : "Send failed" };
  }
}

export const escHtml = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
