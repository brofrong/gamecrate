// Steam — не способ входа (`/steam/login` → 404), только привязка к уже
// вошедшему пользователю. Роль Pocket ID пишется при привязке и сбрасывается
// на `player` при отвязке.
import { defineRequestState, hasRequestState } from "@better-auth/core/context";
import { account, steamLoginSeeds, user } from "@cg/db";
import { canUnlink, MAX_NAME_LENGTH } from "@cg/rpc";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
  isAPIError,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { BetterAuthOptions } from "better-auth/minimal";
import type { User } from "better-auth/types";
import type { drizzle } from "drizzle-orm/bun-sql";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { pocketIdRoleState } from "./auth";

/** Drizzle-инстанс из `makeAuth` (`drizzle-orm/bun-sql`, без привязки к схеме). */
type AuthDb = ReturnType<typeof drizzle>;

/**
 * Better Auth ищет удаляемый ряд только по `accountId` — это id ряда `account`,
 * а не внешний id провайдера (`dist/api/routes/account.mjs`). `providerId` в
 * теле нет, а клиенту верить нельзя, поэтому `before`-хук резолвит ряд из БД сам.
 */
interface UnlinkAccountBody {
  readonly accountId?: string;
}

/**
 * Пишет `before`-хук `/unlink-account`, когда разрешил удаление; читает
 * `after`-хук того же запроса: к тому моменту ряд удалён и провайдера из БД не достать.
 */
const unlinkProviderIdState = defineRequestState<string | null>(() => null);

/** `providerId`, который пишет `better-auth-steam` (`PROVIDER_ID`) — не путать
 * с id плагина `"steam-openid"`. */
const STEAM_PROVIDER_ID = "steam";

/** Метка приложения в User-Agent — та же, что `ua_suffix` в `apps/desktop`. */
const DESKTOP_MARK = "GameCrateDesktop";

/** На Windows и Linux приложение шлёт UA обычного браузера — в списке устройств его не узнать. */
const desktopUserAgent = (userAgent: string): string =>
  userAgent.includes(DESKTOP_MARK)
    ? userAgent
    : `${userAgent} ${DESKTOP_MARK}`.trim();

/**
 * Основная мутация Better Auth уже закоммичена: провал этой записи не должен
 * превращать успешный ответ в ошибку, но логируется (без секретов).
 */
const runAfterHookWrite = async (
  message: string,
  userId: string,
  providerId: string,
  write: () => Promise<unknown>,
): Promise<void> => {
  try {
    await write();
  } catch (cause) {
    Effect.runFork(
      Effect.logError(message, { userId, providerId, cause: String(cause) }),
    );
  }
};

/**
 * Успех и отказ callback'а одинаково бросают `ctx.redirect` (`APIError`
 * "FOUND"), поэтому `isAPIError` их не различает — только `?error=` в URL.
 */
const isSuccessRedirect = (returned: unknown, baseURL: string): boolean => {
  if (!isAPIError(returned) || returned.statusCode !== 302) return false;
  const location = returned.headers
    ? new Headers(returned.headers).get("location")
    : null;
  if (!location) return false;
  return !new URL(location, baseURL).searchParams.has("error");
};

/**
 * `deps.db` — тот же drizzle-инстанс, что у `drizzleAdapter` в `makeAuth`.
 * `deps.adminGroup` не используется: роль Pocket ID к `after`-хуку уже в
 * `pocketIdRoleState`; оставлен в сигнатуре для будущих хуков провайдера.
 */
export const authHooks = (deps: {
  readonly db: AuthDb;
  readonly adminGroup: string;
  readonly onSteamLinked?: ((userId: string) => void) | undefined;
}): NonNullable<BetterAuthOptions["hooks"]> => ({
  before: createAuthMiddleware(async (ctx) => {
    if (ctx.path === "/steam/login") {
      throw APIError.from("NOT_FOUND", {
        message: "STEAM_LOGIN_DISABLED",
        code: "STEAM_LOGIN_DISABLED",
      });
    }
    if (ctx.path === "/update-user") {
      // Имя видят гости и админка, а Better Auth длину не проверяет.
      const name = (ctx.body as { readonly name?: unknown } | undefined)?.name;
      if (
        name !== undefined &&
        (typeof name !== "string" ||
          name.trim().length === 0 ||
          name.length > MAX_NAME_LENGTH)
      )
        throw APIError.from("BAD_REQUEST", {
          code: "INVALID_NAME",
          message: `Имя — от 1 до ${MAX_NAME_LENGTH} символов`,
        });
      return;
    }
    if (ctx.path === "/unlink-account") {
      // Сессия ещё не разрешена (наш хук выполняется раньше `use` эндпоинта,
      // в т. ч. `freshSessionMiddleware`) — без неё Better Auth сам ответит 401.
      const session = await getSessionFromCtx(ctx);
      if (!session) return;
      const accountId = (ctx.body as UnlinkAccountBody | undefined)?.accountId;
      if (!accountId) return;
      const accounts = await deps.db
        .select({ id: account.id, providerId: account.providerId })
        .from(account)
        .where(eq(account.userId, session.user.id));
      // Резолвим ряд так же, как сам эндпоинт. Не нашёлся — эндпоинт сам
      // ответит ACCOUNT_NOT_FOUND.
      const target = accounts.find((candidate) => candidate.id === accountId);
      if (!target) return;
      const allowed = canUnlink(accounts, target.providerId, {
        email: session.user.email,
        emailVerified: session.user.emailVerified,
      });
      if (!allowed) {
        throw APIError.from("BAD_REQUEST", {
          code: "LAST_LOGIN_METHOD",
          message: "Нельзя отвязать последний способ входа",
        });
      }
      await unlinkProviderIdState.set(target.providerId);
    }
  }),
  after: createAuthMiddleware(async (ctx) => {
    if (ctx.path === "/one-time-token/verify") {
      if (isAPIError(ctx.context.returned)) return;
      const { user: owner } = ctx.context.returned as {
        readonly user: User;
      };
      const created = await ctx.context.internalAdapter.createSession(
        owner.id,
        false,
        { userAgent: desktopUserAgent(ctx.headers?.get("user-agent") ?? "") },
      );
      if (!created)
        throw APIError.from("INTERNAL_SERVER_ERROR", {
          code: "FAILED_TO_CREATE_SESSION",
          message: "Не удалось создать сессию приложения",
        });
      const desktop = { session: created, user: owner };
      await setSessionCookie(ctx, desktop);
      return ctx.json(desktop);
    }
    if (ctx.path === "/unlink-account") {
      // Ошибку (в т. ч. из нашего before-хука) `after` не трогает — удаления не было.
      if (isAPIError(ctx.context.returned)) return;
      const providerId = (await hasRequestState())
        ? await unlinkProviderIdState.get()
        : null;
      if (!providerId) return;
      const session = await getSessionFromCtx(ctx);
      const userId = session?.user.id;
      if (!userId) return;
      if (providerId === "pocket-id") {
        await runAfterHookWrite(
          "Failed to reset role after pocket-id unlink",
          userId,
          providerId,
          () =>
            deps.db
              .update(user)
              .set({ role: "player" })
              .where(eq(user.id, userId)),
        );
      } else if (providerId === STEAM_PROVIDER_ID) {
        // `steam_login_reset_at` — как «Сбросить вход Steam» в админке:
        // оркестратор выбросит посев, сделанный до отвязки, агент при следующем
        // старте сотрёт вход из профиля. Посев удаляем сразу, а не ждём
        // `clearOlderThan` на следующем запуске или `SEED_TTL`.
        await runAfterHookWrite(
          "Failed to reset steamId after steam unlink",
          userId,
          providerId,
          () =>
            Promise.all([
              deps.db
                .update(user)
                .set({ steamId: null, steamLoginResetAt: new Date() })
                .where(eq(user.id, userId)),
              deps.db
                .delete(steamLoginSeeds)
                .where(eq(steamLoginSeeds.userId, userId)),
            ]),
        );
      }
      return;
    }
    // `ctx.path` — шаблон маршрута, общий для всех OAuth-провайдеров, а не
    // итоговый путь: провайдер проверяем через `ctx.params`.
    if (ctx.path === "/callback/:id") {
      const params = ctx.params as { readonly id?: string } | undefined;
      if (params?.id !== "pocket-id") return;
      if (!isSuccessRedirect(ctx.context.returned, ctx.context.baseURL)) {
        return;
      }
      // Режим привязки: `mapProfileToUser` зовётся до ветки линковки и уже
      // положил роль в `pocketIdRoleState` этого запроса.
      const session = await getSessionFromCtx(ctx);
      if (!session) return;
      const role = (await hasRequestState())
        ? await pocketIdRoleState.get()
        : null;
      if (role !== null) {
        await runAfterHookWrite(
          "Failed to set role after pocket-id link",
          session.user.id,
          "pocket-id",
          () =>
            deps.db
              .update(user)
              .set({ role })
              .where(eq(user.id, session.user.id)),
        );
      }
      return;
    }
    if (ctx.path === "/steam/callback") {
      if (!isSuccessRedirect(ctx.context.returned, ctx.context.baseURL)) {
        return;
      }
      // Steam-вход отключён (`/steam/login` → 404): успешный редирект без
      // `error` здесь — всегда режим привязки, но сессию проверяем явно.
      const session = await getSessionFromCtx(ctx);
      if (!session) return;
      deps.onSteamLinked?.(session.user.id);
    }
  }),
});
