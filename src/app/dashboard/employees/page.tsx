"use client";

import { useState, useEffect, useCallback, useId } from "react";
import Link from "next/link";
import { Lock, Users, Clock, UserPlus, Pencil } from "lucide-react";
import { toast } from "sonner";
import { BACK_TARGETS } from "@/components/dashboard/back-link";
import { usePlanScopeState } from "@/components/dashboard/plan-scope-provider";
import { RoleGate } from "@/components/dashboard/role-gate";
import { useSalonRole } from "@/components/dashboard/role-provider";
import type { ResponsiveListColumn } from "@/components/data-list/responsive-list";
import { EmptyCell, ResponsiveList, ResponsiveListSkeleton } from "@/components/data-list/responsive-list";
import { PageShell } from "@/components/layout/page-shell";
import { FormSkeleton, PageSkeleton } from "@/components/skeletons";
import { PlanProAction } from "@/components/subscription/plan-feature-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useTabSync } from "@/hooks/use-tab-sync";
import { mutationFetch } from "@/lib/api-client";
import { useSession } from "@/lib/auth-client";
import { RECEPTION_ROLE, addEmployeeHref, isServiceProviderRole } from "@/lib/employee-roles";
import { employeeChangeRefusal } from "@/lib/plan-refusal";

interface Employee {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  role: string;
  isActive: boolean;
  color: string | null;
  /** Podpiete konto uzytkownika (Faza 3 — laczenie kont). */
  userId: string | null;
}

interface EmployeeDetail extends Employee {
  serviceIds: string[];
}

interface Service {
  id: string;
  name: string;
}

/** Kolor awatara, gdy pracownik nie ma własnego. */
const FALLBACK_EMPLOYEE_COLOR = "#3b82f6";

function EmployeeAvatar({ emp }: { emp: Employee }) {
  return (
    <div
      aria-hidden="true"
      className="w-10 h-10 shrink-0 rounded-full flex items-center justify-center text-white font-semibold text-sm"
      style={{ backgroundColor: emp.color || FALLBACK_EMPLOYEE_COLOR }}
    >
      {emp.firstName[0]}{emp.lastName[0]}
    </div>
  );
}

function EmployeeStatusBadge({ isActive }: { isActive: boolean }) {
  return (
    <Badge variant={isActive ? "default" : "secondary"}>
      {isActive ? "Aktywny" : "Nieaktywny"}
    </Badge>
  );
}

/** Harmonogram i edycja — te same przyciski w wierszu tabeli i na karcie. */
function EmployeeActions({ emp, onEdit }: { emp: Employee; onEdit: (emp: Employee) => void }) {
  return (
    <div className="flex items-center justify-end gap-2">
      <Button variant="outline" size="sm" asChild>
        <Link href={`/dashboard/employees/${emp.id}/schedule`}>
          <Clock className="h-4 w-4 mr-1" />
          Harmonogram
        </Link>
      </Button>
      <Button
        variant="ghost"
        size="sm"
        data-testid={`edit-employee-${emp.id}`}
        aria-label="Edytuj pracownika"
        onClick={() => onEdit(emp)}
      >
        <Pencil className="h-4 w-4" />
      </Button>
    </div>
  );
}

/** Komputer: kolumny tabeli pracowników. */
function buildEmployeeColumns(
  roleLabels: Record<string, string>,
  onEdit: (emp: Employee) => void
): ResponsiveListColumn<Employee>[] {
  return [
    {
      key: "name",
      header: "Pracownik",
      sticky: true,
      cell: (emp) => (
        <div className="flex items-center gap-3">
          <EmployeeAvatar emp={emp} />
          <span className="font-medium">
            {emp.firstName} {emp.lastName}
          </span>
        </div>
      ),
    },
    {
      key: "role",
      header: "Rola",
      cell: (emp) => roleLabels[emp.role] || emp.role,
    },
    {
      key: "email",
      header: "E-mail",
      minBreakpoint: "lg",
      className: "text-muted-foreground",
      cell: (emp) => emp.email || <EmptyCell />,
    },
    {
      key: "status",
      header: "Status",
      cell: (emp) => <EmployeeStatusBadge isActive={emp.isActive} />,
    },
    {
      key: "actions",
      header: "Akcje",
      srOnlyHeader: true,
      align: "right",
      cell: (emp) => <EmployeeActions emp={emp} onEdit={onEdit} />,
    },
  ];
}

/** Telefon: karta pracownika. */
function EmployeeCard({
  emp,
  roleLabel,
  onEdit,
}: {
  emp: Employee;
  roleLabel: string;
  onEdit: (emp: Employee) => void;
}) {
  return (
    <Card className="hover:shadow-md transition-shadow">
      <CardContent className="flex items-center justify-between p-4">
        <div className="flex items-center gap-4">
          <EmployeeAvatar emp={emp} />
          <div>
            <div className="flex items-center gap-2">
              <span className="font-medium">
                {emp.firstName} {emp.lastName}
              </span>
              <EmployeeStatusBadge isActive={emp.isActive} />
            </div>
            <div className="text-sm text-muted-foreground">
              {roleLabel}
              {emp.email && ` · ${emp.email}`}
            </div>
          </div>
        </div>
        <EmployeeActions emp={emp} onEdit={onEdit} />
      </CardContent>
    </Card>
  );
}

export default function EmployeesPage() {
  return (
    <RoleGate allow={["owner"]}>
      <EmployeesPageInner />
    </RoleGate>
  );
}

/**
 * Osoby liczone do limitu planu Basic: aktywne, z rolą przyjmującą klientów
 * (bez recepcji) — ta sama reguła co serwer (`countBookableStaff`).
 */
function countBookableStaff(employees: ReadonlyArray<Pick<Employee, "isActive" | "role">>): number {
  return employees.filter((emp) => emp.isActive && isServiceProviderRole(emp.role)).length;
}

/**
 * Przycisk „Dodaj pracownika”. Przy komplecie osób w planie Basic nieaktywny,
 * z wyjaśnieniem (`aria-describedby`), odnośnikiem do planu Pro i do dodania
 * recepcji, której limit nie dotyczy.
 */
function AddEmployeeAction({ atLimit, limit }: { atLimit: boolean; limit: number | null }) {
  const reasonId = useId();
  if (!atLimit) {
    return (
      <Button asChild>
        <Link href="/dashboard/employees/add">
          <UserPlus className="h-4 w-4 mr-2" />
          Dodaj pracownika
        </Link>
      </Button>
    );
  }
  return (
    <div className="flex flex-col items-end gap-2">
      <Button disabled aria-describedby={reasonId}>
        <UserPlus className="h-4 w-4 mr-2" />
        Dodaj pracownika
      </Button>
      <p id={reasonId} className="max-w-xs text-right text-sm text-muted-foreground" data-testid="employee-limit-reason">
        Plan Basic obejmuje najwyżej {limit} osoby przyjmujące klientów. Recepcję możesz dodać bez limitu. Więcej osób
        daje plan Pro.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" size="sm" asChild>
          <Link href={addEmployeeHref(RECEPTION_ROLE)}>Dodaj recepcję</Link>
        </Button>
        <PlanProAction />
      </div>
    </div>
  );
}

function EmployeesPageInner() {
  const { data: session, isPending } = useSession();
  const salonRole = useSalonRole();
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [salonId, setSalonId] = useState<string | null>(null);

  // Edit dialog state
  const [editOpen, setEditOpen] = useState(false);
  const [editLoading, setEditLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editData, setEditData] = useState<EmployeeDetail | null>(null);
  const [linkEmail, setLinkEmail] = useState("");
  const [linkSaving, setLinkSaving] = useState(false);
  const [services, setServices] = useState<Service[]>([]);
  const [selectedServiceIds, setSelectedServiceIds] = useState<Set<string>>(
    new Set()
  );
  // Limit osób planu z serwera (`employeeLimit`); tylko przy znanym planie.
  const plan = usePlanScopeState();
  const employeeLimit = plan.status === "known" ? plan.employeeLimit : null;
  const bookableStaff = countBookableStaff(employees);
  const atEmployeeLimit = employeeLimit !== null && !loading && bookableStaff >= employeeLimit;

  // Fetch the user's salon
  useEffect(() => {
    async function fetchSalon() {
      try {
        const res = await fetch("/api/salons/mine");
        const data = await res.json();
        if (data.success && data.salon) {
          setSalonId(data.salon.id);
        } else {
          setLoading(false);
        }
      } catch {
        setLoading(false);
      }
    }
    if (session?.user) {
      fetchSalon();
    }
  }, [session]);

  const fetchEmployees = useCallback(async () => {
    if (!salonId) return;
    try {
      const res = await fetch(`/api/employees?salonId=${salonId}`);
      const data = await res.json();
      if (data.success) {
        setEmployees(data.data);
      }
    } catch {
    } finally {
      setLoading(false);
    }
  }, [salonId]);

  useEffect(() => {
    if (salonId) {
      fetchEmployees();
    }
  }, [salonId, fetchEmployees]);

  // Cross-tab sync: refetch when another tab modifies employees
  useTabSync("employees", fetchEmployees);

  // Fetch services for the salon (for edit dialog)
  useEffect(() => {
    async function fetchServices() {
      if (!salonId) return;
      try {
        const res = await fetch(`/api/services?salonId=${salonId}`);
        const data = await res.json();
        if (data.success) {
          setServices(data.data);
        }
      } catch {
      }
    }
    if (salonId) {
      fetchServices();
    }
  }, [salonId]);

  const openEditDialog = async (emp: Employee) => {
    setEditOpen(true);
    setEditLoading(true);
    try {
      const res = await fetch(`/api/employees/${emp.id}`);
      const data = await res.json();
      if (data.success) {
        setEditData(data.data);
        setSelectedServiceIds(new Set(data.data.serviceIds));
        setLinkEmail(data.data.email ?? "");
      } else {
        toast.error("Nie udało się pobrać danych pracownika");
        setEditOpen(false);
      }
    } catch {
      toast.error("Błąd połączenia");
      setEditOpen(false);
    } finally {
      setEditLoading(false);
    }
  };

  const handleEditChange = (
    field: keyof EmployeeDetail,
    value: string | boolean
  ) => {
    setEditData((prev) => (prev ? { ...prev, [field]: value } : prev));
  };

  const toggleService = (serviceId: string) => {
    setSelectedServiceIds((prev) => {
      const next = new Set(prev);
      if (next.has(serviceId)) {
        next.delete(serviceId);
      } else {
        next.add(serviceId);
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (!editData) return;
    setSaving(true);
    try {
      const res = await mutationFetch(`/api/employees/${editData.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: editData.firstName,
          lastName: editData.lastName,
          email: editData.email,
          phone: editData.phone,
          role: editData.role,
          isActive: editData.isActive,
          serviceIds: Array.from(selectedServiceIds),
        }),
      });
      const data = await res.json();
      if (data.success) {
        toast.success("Pracownik zaktualizowany");
        setEditOpen(false);
        fetchEmployees();
      } else {
        // Przywrócenie albo zmiana roli z recepcji ponad limit planu Basic (403)
        // albo równoległa zmiana zespołu (503) — powód zamiast ogólnego błędu.
        const refusal = employeeChangeRefusal(res.status, data);
        if (refusal) {
          toast.error(refusal.title, { description: refusal.description });
        } else {
          toast.error(data.error || "Nie udało się zapisać zmian");
        }
      }
    } catch {
      toast.error("Błąd połączenia");
    } finally {
      setSaving(false);
    }
  };

  // Laczenie/odlaczanie konta uzytkownika (email = null => odlaczenie);
  // wylacznie wlasciciel — API i tak egzekwuje to po stronie serwera.
  const handleLinkAccount = async (email: string | null) => {
    if (!editData) return;
    setLinkSaving(true);
    try {
      const res = await mutationFetch(
        `/api/employees/${editData.id}/link-account`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        }
      );
      const data = await res.json();
      if (data.success) {
        toast.success(
          email === null
            ? "Konto odłączone od pracownika"
            : "Konto połączone z pracownikiem"
        );
        setEditData((prev) =>
          prev ? { ...prev, userId: data.data?.userId ?? null } : prev
        );
        fetchEmployees();
      } else {
        toast.error(
          data.error || "Nie udało się zaktualizować konta pracownika"
        );
      }
    } catch {
      toast.error("Błąd połączenia");
    } finally {
      setLinkSaving(false);
    }
  };

  if (isPending) {
    return (
      <PageSkeleton variant="list" withAction label="Ładowanie pracowników…" />
    );
  }

  if (!session) {
    return (
      <div className="container mx-auto px-4 py-12">
        <div className="max-w-3xl mx-auto text-center">
          <Lock className="w-16 h-16 mx-auto mb-4 text-muted-foreground" />
          <h1 className="text-2xl font-bold mb-2">Wymagane logowanie</h1>
          <p className="text-muted-foreground mb-6">
            Musisz się zalogować, aby zarządzać pracownikami
          </p>
        </div>
      </div>
    );
  }

  const roleLabels: Record<string, string> = {
    owner: "Właściciel",
    employee: "Pracownik",
    reception: "Recepcja",
  };

  return (
    <PageShell
      title="Pracownicy"
      backHref={BACK_TARGETS.settings.href}
      backLabel={BACK_TARGETS.settings.label}
      description="Zarządzaj zespołem i harmonogramem pracy"
      icon={Users}
      width="narrow"
      actions={<AddEmployeeAction atLimit={atEmployeeLimit} limit={employeeLimit} />}
    >
      {employeeLimit !== null && !loading && (
        <p className="mb-4 text-sm text-muted-foreground" data-testid="employee-limit-counter">
          Osoby przyjmujące klientów: {bookableStaff} z {employeeLimit} w planie Basic
        </p>
      )}
      {loading ? (
        <ResponsiveListSkeleton label="Ładowanie pracowników…" columns={4} />
      ) : employees.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <Users className="w-12 h-12 text-muted-foreground mb-4" />
            <p className="text-muted-foreground mb-4">
              Brak pracowników. Dodaj pierwszego pracownika, aby rozpocząć.
            </p>
            <Button asChild>
              <Link href="/dashboard/employees/add">
                <UserPlus className="h-4 w-4 mr-2" />
                Dodaj pracownika
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <ResponsiveList
          items={employees}
          getKey={(emp) => emp.id}
          columns={buildEmployeeColumns(roleLabels, openEditDialog)}
          renderCard={(emp) => (
            <EmployeeCard emp={emp} roleLabel={roleLabels[emp.role] || emp.role} onEdit={openEditDialog} />
          )}
          caption="Lista pracowników"
          getRowProps={(emp) => ({ "data-testid": `employee-row-${emp.id}` })}
          data-testid="employees-list"
        />
      )}

      {/* Edit Employee Dialog */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edytuj pracownika</DialogTitle>
            <DialogDescription>
              Zmień dane pracownika i przypisane usługi.
            </DialogDescription>
          </DialogHeader>

          {editLoading ? (
            <FormSkeleton fields={6} label="Ładowanie danych pracownika…" className="py-2" />
          ) : editData ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="edit-firstName">Imię *</Label>
                  <Input
                    id="edit-firstName"
                    value={editData.firstName}
                    onChange={(e) =>
                      handleEditChange("firstName", e.target.value)
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-lastName">Nazwisko *</Label>
                  <Input
                    id="edit-lastName"
                    value={editData.lastName}
                    onChange={(e) =>
                      handleEditChange("lastName", e.target.value)
                    }
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="edit-email">Email</Label>
                <Input
                  id="edit-email"
                  type="email"
                  value={editData.email || ""}
                  onChange={(e) => handleEditChange("email", e.target.value)}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="edit-phone">Telefon</Label>
                <Input
                  id="edit-phone"
                  type="tel"
                  value={editData.phone || ""}
                  onChange={(e) => handleEditChange("phone", e.target.value)}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="edit-role">Rola</Label>
                <select
                  id="edit-role"
                  value={editData.role}
                  onChange={(e) => handleEditChange("role", e.target.value)}
                  className="flex h-10 w-full rounded-md border border-field bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <option value="employee">Pracownik</option>
                  <option value="owner">Właściciel</option>
                  <option value="receptionist">Recepcja</option>
                </select>
              </div>

              <div className="flex items-center justify-between">
                <Label htmlFor="edit-active">Aktywny</Label>
                <Switch
                  id="edit-active"
                  checked={editData.isActive}
                  onCheckedChange={(checked) =>
                    handleEditChange("isActive", checked)
                  }
                />
              </div>

              {/* Konto pracownika (Faza 3) — tylko wlasciciel */}
              {salonRole === "owner" && (
                <div className="space-y-2 rounded-md border p-3">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="link-email">Konto pracownika</Label>
                    <Badge variant={editData.userId ? "default" : "secondary"}>
                      {editData.userId ? "Podpięte" : "Niepodpięte"}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Połącz konto użytkownika po adresie e-mail, aby pracownik
                    mógł logować się do panelu salonu.
                  </p>
                  <Input
                    id="link-email"
                    type="email"
                    placeholder="email@konta.pl"
                    value={linkEmail}
                    onChange={(e) => setLinkEmail(e.target.value)}
                  />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={() => handleLinkAccount(linkEmail.trim())}
                      disabled={linkSaving || !linkEmail.trim()}
                    >
                      {linkSaving ? "Zapisywanie..." : "Połącz konto"}
                    </Button>
                    {editData.userId && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleLinkAccount(null)}
                        disabled={linkSaving}
                      >
                        Odłącz
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {/* Service assignments */}
              {services.length > 0 && (
                <div className="space-y-2">
                  <Label>Przypisane usługi</Label>
                  <div className="border rounded-md p-3 space-y-2 max-h-48 overflow-y-auto">
                    {services.map((service) => (
                      <div
                        key={service.id}
                        className="flex items-center gap-2"
                      >
                        <Checkbox
                          id={`service-${service.id}`}
                          checked={selectedServiceIds.has(service.id)}
                          onCheckedChange={() => toggleService(service.id)}
                        />
                        <label
                          htmlFor={`service-${service.id}`}
                          className="text-sm cursor-pointer"
                        >
                          {service.name}
                        </label>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setEditOpen(false)}
              disabled={saving}
            >
              Anuluj
            </Button>
            <Button onClick={handleSave} disabled={saving || editLoading}>
              {saving ? "Zapisywanie..." : "Zapisz"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
