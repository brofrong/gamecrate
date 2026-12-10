// `/admin`: админка — вкладки «Воркеры» (карточки воркеров и «Последние сбои»), «Сессии»,
// «Игры» (общая библиотека хранилища), «Установки» (активные и недавние задачи установки),
// «Пользователи» (роль, блокировка, сброс входа Steam), «Тарифы» (тарифы и пакеты часов,
// Task 9) и «Настройки» («Настройки сессий» + выключатель Epic Games Store, Task 15).
// Без сессии — вход через Pocket ID, игрок — «Нет доступа».
import { useAtomValue } from "@effect/atom-react";
import {
  createRoute,
  Link,
  type SearchSchemaInput,
} from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import * as React from "react";
import { signInWithProvider } from "@/auth";
import { EgsSettingsCard } from "@/components/admin/EgsSettingsCard";
import { GamesTab } from "@/components/admin/GamesTab";
import { InstallsTab } from "@/components/admin/InstallsTab";
import { LogsTab } from "@/components/admin/LogsTab";
import {
  parseLogsSearch,
  type LogsSearch,
} from "@/components/admin/logsSearch";
import { SessionSettingsCard } from "@/components/admin/SessionSettingsCard";
import { SessionsTab } from "@/components/admin/SessionsTab";
import { StopSessionDialog } from "@/components/admin/StopSessionDialog";
import { TariffsTab } from "@/components/admin/TariffsTab";
import { UsersTab } from "@/components/admin/UsersTab";
import { WorkersTab } from "@/components/admin/WorkersTab";
import { AppHeader } from "@/components/AppHeader";
import { FullscreenLoader } from "@/components/FullscreenLoader";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { adminPingAtom } from "@/features/admin/rpc";
import { authGuard } from "@/features/auth";
import { meAtom } from "@/features/auth/rpc";
import { resultErrorTag } from "@/shared/rpc";
import { rootRoute } from "./__root";

function PocketIdButton({ variant }: { variant?: "default" | "outline" }) {
  return (
    <Button
      variant={variant}
      onClick={() => void signInWithProvider("pocket-id", "/admin")}
    >
      Войти через Pocket ID
    </Button>
  );
}

function CenteredCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-6">
      <Card className="w-full max-w-sm text-center">
        <CardHeader>
          <CardTitle className="text-xl">{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        {children && (
          <CardContent className="flex justify-center">{children}</CardContent>
        )}
      </Card>
    </main>
  );
}

function NoAccess() {
  return (
    <CenteredCard
      title="Нет доступа"
      description="Админка доступна только администраторам."
    >
      <PocketIdButton variant="outline" />
    </CenteredCard>
  );
}

/** Вкладки админки, в порядке вывода. */
const ADMIN_TABS = [
  ["workers", "Серверы"],
  ["sessions", "Сессии"],
  ["games", "Игры"],
  ["installs", "Установки"],
  ["logs", "Логи"],
  ["users", "Пользователи"],
  ["tariffs", "Тарифы"],
  ["settings", "Настройки"],
] as const;
type AdminTab = (typeof ADMIN_TABS)[number][0];

const isAdminTab = (value: unknown): value is AdminTab =>
  ADMIN_TABS.some(([tab]) => tab === value);

function Tabs({ tab }: { tab: AdminTab }) {
  return (
    <nav aria-label="Разделы админки" className="mb-6 flex flex-wrap gap-2">
      {ADMIN_TABS.map(([value, label]) => (
        <Link
          key={value}
          to="/admin"
          search={{ tab: value }}
          aria-current={tab === value ? "page" : undefined}
          className={cn(
            "rounded-full px-4 py-1.5 text-sm font-medium transition-colors",
            tab === value
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

function AdminHome() {
  const me = useAtomValue(meAtom);
  const ping = useAtomValue(adminPingAtom);
  const { tab } = adminRoute.useSearch();
  const [stopId, setStopId] = React.useState<string | null>(null);

  if (resultErrorTag(ping) === "Forbidden") return <NoAccess />;

  return (
    <div className="min-h-dvh">
      <AppHeader user={AsyncResult.isSuccess(me) ? me.value : undefined} />
      <main className="mx-auto max-w-screen-2xl px-4 py-6 sm:px-6">
        <h1 className="mb-4 text-2xl font-semibold">Админка</h1>
        <Tabs tab={tab} />
        {tab === "workers" && <WorkersTab onStop={setStopId} />}
        {tab === "sessions" && <SessionsTab onStop={setStopId} />}
        {tab === "games" && <GamesTab />}
        {tab === "installs" && <InstallsTab />}
        {tab === "logs" && <LogsTab />}
        {tab === "users" && <UsersTab />}
        {tab === "tariffs" && <TariffsTab />}
        {tab === "settings" && (
          <div className="flex flex-col gap-6">
            <SessionSettingsCard />
            <EgsSettingsCard />
          </div>
        )}
        <StopSessionDialog sessionId={stopId} onClose={() => setStopId(null)} />
      </main>
    </div>
  );
}

function AdminPage() {
  const me = useAtomValue(meAtom);

  const guard = authGuard(
    me,
    {
      show: (
        <CenteredCard
          title="Админка"
          description="Войдите учётной записью администратора."
        >
          <PocketIdButton />
        </CenteredCard>
      ),
    },
    <FullscreenLoader />,
  );
  if (guard) return guard;
  // Ответ уже есть и это не `Unauthorized`: не успех — значит, другая ошибка.
  if (!AsyncResult.isSuccess(me)) {
    return (
      <CenteredCard
        title="Админка"
        description="Не удалось связаться с сервером. Обновите страницу."
      />
    );
  }
  if (me.value.role !== "admin") return <NoAccess />;
  return <AdminHome />;
}

export const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin",
  // Вкладка в адресе (`?tab=sessions`), чтобы обновление страницы и ссылка вели туда же;
  // нет или неизвестная — «Воркеры». Для «Логи» туда же кладём и её фильтры
  // (`LogsSearch`) — так ссылка «Логи» с другой вкладки сразу открывает нужный период.
  validateSearch: (
    search: { tab?: unknown } & SearchSchemaInput,
  ): { tab: AdminTab } & LogsSearch => {
    const tab = isAdminTab(search.tab) ? search.tab : "workers";
    return tab === "logs" ? { tab, ...parseLogsSearch(search) } : { tab };
  },
  component: AdminPage,
});
