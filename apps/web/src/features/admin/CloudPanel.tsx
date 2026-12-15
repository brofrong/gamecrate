import type {
  AdminRegion,
  AdminSharedSpace,
  AdminWorkerClass,
  CloudProviderStatus,
} from "@cg/rpc";
import { CloudSettings, NFS_EXPORT_RE, SharedLibrarySettings } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Exit, Schema } from "effect";
import { LoaderCircle, ServerOff } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { CloudServersList } from "@/features/admin/CloudServersList";
import { Polled } from "@/features/admin/Polled";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import {
  formatAmountLike,
  formatMoscowTime,
  formatUsage,
} from "@/features/admin/adminFormat";
import { UsageBar } from "@/features/admin/UsageBar";
import { usePolledValue } from "@/shared/lib/usePolling";
import { cn } from "@/shared/lib/utils";
import {
  adminAddCloudServerArgs,
  adminAddCloudServerAtom,
  adminCloudAtom,
  adminUpdateCloudSettingsArgs,
  adminUpdateCloudSettingsAtom,
} from "@/features/admin/rpc";

const inputClass =
  "h-9 rounded-md border bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30";

/** Числовые поля настроек — показываем и проверяем все одинаково, по границам схемы. */
type NumberKey =
  | "minServers"
  | "maxServers"
  | "spareSlots"
  | "volumeGb"
  | "deleteWindowStartMinute"
  | "deleteWindowEndMinute"
  | "activeTimeoutMinutes"
  | "enrollTimeoutMinutes"
  | "pricePerHourRub";

const numberFields: ReadonlyArray<{ key: NumberKey; label: string }> = [
  { key: "minServers", label: "Минимум серверов" },
  { key: "maxServers", label: "Максимум серверов" },
  { key: "spareSlots", label: "Запас свободных мест" },
  { key: "volumeGb", label: "Диск, ГБ" },
  { key: "deleteWindowStartMinute", label: "Окно удаления, с минуты" },
  { key: "deleteWindowEndMinute", label: "Окно удаления, по минуту" },
  { key: "activeTimeoutMinutes", label: "Таймаут создания, мин" },
  { key: "enrollTimeoutMinutes", label: "Таймаут подключения, мин" },
  { key: "pricePerHourRub", label: "Цена, ₽/ч" },
];

type Bounds = { readonly minimum?: number; readonly maximum?: number };

/** Границы полей из JSON Schema `CloudSettings` — подсказка в тексте ошибки. */
const bounds = (() => {
  const doc = Schema.toJsonSchemaDocument(CloudSettings);
  const properties = (doc.schema as { properties?: Record<string, Bounds> })
    .properties;
  return (key: NumberKey): Bounds => properties?.[key] ?? {};
})();

const rangeMessage = (key: NumberKey) => {
  const { minimum, maximum } = bounds(key);
  return minimum !== undefined && maximum !== undefined
    ? `Целое число от ${minimum} до ${maximum}`
    : "Недопустимое значение";
};

const isValidNumber = (key: NumberKey, value: number) =>
  Schema.is(CloudSettings.fields[key])(value);

const sharedSizeMessage = (() => {
  const doc = Schema.toJsonSchemaDocument(SharedLibrarySettings);
  const { minimum, maximum } =
    (doc.schema as { properties?: Record<string, Bounds> }).properties
      ?.sizeGb ?? {};
  return minimum !== undefined && maximum !== undefined
    ? `Целое число от ${minimum} до ${maximum}`
    : "Недопустимое значение";
})();

type Values = {
  enabled: boolean;
  imageId: string;
  classId: string | null;
  regionId: string | null;
  sharedEnabled: boolean;
  nfsExport: string;
  sharedSizeGb: string;
} & Record<NumberKey, string>;
type Errors = Partial<Record<NumberKey | "nfsExport" | "sharedSizeGb", string>>;

const toValues = (settings: CloudSettings): Values => ({
  enabled: settings.enabled,
  minServers: String(settings.minServers),
  maxServers: String(settings.maxServers),
  spareSlots: String(settings.spareSlots),
  imageId: settings.imageId,
  volumeGb: String(settings.volumeGb),
  deleteWindowStartMinute: String(settings.deleteWindowStartMinute),
  deleteWindowEndMinute: String(settings.deleteWindowEndMinute),
  activeTimeoutMinutes: String(settings.activeTimeoutMinutes),
  enrollTimeoutMinutes: String(settings.enrollTimeoutMinutes),
  pricePerHourRub: String(settings.pricePerHourRub),
  classId: settings.classId,
  regionId: settings.regionId,
  sharedEnabled: settings.sharedLibrary.enabled,
  nfsExport: settings.sharedLibrary.nfsExport,
  sharedSizeGb: String(settings.sharedLibrary.sizeGb),
});

/**
 * Перекрёстные условия схемы `CloudSettings` (`minServers <= maxServers`, окно удаления,
 * адрес общей библиотеки) проверяются и здесь — с понятным текстом у того же поля, а не
 * общей надписью над формой.
 * `flavorId`/`volumeType` в форме не редактируются и уходят как были загружены.
 */
const validate = (
  initial: CloudSettings,
  values: Values,
): { settings: CloudSettings } | { errors: Errors } => {
  const errors: Errors = {};
  const parsed: Record<NumberKey, number> = {
    minServers: 0,
    maxServers: 0,
    spareSlots: 0,
    volumeGb: 0,
    deleteWindowStartMinute: 0,
    deleteWindowEndMinute: 0,
    activeTimeoutMinutes: 0,
    enrollTimeoutMinutes: 0,
    pricePerHourRub: 0,
  };
  for (const { key } of numberFields) {
    const raw = values[key].trim();
    const value = raw === "" ? Number.NaN : Number(raw);
    if (isValidNumber(key, value)) parsed[key] = value;
    else errors[key] = rangeMessage(key);
  }
  const nfsExport = values.nfsExport.trim();
  // Схема требует адрес только при включённой галочке; выключенная хранит любой.
  if (values.sharedEnabled && !NFS_EXPORT_RE.test(nfsExport)) {
    errors.nfsExport = "Адрес вида 10.77.0.5:/shares/share-…";
  }
  const sharedSizeRaw = values.sharedSizeGb.trim();
  const sharedSizeGb =
    sharedSizeRaw === "" ? Number.NaN : Number(sharedSizeRaw);
  if (!Schema.is(SharedLibrarySettings.fields.sizeGb)(sharedSizeGb)) {
    errors.sharedSizeGb = sharedSizeMessage;
  }
  if (Object.keys(errors).length > 0) return { errors };
  if (parsed.minServers > parsed.maxServers) {
    return {
      errors: { minServers: "Минимум должен быть не больше максимума" },
    };
  }
  if (parsed.deleteWindowStartMinute > parsed.deleteWindowEndMinute) {
    return {
      errors: {
        deleteWindowStartMinute:
          "Начало окна удаления должно быть не позже конца",
      },
    };
  }
  return {
    settings: {
      enabled: values.enabled,
      ...parsed,
      imageId: values.imageId.trim(),
      flavorId: initial.flavorId,
      volumeType: initial.volumeType,
      classId: values.classId,
      regionId: values.regionId,
      sharedLibrary: {
        enabled: values.sharedEnabled,
        nfsExport,
        sizeGb: sharedSizeGb,
      },
    },
  };
};

/** Текст ошибки сохранения по литералу `admin.cloud.update` (не `CloudSettings` — успех). */
const saveErrorText = (
  value: "classNotFound" | "regionNotFound" | "maxAboveQuota",
) =>
  value === "classNotFound"
    ? "Класс не найден"
    : value === "regionNotFound"
      ? "Регион не найден"
      : "Максимум больше квоты IP − 1";

/**
 * `event.currentTarget` читается синхронно в обработчике: обновитель `setState` React
 * вызывает позже, когда `currentTarget` уже обнулён.
 */
const setStringField =
  (
    setValues: React.Dispatch<React.SetStateAction<Values>>,
    key: NumberKey | "imageId" | "sharedSizeGb",
  ) =>
  (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.currentTarget.value;
    setValues((prev) => ({ ...prev, [key]: value }));
  };

const setNullableField =
  (
    setValues: React.Dispatch<React.SetStateAction<Values>>,
    key: "classId" | "regionId",
  ) =>
  (event: React.ChangeEvent<HTMLSelectElement>) => {
    const value = event.currentTarget.value;
    setValues((prev) => ({ ...prev, [key]: value === "" ? null : value }));
  };

function FieldError({ id, error }: { id: string; error: string | undefined }) {
  return error ? (
    <p id={`${id}-error`} className="text-xs text-destructive">
      {error}
    </p>
  ) : null;
}

function SharedSpace({ space }: { space: AdminSharedSpace }) {
  return (
    <div className="flex flex-col gap-1">
      <UsageBar
        label="Место"
        value={`занято ${formatUsage(space.usedBytes, space.totalBytes)} · свободно ${formatAmountLike(space.freeBytes, space.totalBytes)}`}
        share={space.totalBytes > 0 ? space.usedBytes / space.totalBytes : 0}
      />
      <p className="text-xs text-muted-foreground">
        {space.measured
          ? "По замеру сервера общего режима"
          : "Оценка: серверов общего режима нет — объём из настроек минус игры библиотеки"}
      </p>
    </div>
  );
}

function SharedLibraryFields({
  values,
  errors,
  setValues,
  space,
}: {
  values: Values;
  errors: Errors;
  setValues: React.Dispatch<React.SetStateAction<Values>>;
  space: AdminSharedSpace | null;
}) {
  const noExport = values.nfsExport.trim() === "";
  const onExportChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.currentTarget.value;
    setValues((prev) => ({ ...prev, nfsExport: value }));
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Switch
            id="cloud-sharedLibrary"
            checked={values.sharedEnabled}
            // Стёртый адрес режим не выключает (сохранение остановит `validate`), а включённую
            // галочку должно быть можно снять.
            disabled={noExport && !values.sharedEnabled}
            onCheckedChange={(checked) =>
              setValues((prev) => ({ ...prev, sharedEnabled: checked }))
            }
          />
          <label htmlFor="cloud-sharedLibrary" className="text-sm font-medium">
            Общая библиотека игр
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          Действует на новые серверы
        </p>
      </div>
      {space !== null && <SharedSpace space={space} />}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
        <div className="col-span-2 flex flex-col gap-1.5">
          <label htmlFor="cloud-nfsExport" className="text-sm font-medium">
            Адрес хранилища (NFS)
          </label>
          <input
            id="cloud-nfsExport"
            value={values.nfsExport}
            placeholder="10.77.0.5:/shares/share-…"
            aria-invalid={errors.nfsExport !== undefined}
            aria-describedby={
              errors.nfsExport ? "cloud-nfsExport-error" : undefined
            }
            onChange={onExportChange}
            className={cn(
              inputClass,
              errors.nfsExport && "border-destructive ring-destructive/20",
            )}
          />
          <FieldError id="cloud-nfsExport" error={errors.nfsExport} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="cloud-sharedSizeGb" className="text-sm font-medium">
            Объём, ГБ
          </label>
          <input
            id="cloud-sharedSizeGb"
            type="number"
            inputMode="numeric"
            step={1}
            value={values.sharedSizeGb}
            aria-invalid={errors.sharedSizeGb !== undefined}
            aria-describedby={
              errors.sharedSizeGb ? "cloud-sharedSizeGb-error" : undefined
            }
            onChange={setStringField(setValues, "sharedSizeGb")}
            className={cn(
              inputClass,
              errors.sharedSizeGb && "border-destructive ring-destructive/20",
            )}
          />
          <FieldError id="cloud-sharedSizeGb" error={errors.sharedSizeGb} />
        </div>
      </div>
    </div>
  );
}

function CloudSettingsForm({
  initial,
  classes,
  regions,
  sharedSpace,
}: {
  initial: CloudSettings;
  classes: ReadonlyArray<AdminWorkerClass>;
  regions: ReadonlyArray<AdminRegion>;
  sharedSpace: AdminSharedSpace | null;
}) {
  const [values, setValues] = React.useState<Values>(() => toValues(initial));
  const [errors, setErrors] = React.useState<Errors>({});
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const update = useAtomSet(adminUpdateCloudSettingsAtom, {
    mode: "promiseExit",
  });

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setServerError(null);
    const result = validate(initial, values);
    if ("errors" in result) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    setSaving(true);
    const exit = await update(adminUpdateCloudSettingsArgs(result.settings));
    setSaving(false);
    if (Exit.isFailure(exit)) {
      setServerError(
        "Не удалось сохранить настройки. Сервер отклонил значения или недоступен.",
      );
    } else if (typeof exit.value === "string") {
      setServerError(saveErrorText(exit.value));
    } else {
      toast.success("Настройки облака сохранены");
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => void onSubmit(event)}
    >
      <div className="flex items-center gap-2">
        <Switch
          id="cloud-enabled"
          checked={values.enabled}
          onCheckedChange={(checked) =>
            setValues((prev) => ({ ...prev, enabled: checked }))
          }
        />
        <label htmlFor="cloud-enabled" className="text-sm font-medium">
          Автомасштабирование
        </label>
      </div>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
        {numberFields.map(({ key, label }) => {
          const id = `cloud-${key}`;
          const error = errors[key];
          const { minimum, maximum } = bounds(key);
          return (
            <div key={key} className="flex flex-col gap-1.5">
              <label htmlFor={id} className="text-sm font-medium">
                {label}
              </label>
              <input
                id={id}
                type="number"
                inputMode="numeric"
                step={1}
                min={minimum}
                max={maximum}
                value={values[key]}
                aria-invalid={error !== undefined}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={setStringField(setValues, key)}
                className={cn(
                  inputClass,
                  error && "border-destructive ring-destructive/20",
                )}
              />
              {error && (
                <p id={`${id}-error`} className="text-xs text-destructive">
                  {error}
                </p>
              )}
            </div>
          );
        })}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="cloud-imageId" className="text-sm font-medium">
            Образ (id)
          </label>
          <input
            id="cloud-imageId"
            value={values.imageId}
            onChange={setStringField(setValues, "imageId")}
            className={inputClass}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="cloud-classId" className="text-sm font-medium">
            Класс для новых серверов
          </label>
          <select
            id="cloud-classId"
            value={values.classId ?? ""}
            onChange={setNullableField(setValues, "classId")}
            className={inputClass}
          >
            <option value="">—</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="cloud-regionId" className="text-sm font-medium">
            Регион для новых серверов
          </label>
          <select
            id="cloud-regionId"
            value={values.regionId ?? ""}
            onChange={setNullableField(setValues, "regionId")}
            className={inputClass}
          >
            <option value="">—</option>
            {regions.map((region) => (
              <option key={region.id} value={region.id}>
                {region.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <SharedLibraryFields
        values={values}
        errors={errors}
        setValues={setValues}
        space={sharedSpace}
      />
      {serverError && (
        <p role="alert" className="text-sm text-destructive">
          {serverError}
        </p>
      )}
      <div>
        <Button type="submit" disabled={saving}>
          {saving && <LoaderCircle className="animate-spin" />}
          Сохранить
        </Button>
      </div>
    </form>
  );
}

/**
 * Selectel отказывает «No valid host»: у провайдера кончились свободные серверы, у нас всё
 * исправно. Это не поломка, поэтому отдельная плашка, а не красная строка.
 */
function CapacityNotice({ status }: { status: CloudProviderStatus }) {
  const retry =
    status.pausedUntil === null
      ? ""
      : ` Следующая попытка в ${formatMoscowTime(status.pausedUntil)}.`;
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4"
    >
      <ServerOff className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" />
      <div className="flex flex-col gap-1 text-sm">
        <p className="font-medium">В облаке не хватает серверов</p>
        <p>{status.error}</p>
        <p className="text-muted-foreground">
          {`Отказов подряд: ${status.createFailures}.${retry} Новые игроки ждут в очереди, работающие серверы не затронуты.`}
        </p>
      </div>
    </div>
  );
}

/**
 * Строка состояния: ошибка Selectel, пауза создания, истечение токена, квота IP — что есть, то и
 * видно. Нехватку мощностей показывает `CapacityNotice` вместо ошибки и паузы.
 */
function StatusLine({ status }: { status: CloudProviderStatus | null }) {
  if (status === null) return null;
  const capacity = status.errorKind === "capacity" && status.error !== null;
  const parts: ReadonlyArray<{ text: string; destructive: boolean }> = [
    ...(status.error !== null && !capacity
      ? [{ text: status.error, destructive: true }]
      : []),
    ...(status.pausedUntil !== null && !capacity
      ? [
          {
            text: `Пауза создания до ${formatMoscowTime(status.pausedUntil)}`,
            destructive: false,
          },
        ]
      : []),
    ...(status.tokenExpiresAt !== null
      ? [
          {
            text: `Токен истекает ${formatMoscowTime(status.tokenExpiresAt)}`,
            destructive: false,
          },
        ]
      : []),
    ...(status.floatingIpQuota !== null
      ? [{ text: `Квота IP: ${status.floatingIpQuota}`, destructive: false }]
      : []),
  ];
  return (
    <>
      {capacity && <CapacityNotice status={status} />}
      {parts.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
          {parts.map((part) => (
            <span
              key={part.text}
              className={
                part.destructive ? "text-destructive" : "text-muted-foreground"
              }
            >
              {part.text}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

function AddServerButton() {
  const addServer = useAtomSet(adminAddCloudServerAtom, {
    mode: "promiseExit",
  });
  const [error, setError] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);

  const onAdd = async () => {
    setError(null);
    setAdding(true);
    const exit = await addServer(adminAddCloudServerArgs);
    setAdding(false);
    if (Exit.isFailure(exit)) setError("Не удалось добавить сервер");
    else if (exit.value === "atMax") setError("Уже максимум серверов");
    else toast.success("Сервер заказан");
  };

  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          variant="outline"
          disabled={adding}
          onClick={() => void onAdd()}
        >
          {adding && <LoaderCircle className="animate-spin" />}
          Добавить сервер сейчас
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function CloudPanelBody({
  settings,
  status,
  servers,
  spend,
  sharedSpace,
  classes,
  regions,
}: {
  settings: CloudSettings;
  status: CloudProviderStatus | null;
  servers: Parameters<typeof CloudServersList>[0]["servers"];
  spend: { readonly todayRub: number; readonly monthRub: number };
  sharedSpace: AdminSharedSpace | null;
  classes: ReadonlyArray<AdminWorkerClass>;
  regions: ReadonlyArray<AdminRegion>;
}) {
  // Опрос `adminCloudAtom` перерисовывает блок раз в 5 с — «Возраст» считается от этого.
  const now = Date.now();
  return (
    <div className="flex flex-col gap-6">
      <CloudSettingsForm
        initial={settings}
        classes={classes}
        regions={regions}
        sharedSpace={sharedSpace}
      />
      <StatusLine status={status} />
      <CloudServersList servers={servers} now={now} />
      <AddServerButton />
      <p className="text-sm text-muted-foreground">
        {`≈ ${spend.todayRub} ₽ сегодня · ${spend.monthRub} ₽ за месяц (оценка)`}
      </p>
    </div>
  );
}

export function CloudPanel({
  classes,
  regions,
}: {
  /** Классы воркеров для выбора «Класс для новых серверов» — та же вкладка уже их опрашивает. */
  classes: ReadonlyArray<AdminWorkerClass>;
  /** Регионы для выбора «Регион для новых серверов», порядок задаёт вызывающая сторона. */
  regions: ReadonlyArray<AdminRegion>;
}) {
  const view = usePolledValue(adminCloudAtom);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Облако Selectel</CardTitle>
      </CardHeader>
      <CardContent>
        <Polled
          result={view}
          error="Не удалось загрузить облако Selectel"
          skeleton={<Skeleton className="h-48 w-full" />}
        >
          {(value) => (
            <CloudPanelBody
              settings={value.settings}
              status={value.status}
              servers={value.servers}
              spend={value.spend}
              sharedSpace={value.sharedSpace}
              classes={classes}
              regions={regions}
            />
          )}
        </Polled>
      </CardContent>
    </Card>
  );
}
