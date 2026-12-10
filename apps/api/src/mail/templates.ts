// Шаблоны писем: код для входа и код подтверждения новой почты (без картинок и ссылок).
import type { Mail } from "./Mailer";

export const loginCodeMail = (
  code: string,
  brandName: string,
): Omit<Mail, "to"> => ({
  subject: `Код для входа в ${brandName}`,
  text: [
    `Твой код для входа в ${brandName}: ${code}`,
    "Код действует 10 минут.",
    "Если это не ты — просто проигнорируй письмо.",
  ].join("\n\n"),
  html: [
    `<p>Твой код для входа в ${brandName}: <strong>${code}</strong></p>`,
    "<p>Код действует 10 минут.</p>",
    "<p>Если это не ты — просто проигнорируй письмо.</p>",
  ].join(""),
});

export const changeEmailCodeMail = (
  code: string,
  brandName: string,
): Omit<Mail, "to"> => ({
  subject: `Подтверди новую почту в ${brandName}`,
  text: [
    `Код для подтверждения новой почты в ${brandName}: ${code}`,
    "Код действует 10 минут.",
    "Если это не ты — просто проигнорируй письмо.",
  ].join("\n\n"),
  html: [
    `<p>Код для подтверждения новой почты в ${brandName}: <strong>${code}</strong></p>`,
    "<p>Код действует 10 минут.</p>",
    "<p>Если это не ты — просто проигнорируй письмо.</p>",
  ].join(""),
});
