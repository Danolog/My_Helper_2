/**
 * Odmowy planu w odpowiedziach API czytane przez interfejs: 403
 * `PLAN_UPGRADE_REQUIRED` (raporty zaawansowane i inne funkcje Pro), 403
 * `EMPLOYEE_LIMIT_REACHED` i 503 `EMPLOYEE_SLOT_BUSY` (dodanie osoby), 409
 * `EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN` (zakup Basic przy zbyt wielu osobach).
 */
import { describe, expect, it } from "vitest";
import { EMPLOYEE_LIMIT_REACHED_MESSAGE } from "@/lib/plan-access";
import {
  EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE,
  EMPLOYEE_SLOT_BUSY_CODE,
  PlanUpgradeRequiredError,
  REPORT_PRO_ONLY_MESSAGE,
  basicPlanStaffBlockText,
  employeeChangeRefusal,
  reportErrorMessage,
  throwIfPlanUpgradeRequired,
} from "@/lib/plan-refusal";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("throwIfPlanUpgradeRequired", () => {
  it("403 PLAN_UPGRADE_REQUIRED → PlanUpgradeRequiredError", async () => {
    const res = jsonResponse(403, { success: false, code: "PLAN_UPGRADE_REQUIRED", feature: "reportsAdvanced", error: "x" });
    await expect(throwIfPlanUpgradeRequired(res)).rejects.toBeInstanceOf(PlanUpgradeRequiredError);
  });

  it("inne 403 (brak uprawnień, tylko do odczytu) → bez wyjątku", async () => {
    await expect(throwIfPlanUpgradeRequired(jsonResponse(403, { code: "SALON_READ_ONLY" }))).resolves.toBeUndefined();
    await expect(throwIfPlanUpgradeRequired(jsonResponse(403, { error: "Brak uprawnień" }))).resolves.toBeUndefined();
  });

  it("500 z kodem planu albo treść nie-JSON → bez wyjątku", async () => {
    await expect(throwIfPlanUpgradeRequired(jsonResponse(500, { code: "PLAN_UPGRADE_REQUIRED" }))).resolves.toBeUndefined();
    await expect(throwIfPlanUpgradeRequired(new Response("<html>", { status: 403 }))).resolves.toBeUndefined();
  });

  it("nie zużywa treści odpowiedzi (wołający może ją jeszcze przeczytać)", async () => {
    const res = jsonResponse(403, { code: "SALON_READ_ONLY", error: "tylko odczyt" });
    await throwIfPlanUpgradeRequired(res);
    await expect(res.json()).resolves.toMatchObject({ error: "tylko odczyt" });
  });
});

describe("reportErrorMessage", () => {
  it("odmowa planu → „Ten raport jest w planie Pro.”, nie „spróbuj ponownie”", () => {
    expect(REPORT_PRO_ONLY_MESSAGE).toBe("Ten raport jest w planie Pro.");
    expect(reportErrorMessage(new PlanUpgradeRequiredError(), "Spróbuj ponownie później.")).toBe(REPORT_PRO_ONLY_MESSAGE);
  });

  it("każdy inny błąd → tekst zapasowy", () => {
    expect(reportErrorMessage(new Error("HTTP 500"), "Spróbuj ponownie później.")).toBe("Spróbuj ponownie później.");
    expect(reportErrorMessage("x", "zapas")).toBe("zapas");
  });
});

describe("employeeChangeRefusal", () => {
  it("403 EMPLOYEE_LIMIT_REACHED → komunikat serwera i odnośnik do planu", () => {
    const refusal = employeeChangeRefusal(403, { code: "EMPLOYEE_LIMIT_REACHED", limit: 2, error: EMPLOYEE_LIMIT_REACHED_MESSAGE });
    expect(refusal).toEqual({
      title: "Limit osób w planie Basic",
      description: EMPLOYEE_LIMIT_REACHED_MESSAGE,
      showPlanLink: true,
    });
  });

  it("403 EMPLOYEE_LIMIT_REACHED bez tekstu → komunikat z kodu", () => {
    expect(employeeChangeRefusal(403, { code: "EMPLOYEE_LIMIT_REACHED" })?.description).toBe(EMPLOYEE_LIMIT_REACHED_MESSAGE);
  });

  it("503 EMPLOYEE_SLOT_BUSY → prośba o ponowienie, bez odnośnika do planu", () => {
    const refusal = employeeChangeRefusal(503, { code: EMPLOYEE_SLOT_BUSY_CODE, error: "Trwa inna zmiana w zespole salonu. Spróbuj ponownie za chwilę." });
    expect(refusal).toEqual({
      title: "Spróbuj ponownie za chwilę",
      description: "Trwa inna zmiana w zespole salonu. Spróbuj ponownie za chwilę.",
      showPlanLink: false,
    });
  });

  it("inne odpowiedzi → null (wołający pokazuje zwykły błąd)", () => {
    expect(employeeChangeRefusal(400, { error: "Złe dane" })).toBeNull();
    expect(employeeChangeRefusal(403, { code: "SALON_READ_ONLY" })).toBeNull();
    expect(employeeChangeRefusal(503, null)).toBeNull();
  });
});

describe("basicPlanStaffBlockText", () => {
  it("z liczbą osób: ile jest teraz i dwa wyjścia", () => {
    expect(EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE).toBe("EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN");
    expect(basicPlanStaffBlockText(3)).toBe(
      "Plan Basic obejmuje najwyżej 2 osoby przyjmujące klientów, a w salonie jest ich teraz 3. Wybierz plan Pro albo dezaktywuj nadmiarowe osoby w Pracownikach."
    );
  });

  it("bez liczby (np. tylko kod odmowy) — zdanie bez liczby", () => {
    expect(basicPlanStaffBlockText(null)).toBe(
      "Plan Basic obejmuje najwyżej 2 osoby przyjmujące klientów, a w salonie jest ich więcej. Wybierz plan Pro albo dezaktywuj nadmiarowe osoby w Pracownikach."
    );
  });
});
