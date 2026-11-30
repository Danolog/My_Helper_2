"use client";

import Image from "next/image";
import Link from "next/link";
import { HEADING_FONT_CLASS, formatRating, getRoleLabel } from "../_lib/salon-profile";
import type { EmployeeProfile } from "../_types";

interface SalonEmployeesProps {
  employees: EmployeeProfile[];
  salonId: string;
}

/** Zespół: zdjęcie (albo inicjały na akcencie miękkim), imię, rola, specjalizacje. */
export function SalonEmployees({ employees, salonId }: SalonEmployeesProps) {
  if (employees.length === 0) return null;

  return (
    <section aria-labelledby="salon-zespol" data-testid="salon-team">
      <h2 id="salon-zespol" className={`${HEADING_FONT_CLASS} mb-3 text-2xl`}>
        Zespół
      </h2>
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {employees.map((emp) => {
          const fullName = `${emp.firstName} ${emp.lastName}`;
          const specialties = emp.specialties.slice(0, 3).join(", ");
          return (
            <li key={emp.id}>
              <Link
                href={`/salons/${salonId}/employees/${emp.id}`}
                className="group block"
                data-testid={`employee-card-${emp.id}`}
              >
                <div className="relative mb-2 aspect-[4/5] overflow-hidden rounded-[14px] bg-secondary">
                  {emp.photoUrl ? (
                    <Image src={emp.photoUrl} alt={fullName} fill sizes="(min-width: 640px) 200px, 45vw" className="object-cover" />
                  ) : (
                    <span
                      aria-hidden="true"
                      className={`${HEADING_FONT_CLASS} absolute inset-0 grid place-items-center text-4xl text-secondary-foreground`}
                    >
                      {emp.firstName.charAt(0)}
                      {emp.lastName.charAt(0)}
                    </span>
                  )}
                </div>
                <span className="block font-semibold group-hover:underline" data-testid={`employee-name-${emp.id}`}>
                  {fullName}
                </span>
                <span className="block text-sm text-muted-foreground">
                  {specialties || getRoleLabel(emp.role)}
                </span>
                {emp.averageRating !== null && emp.averageRating > 0 && (
                  <span className="block text-sm text-muted-foreground tabular-nums" data-testid={`employee-rating-${emp.id}`}>
                    ★ {formatRating(emp.averageRating)} · opinie: {emp.reviewCount}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
