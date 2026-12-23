// Общее для FilterBar (десктоп) и FilterSheet (телефон), чтобы подписи тиров совпадали;
// `pending` подписан «неизвестно».
import type {
  ProtonFilter,
  StoreFilter,
} from "@/features/library/libraryFilters";

export const PROTON_OPTIONS: ReadonlyArray<{
  value: ProtonFilter;
  label: string;
}> = [
  { value: "any", label: "любой" },
  { value: "platinum", label: "platinum" },
  { value: "gold", label: "gold" },
  { value: "silver", label: "silver" },
  { value: "bronze", label: "bronze" },
  { value: "borked", label: "borked" },
  { value: "pending", label: "неизвестно" },
];

export const STORE_OPTIONS: ReadonlyArray<{
  value: StoreFilter;
  label: string;
}> = [
  { value: "all", label: "Все" },
  { value: "steam", label: "Steam" },
  { value: "epic", label: "Epic Games" },
];

export const chipActiveClassName =
  "bg-brand-accent/14 text-[#eef1ff] shadow-[inset_0_0_0_1px_rgb(var(--brand-glow-rgb)/0.45)]";
