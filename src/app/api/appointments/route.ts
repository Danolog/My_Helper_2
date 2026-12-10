import { NextResponse } from "next/server";
import { eq, and, gte, lte, lt, gt, sql } from "drizzle-orm";
import { parseBody, createAppointmentSchema } from "@/lib/api-validation";
import {
  appointmentConflictWhere,
  dbErrorCode,
  isAppointmentSlotTaken,
  overlapsRange,
} from "@/lib/appointment-overlap";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { verifiedClientMatchEmail } from "@/lib/client-match";
import { consentConfirmUrl } from "@/lib/consents/links";
import {
  recordBookingSlotOffersConsent,
  revokeConsentConfirmTokens,
  type BookingConsentContact,
} from "@/lib/consents/registry";
import { demoSalonRefusal, isDemoSalon } from "@/lib/demo-salon";
import { depositGuardResponse } from "@/lib/deposit-guard";
import { isConsentRegistryOn } from "@/lib/features";
import { logger } from "@/lib/logger";
import { onlineBookingBlockResponse } from "@/lib/online-booking-block";
import { checkPromotionApplicable, computePromoDiscount, type PromotionRejection } from "@/lib/promo-discount";
import { strictRateLimit, apiRateLimit, getClientIp } from "@/lib/rate-limit";
import { getSalonContext } from "@/lib/salon-context";
import { assertSalonRefs } from "@/lib/salon-refs";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { appointments, clients, employees, salons, services, timeBlocks, promoCodes, promotions } from "@/lib/schema";
import { requireWritablePlanFeature } from "@/lib/server/plan-gate";
// #193: GET przez forSalon z salonu sesji; POST (publiczny booking, także
// gość bez sesji) przez forSalon(salonId z żądania) — kontekst RLS salonu,
// jawne eq(salonId) w każdym warunku i jawne listy kolumn w raw().
import { forSalon } from "@/lib/server/repository";
import { readSalonPrivacyNoticeUrl } from "@/lib/server/salon-privacy-notice";
import { issueBookingVisitLinkInTx, logVisitLinkEvent, type BookingVisitLink } from "@/lib/visit-link";
import { getOptionalSession } from "@/lib/session";
import { recordFirstOnlineBooking } from "@/lib/server/onboarding-signup";
import { sendBookingConfirmationSms } from "@/lib/sms";
import { timeBlockConflictMessage } from "@/lib/time-block-conflict";
import { isValidUuid, isValidDateString } from "@/lib/validations";

// #193: kolumny wizyty w odpowiedzi 201 POST — dokładnie te, które trasa
// zwracała dotąd (cały wiersz appointments). Jawna lista: nowa kolumna w
// schemacie nie trafi do publicznej odpowiedzi bez świadomej decyzji.
const CREATED_APPOINTMENT_COLUMNS = {
  id: appointments.id,
  salonId: appointments.salonId,
  clientId: appointments.clientId,
  employeeId: appointments.employeeId,
  serviceId: appointments.serviceId,
  variantId: appointments.variantId,
  bookedByUserId: appointments.bookedByUserId,
  startTime: appointments.startTime,
  endTime: appointments.endTime,
  status: appointments.status,
  notes: appointments.notes,
  depositAmount: appointments.depositAmount,
  depositPaid: appointments.depositPaid,
  reminderSentAt: appointments.reminderSentAt,
  reminder1hSentAt: appointments.reminder1hSentAt,
  reminderPushSentAt: appointments.reminderPushSentAt,
  reminderPush1hSentAt: appointments.reminderPush1hSentAt,
  promoCodeId: appointments.promoCodeId,
  discountAmount: appointments.discountAmount,
  guestName: appointments.guestName,
  guestPhone: appointments.guestPhone,
  guestEmail: appointments.guestEmail,
  createdAt: appointments.createdAt,
  updatedAt: appointments.updatedAt,
};
// GET lista wizyt (kalendarz, pulpit): jawne listy kolumn — minimalizacja
// danych (art. 5 ust. 1 lit. c i art. 25 RODO). Przeglądarka dostaje tylko to,
// co pokazują ekrany listy; kontakt z klientem i gościem (telefon, e-mail) idzie
// przez szczegóły wizyty (/api/appointments/[id]). Nowa kolumna w schemacie nie
// trafi do listy bez świadomej decyzji. Ten sam zestaw dla właściciela, recepcji
// i pracownika (pracownik dostaje tylko własne wizyty — filtr niżej).
// Poza listą: guestPhone, guestEmail, bookedByUserId, pola przypomnień,
// variantId, promoCodeId, paidAmount, paymentMethod.
const LIST_APPOINTMENT_COLUMNS = {
  id: appointments.id,
  salonId: appointments.salonId,
  clientId: appointments.clientId,
  employeeId: appointments.employeeId,
  serviceId: appointments.serviceId,
  startTime: appointments.startTime,
  endTime: appointments.endTime,
  status: appointments.status,
  notes: appointments.notes,
  depositAmount: appointments.depositAmount,
  depositPaid: appointments.depositPaid,
  discountAmount: appointments.discountAmount,
  guestName: appointments.guestName,
  createdAt: appointments.createdAt,
  updatedAt: appointments.updatedAt,
};
// Okienko wizyty w kalendarzu: imię, nazwisko, preferencje i alergie.
// Bez telefonu, e-maila, notatek, urodzin, blokady, zgody, zadatku klienta.
const LIST_CLIENT_COLUMNS = {
  id: clients.id,
  firstName: clients.firstName,
  lastName: clients.lastName,
  allergies: clients.allergies,
  preferences: clients.preferences,
};
// Bez telefonu, e-maila, konta i prowizji pracownika.
const LIST_EMPLOYEE_COLUMNS = {
  id: employees.id,
  firstName: employees.firstName,
  lastName: employees.lastName,
  color: employees.color,
  isActive: employees.isActive,
};
// Tytuł wizyty i okno zakończenia wizyty (cena, czas, sugerowana następna wizyta).
const LIST_SERVICE_COLUMNS = {
  id: services.id,
  name: services.name,
  basePrice: services.basePrice,
  baseDuration: services.baseDuration,
  suggestedNextVisitDays: services.suggestedNextVisitDays,
};

// GET /api/appointments - List appointments with optional date range filter
export async function GET(request: Request) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    // Tenant isolation: derive the salon from the session, never trust a
    // client-supplied salonId in the query string (IDOR risk).
    // Faza 3 (role): owner/receptionist widzą pełną listę salonu,
    // employee tylko własne wizyty (filtr niżej).
    const ctx = await getSalonContext();
    if (!ctx) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 }
      );
    }
    const salonId = ctx.salonId;

    const { searchParams } = new URL(request.url);
    const startDate = searchParams.get("startDate");
    const endDate = searchParams.get("endDate");
    const employeeId = searchParams.get("employeeId");

    logger.info("[Appointments API] GET with params", { startDate, endDate, salonId, employeeId });

    // Validate date parameters
    if (startDate && !isValidDateString(startDate)) {
      return NextResponse.json(
        { success: false, error: "Invalid startDate format. Use ISO 8601 format (e.g., 2026-01-15T00:00:00Z)" },
        { status: 400 }
      );
    }
    if (endDate && !isValidDateString(endDate)) {
      return NextResponse.json(
        { success: false, error: "Invalid endDate format. Use ISO 8601 format (e.g., 2026-01-15T23:59:59Z)" },
        { status: 400 }
      );
    }

    // Validate UUID parameters
    if (employeeId && !isValidUuid(employeeId)) {
      return NextResponse.json(
        { success: false, error: "Invalid employeeId format" },
        { status: 400 }
      );
    }

    // Rola employee: wynik ograniczony do WŁASNYCH wizyt (spec Fazy 3).
    // Konto pracownicze bez rekordu employees => pusta lista (fail-closed).
    if (ctx.role === "employee" && !ctx.employeeId) {
      return NextResponse.json({ success: true, data: [], count: 0 });
    }

    const conditions = [eq(appointments.salonId, salonId)];

    if (ctx.role === "employee" && ctx.employeeId) {
      conditions.push(eq(appointments.employeeId, ctx.employeeId));
    }

    if (employeeId) {
      conditions.push(eq(appointments.employeeId, employeeId));
    }
    if (startDate && endDate) {
      // Overlap query: appointment overlaps with [startDate, endDate] range
      // when appointment.startTime < endDate AND appointment.endTime > startDate
      conditions.push(lt(appointments.startTime, new Date(endDate)));
      conditions.push(gt(appointments.endTime, new Date(startDate)));
    } else if (startDate) {
      conditions.push(gte(appointments.startTime, new Date(startDate)));
    } else if (endDate) {
      conditions.push(lte(appointments.endTime, new Date(endDate)));
    }

    const result = await forSalon(salonId).raw((tx) =>
      tx.select({
        appointment: LIST_APPOINTMENT_COLUMNS,
        client: LIST_CLIENT_COLUMNS,
        employee: LIST_EMPLOYEE_COLUMNS,
        service: LIST_SERVICE_COLUMNS,
      })
      .from(appointments)
      .leftJoin(clients, eq(appointments.clientId, clients.id))
      .leftJoin(employees, eq(appointments.employeeId, employees.id))
      .leftJoin(services, eq(appointments.serviceId, services.id))
      .where(and(...conditions))
      // Bez filtra dat zapytanie zwracaloby cala historie salonu — twardy cap
      // chroni baze; kalendarz i listy zawsze przekazuja zakres dat
      .limit(2000)
    );
    logger.info(`[Appointments API] Query returned ${result.length} rows`);

    // Transform result to a cleaner format
    const formattedAppointments = result.map((row) => ({
      ...row.appointment,
      client: row.client,
      employee: row.employee,
      service: row.service,
    }));

    return NextResponse.json({
      success: true,
      data: formattedAppointments,
      count: formattedAppointments.length,
    });
  } catch (error) {
    // Tylko nazwa i kod błędu: treść błędu zapytania niesie parametry.
    logger.error("[Appointments API] Database error", { ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Failed to fetch appointments" },
      { status: 500 }
    );
  }
}

/**
 * Kontakt, którego dotyczy zgoda z rezerwacji online: gość — telefon (E.164
 * z walidacji schematu), zgoda niepotwierdzona do kliknięcia linku z SMS-a;
 * zalogowany klient — zweryfikowany e-mail konta, zgoda potwierdzona od razu. Null, gdy nie ma kontaktu, do którego zgoda by się odnosiła.
 */
function bookingConsentContact(
  sessionUser: { name?: string | null; email?: string | null; emailVerified?: boolean | null } | null,
  guestName: string | undefined,
  guestPhone: string | undefined
): BookingConsentContact | null {
  if (!sessionUser) {
    if (!guestPhone) return null;
    return { kind: "guest", name: guestName ?? "", phone: guestPhone };
  }
  const verifiedEmail = verifiedClientMatchEmail(sessionUser);
  if (!verifiedEmail) return null;
  return { kind: "account", name: sessionUser.name ?? "", verifiedEmail };
}

// POST /api/appointments - Create a new appointment
// Auth is optional: logged-in users book with their session, guests provide contact info.
export async function POST(request: Request) {
  try {
    const session = await getOptionalSession();

    // Rate limit by role (UAT S-1): zalogowany wlasciciel/recepcja zapelniajacy
    // kalendarz uzywa ogolnego limitu (60/min); goscie portalu — scislego (5/min)
    // anty-abuse. Wczesniej strict blokowal takze panel po 5 wizytach na minute.
    const ip = getClientIp(request);
    const limiter = session ? apiRateLimit : strictRateLimit;
    const rateLimitResult = limiter.check(ip);
    if (!rateLimitResult.success) {
      return NextResponse.json(
        { success: false, error: "Zbyt wiele żądań. Spróbuj ponownie później." },
        { status: 429, headers: { "Retry-After": String(Math.ceil(rateLimitResult.reset / 1000)) } }
      );
    }

    const body = await request.json();

    // Server-side validation with Zod schema. #63/#64: czytamy SPARSOWANE
    // dane (null -> undefined, pola gościa przycięte, telefon w E.164).
    const parsed = parseBody(createAppointmentSchema, body);
    if (!parsed.ok) {
      // Portal pokazuje `error` w toaście: błąd pola gościa idzie jako
      // konkretny komunikat (jak dotąd z walidacji w trasie), reszta bez zmian.
      const d = parsed.error.details;
      const guestMessage = d.guestName ?? d.guestPhone ?? d.guestEmail;
      return NextResponse.json(
        guestMessage ? { ...parsed.error, error: guestMessage } : parsed.error,
        { status: 400 }
      );
    }
    const { salonId, clientId: bodyClientId, employeeId, serviceId, variantId, startTime, endTime, notes, depositAmount: bodyDepositAmount, bookedByUserId: bodyUserId, promoCodeId, guestName, guestPhone, guestEmail, bookingSource: requestedBookingSource, slotOffersConsent } = parsed.data;

    // #67: JEDEN znormalizowany obiekt rezerwacji — z niego czyta strażnik
    // zadatku (wycena: usługa + wariant + termin) i z niego idzie zapis. Wycena
    // i zapis nie mogą się rozjechać (np. wariant wyceniony, ale nie zapisany).
    const booking = {
      salonId,
      serviceId: serviceId ?? null,
      variantId: variantId ?? null,
      startTime: new Date(startTime),
      endTime: new Date(endTime),
    };

    // UAT X-1: personel salonu (owner/employee/recepcja) tworzy wizyty tylko
    // we wlasnym salonie. Gosc/klient portalu bez kontekstu salonu bookuje jak
    // dotad. Wczesniej salonId z body byl ufany bez sprawdzenia -> zapis cross-tenant.
    let isStaff = false;
    if (session) {
      const staffCtx = await getSalonContext();
      if (staffCtx && salonId !== staffCtx.salonId) {
        return NextResponse.json(
          { success: false, error: "Brak dostępu do tego salonu" },
          { status: 403 }
        );
      }
      // Personel TEGO salonu — jak w create-session. Porównanie salonId
      // zostaje jawne (nie !!staffCtx), żeby wyjątek od zadatku (#63) nie
      // zależał od tego, że 403 wyżej zawsze wyprzedza tę linię.
      isStaff = staffCtx?.salonId === salonId;
    }

    // Salon demo nie przyjmuje rezerwacji gości ani klientów portalu: obca
    // osoba zostawiłaby imię i numer w kartotece pokazywanej innym salonom.
    // Personel salonu demo (panel) dodaje wizyty normalnie. Przed odczytem
    // i zapisem danych salonu.
    if (!isStaff && isDemoSalon(salonId)) {
      return NextResponse.json(demoSalonRefusal(), { status: 409 });
    }

    // Salon bez pełnego dostępu (koniec okresu próbnego, nieaktywna
    // subskrypcja): panel tylko do odczytu, rezerwacje online wstrzymane (D2).
    // Gość i klientka portalu dostają neutralny komunikat, personel — powód.
    // Wizyta z kodem rabatowym: dodatkowo plan (rabaty tylko w Pro), z tego
    // samego odczytu subskrypcji. Na Basic 403 PLAN_UPGRADE_REQUIRED zamiast
    // cichego pominięcia kodu: wizyta nie powstaje, usedCount się nie zmienia,
    // a kwota nie zmienia się bez wiedzy recepcji.
    const audience = isStaff ? "staff" : "public";
    const salonReadOnly = promoCodeId
      ? await requireWritablePlanFeature(salonId, "promotions", audience)
      : await requireWritableSalon(salonId, audience);
    if (salonReadOnly) return salonReadOnly;

    // bookedByUserId WYLACZNIE z sesji (null dla goscia). Wartosc z body jest
    // ignorowana: pozwalala przypisac wizyte do cudzego konta (portal klienta,
    // odwolanie, opinia, przypomnienia push). Zaden front jej nie wysyla.
    // #193: wizyta dodana przez personel salonu należy do klienta z kartoteki,
    // nie do konta personelu — inaczej trafia do portalu klienta pracownika
    // (szukanie po booked_by_user_id) i można ją tam anulować z pominięciem roli.
    const sessionUserId: string | null = session?.user?.id || null;
    const bookedByUserId: string | null = isStaff ? null : sessionUserId;
    if (bodyUserId && bodyUserId !== bookedByUserId) {
      logger.warn("[Appointments API] Ignored client-supplied bookedByUserId", {
        sessionUserId,
        isStaff,
      });
    }

    // P1: clientId wybiera WYLACZNIE personel salonu (panel). Gosc i
    // klient portalu nie podpinaja rekordu klienta — gosc jest opisany przez
    // guestName/guestPhone/guestEmail na wizycie (zaden front portalu nie
    // wysyla clientId). Wczesniej dowolny clientId z body: dane klienta w GET
    // wizyty, SMS z nazwa salonu na telefon obcej osoby.
    // "none" to sentinel panelu (brak klienta).
    const clientId: string | null =
      isStaff && bodyClientId && bodyClientId !== "none" ? bodyClientId : null;
    if (!isStaff && bodyClientId && bodyClientId !== "none") {
      logger.warn("[Appointments API] Ignored client-supplied clientId (non-staff booking)", { salonId });
    }

    // P1: depositAmount z body jest ignorowany. Ta trasa nie tworzy
    // platnosci zadatku — wizyta z zadatkiem powstaje w
    // /api/deposits/create-session (kwota liczona serwerowo, deposit-calculation).
    // Kwota z body tylko wylaczala SMS potwierdzenia i udawala zadatek bez platnosci.
    if (bodyDepositAmount) {
      logger.warn("[Appointments API] Ignored client-supplied depositAmount", { salonId });
    }

    // UAT X-2: walidacja formatu identyfikatorow — malformed UUID leci jako
    // 500 z bazy ("invalid input syntax for type uuid"). Zwracamy 400.
    if (!isValidUuid(employeeId)) {
      return NextResponse.json(
        { success: false, error: "Nieprawidłowy identyfikator pracownika" },
        { status: 400 }
      );
    }
    if (serviceId && !isValidUuid(serviceId)) {
      return NextResponse.json(
        { success: false, error: "Nieprawidłowy identyfikator usługi" },
        { status: 400 }
      );
    }
    if (clientId && !isValidUuid(clientId)) {
      return NextResponse.json(
        { success: false, error: "Nieprawidłowy identyfikator klienta" },
        { status: 400 }
      );
    }

    // Guest validation: require name and phone when not logged in.
    // Format (trim, min. 2 znaki, telefon PL -> E.164) sprawdził schemat.
    if (!session) {
      if (!guestName) {
        return NextResponse.json(
          { success: false, error: "Imię i nazwisko jest wymagane (min. 2 znaki)" },
          { status: 400 }
        );
      }
      if (!guestPhone) {
        return NextResponse.json(
          { success: false, error: "Podaj prawidłowy numer telefonu (9 cyfr)" },
          { status: 400 }
        );
      }
    }

    // P1: klient, pracownik i usluga musza nalezec do salonu wizyty —
    // przed sprawdzeniem kolizji (obcy employeeId nie moze nawet sondowac
    // kalendarza innego salonu). Jeden, niezdradzajacy komunikat 400.
    // Wariant (#67): należy do tej usługi, a usługa do salonu — inaczej 400.
    const refsError = await assertSalonRefs(salonId, {
      clientId,
      employeeId,
      serviceId: booking.serviceId,
      variantId: booking.variantId,
      // Wykonawca wizyty musi przyjmować klientów (recepcja → ten sam 400).
      employeeMustTakeBookings: true,
    });
    if (refsError) return refsError;

    // Blokada rezerwacji online (karta klienta z blokadą: e-mail konta albo
    // telefon z formularza). Personel z panelu dodaje wizytę mimo blokady.
    if (!isStaff) {
      const blocked = await onlineBookingBlockResponse({
        salonId,
        sessionUser: session?.user ?? null,
        phone: guestPhone ?? null,
      });
      if (blocked) return blocked;
    }

    // #63: usługa z deposit_required / klient z require_deposit nie powstaje
    // tu bez wpłaty — jedyną drogą jest /api/deposits/create-session.
    // Wyjątek: personel tego salonu (ręczne rozliczenie zadatku w panelu).
    // PRZED kolizjami i zapisem; błąd wyliczenia = 503, brak zapisu.
    if (!isStaff) {
      // Zadatek wynika z usługi — bez usługi nie da się go sprawdzić, więc
      // rezerwacja spoza personelu musi ją wskazać (portal zawsze wysyła).
      if (!booking.serviceId) {
        return NextResponse.json(
          { success: false, error: "Wybierz usługę" },
          { status: 400 }
        );
      }
      const depositError = await depositGuardResponse({
        salonId: booking.salonId,
        serviceId: booking.serviceId,
        variantId: booking.variantId,
        startTime: booking.startTime,
        sessionUser: session?.user ?? null,
      });
      if (depositError) return depositError;
    }

    // #193: od tego miejsca każde zapytanie biegnie w kontekście RLS salonu
    // wizyty (salonId z żądania — przynależność pracownika/usługi/klienta do
    // niego sprawdził wyżej assertSalonRefs); odczyty i UPDATE mają jawne
    // eq(salonId), INSERT ma salonId w wartościach, a sprawdza go WITH CHECK polityki.
    const salonDb = forSalon(salonId);

    // Kolizja: przedział półotwarty [start, end) — styk 10–11 / 11–12 nie koliduje (#165).
    // Tylko id, bo liczy się samo istnienie kolizji.
    const overlapping = await salonDb.raw((tx) =>
      tx.select({ id: appointments.id })
        .from(appointments)
        .where(
          appointmentConflictWhere({
            salonId,
            employeeId,
            start: new Date(startTime),
            end: new Date(endTime),
          })
        )
    );

    if (overlapping.length > 0) {
      return NextResponse.json(
        { success: false, error: "Termin koliduje z istniejącą wizytą. Wybierz inną godzinę" },
        { status: 409 }
      );
    }

    // Check for vacation/time blocks that overlap with the requested time
    // Need blockType and reason for the user-facing error message.
    // time_blocks nie ma salon_id — zawężenie do salonu przez pracownika.
    const conflictingBlocks = await salonDb.raw((tx) =>
      tx.select({
        id: timeBlocks.id,
        blockType: timeBlocks.blockType,
        reason: timeBlocks.reason,
      })
        .from(timeBlocks)
        .innerJoin(employees, eq(timeBlocks.employeeId, employees.id))
        .where(
          and(
            eq(timeBlocks.employeeId, employeeId),
            eq(employees.salonId, salonId),
            overlapsRange(timeBlocks.startTime, timeBlocks.endTime, new Date(startTime), new Date(endTime))
          )
        )
    );

    if (conflictingBlocks.length > 0) {
      return NextResponse.json(
        { success: false, error: timeBlockConflictMessage(conflictingBlocks[0]) },
        { status: 409 }
      );
    }

    // Validate promo code if provided. Kwote rabatu liczy serwer z promocji
    // zawezonej do salonu wizyty; discountAmount z zadania jest ignorowany
    // (P1: klient mogl sam ustawic rabat, ktory obniza punkty lojalnosciowe
    // i statystyki przychodu).
    let validatedPromoCodeId: string | null = null;
    let validatedDiscountAmount: string | null = null;

    if (promoCodeId) {
      // Verify the promo code exists, is valid and belongs to this salon
      // Tylko pola, których używa walidacja kodu i wyliczenie rabatu.
      const [promoCode] = await salonDb.raw((tx) =>
        tx
          .select({
            promoCode: {
              id: promoCodes.id,
              salonId: promoCodes.salonId,
              expiresAt: promoCodes.expiresAt,
              usageLimit: promoCodes.usageLimit,
              usedCount: promoCodes.usedCount,
            },
            promotion: {
              salonId: promotions.salonId,
              type: promotions.type,
              value: promotions.value,
              isActive: promotions.isActive,
              startDate: promotions.startDate,
              endDate: promotions.endDate,
              conditionsJson: promotions.conditionsJson,
            },
          })
          .from(promoCodes)
          .leftJoin(promotions, eq(promoCodes.promotionId, promotions.id))
          .where(and(eq(promoCodes.id, promoCodeId), eq(promoCodes.salonId, salonId)))
          .limit(1)
      );

      // Kod (lub promocja) innego salonu traktujemy jak nieistniejacy —
      // nie zdradzamy, ze taki identyfikator istnieje gdzie indziej.
      if (
        !promoCode ||
        promoCode.promoCode.salonId !== salonId ||
        (promoCode.promotion && promoCode.promotion.salonId !== salonId)
      ) {
        return NextResponse.json(
          { success: false, error: "Nieprawidłowy kod promocyjny" },
          { status: 400 }
        );
      }

      const now = new Date();
      const pc = promoCode.promoCode;

      // Check expiry
      if (pc.expiresAt && new Date(pc.expiresAt) < now) {
        return NextResponse.json(
          { success: false, error: "Kod promocyjny wygasł" },
          { status: 400 }
        );
      }

      // Check usage limit
      if (pc.usageLimit != null && pc.usedCount != null && pc.usedCount >= pc.usageLimit) {
        return NextResponse.json(
          { success: false, error: "Limit użycia kodu promocyjnego został wyczerpany" },
          { status: 400 }
        );
      }

      // Check linked promotion: active, within its dates, applicable to the service
      if (promoCode.promotion) {
        const rejection = checkPromotionApplicable(promoCode.promotion, serviceId ?? "", now);
        if (rejection) {
          const messages: Record<PromotionRejection, string> = {
            type_frozen: "Promocja powiązana z kodem jest obecnie niedostępna",
            inactive: "Promocja powiązana z kodem jest nieaktywna",
            not_started: "Promocja powiązana z kodem jeszcze się nie rozpoczęła",
            ended: "Promocja powiązana z kodem już się zakończyła",
            service_not_applicable: "Kod promocyjny nie dotyczy wybranej usługi",
          };
          return NextResponse.json(
            { success: false, error: messages[rejection] },
            { status: 400 }
          );
        }
      }

      // Rabat liczymy od ceny uslugi z tego salonu — bez uslugi nie ma od czego.
      if (!serviceId) {
        return NextResponse.json(
          { success: false, error: "Kod promocyjny wymaga wybranej usługi" },
          { status: 400 }
        );
      }
      const [service] = await salonDb.raw((tx) =>
        tx
          .select({ basePrice: services.basePrice })
          .from(services)
          .where(and(eq(services.id, serviceId), eq(services.salonId, salonId)))
          .limit(1)
      );
      if (!service) {
        return NextResponse.json(
          { success: false, error: "Nieprawidłowa usługa dla tego salonu" },
          { status: 400 }
        );
      }

      const discount = promoCode.promotion
        ? computePromoDiscount(service.basePrice, promoCode.promotion)
        : 0;

      validatedPromoCodeId = pc.id;
      validatedDiscountAmount = discount > 0 ? discount.toFixed(2) : null;
    }

    logger.info(`[Appointments API] Creating appointment for employee ${employeeId}, bookedBy: ${bookedByUserId}, promoCode: ${validatedPromoCodeId}`);
    // Sposób B linku „Twoja wizyta”: rezerwacja online (nie panel) dostaje
    // jeden token w tej samej transakcji, w punkcie zapisu — błąd wydania nie
    // cofa rezerwacji. Flaga wyłączona: zero zapytań, odpowiedź bez zmian.
    let visitLink = null as BookingVisitLink;
    const [newAppointment] = await salonDb.raw(async (tx) => {
      const rows = await tx
        .insert(appointments)
        .values({
          salonId: booking.salonId,
          clientId,
          employeeId,
          serviceId: booking.serviceId,
          variantId: booking.variantId,
          bookedByUserId,
          startTime: booking.startTime,
          endTime: booking.endTime,
          notes: notes || null,
          depositAmount: null,
          promoCodeId: validatedPromoCodeId,
          discountAmount: validatedDiscountAmount,
          guestName: guestName ?? null,
          guestPhone: guestPhone ?? null,
          guestEmail: guestEmail ?? null,
          // Źródło tylko przy rezerwacji online (gość, klientka portalu); wizyta
          // z panelu nie ma źródła, nawet gdy żądanie je niesie. Wartość już
          // z zamkniętej listy (schemat żądania), CHECK w bazie pilnuje tego samego.
          bookingSource: isStaff ? null : (requestedBookingSource ?? null),
          status: "scheduled",
        })
        .returning(CREATED_APPOINTMENT_COLUMNS);
      if (rows[0] && !isStaff) {
        visitLink = await issueBookingVisitLinkInTx(tx, { salonId, appointmentId: rows[0].id });
      }
      return rows;
    });
    if (visitLink?.tokenId && newAppointment) {
      logVisitLinkEvent("issued_booking", { appointmentId: newAppointment.id, salonId, tokenId: visitLink.tokenId });
    }

    // Increment promo code usage count
    if (validatedPromoCodeId) {
      const promoCodeToCount = validatedPromoCodeId;
      await salonDb.raw((tx) =>
        tx
          .update(promoCodes)
          .set({ usedCount: sql`COALESCE(${promoCodes.usedCount}, 0) + 1` })
          .where(and(eq(promoCodes.id, promoCodeToCount), eq(promoCodes.salonId, salonId)))
      );
      logger.info(`[Appointments API] Incremented usage count for promo code ${validatedPromoCodeId}`);
    }

    logger.info(`[Appointments API] Created appointment with id: ${newAppointment?.id}`);

    // Zgoda na wiadomości o wolnych terminach (pole przy rezerwacji online,
    // rejestr zgód za flagą). Tylko rezerwacja spoza panelu i tylko zaznaczone
    // pole. Przed SMS-em potwierdzenia: zgoda gościa jest niepotwierdzona,
    // a link potwierdzenia jedzie w tym SMS-ie na podany numer. Best-effort jak
    // SMS: błąd zapisu zgody nie cofa rezerwacji. Odpowiedź nie niesie nic
    // z karty klienta, do której trafiła zgoda, ani tokenu potwierdzenia.
    let pendingConsentConfirm: { consentId: string; url: string | null } | null = null;
    if (newAppointment && !isStaff && slotOffersConsent === true && isConsentRegistryOn()) {
      const contact = bookingConsentContact(session?.user ?? null, guestName, guestPhone);
      // Bez informacji salonu o danych pole zgody się nie pokazuje (W3), więc i zapisu nie ma:
      // treść okienka.zgoda.v1 zawiera odnośnik do klauzuli salonu. Żądanie z polem mimo to
      // (stara strona, ręczne żądanie) nie zostawia w rejestrze wersji v1 bez tej treści.
      const noticeUrl = contact
        ? await readSalonPrivacyNoticeUrl(salonId).catch((noticeError: unknown) => {
            logger.warn("[Appointments API] Salon privacy notice read failed", { salonId, ...toErrorIdentity(noticeError) });
            return null;
          })
        : null;
      if (contact && !noticeUrl) {
        logger.info("[Appointments API] Slot offers consent skipped: salon has no privacy notice", { salonId });
      } else if (contact) {
        try {
          const consent = await recordBookingSlotOffersConsent(salonId, contact, newAppointment.id);
          pendingConsentConfirm = consent.smsConfirm
            ? { consentId: consent.smsConfirm.consentId, url: consentConfirmUrl(consent.smsConfirm.token) }
            : null;
          logger.info("[Appointments API] Slot offers consent recorded", {
            appointmentId: newAppointment.id,
            salonId,
            channels: consent.channels,
            createdCard: consent.createdCard,
            created: consent.created,
            pendingConfirmation: consent.pendingConfirmation,
          });
        } catch (consentError) {
          logger.warn("[Appointments API] Slot offers consent failed", {
            appointmentId: newAppointment.id,
            ...toErrorIdentity(consentError),
          });
        }
      } else {
        // Zalogowany klient bez zweryfikowanego e-maila: nie ma adresu, do którego zgoda by się odnosiła.
        logger.info("[Appointments API] Slot offers consent skipped: no verified contact", { salonId });
      }
    }

    // Pomiar kreatora (spec 1.1, 7.3): pierwsza rezerwacja online salonu, po
    // zatwierdzeniu transakcji, salon z zapisanej wizyty. Tylko rezerwacja spoza
    // panelu. recordFirstOnlineBooking nie rzuca — błąd pomiaru nie zmienia odpowiedzi.
    if (newAppointment && !isStaff) {
      await recordFirstOnlineBooking(newAppointment.salonId);
    }

    // Potwierdzenie SMS — ta trasa tworzy wylacznie wizyty bez zadatku (zadatek:
    // /api/deposits/create-session, SMS wysyla confirmDepositPayment() po oplaceniu).
    // Best-effort: blad wysylki nie moze wywrocic utworzonej rezerwacji.
    let consentLinkSent = false;
    if (newAppointment) {
      try {
        // RLS: salons ma politykę tenant_self (id = app.current_salon_id,
        // drizzle/0010), więc wiersz salonu wizyty jest widoczny pod forSalon.
        const createdId = newAppointment.id;
        const [details] = await salonDb.raw((tx) =>
          tx
            .select({
              clientFirstName: clients.firstName,
              clientPhone: clients.phone,
              serviceName: services.name,
              employeeFirstName: employees.firstName,
              employeeLastName: employees.lastName,
              salonName: salons.name,
            })
            .from(appointments)
            .leftJoin(clients, eq(appointments.clientId, clients.id))
            .leftJoin(services, eq(appointments.serviceId, services.id))
            .innerJoin(employees, eq(appointments.employeeId, employees.id))
            .innerJoin(salons, eq(appointments.salonId, salons.id))
            .where(and(eq(appointments.id, createdId), eq(appointments.salonId, salonId)))
            .limit(1)
        );

        const phone = details?.clientPhone || guestPhone || null;
        if (details && phone) {
          const consentUrl = pendingConsentConfirm?.url ?? null;
          const smsResult = await sendBookingConfirmationSms({
            clientPhone: phone,
            clientName: details.clientFirstName || guestName || "Kliencie",
            serviceName: details.serviceName || "wizyta",
            employeeName: `${details.employeeFirstName} ${details.employeeLastName}`,
            appointmentDate: new Date(startTime),
            salonName: details.salonName,
            salonId,
            ...(newAppointment.clientId ? { clientId: newAppointment.clientId } : {}),
            consentConfirmUrl: consentUrl,
          });
          consentLinkSent = consentUrl !== null && smsResult.success;
        }
      } catch (smsError) {
        // Bez treści błędu: niesie numer i dane gościa.
        logger.warn("[Appointments API] Booking confirmation SMS failed", {
          appointmentId: newAppointment.id,
          ...toErrorIdentity(smsError),
        });
      }
    }

    // Link potwierdzenia nie dotarł na numer zgody (brak wysyłki przez dostawcę,
    // numer testowy, błąd dostawcy, adres niezdatny do SMS-a): token unieważniony,
    // żeby nie istniał link, którego właściciel numeru nie dostał. Zgoda zostaje
    // niepotwierdzona i wygasa; na prośbę klienta salon zapisuje ją sam.
    if (pendingConsentConfirm && !consentLinkSent) {
      try {
        await revokeConsentConfirmTokens(salonId, [pendingConsentConfirm.consentId]);
      } catch (revokeError) {
        // Surowy token i tak nigdzie nie został zapisany (w bazie tylko skrót).
        logger.warn("[Appointments API] Consent confirm token revoke failed", {
          appointmentId: newAppointment?.id,
          ...toErrorIdentity(revokeError),
        });
      }
    }

    return NextResponse.json({
      success: true,
      data: newAppointment,
      ...(visitLink ? { visitLink: visitLink.url } : {}),
    }, { status: 201 });
  } catch (error) {
    // #171: równoległy zapis zajął termin między sprawdzeniem a INSERT —
    // EXCLUDE w bazie odrzucił drugi (23P01) albo zakleszczenie przy jego
    // sprawdzaniu (40P01); dla klienta to ta sama kolizja.
    if (isAppointmentSlotTaken(error)) {
      return NextResponse.json(
        { success: false, error: "Termin koliduje z istniejącą wizytą. Wybierz inną godzinę" },
        { status: 409 }
      );
    }
    // Tylko nazwa i kod błędu: treść błędu zapytania niesie parametry
    // (publiczna rezerwacja — dane gościa).
    logger.error("[Appointments API] Database error", { ...toErrorIdentity(error), code: dbErrorCode(error) });
    return NextResponse.json(
      { success: false, error: "Failed to create appointment" },
      { status: 500 }
    );
  }
}
