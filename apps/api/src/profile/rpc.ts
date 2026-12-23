import {
  CurrentUser,
  DeletionBlocked,
  DeletionMailFailed,
  DeletionNotConfirmed,
  deletionWord,
  ProfileRpcs,
} from "@cg/rpc";
import { DateTime, Effect } from "effect";
import { brandOfRequest } from "../brand/requestBrand";
import { AppConfig } from "../config";
import { Mailer } from "../mail/Mailer";
import { deleteAccountCodeMail } from "../mail/templates";
import { blockedBy, deleteAccount } from "./AccountDeletion";
import * as DeletionCode from "./DeletionCode";
import * as DevicesRepo from "./DevicesRepo";

export const ProfileRpcHandlers = ProfileRpcs.toLayer(
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const mailer = yield* Mailer;
    return ProfileRpcs.of({
      "profile.get": (_, { headers }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const now = yield* DateTime.nowAsDate;
          return yield* DevicesRepo.profileView(
            current.id,
            DevicesRepo.sessionToken(headers["cookie"]),
            now,
          );
        }),
      "profile.signOutDevice": ({ id }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          yield* DevicesRepo.signOutDevice(current.id, id);
        }),
      "profile.signOutOthers": (_, { headers }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          yield* DevicesRepo.signOutOthers(
            current.id,
            DevicesRepo.sessionToken(headers["cookie"]),
          );
        }),
      "profile.requestDeletion": (_, { headers }) =>
        Effect.gen(function* () {
          const { id, email } = yield* CurrentUser;
          const reason = yield* blockedBy(id);
          if (reason !== null) return yield* new DeletionBlocked({ reason });
          if (email === null) return "word" as const;
          const now = yield* DateTime.nowAsDate;
          const code = yield* DeletionCode.issue(id, now);
          if (code === null) return "code" as const;
          const brand = brandOfRequest(new Headers({ ...headers }), config);
          yield* mailer
            .send({ to: email, ...deleteAccountCodeMail(code, brand.name) })
            .pipe(
              Effect.catchTag("MailError", (error) =>
                Effect.logError("Account deletion mail failed", {
                  userId: id,
                  reason: error.reason,
                }).pipe(
                  Effect.andThen(DeletionCode.forget(id)),
                  Effect.andThen(Effect.fail(new DeletionMailFailed())),
                ),
              ),
            );
          return "code" as const;
        }),
      "profile.delete": ({ confirmation }) =>
        Effect.gen(function* () {
          const { id, email } = yield* CurrentUser;
          const entered = confirmation.trim();
          const verdict =
            email === null
              ? entered.toLowerCase() === deletionWord
                ? "ok"
                : "wrong"
              : yield* DeletionCode.check(
                  id,
                  entered,
                  yield* DateTime.nowAsDate,
                );
          if (verdict !== "ok")
            return yield* new DeletionNotConfirmed({ reason: verdict });
          const reason = yield* deleteAccount(id);
          if (reason !== null) return yield* new DeletionBlocked({ reason });
          yield* Effect.logInfo("Account deleted by its owner", { userId: id });
        }),
    });
  }),
);
