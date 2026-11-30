"use client";

import Link from "next/link";
import { HEADING_FONT_CLASS, formatDuration, getCategorizedServices, servicePriceLabel } from "../_lib/salon-profile";
import type { SalonDetail, ServiceItem } from "../_types";

interface SalonServicesProps {
  salon: SalonDetail;
  salonId: string;
}

function ServiceRow({ service, salonId }: { service: ServiceItem; salonId: string }) {
  const price = servicePriceLabel(service);

  return (
    <li className="flex items-baseline gap-3 border-b py-3" data-testid={`service-${service.id}`}>
      <div className="min-w-0">
        <Link
          href={`/salons/${salonId}/services/${service.id}`}
          className="font-semibold underline-offset-4 hover:underline"
          data-testid={`service-details-link-${service.id}`}
        >
          {service.name}
        </Link>
        <p className="text-sm text-muted-foreground">
          {formatDuration(service.baseDuration)}
          {service.variants.length > 0 && ` · warianty: ${service.variants.length}`}
        </p>
      </div>
      {/* Kropki prowadzące wzrok do ceny, jak w cenniku na papierze */}
      <span aria-hidden="true" className="flex-1 -translate-y-1 border-b border-dotted" />
      {price && <span className="whitespace-nowrap font-bold tabular-nums">{price}</span>}
    </li>
  );
}

/** Cennik: usługi z cenami w zł, pogrupowane wg kategorii. */
export function SalonServices({ salon, salonId }: SalonServicesProps) {
  const groups = getCategorizedServices(salon);
  const showCategoryNames = groups.length > 1;

  return (
    <section aria-labelledby="salon-cennik" data-testid="salon-services">
      <h2 id="salon-cennik" className={`${HEADING_FONT_CLASS} mb-3 text-2xl`}>
        Cennik
      </h2>
      {salon.services.length === 0 ? (
        <p className="text-sm text-muted-foreground">Salon nie dodał jeszcze usług.</p>
      ) : (
        groups.map((group) => (
          <div key={group.categoryId ?? "bez-kategorii"}>
            {showCategoryNames && (
              <h3 className="mt-5 mb-1 text-xs font-bold uppercase tracking-[0.08em] text-muted-foreground">
                {group.categoryName}
              </h3>
            )}
            <ul>
              {group.services.map((service) => (
                <ServiceRow key={service.id} service={service} salonId={salonId} />
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
