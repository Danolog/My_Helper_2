/**
 * Zakres danych trasy podsumowania wizyty przypięty do wersji ostrzeżenia.
 *
 * Ostrzeżenie, które właściciel salonu potwierdza przy włączeniu opcji
 * (`AI_VISIT_SUMMARY_NOTICE`), opisuje, jakie dane trafiają do Google. Opcja
 * zapisana przy jednej wersji ostrzeżenia nie może po cichu zacząć wysyłać
 * więcej. Ten test opisuje zakres trasy `/api/ai/appointments/auto-summary`
 * czterema rzeczami:
 * - `selects`: kształt każdego odczytu z bazy (tabele i kolumny w `select`),
 * - `limits`: wartości `.limit(...)` (np. pięć poprzednich wizyt),
 * - `wheres`: warunki każdego odczytu (`where`, złączenia, kolejność), czyli
 *   czyje wiersze trafiają do modelu — np. poprzednie wizyty tylko tego
 *   klienta, tego salonu i tylko zakończone,
 * - `sentFields`: kolumny, których wartość faktycznie trafia do modelu (każda
 *   kolumna w danych testowych ma własny znacznik, a test szuka znaczników
 *   w prompcie systemowym i w treści wiadomości; tak samo sprawdza pola
 *   przekazane do `buildClientContext`).
 * Granica: kontekst salonu (`getSalonContext`) jest atrapą z dwoma polami,
 * więc nowe pole z tej funkcji nie dostanie znacznika.
 * Rozdzielenia salonów przez RLS ten test nie sprawdza (transakcja jest
 * atrapą); pilnują go testy RLS. Treść fragmentów `sql` w warunkach
 * i w `select` nie jest przypięta, tylko ich obecność.
 *
 * Zakres jest trzymany per `AI_VISIT_SUMMARY_NOTICE_VERSION`. Czerwony wynik
 * znaczy, że zakres się zmienił. Co zrobić:
 * 1. Zmiana zakresu jest zamierzona: uzgodnij nową treść ostrzeżenia, podnieś
 *    `AI_VISIT_SUMMARY_NOTICE_VERSION` w `src/lib/ai/visit-summary-option.ts`
 *    i dopisz tu nowy wpis `SCOPE_BY_VERSION` z nowym zakresem. Salony z opcją
 *    włączoną przy starszej wersji przestaną wysyłać dane, dopóki właściciel
 *    nie potwierdzi nowej treści.
 * 2. Zmiana nie była zamierzona: cofnij ją w trasie.
 * 3. Zmiana tylko zawęża zakres. Nowy wpis bieżącej wersji powstaje ze
 *    starego wyłącznie przez:
 *    - usunięcie pozycji z `sentFields`,
 *    - usunięcie kolumny z `selects` albo zamianę `tabela.*` na listę kolumn
 *      tej samej tabeli,
 *    - obniżenie wartości w `limits`,
 *    - dopisanie warunku do istniejącego `and(...)` w `wheres`,
 *    - usunięcie całego odczytu (jego pozycji w `selects`, `limits`
 *      i `wheres` naraz).
 *    Żaden istniejący warunek nie zmienia brzmienia ani nie znika, nic nie
 *    dochodzi do `selects` i `sentFields`. Ostrzeżenie dalej mówi prawdę,
 *    więc jego treść i wersja zostają. Popraw wpis, przy każdej zmienionej
 *    pozycji dopisz komentarz, co zawęża, a w opisie zmiany napisz, że zakres
 *    się zwęża. Zmiana wpisu bieżącej wersji wymaga recenzji zgodności.
 *    Każda inna zmiana (zamiana kolumny, inne złączenie, zmiana istniejącego
 *    warunku, nowy odczyt) to punkt 1 albo 2, nawet jeśli wydaje się węższa.
 * Poza punktem 3 nie poprawiaj wpisu bieżącej wersji tak, żeby pasował do
 * nowego zakresu.
 */
// Importy przed `vi.mock` w źródle: Vitest i tak wynosi `vi.mock` na początek pliku.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST } from "@/app/api/ai/appointments/auto-summary/route";
import { AI_VISIT_SUMMARY_NOTICE_VERSION } from "@/lib/ai/visit-summary-option";
import { sentRequest, textModel } from "./ai-text-model";
import { createMockRequest, TEST_IDS } from "./helpers";
import type { LanguageModel } from "ai";
import type { MockLanguageModelV2 } from "ai/test";

const VALID_APPOINTMENT_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const URL = "http://localhost:3000/api/ai/appointments/auto-summary";

const mockRequireProAI = vi.fn();
const mockIsProAIError = vi.fn();
const mockGetSalonContext = vi.fn();
const mockGetChatModel = vi.fn();

vi.mock("@/lib/ai/helpers", () => ({
  requireProAI: (...args: unknown[]) => mockRequireProAI(...args),
  isProAIError: (...args: unknown[]) => mockIsProAIError(...args),
  getSalonContext: (...args: unknown[]) => mockGetSalonContext(...args),
  trackAIUsage: vi.fn(),
}));

vi.mock("@/lib/ai/model", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/model")>()),
  getChatModel: (...args: unknown[]) => mockGetChatModel(...args),
}));

const mockDbSelect = vi.fn();
const mockTx = {
  select: (...args: unknown[]) => mockDbSelect(...args),
  execute: vi.fn().mockResolvedValue(undefined),
};
vi.mock("@/lib/db", () => ({
  db: {
    select: (...args: unknown[]) => mockDbSelect(...args),
    transaction: (fn: (tx: typeof mockTx) => unknown) => fn(mockTx),
  },
}));

/** Tabela schematu jako atrapa: `_table` to nazwa, każde inne pole to „tabela.kolumna”. */
vi.mock("@/lib/schema", () => {
  const createTable = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, prop) => (prop === "_table" ? name : `${name}.${String(prop)}`),
      },
    );
  return {
    appointments: createTable("appointments"),
    clients: createTable("clients"),
    employees: createTable("employees"),
    services: createTable("services"),
    treatmentHistory: createTable("treatmentHistory"),
    appointmentMaterials: createTable("appointmentMaterials"),
    products: createTable("products"),
    salons: createTable("salons"),
  };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ type: "eq", args })),
  and: vi.fn((...args: unknown[]) => ({ type: "and", args })),
  desc: vi.fn((...args: unknown[]) => ({ type: "desc", args })),
  ne: vi.fn((...args: unknown[]) => ({ type: "ne", args })),
  lt: vi.fn((...args: unknown[]) => ({ type: "lt", args })),
  sql: Object.assign(
    vi.fn((...args: unknown[]) => ({ type: "sql", args })),
    { raw: vi.fn((...args: unknown[]) => ({ type: "sql_raw", args })) },
  ),
}));

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

interface Scope {
  selects: string[];
  limits: number[];
  /** Warunki każdego odczytu: `where`, złączenia i kolejność (czyje dane i które wiersze). */
  wheres: string[];
  sentFields: string[];
}

/**
 * Zakres trasy per wersja ostrzeżenia. Wpisów starszych wersji nie usuwamy:
 * zostają jako zapis tego, co potwierdzili właściciele przy danej wersji.
 */
const SCOPE_BY_VERSION: Record<string, Scope> = {
  "2026-11-29": {
    selects: [
      "salons: option=sql",
      "appointments: appointment=appointments.*, client=clients.*, service=services.*",
      "treatmentHistory: *",
      "appointmentMaterials: quantityUsed=appointmentMaterials.quantityUsed, notes=appointmentMaterials.notes, productName=products.name, productUnit=products.unit",
      "appointments: serviceName=services.name, startTime=appointments.startTime, notes=appointments.notes",
    ],
    limits: [1, 1, 5],
    wheres: [
      "salons: where eq(salons.id, <salon>)",
      // Zawężenie przy tej samej wersji: tylko wizyta zakończona.
      "appointments: leftJoin clients on eq(appointments.clientId, clients.id); leftJoin services on eq(appointments.serviceId, services.id); where and(eq(appointments.id, <wizyta>), eq(appointments.salonId, <salon>), eq(appointments.status, completed))",
      "treatmentHistory: where eq(treatmentHistory.appointmentId, <wizyta>)",
      "appointmentMaterials: leftJoin products on eq(appointmentMaterials.productId, products.id); where eq(appointmentMaterials.appointmentId, <wizyta>)",
      // Zawężenie przy tej samej wersji: bez bieżącej wizyty i bez wizyt
      // późniejszych niż bieżąca (tylko poprzednie, jak mówi ostrzeżenie).
      "appointments: leftJoin services on eq(appointments.serviceId, services.id); where and(eq(appointments.clientId, [[clients.id]]), eq(appointments.salonId, <salon>), eq(appointments.status, completed), ne(appointments.id, <wizyta>), lt(appointments.startTime, [[appointments.startTime]])); orderBy desc(appointments.startTime)",
    ],
    sentFields: [
      "appointmentMaterials.notes",
      "appointmentMaterials.quantityUsed",
      "appointments.notes",
      "appointments.notes (poprzednia wizyta)",
      "appointments.startTime (poprzednia wizyta)",
      "clients.preferences",
      "products.name",
      "products.unit",
      "salon.industryLabel",
      "salon.salonName",
      "services.baseDuration",
      "services.basePrice",
      "services.name",
      "services.name (poprzednia wizyta)",
      "treatmentHistory.notes",
      "treatmentHistory.recipe",
      "treatmentHistory.techniques",
    ],
  },
};

/**
 * Znacznik wartości kolumny w danych testowych. Bez nawiasów kątowych:
 * `wrapUntrustedData` zamienia je w zapytaniu na inne znaki.
 */
const marker = (field: string) => `[[${field}]]`;

/** Data poprzedniej wizyty: jedyna wartość, której nie da się oznaczyć napisem. */
const PREVIOUS_VISIT_DATE = new Date("2026-03-15T12:00:00Z");

function isTable(value: unknown): value is { _table: string } {
  return typeof value === "object" && value !== null && typeof (value as { _table?: unknown })._table === "string";
}

/** Wiersz całej tabeli: każda kolumna to znacznik „tabela.kolumna”. */
function tableRow(table: string, suffix = ""): Record<string, unknown> {
  return new Proxy(
    {},
    {
      get: (_target, prop) => (typeof prop === "string" ? marker(`${table}.${prop}${suffix}`) : undefined),
    },
  );
}

interface RecordedRead {
  selectArg: unknown;
  from: string | null;
  limits: number[];
  /** Opisy `leftJoin`/`innerJoin`/`where`/`orderBy` w kolejności wywołań. */
  conditions: string[];
}

const reads: RecordedRead[] = [];

/**
 * Deterministyczny opis warunku z atrap `eq`/`and`/`desc`. Kolumny to napisy
 * „tabela.kolumna”, identyfikatory z żądania i sesji dostają nazwy, a id
 * klienta wizyty jest znacznikiem `[[clients.id]]` z danych testowych.
 */
function describeCondition(value: unknown): string {
  if (value === TEST_IDS.SALON_UUID) return "<salon>";
  if (value === VALID_APPOINTMENT_ID) return "<wizyta>";
  if (typeof value === "string") return value;
  if (isTable(value)) return value._table;
  if (typeof value === "object" && value !== null && "type" in value && "args" in value) {
    const { type, args } = value as { type: string; args: unknown[] };
    if (type === "sql" || type === "sql_raw") return "sql";
    return `${type}(${args.map(describeCondition).join(", ")})`;
  }
  return String(value);
}

/**
 * Łańcuch zapytania, który zapisuje `select`, `from`, `limit` i warunki,
 * a wynik buduje z kształtu `select`: każda kolumna dostaje swój znacznik.
 * Odczyt opcji (salons) zwraca włączoną opcję przy bieżącej wersji.
 */
function recordingChain(selectArg: unknown) {
  const read: RecordedRead = { selectArg, from: null, limits: [], conditions: [] };
  reads.push(read);
  // Poprzednie wizyty to drugi odczyt z `appointments` (po samej wizycie).
  const previousVisitSuffix = () =>
    read.from === "appointments" && reads.filter((r) => r.from === "appointments").indexOf(read) > 0
      ? " (poprzednia wizyta)"
      : "";

  const rows = (): unknown[] => {
    if (read.from === "salons") {
      return [
        {
          option: {
            enabled: true,
            noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION,
            changedAt: "2026-11-29T18:00:00.000Z",
            changedBy: "owner-a",
            history: [],
          },
        },
      ];
    }
    const suffix = previousVisitSuffix();
    if (selectArg === undefined) return [tableRow(read.from ?? "?", suffix)];
    const row: Record<string, unknown> = {};
    for (const [key, column] of Object.entries(selectArg as Record<string, unknown>)) {
      if (isTable(column)) {
        row[key] = tableRow(column._table, suffix);
      } else if (column === "appointments.startTime") {
        row[key] = PREVIOUS_VISIT_DATE;
      } else {
        row[key] = marker(`${String(column)}${suffix}`);
      }
    }
    return [row];
  };

  const chain: Record<string, unknown> = {};
  chain.from = vi.fn((table: unknown) => {
    read.from = isTable(table) ? table._table : String(table);
    return chain;
  });
  chain.limit = vi.fn((n: number) => {
    read.limits.push(n);
    return chain;
  });
  for (const method of ["leftJoin", "innerJoin"]) {
    chain[method] = vi.fn((table: unknown, on: unknown) => {
      read.conditions.push(`${method} ${describeCondition(table)} on ${describeCondition(on)}`);
      return chain;
    });
  }
  for (const method of ["where", "orderBy"]) {
    chain[method] = vi.fn((...args: unknown[]) => {
      read.conditions.push(`${method} ${args.map(describeCondition).join(", ")}`);
      return chain;
    });
  }
  chain.then = (resolve: (val: unknown[]) => unknown) => resolve(rows());
  return chain;
}

function describeSelect(read: RecordedRead): string {
  const shape =
    read.selectArg === undefined
      ? "*"
      : Object.entries(read.selectArg as Record<string, unknown>)
          .map(([key, column]) => {
            if (isTable(column)) return `${key}=${column._table}.*`;
            if (typeof column === "string") return `${key}=${column}`;
            return `${key}=sql`;
          })
          .join(", ");
  return `${read.from}: ${shape}`;
}

function describeConditions(read: RecordedRead): string {
  return `${read.from}: ${read.conditions.join("; ")}`;
}

/** Tekst wysłany do modelu: prompt systemowy i treść wiadomości razem. */
function sentText(model: MockLanguageModelV2): string {
  const { system, prompt } = sentRequest(model);
  return `${system}\n${prompt}`;
}

/** Wszystkie znaczniki obecne w zapytaniu do modelu, posortowane. */
function sentFields(prompt: string): string[] {
  const fields = new Set<string>();
  for (const match of prompt.matchAll(/\[\[([^[\]]+)\]\]/g)) fields.add(match[1]!);
  if (prompt.includes(PREVIOUS_VISIT_DATE.toLocaleDateString("pl-PL"))) {
    fields.add("appointments.startTime (poprzednia wizyta)");
  }
  return [...fields].sort();
}

describe("auto-summary: zakres danych przypięty do wersji ostrzeżenia", () => {
  let model: MockLanguageModelV2;

  beforeEach(() => {
    vi.clearAllMocks();
    reads.length = 0;
    mockDbSelect.mockReset();
    mockDbSelect.mockImplementation((selectArg?: unknown) => recordingChain(selectArg));
    vi.stubEnv("GOOGLE_VERTEX_PROJECT", "test-project");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("sieć zablokowana w testach");
      }),
    );
    mockRequireProAI.mockResolvedValue({ salonId: TEST_IDS.SALON_UUID });
    mockIsProAIError.mockReturnValue(false);
    mockGetSalonContext.mockResolvedValue({
      salonName: marker("salon.salonName"),
      industryType: "beauty_salon",
      industryLabel: marker("salon.industryLabel"),
    });
    model = textModel(
      JSON.stringify({ keyPoints: [], productRecommendations: [], followUpTiming: "x", fullSummary: "y" }),
    );
    mockGetChatModel.mockImplementation(() => model as unknown as LanguageModel);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("zakres trasy jest równy zakresowi zapisanemu dla bieżącej wersji ostrzeżenia", async () => {
    const res = await POST(
      createMockRequest(URL, { method: "POST", body: { appointmentId: VALID_APPOINTMENT_ID } }),
    );
    expect(res.status).toBe(200);

    const actual: Scope = {
      selects: reads.map(describeSelect),
      limits: reads.flatMap((r) => r.limits),
      wheres: reads.map(describeConditions),
      sentFields: sentFields(sentText(model)),
    };

    // Brak wpisu: wersja ostrzeżenia podniesiona bez opisu zakresu (patrz nagłówek pliku).
    const pinned = SCOPE_BY_VERSION[AI_VISIT_SUMMARY_NOTICE_VERSION];
    expect(pinned, `brak zakresu dla wersji ${AI_VISIT_SUMMARY_NOTICE_VERSION}`).toBeDefined();
    expect(actual).toEqual(pinned);
  });

  it("dane wykluczone z ostrzeżenia nie trafiają do zapytania", async () => {
    await POST(createMockRequest(URL, { method: "POST", body: { appointmentId: VALID_APPOINTMENT_ID } }));
    const fields = sentFields(sentText(model));
    for (const excluded of [
      "clients.firstName",
      "clients.lastName",
      "clients.phone",
      "clients.email",
      "clients.allergies",
      "clients.notes",
      "clients.birthday",
    ]) {
      expect(fields).not.toContain(excluded);
    }
  });
});
