// Скриншоты отзывов видит только админ: на них может быть что угодно с экрана игрока.
import { Db } from "@cg/db";
import { Effect } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { BetterAuth } from "../auth/auth";
import { requireAdmin } from "../auth/currentUser";
import * as FeedbackRepo from "./FeedbackRepo";

const imagePath = /^\/api\/admin\/feedback-images\/([0-9a-f-]{36})(?:\?.*)?$/i;

const notFound = () => HttpServerResponse.text("Not found", { status: 404 });

const serve = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    if ((yield* requireAdmin(request)) === undefined)
      return HttpServerResponse.text("Forbidden", { status: 403 });
    const id = imagePath.exec(request.url)?.[1];
    if (id === undefined) return notFound();
    const bytes = yield* FeedbackRepo.imageBytes(id);
    if (bytes === undefined) return notFound();
    return HttpServerResponse.uint8Array(bytes, {
      contentType: "image/jpeg",
      headers: {
        "cache-control": "private, max-age=86400",
        "x-content-type-options": "nosniff",
      },
    });
  });

/** `Db` и `BetterAuth` берём при построении, как `OwnGameImagesRoute`. */
export const FeedbackImagesRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* BetterAuth;
    const db = yield* Db;
    yield* router.add("GET", "/api/admin/feedback-images/:id", (request) =>
      serve(request).pipe(
        Effect.provideService(BetterAuth, auth),
        Effect.provideService(Db, db),
      ),
    );
  }),
);
