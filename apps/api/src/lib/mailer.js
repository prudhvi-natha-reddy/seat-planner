import crypto from "node:crypto";
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import nodemailer from "nodemailer";

/**
 * @typedef {{ to: string, subject: string, text: string, html: string,
 *             attachments?: { filename: string, content: Buffer, cid: string }[] }} Mail
 * @typedef {{ send: (mail: Mail) => Promise<{ file?: string }>, close: () => void }} Mailer
 */

/**
 * MAIL_TRANSPORT=file (dev): Nodemailer builds the real MIME message and we save it as an .eml file
 * in MAIL_DIR. Open it with any mail app (or VS Code) to see exactly what a buyer would get.
 * MAIL_TRANSPORT=smtp: sends through SMTP_URL (Ethereal/Mailtrap in staging, a real provider later).
 * @returns {Mailer}
 */
export function createMailer(env) {
  if (env.MAIL_TRANSPORT === "smtp") {
    const transport = nodemailer.createTransport(env.SMTP_URL);
    return {
      send: async (mail) => (await transport.sendMail({ from: env.MAIL_FROM, ...mail }), {}),
      close: () => transport.close(),
    };
  }
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
  return {
    async send(mail) {
      const info = await transport.sendMail({ from: env.MAIL_FROM, ...mail });
      await mkdir(env.MAIL_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const file = path.join(env.MAIL_DIR, `${stamp}-${crypto.randomUUID().slice(0, 8)}.eml`);
      await writeFile(file, info.message);
      return { file };
    },
    close: () => {},
  };
}
