// Правило импортов раскладки по фичам (`src/features/README.md`), по исходникам `src/`:
// `shared/` и `brands/` не знают о фичах; фичу снаружи берут только через её `index.ts`
// или `rpc.ts`; `rpc.ts` строится только на `shared/`; рёбра «фича → чужой index.ts»
// не дают циклов. Рёбра к чужому `rpc.ts` в циклы не входят: атомы закреплены за
// фичей-владельцем, а сам `rpc.ts` других фич не импортирует.
import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const SRC = resolve(import.meta.dir, "../../src");

// Компоненты, которые берут объект маршрута (`Route.useSearch()` и т.п.) из `routes/`.
// Убрать можно только правкой кода; тест следит, чтобы список не пополнялся и не устаревал.
const ROUTE_IMPORTS = [
  "features/admin/LogsTab.tsx -> routes/admin.tsx",
  "features/library/MyGamesPage.tsx -> routes/app.tsx",
  "features/plans/TimePage.tsx -> routes/app.tsx",
];

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    return e.isDirectory() ? walk(path) : [path];
  });

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

const resolveSpec = (from: string, spec: string): string | null => {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null;
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  const found = candidates.find(isFile);
  if (found === undefined) throw new Error(`не найден ${spec} из ${from}`);
  return relative(SRC, found);
};

// Импорты только типов разборщик Bun отбрасывает, их добирают регулярки:
// `import type`, `import { type X }` и `import("…")` в позиции типа.
const FROM_SPEC = /\b(?:import|export)\b[^;'"`]*?\bfrom\s*(["'])([^"'\n]+)\1/g;
const DYNAMIC_SPEC = /\bimport\(\s*(["'])([^"'\n]+)\1\s*\)/g;

// Разборщик, а не вырезание комментариев регуляркой: `/*` внутри строчного
// комментария или строки (`/app/*`, `image/*`) спрятало бы от теста код до ближайшего `*/`.
const specsIn = (text: string, loader: "ts" | "tsx"): string[] => {
  const scanned = new Bun.Transpiler({ loader }).scan(text).imports;
  return [
    ...new Set([
      ...scanned.map((i) => i.path),
      ...[FROM_SPEC, DYNAMIC_SPEC].flatMap((re) =>
        [...text.matchAll(re)].map(([, , spec]) => spec ?? ""),
      ),
    ]),
  ];
};

const specsOf = (file: string): string[] =>
  specsIn(readFileSync(file, "utf8"), file.endsWith(".tsx") ? "tsx" : "ts");

/** Импорты внутри `src/`: файл → файлы, оба пути относительно `src/`. */
const edges = walk(SRC)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".d.ts"))
  .flatMap((file) =>
    specsOf(file).flatMap((spec) => {
      const to = resolveSpec(file, spec);
      return to === null ? [] : [{ from: relative(SRC, file), to }];
    }),
  );

const featureOf = (path: string) =>
  path.startsWith("features/") ? (path.split("/")[1] ?? null) : null;
const isEntry = (path: string) =>
  /^features\/[^/]+\/(index|rpc)\.tsx?$/.test(path);
const show = (e: { from: string; to: string }) => `${e.from} -> ${e.to}`;

describe("правило импортов веба", () => {
  it("находит исходники и импорты", () => {
    expect(edges.length).toBeGreaterThan(500);
    expect(new Set(edges.map((e) => featureOf(e.from))).size).toBeGreaterThan(
      8,
    );
  });

  it("видит импорты после `/*` в строчном комментарии", () => {
    const from = "shared/shell/AppShell.tsx";
    expect(readFileSync(join(SRC, from), "utf8")).toMatch(/^\/\/.*\/\*/m);
    expect(edges.filter((e) => e.from === from).map((e) => e.to)).toContain(
      "shared/shell/Rail.tsx",
    );
  });

  it("видит импорты только типов во всех формах", () => {
    const text = [
      'import { type A } from "./a";',
      'import type { B } from "./b"; import type { C } from "./c";',
      'type D = typeof import("./d");',
      'let e: import("./e").E;',
    ].join("\n");
    expect(specsIn(text, "ts").sort()).toEqual([
      "./a",
      "./b",
      "./c",
      "./d",
      "./e",
    ]);
  });

  it("shared/ и brands/ не импортируют фичи и маршруты", () => {
    const bad = edges.filter(
      (e) =>
        /^(shared|brands)\//.test(e.from) && /^(features|routes)\//.test(e.to),
    );
    expect(bad.map(show)).toEqual([]);
  });

  it("фичу снаружи (из других фич и маршрутов) берут только через index.ts или rpc.ts", () => {
    const bad = edges.filter((e) => {
      const target = featureOf(e.to);
      return target !== null && featureOf(e.from) !== target && !isEntry(e.to);
    });
    expect(bad.map(show)).toEqual([]);
  });

  it("rpc.ts фичи импортирует только shared/", () => {
    const bad = edges.filter(
      (e) =>
        /^features\/[^/]+\/rpc\.tsx?$/.test(e.from) &&
        !e.to.startsWith("shared/"),
    );
    expect(bad.map(show)).toEqual([]);
  });

  it("index.ts фичи не реэкспортирует её rpc.ts", () => {
    const bad = edges.filter(
      (e) =>
        /^features\/[^/]+\/index\.tsx?$/.test(e.from) &&
        /^features\/[^/]+\/rpc\.tsx?$/.test(e.to),
    );
    expect(bad.map(show)).toEqual([]);
  });

  it("фичи не импортируют маршруты, кроме известных исключений", () => {
    const found = edges
      .filter((e) => featureOf(e.from) !== null && e.to.startsWith("routes/"))
      .map(show)
      .sort();
    expect(found).toEqual([...ROUTE_IMPORTS].sort());
  });

  it("между фичами нет циклов (по рёбрам к чужому index.ts)", () => {
    const graph = new Map<string, Set<string>>();
    for (const e of edges) {
      const from = featureOf(e.from);
      const to = featureOf(e.to);
      if (from === null || to === null || from === to) continue;
      if (!/\/index\.tsx?$/.test(e.to)) continue;
      graph.set(from, (graph.get(from) ?? new Set()).add(to));
    }
    const cycles: string[] = [];
    const state = new Map<string, "visiting" | "done">();
    const visit = (node: string, path: string[]) => {
      if (state.get(node) === "done") return;
      if (state.get(node) === "visiting") {
        cycles.push([...path.slice(path.indexOf(node)), node].join(" -> "));
        return;
      }
      state.set(node, "visiting");
      for (const next of graph.get(node) ?? []) visit(next, [...path, node]);
      state.set(node, "done");
    };
    for (const node of graph.keys()) visit(node, []);
    expect(graph.size).toBeGreaterThan(0);
    expect(cycles).toEqual([]);
  });
});
