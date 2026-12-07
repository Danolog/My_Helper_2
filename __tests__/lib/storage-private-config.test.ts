// @vitest-environment node
/**
 * Strażnik prywatnego zasobnika zdjęć wizyt: infra/gcp/storage-private.sh.
 * Skrypt jest uruchamiany z podstawionym `gcloud` (zapisuje argumenty), więc
 * testy sprawdzają ZACHOWANIE:
 *  - domyślnie dry-run: zero wywołań gcloud, także odczytów;
 *  - zła konfiguracja (projekt, region, zasobnik, konto usługi) → kod 2 przed gcloud;
 *  - każde wywołanie z --project i --quiet;
 *  - zasobnik tylko w europe-central2, uniform access, public access prevention,
 *    bez wersjonowania i soft delete, cykl życia: usunięcie po 30 dniach;
 *  - wiązanie IAM dodawane przez skrypt: konto usługi Cloud Run, roles/storage.objectUser;
 *    nigdy allUsers/allAuthenticatedUsers;
 *  - istniejący zasobnik w innym regionie → kod 2 bez update i wiązania IAM;
 *  - sprawdzenie po zapisie: PAP inny niż enforced, uniform access wyłączony
 *    albo allUsers w polityce → kod 2.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SCRIPT = join(ROOT, "infra/gcp/storage-private.sh");
const CODE = readFileSync(SCRIPT, "utf8")
  .split("\n")
  .filter((l) => !l.trim().startsWith("#"))
  .join("\n");
// Wartości fikcyjne (zasada identyfikatorów chmury).
const PROJECT = "demo-project-1";
const BUCKET = "demo-private-photos";
const SA = "myhelper-runtime@demo-project-1.iam.gserviceaccount.com";

const DIR = mkdtempSync(join(tmpdir(), "a1-storage-private-"));
afterAll(() => rmSync(DIR, { recursive: true, force: true }));
const FAKE = join(DIR, "bin");
mkdirSync(FAKE, { recursive: true });
writeFileSync(
  join(FAKE, "gcloud"),
  `#!/usr/bin/env bash
echo "CALL $*" >> "$FAKE_LOG"
for a in "$@"; do
  case "$a" in --lifecycle-file=*) echo "LC $(cat "\${a#--lifecycle-file=}")" >> "$FAKE_LOG" ;; esac
done
case "$*" in
  *"storage buckets describe"*"value(location)"*) printf '%s\\n' "\${FAKE_LOCATION-EUROPE-CENTRAL2}" ;;
  *"storage buckets describe"*"--format="*) printf '%s\\n' "\${FAKE_STATE-enforced	True}" ;;
  *"storage buckets describe"*) [ "\${FAKE_EXISTS:-0}" = 1 ] || exit 1 ;;
  *"storage buckets get-iam-policy"*) printf '%s\\n' "\${FAKE_POLICY-{\"bindings\":[{\"role\":\"roles/storage.objectUser\",\"members\":[\"serviceAccount:x\"]}]}}" ;;
esac
exit 0
`,
);
chmodSync(join(FAKE, "gcloud"), 0o755);

let n = 0;
function runScript(args: string[], env: Record<string, string> = {}) {
  const log = join(DIR, `log-${n++}`);
  writeFileSync(log, "");
  const r = spawnSync("bash", [SCRIPT, ...args], {
    encoding: "utf8",
    env: { NODE_ENV: "test", PATH: `${FAKE}:${process.env.PATH}`, FAKE_LOG: log, ...env },
  });
  const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
  return {
    ...r,
    calls: lines.filter((l) => l.startsWith("CALL ")).map((l) => l.slice(5)),
    lifecycle: lines.filter((l) => l.startsWith("LC ")).map((l) => l.slice(3)),
  };
}
const BASE = [`--project=${PROJECT}`, `--bucket=${BUCKET}`, `--runtime-sa=${SA}`];

describe("storage-private.sh — dry-run i walidacja", () => {
  it("domyślnie dry-run: zero wywołań gcloud, wypisane polecenia z wymuszonymi ustawieniami", () => {
    const r = runScript(BASE);
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.stdout).toContain("mode: DRY-RUN");
    expect(r.stdout).toMatch(/\+ .*storage buckets create gs:\/\/demo-private-photos --location=europe-central2 .*--uniform-bucket-level-access --public-access-prevention --soft-delete-duration=0/);
    expect(r.stdout).toMatch(/\+ .*storage buckets update gs:\/\/demo-private-photos --uniform-bucket-level-access --public-access-prevention --no-versioning --clear-soft-delete --lifecycle-file=/);
    expect(r.stdout).toContain('lifecycle: {"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}');
  });

  it.each([
    [["--bucket=" + BUCKET, "--runtime-sa=" + SA], /missing required --project/],
    [[...BASE, "--region=europe-west1"], /--region must be europe-central2/],
    [[`--project=${PROJECT}`, "--bucket=Bad_Bucket", `--runtime-sa=${SA}`], /invalid --bucket/],
    [[`--project=${PROJECT}`, "--bucket=a.b.c", `--runtime-sa=${SA}`], /invalid --bucket/],
    [[`--project=${PROJECT}`, `--bucket=${BUCKET}`], /invalid --runtime-sa/],
    [[`--project=${PROJECT}`, `--bucket=${BUCKET}`, "--runtime-sa=allUsers"], /invalid --runtime-sa/],
    [[...BASE, "--force"], /unknown argument/],
  ])("zła konfiguracja %j → kod 2 przed gcloud (także z --apply)", (args, msg) => {
    const r = runScript([...args, "--apply"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(msg);
    expect(r.calls).toEqual([]);
  });

  it("kod nie przyznaje dostępu allUsers/allAuthenticatedUsers ani nie usuwa zasobnika", () => {
    expect(CODE).not.toMatch(/--member=["']?all(Authenticated)?Users/);
    expect(CODE).not.toMatch(/buckets delete|rm -r gs:|--no-public-access-prevention|--no-uniform-bucket-level-access|--versioning\b/);
    expect(CODE.match(/add-iam-policy-binding/g)).toHaveLength(1);
  });
});

describe("storage-private.sh — --apply z podstawionym gcloud", () => {
  it("brak zasobnika → create, update, wiązanie konta usługi, sprawdzenia; każde wywołanie z --project i --quiet", () => {
    const r = runScript([...BASE, "--apply"]);
    expect(r.status, r.stderr).toBe(0);
    for (const c of r.calls) expect(c.startsWith(`--project=${PROJECT} --quiet `), c).toBe(true);
    const ops = r.calls.map((c) => c.split(" ").slice(2, 5).join(" "));
    expect(ops).toEqual([
      "storage buckets describe",
      "storage buckets create",
      "storage buckets update",
      "storage buckets add-iam-policy-binding",
      "storage buckets describe",
      "storage buckets get-iam-policy",
    ]);
    const binding = r.calls.find((c) => c.includes("add-iam-policy-binding"))!;
    expect(binding).toContain(`--member=serviceAccount:${SA}`);
    expect(binding).toContain("--role=roles/storage.objectUser");
    expect(r.lifecycle).toEqual([
      '{"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}',
      '{"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}',
    ]);
    expect(r.stdout).toContain("check: no allUsers/allAuthenticatedUsers in IAM policy");
  });

  it("zasobnik istnieje → bez create, ustawienia i tak wymuszone przez update", () => {
    const r = runScript([...BASE, "--apply"], { FAKE_EXISTS: "1" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.some((c) => c.includes("buckets create"))).toBe(false);
    expect(r.calls.some((c) => c.includes("buckets update"))).toBe(true);
  });

  it.each(["europe-west1", "US", ""])("istniejący zasobnik w regionie %j → kod 2, zero update i wiązań", (loc) => {
    const r = runScript([...BASE, "--apply"], { FAKE_EXISTS: "1", FAKE_LOCATION: loc });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/existing bucket .* expected europe-central2/);
    expect(r.calls.some((c) => /buckets (update|create)|add-iam-policy-binding/.test(c))).toBe(false);
  });

  it("istniejący zasobnik w europe-central2 (wielkość liter bez znaczenia) → przechodzi", () => {
    const r = runScript([...BASE, "--apply"], { FAKE_EXISTS: "1", FAKE_LOCATION: "Europe-Central2" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("check: existing bucket is in europe-central2");
  });

  it.each([
    ["inherited\tTrue", /bucket settings not as expected/],
    ["enforced\tFalse", /bucket settings not as expected/],
    ["", /bucket settings not as expected/],
  ])("sprawdzenie ustawień %j → kod 2", (state, msg) => {
    const r = runScript([...BASE, "--apply"], { FAKE_STATE: state });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(msg);
  });

  it.each(["allUsers", "allAuthenticatedUsers"])("%s w polityce IAM → kod 2", (member) => {
    const r = runScript([...BASE, "--apply"], {
      FAKE_POLICY: JSON.stringify({ bindings: [{ role: "roles/storage.objectViewer", members: [member] }] }),
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/grants allUsers\/allAuthenticatedUsers/);
  });
});
