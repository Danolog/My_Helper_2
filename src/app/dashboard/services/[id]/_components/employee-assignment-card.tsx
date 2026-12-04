"use client";

import { useEffect, useRef, useState } from "react";
import { Users } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { mutationFetch } from "@/lib/api-client";
import {
  EMPLOYEE_ASSIGNMENT_ANCHOR,
  UnassignedServiceWarning,
} from "../../_components/unassigned-service-warning";
import type { Employee } from "../_types";

interface EmployeeAssignmentCardProps {
  serviceId: string;
  /** Nieaktywnej usługi i tak nie da się zarezerwować — bez ostrzeżenia. */
  serviceIsActive: boolean;
  allEmployees: Employee[];
  assignedEmployeeIds: Set<string>;
  setAssignedEmployeeIds: React.Dispatch<React.SetStateAction<Set<string>>>;
}

export function EmployeeAssignmentCard({
  serviceId,
  serviceIsActive,
  allEmployees,
  assignedEmployeeIds,
  setAssignedEmployeeIds,
}: EmployeeAssignmentCardProps) {
  const [togglingAssignment, setTogglingAssignment] = useState<string | null>(
    null,
  );
  const cardRef = useRef<HTMLDivElement>(null);

  // Link z ostrzeżenia na liście usług prowadzi tu z kotwicą. Strona ładuje
  // dane po stronie klienta, więc przeglądarka nie znajduje sekcji w chwili
  // nawigacji — przewijamy, gdy karta faktycznie się pojawi.
  useEffect(() => {
    if (window.location.hash === `#${EMPLOYEE_ASSIGNMENT_ANCHOR}`) {
      cardRef.current?.scrollIntoView?.({ block: "start" });
    }
  }, []);

  const handleToggleEmployeeAssignment = async (
    employeeId: string,
    isCurrentlyAssigned: boolean,
  ) => {
    setTogglingAssignment(employeeId);
    try {
      if (isCurrentlyAssigned) {
        // Unassign
        const res = await mutationFetch(
          `/api/services/${serviceId}/employee-assignments?employeeId=${employeeId}`,
          { method: "DELETE" },
        );
        const data = await res.json();
        if (data.success) {
          setAssignedEmployeeIds((prev) => {
            const next = new Set(prev);
            next.delete(employeeId);
            return next;
          });
          const emp = allEmployees.find((e) => e.id === employeeId);
          toast.success(
            `${emp ? `${emp.firstName} ${emp.lastName}` : "Pracownik"} odłączony od usługi`,
          );
        } else {
          toast.error(data.error || "Nie udało się odłączyć pracownika");
        }
      } else {
        // Assign
        const res = await mutationFetch(
          `/api/services/${serviceId}/employee-assignments`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ employeeId }),
          },
        );
        const data = await res.json();
        if (data.success) {
          setAssignedEmployeeIds((prev) => new Set([...prev, employeeId]));
          const emp = allEmployees.find((e) => e.id === employeeId);
          toast.success(
            `${emp ? `${emp.firstName} ${emp.lastName}` : "Pracownik"} przypisany do usługi`,
          );
        } else {
          toast.error(
            data.error || "Nie udało się przypisać pracownika",
          );
        }
      }
    } catch {
      toast.error("Błąd podczas zmiany przypisania pracownika");
    } finally {
      setTogglingAssignment(null);
    }
  };

  // allEmployees to aktywni pracownicy salonu; przypisanie wyłącznie do
  // nieaktywnych też oznacza, że klientki nie mają kogo wybrać.
  const hasActiveAssignee = allEmployees.some((emp) =>
    assignedEmployeeIds.has(emp.id),
  );
  const showUnstaffedWarning = serviceIsActive && !hasActiveAssignee;

  return (
    <Card
      ref={cardRef}
      id={EMPLOYEE_ASSIGNMENT_ANCHOR}
      className="mb-6 scroll-mt-20"
      data-testid="employee-assignment-section"
    >
      <CardHeader>
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-primary" />
          <CardTitle className="text-lg">Przypisani pracownicy</CardTitle>
          <Badge variant="outline" data-testid="assigned-employees-count">
            {assignedEmployeeIds.size}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground mt-1">
          Zaznacz pracowników, którzy oferują ta usługę. Tylko przypisani
          pracownicy będą dostępni podczas rezerwacji.
        </p>
        {showUnstaffedWarning && (
          <UnassignedServiceWarning
            className="mt-3"
            {...(allEmployees.length === 0
              ? { href: "/dashboard/employees", linkLabel: "Dodaj pracownika" }
              : {})}
          />
        )}
      </CardHeader>
      <CardContent>
        {allEmployees.length === 0 ? (
          <div className="text-center py-8">
            <Users className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
            <p
              className="text-muted-foreground"
              data-testid="no-employees-message"
            >
              Brak pracowników w salonie. Dodaj pracowników, aby móc ich
              przypisać do usług.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {allEmployees.map((emp) => {
              const isAssigned = assignedEmployeeIds.has(emp.id);
              const isToggling = togglingAssignment === emp.id;
              return (
                <div
                  key={emp.id}
                  className={`flex items-center justify-between p-3 border rounded-lg transition-colors ${
                    isAssigned
                      ? "bg-primary/5 border-primary/30"
                      : "hover:bg-muted/50"
                  } ${isToggling ? "opacity-60" : ""}`}
                  data-testid={`employee-assignment-${emp.id}`}
                >
                  <div className="flex items-center gap-3">
                    <Checkbox
                      id={`assign-emp-${emp.id}`}
                      checked={isAssigned}
                      disabled={isToggling}
                      onCheckedChange={() =>
                        handleToggleEmployeeAssignment(emp.id, isAssigned)
                      }
                      data-testid={`assign-checkbox-${emp.id}`}
                    />
                    <label
                      htmlFor={`assign-emp-${emp.id}`}
                      className="flex items-center gap-2 cursor-pointer"
                    >
                      {emp.color && (
                        <span
                          className="inline-block w-3 h-3 rounded-full"
                          style={{ backgroundColor: emp.color }}
                        />
                      )}
                      <span className="font-medium">
                        {emp.firstName} {emp.lastName}
                      </span>
                      {emp.role === "owner" && (
                        <Badge variant="outline" className="text-xs">
                          właściciel
                        </Badge>
                      )}
                    </label>
                  </div>
                  <div>
                    {isAssigned && (
                      <Badge
                        variant="default"
                        className="text-xs"
                        data-testid={`assigned-badge-${emp.id}`}
                      >
                        Przypisany
                      </Badge>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
