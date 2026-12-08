import { unstable_cache } from "next/cache";
import { NextResponse } from "next/server";
import { eq, and, avg, asc, inArray, isNull, count, sql, type SQL } from "drizzle-orm";
import { parseJsonBody, updateSalonSchema, isValidUuid } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { parseSalonPrivacyNoticeUrl, SALON_PRIVACY_NOTICE_KEY } from "@/lib/consents/salon-notice";
import { isDemoSalon } from "@/lib/demo-salon";
import { isConsentRegistryOn, isDepositEnabled, isModuleFrozen } from "@/lib/features";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { parseSalonNip, SALON_NIP_KEY } from "@/lib/salon-nip";
import { parseSalonSellerLegalName, SALON_SELLER_LEGAL_NAME_KEY } from "@/lib/salon-seller-legal-name";
import { isOnlineBookingOpen, requireWritableSalon } from "@/lib/salon-write-access";
import { salons, services, employees, reviews, serviceCategories, serviceVariants, employeeServices, galleryPhotos, workSchedules } from "@/lib/schema";
import { aggregateSalonWorkingHours } from "@/lib/salon-working-hours";
// GET (katalog, bez sesji) i PUT czytają przez forSalon(id z URL). Polityka RLS
// `salons` przepuszcza wiersz o id = kontekst, więc salon jest widoczny
// niezależnie od właściciela: PUT nadal rozróżnia 404 i 403. W katalogu RLS przy
// id z URL niczego nie chroni (kontekst ustawia wołający) — ochroną są jawne
// listy kolumn i jawne eq(salonId).
import { forSalon } from "@/lib/server/repository";
import { readSalonPrivacyNoticeUrl } from "@/lib/server/salon-privacy-notice";

// Revalidate salon detail every 30 seconds
export const revalidate = 30;

const INVALID_SALON_ID_BODY = { success: false, error: "Invalid salon id" } as const;

/**
 * Wyrażenie zapisu jednego tekstowego klucza `settingsJson` (value null = usunięcie klucza).
 * `prev` = wyrażenie poprzedniego klucza w tym samym zapisie (null: od wartości w bazie),
 * więc kilka kluczy idzie jednym UPDATE, a inne klucze ustawień zostają nietknięte.
 * Klucz i wartość są parametrami zapytania.
 */
function settingsKeyExpr(prev: SQL | null, key: string, value: string | null): SQL {
  if (prev === null) {
    return value === null
      ? sql`coalesce(${salons.settingsJson}, '{}'::jsonb) - ${key}::text`
      : sql`jsonb_set(coalesce(${salons.settingsJson}, '{}'::jsonb), ARRAY[${key}::text], to_jsonb(${value}::text))`;
  }
  return value === null
    ? sql`(${prev}) - ${key}::text`
    : sql`jsonb_set(${prev}, ARRAY[${key}::text], to_jsonb(${value}::text))`;
}

/**
 * Odczyt katalogu salonu wołany przy chybieniu cache. Wszystkie zapytania w
 * jednej transakcji forSalon(id); transakcja zaczyna się i kończy tutaj, do
 * cache trafia wyłącznie zwrócone DTO. Bez try/catch: błąd bazy przechodzi
 * wyżej i nie jest zapisywany w cache.
 */
async function loadSalonDetail(id: string) {
  return forSalon(id).raw(async (tx) => {
    // Trasa PUBLICZNA (katalog) — WYŁĄCZNIE pola publiczne. Bez `settingsJson`
    // (konfig fiskalny/drukarka/loyalty) i `ownerId` — wyciek w nieautoryzowanej odpowiedzi.
    const salonColumns = {
      id: salons.id,
      name: salons.name,
      phone: salons.phone,
      email: salons.email,
      address: salons.address,
      // Miasto i dzielnica — publiczne jak adres (wizytówka pokazuje je przy adresie).
      city: salons.city,
      district: salons.district,
      industryType: salons.industryType,
      createdAt: salons.createdAt,
      updatedAt: salons.updatedAt,
    };

    const [salon] = await tx.select(salonColumns).from(salons).where(eq(salons.id, id));
    if (!salon) return null;

    // Get active services
    const serviceColumns = {
      id: services.id,
      salonId: services.salonId,
      categoryId: services.categoryId,
      name: services.name,
      description: services.description,
      basePrice: services.basePrice,
      baseDuration: services.baseDuration,
      suggestedNextVisitDays: services.suggestedNextVisitDays,
      depositRequired: services.depositRequired,
      depositPercentage: services.depositPercentage,
      isActive: services.isActive,
    };

    const salonServices = await tx
      .select(serviceColumns)
      .from(services)
      .where(and(eq(services.salonId, id), eq(services.isActive, true)));

    // Get service categories
    const categories = await tx
      .select({
        id: serviceCategories.id,
        salonId: serviceCategories.salonId,
        name: serviceCategories.name,
        sortOrder: serviceCategories.sortOrder,
      })
      .from(serviceCategories)
      .where(eq(serviceCategories.salonId, id))
      .orderBy(asc(serviceCategories.sortOrder));

    // Get variants for all active services (service_variants nie ma salon_id —
    // filtr po usługach przeczytanych wyżej z eq(salonId))
    const serviceIds = salonServices.map((s) => s.id);
    let variants: { id: string; serviceId: string; name: string; priceModifier: string | null; durationModifier: number | null }[] = [];
    if (serviceIds.length > 0) {
      variants = await tx
        .select({
          id: serviceVariants.id,
          serviceId: serviceVariants.serviceId,
          name: serviceVariants.name,
          priceModifier: serviceVariants.priceModifier,
          durationModifier: serviceVariants.durationModifier,
        })
        .from(serviceVariants)
        .where(inArray(serviceVariants.serviceId, serviceIds));
    }

    // Attach variants to each service
    const servicesWithVariants = salonServices.map((service) => ({
      ...service,
      categoryName: categories.find((c) => c.id === service.categoryId)?.name || null,
      variants: variants.filter((v) => v.serviceId === service.id),
    }));

    // Get active employees
    const salonEmployees = await tx
      .select({
        id: employees.id,
        firstName: employees.firstName,
        lastName: employees.lastName,
        role: employees.role,
        photoUrl: employees.photoUrl,
        color: employees.color,
      })
      .from(employees)
      .where(and(eq(employees.salonId, id), eq(employees.isActive, true)));

    const employeeIds = salonEmployees.map((e) => e.id);

    // Get specialties
    const employeeServiceMap: Record<string, string[]> = {};
    if (employeeIds.length > 0) {
      const empServices = await tx
        .select({
          employeeId: employeeServices.employeeId,
          serviceName: services.name,
        })
        .from(employeeServices)
        .innerJoin(services, eq(employeeServices.serviceId, services.id))
        .where(
          and(
            inArray(employeeServices.employeeId, employeeIds),
            eq(services.salonId, id)
          )
        );

      for (const es of empServices) {
        if (!employeeServiceMap[es.employeeId]) {
          employeeServiceMap[es.employeeId] = [];
        }
        employeeServiceMap[es.employeeId]!.push(es.serviceName);
      }
    }

    // Get employee ratings. Moduł opinii zamrożony — bez ocen w katalogu.
    // Salon demo: opinie zmyślone, więc publicznie nigdy, niezależnie od modułu.
    const reviewsFrozen = isModuleFrozen("reviews") || isDemoSalon(id);
    const employeeRatingMap: Record<string, { avgRating: number; reviewCount: number }> = {};
    if (!reviewsFrozen && employeeIds.length > 0) {
      const empRatings = await tx
        .select({
          employeeId: reviews.employeeId,
          avgRating: avg(reviews.rating),
          reviewCount: count(reviews.id),
        })
        .from(reviews)
        .where(
          and(
            inArray(reviews.employeeId, employeeIds),
            eq(reviews.salonId, id),
            eq(reviews.status, "approved")
          )
        )
        .groupBy(reviews.employeeId);

      for (const er of empRatings) {
        if (er.employeeId) {
          employeeRatingMap[er.employeeId] = {
            avgRating: er.avgRating ? parseFloat(String(er.avgRating)) : 0,
            reviewCount: Number(er.reviewCount),
          };
        }
      }
    }

    // Get gallery photo counts per employee (bez wpisów ze zdjęć wizyt przed zgodą, 0036)
    const employeeGalleryCountMap: Record<string, number> = {};
    if (employeeIds.length > 0) {
      const galleryCounts = await tx
        .select({
          employeeId: galleryPhotos.employeeId,
          photoCount: count(galleryPhotos.id),
        })
        .from(galleryPhotos)
        .where(
          and(
            eq(galleryPhotos.salonId, id),
            isNull(galleryPhotos.visitPhotoId),
            sql`${galleryPhotos.employeeId} IS NOT NULL`,
            inArray(galleryPhotos.employeeId, employeeIds)
          )
        )
        .groupBy(galleryPhotos.employeeId);

      for (const gc of galleryCounts) {
        if (gc.employeeId) {
          employeeGalleryCountMap[gc.employeeId] = Number(gc.photoCount);
        }
      }
    }

    // Enrich employees
    const enrichedEmployees = salonEmployees.map((emp) => ({
      id: emp.id,
      firstName: emp.firstName,
      lastName: emp.lastName,
      role: emp.role,
      photoUrl: emp.photoUrl,
      color: emp.color,
      specialties: employeeServiceMap[emp.id] || [],
      averageRating: employeeRatingMap[emp.id]?.avgRating || null,
      reviewCount: employeeRatingMap[emp.id]?.reviewCount || 0,
      galleryCount: employeeGalleryCountMap[emp.id] || 0,
    }));

    // Get average rating (moduł opinii zamrożony — bez zapytania, null)
    const [ratingResult] = reviewsFrozen
      ? []
      : await tx
          .select({ avgRating: avg(reviews.rating) })
          .from(reviews)
          .where(and(eq(reviews.salonId, id), eq(reviews.status, "approved")));

    // Godziny pracy: jedno zapytanie o grafiki aktywnych pracowników salonu
    // (work_schedules nie ma salon_id — zakres przez employees z jawnym
    // eq(salonId)). Do odpowiedzi trafia tylko agregat dni, bez pracowników.
    const scheduleRows = await tx
      .select({
        dayOfWeek: workSchedules.dayOfWeek,
        startTime: workSchedules.startTime,
        endTime: workSchedules.endTime,
        employeeActive: employees.isActive,
      })
      .from(workSchedules)
      .innerJoin(employees, eq(workSchedules.employeeId, employees.id))
      .where(and(eq(employees.salonId, id), eq(employees.isActive, true)));

    return {
      ...salon,
      services: servicesWithVariants,
      categories,
      employees: enrichedEmployees,
      workingHours: aggregateSalonWorkingHours(scheduleRows),
      averageRating: ratingResult?.avgRating
        ? parseFloat(String(ratingResult.avgRating))
        : null,
    };
  });
}

/**
 * Cached salon detail query — avoids re-running 7+ DB queries on every request.
 * `id` jest ARGUMENTEM funkcji opakowanej, więc wchodzi do klucza cache — dwa
 * salony nigdy nie dzielą wpisu. Odświeżany co 30 s; tag "salon-detail" jest ustawiony, ale dziś żaden zapis go nie unieważnia (PUT też nie).
 */
const getCachedSalonDetail = unstable_cache(
  (id: string) => loadSalonDetail(id),
  ["salon-detail"],
  { revalidate: 30, tags: ["salon-detail"] }
);

// GET /api/salons/[id] - Get salon details with services, employees, and rating
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    // Format sprawdzany PRZED forSalon: polityka RLS rzutuje kontekst na
    // ::uuid — zły format dałby 500 z bazy zamiast 400.
    if (!isValidUuid(id)) {
      return NextResponse.json(INVALID_SALON_ID_BODY, { status: 400 });
    }
    const data = await getCachedSalonDetail(id);

    if (!data) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 }
      );
    }

    // Rezerwacje online wstrzymane, gdy salon nie ma pełnego dostępu wg
    // subskrypcji (tryb tylko do odczytu, D2). Poza cache: koniec okresu
    // próbnego ma zamknąć rezerwację od razu, nie po odświeżeniu wpisu. Strona
    // salonu i rezerwacji chowa wtedy formularz; zapis i tak odrzuca
    // requireWritableSalon w trasach rezerwacji.
    const onlineBookingOpen = await isOnlineBookingOpen(id);
    // Rejestr zgód (flaga CONSENT_REGISTRY): strona rezerwacji pokazuje pole
    // zgody na wiadomości o wolnych terminach. Poza cache, jak stan rezerwacji.
    const consentRegistryOn = isConsentRegistryOn();
    // Informacja salonu o danych (klauzula) przy polu zgody: bez niej pole się nie pokazuje
    // (src/lib/consents/salon-notice.ts). Czytana tylko przy włączonej fladze. Błąd odczytu
    // chowa pole (null), a nie stronę salonu: rezerwacja działa i bez zgody.
    const slotOffersNoticeUrl = consentRegistryOn
      ? await readSalonPrivacyNoticeUrl(id).catch((noticeError: unknown) => {
          logger.warn("[Salon Detail API] Privacy notice read failed", { salonId: id, ...toErrorIdentity(noticeError) });
          return null;
        })
      : null;

    // Zadatek wyłączony (isDepositEnabled): flaga usługi zapisana wcześniej
    // nie trafia do portalu, więc portal ani stare PWA nie wchodzą w ścieżkę
    // płatności zadatku. Maskowanie po odczycie z cache — przełączenie flagi
    // działa od razu, także dla wpisów zapisanych w cache wcześniej.
    if (!isDepositEnabled()) {
      return NextResponse.json({
        success: true,
        data: {
          ...data,
          services: data.services.map((service) => ({ ...service, depositRequired: false })),
          onlineBookingOpen,
          consentRegistryOn,
          slotOffersNoticeUrl,
        },
      });
    }

    return NextResponse.json({ success: true, data: { ...data, onlineBookingOpen, consentRegistryOn, slotOffersNoticeUrl } });
  } catch (error) {
    logger.error("[Salon Detail API] Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Failed to fetch salon details" },
      { status: 500 }
    );
  }
}

/**
 * Pole tekstowe do zapisu: przycięte i skrócone do długości kolumny; pusty
 * napis po przycięciu oraz null czyszczą pole (null w bazie).
 */
function optionalText(value: string | null | undefined, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, maxLength);
  return trimmed === "" ? null : trimmed;
}

// PUT /api/salons/[id] - Update salon basic data. Zapis częściowy: klucz
// nieobecny w treści = kolumna bez zmian; null albo pusty napis = null.
// Lista branż tylko w updateSalonSchema (spoza listy → 400).
// `privacyNoticeUrl` (klauzula salonu) idzie do settingsJson, reszta
// ustawień salonu zostaje; odczyt dla panelu: GET /api/salon/privacy-notice.
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authResult = await requireAuth();
  if (isAuthError(authResult)) return authResult;

  try {
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json(INVALID_SALON_ID_BODY, { status: 400 });
    }

    // Verify ownership. RLS `salons` po id = kontekst widzi salon niezależnie
    // od właściciela, więc brak wiersza = 404, cudzy właściciel = 403.
    const [salon] = await forSalon(id).raw((tx) =>
      tx
        .select({ id: salons.id, ownerId: salons.ownerId })
        .from(salons)
        .where(eq(salons.id, id))
    );

    if (!salon) {
      return NextResponse.json(
        { success: false, error: "Salon nie znaleziony" },
        { status: 404 }
      );
    }

    if (salon.ownerId !== authResult.user.id) {
      return NextResponse.json(
        { success: false, error: "Brak uprawnień" },
        { status: 403 }
      );
    }
    const salonReadOnly = await requireWritableSalon(salon.id);
    if (salonReadOnly) return salonReadOnly;

    // Niepoprawny JSON albo zły typ danych = 400 (nie 500 z wyjątku request.json()).
    const parsed = await parseJsonBody(request, updateSalonSchema);
    if (!parsed.ok) {
      return NextResponse.json(parsed.error, { status: 400 });
    }
    const data = parsed.data;

    // Obiekt zapisu z kluczy obecnych w SPARSOWANYCH danych (nie z surowego
    // body): pole pominięte przez wołającego nie trafia do UPDATE.
    const set: Partial<typeof salons.$inferInsert> = { name: data.name.trim() };
    if (Object.hasOwn(data, "phone")) set.phone = optionalText(data.phone, 20);
    if (Object.hasOwn(data, "email")) set.email = optionalText(data.email, 100);
    if (Object.hasOwn(data, "address")) set.address = optionalText(data.address, 200);
    // Miasto i dzielnica: schemat oddał wartość po normalizacji (src/lib/salon-city.ts) albo null.
    if (Object.hasOwn(data, "city")) set.city = data.city ?? null;
    if (Object.hasOwn(data, "district")) set.district = data.district ?? null;
    if (Object.hasOwn(data, "industryType")) set.industryType = data.industryType ?? null;

    // Klauzula salonu: schemat przepuścił tylko adres https albo pusty/null,
    // więc null tutaj = usunięcie klucza. Jedno wyrażenie na kluczu
    // privacyNoticeUrl (jak trasy pozostałych ustawień salonu): inne klucze
    // settingsJson zostają, a równoległy zapis innego klucza nie jest
    // nadpisywany starą kopią. Klucz i adres idą jako parametry zapytania.
    // NIP salonu (dane sprzedawcy bonów) tak samo: osobny klucz `nip`, null = usunięcie.
    // Pełna nazwa firmy (sprzedawca bonów, administrator w informacji hostowanej) tak samo:
    // klucz `sellerLegalName`, null = usunięcie.
    // Kilka kluczy w jednym zapisie: każde wyrażenie działa na wyniku poprzedniego.
    const hasNoticeUrl = Object.hasOwn(data, "privacyNoticeUrl");
    const noticeUrl = hasNoticeUrl ? parseSalonPrivacyNoticeUrl(data.privacyNoticeUrl) : null;
    const hasNip = Object.hasOwn(data, "nip");
    const nip = hasNip ? parseSalonNip(data.nip) : null;
    let settingsExpr: SQL | null = null;
    if (hasNoticeUrl) settingsExpr = settingsKeyExpr(settingsExpr, SALON_PRIVACY_NOTICE_KEY, noticeUrl);
    if (hasNip) settingsExpr = settingsKeyExpr(settingsExpr, SALON_NIP_KEY, nip);
    const hasLegalName = Object.hasOwn(data, "sellerLegalName");
    const legalName = hasLegalName ? parseSalonSellerLegalName(data.sellerLegalName) : null;
    if (hasLegalName) settingsExpr = settingsKeyExpr(settingsExpr, SALON_SELLER_LEGAL_NAME_KEY, legalName);
    if (settingsExpr) set.settingsJson = settingsExpr;

    // Własność zweryfikowana wyżej — update przez forSalon (tabela salons nie ma
    // kolumny salonId, więc raw() z jawnym eq(salons.id, salonId); RLS tenant_self
    // przepuszcza wiersz o id = app.current_salon_id).
    const [updated] = await forSalon(id).raw((tx) =>
      tx
        .update(salons)
        .set(set)
        .where(eq(salons.id, id))
        .returning()
    );

    return NextResponse.json({
      success: true,
      message: "Dane salonu zaktualizowane",
      data: {
        id: updated!.id,
        name: updated!.name,
        phone: updated!.phone,
        email: updated!.email,
        address: updated!.address,
        city: updated!.city,
        district: updated!.district,
        industryType: updated!.industryType,
        // Tylko gdy wołający zmieniał adres: wartość po normalizacji (jak zapisana).
        ...(hasNoticeUrl ? { privacyNoticeUrl: noticeUrl } : {}),
        // Tylko gdy wołający zmieniał NIP: 10 cyfr jak zapisane albo null.
        ...(hasNip ? { nip } : {}),
        // Tylko gdy wołający zmieniał pełną nazwę firmy: po obcięciu odstępów albo null.
        ...(hasLegalName ? { sellerLegalName: legalName } : {}),
      },
    });
  } catch (error) {
    logger.error("[Salon Update API] Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Nie udało się zaktualizować danych salonu" },
      { status: 500 }
    );
  }
}