import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { OwnGamePage } from "@/features/admin";
import { AdminLayout } from "./admin";
import { rootRoute } from "./__root";

function OwnGameRoute() {
  const { appId } = adminOwnGameRoute.useParams();
  const navigate = useNavigate();
  const id = Number(appId);
  return (
    <AdminLayout>
      <Link
        to="/admin"
        search={{ tab: "games" }}
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        Свои сборки
      </Link>
      {Number.isSafeInteger(id) ? (
        <OwnGamePage
          key={id}
          appId={id}
          onDeleted={() =>
            void navigate({ to: "/admin", search: { tab: "games" } })
          }
        />
      ) : (
        <p className="text-sm text-muted-foreground">Такой игры нет</p>
      )}
    </AdminLayout>
  );
}

export const adminOwnGameRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/own-games/$appId",
  component: OwnGameRoute,
});
