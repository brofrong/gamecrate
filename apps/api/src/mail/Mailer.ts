// Отправка писем: SMTP через nodemailer, `log://` — лог вместо письма (только localhost).
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import nodemailer, { type Transporter } from "nodemailer";
import { AppConfig } from "../config";

/** HTML-версия — без картинок и внешних ссылок. */
export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export class MailError extends Schema.TaggedError<MailError>()("MailError", {
  reason: Schema.String,
}) {}

export class Mailer extends Context.Service<
  Mailer,
  { readonly send: (mail: Mail) => Effect.Effect<void, MailError> }
>()("@cg/api/Mailer") {
  static readonly layer: Layer.Layer<Mailer, MailerConfigError, AppConfig> =
    Layer.effect(
      Mailer,
      Effect.gen(function* () {
        const config = yield* AppConfig;
        const smtpUrl = Redacted.value(config.smtpUrl);
        if (!isLogTransportAllowed(smtpUrl, config.publicUrl))
          return yield* Effect.fail(
            new MailerConfigError({
              reason: `SMTP_URL=${LOG_TRANSPORT} запрещён вне localhost (PUBLIC_URL=${config.publicUrl})`,
            }),
          );
        return makeMailer({ smtpUrl, from: config.mailFrom });
      }),
    );
}

export const LOG_TRANSPORT = "log://";

/** `log://` — только при `publicUrl` на localhost: иначе коды входа в проде не дойдут до людей. */
export const isLogTransportAllowed = (
  smtpUrl: string,
  publicUrl: string,
): boolean => {
  if (smtpUrl !== LOG_TRANSPORT) return true;
  const hostname = new URL(publicUrl).hostname;
  return hostname === "localhost" || hostname === "127.0.0.1";
};

export class MailerConfigError extends Schema.TaggedError<MailerConfigError>()(
  "MailerConfigError",
  { reason: Schema.String },
) {}

export const makeMailer = (options: {
  readonly smtpUrl: string;
  readonly from: string;
  readonly transport?: Transporter;
  readonly createTransport?: (smtpUrl: string) => Transporter;
}): Mailer["Service"] => {
  let transport: Transporter | undefined = options.transport;
  const createTransport = options.createTransport ?? nodemailer.createTransport;

  /**
   * `nodemailer.createTransport` бросает синхронно на неразборчивом `smtpUrl` — вызов внутри
   * `Effect.try`, иначе throw ускользнул бы из-под `Effect.tryPromise`.
   */
  const getTransport = (): Effect.Effect<Transporter, MailError> => {
    if (transport) return Effect.succeed(transport);
    return Effect.try({
      try: () => {
        const created = createTransport(options.smtpUrl);
        transport = created;
        return created;
      },
      catch: (cause) => new MailError({ reason: String(cause) }),
    });
  };

  const send = (mail: Mail): Effect.Effect<void, MailError> => {
    if (options.smtpUrl === LOG_TRANSPORT)
      return Effect.logInfo("mail", {
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
      });

    return getTransport().pipe(
      Effect.flatMap((t) =>
        Effect.tryPromise({
          try: () =>
            t.sendMail({
              from: options.from,
              to: mail.to,
              subject: mail.subject,
              text: mail.text,
              html: mail.html,
            }),
          catch: (cause) => new MailError({ reason: String(cause) }),
        }),
      ),
      Effect.asVoid,
    );
  };

  return Mailer.of({ send });
};
