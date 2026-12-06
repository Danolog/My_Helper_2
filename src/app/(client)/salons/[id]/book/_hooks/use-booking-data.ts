import { useState, useEffect, useCallback, useRef } from "react";
import { useParams } from "next/navigation";
import { toast } from "sonner";
import { mutationFetch } from "@/lib/api-client";
import { useSession } from "@/lib/auth-client";
import { bookingSourceFromSearch } from "@/lib/booking-source";
import { DEFAULT_DEPOSIT_PERCENTAGE } from "@/lib/constants";
import { DEMO_SALON_CODE } from "@/lib/demo-salon";
import { isBlikDepositFlow, isDepositEnabled, isPromotionTypeFrozen } from "@/lib/features";
import { dayKeyInSalonZone } from "@/lib/salon-clock";
import {
  hasSlotRequestPassed,
  isRequestedTimeFree,
  slotRequestFromSearch,
  slotRequestMissReason,
  type SlotRequest,
} from "@/lib/slot-announcements/slot-link";
import { buildDepositBody, isDepositNotApplicable } from "../_lib/deposit-body";
import type {
  SalonDetail,
  AssignedEmployee,
  AvailableSlotsData,
  BlikInstructions,
  ClientDepositSettings,
  HappyHoursPromo,
  FirstVisitPromo,
  ActivePromoType,
  UseBookingDataReturn,
  RequestedSlotIssue,
} from "../_types";
import { toBookingVisitLink, type BookingVisitLinkState } from "../_types";

// ---------------------------------------------------------------------------
// Zadatek BLIK na telefon salonu
// ---------------------------------------------------------------------------

/** Kod 409 trasy blik-booking, gdy salon nie ma numeru BLIK. */
const DEPOSIT_BLIK_NOT_CONFIGURED_CODE = "DEPOSIT_BLIK_NOT_CONFIGURED";
const BLIK_BOOKING_FAILED_MESSAGE = "Nie udało się zarezerwować wizyty z zadatkiem";

const SLOT_TAKEN_MESSAGE = "Wybrany termin jest już zajęty. Wybierz inny termin.";

/**
 * Komunikat dla 409 z rezerwacji. Salon demonstracyjny (`DEMO_SALON`) nie
 * przyjmuje rezerwacji online i podaje to w komunikacie; każde inne 409 to
 * zajęty termin.
 */
function conflictMessage(json: { code?: unknown; error?: unknown }): string {
  if (json.code === DEMO_SALON_CODE && isNonEmptyString(json.error)) return json.error;
  return SLOT_TAKEN_MESSAGE;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Dane przelewu z `data` odpowiedzi 201 albo null, gdy ksztalt sie nie zgadza.
 * Kwota to liczba z serwera — nigdy kwota policzona w portalu.
 */
function toBlikInstructions(data: unknown): BlikInstructions | null {
  if (typeof data !== "object" || data === null) return null;
  const { appointmentId, startTime, endTime, depositAmount, blik } = data as Record<string, unknown>;
  if (typeof blik !== "object" || blik === null) return null;
  const { phone, recipient, title } = blik as Record<string, unknown>;

  if (
    !isNonEmptyString(appointmentId) ||
    !isNonEmptyString(startTime) ||
    !isNonEmptyString(endTime) ||
    typeof depositAmount !== "number" ||
    !Number.isFinite(depositAmount) ||
    depositAmount <= 0 ||
    !isNonEmptyString(phone) ||
    !isNonEmptyString(recipient) ||
    !isNonEmptyString(title)
  ) {
    return null;
  }

  return { appointmentId, startTime, endTime, depositAmount, phone, recipient, title };
}

/** Pole `bookingSource` żądania rezerwacji z adresu strony albo nic. */
function withSourceFromLocation(): { bookingSource?: string } {
  if (typeof window === "undefined") return {};
  const source = bookingSourceFromSearch(window.location.search);
  return source ? { bookingSource: source } : {};
}

/** Termin z adresu strony (`?termin=` z linku okienka) albo null. */
function slotRequestFromLocation(): SlotRequest | null {
  if (typeof window === "undefined") return null;
  return slotRequestFromSearch(window.location.search);
}

/** Które części terminu z linku zostały już zaznaczone (każda tylko raz). */
interface SlotRequestProgress {
  service: boolean;
  employee: boolean;
  date: boolean;
  time: boolean;
  /** Termin już minął: zamiast jego dnia zaznaczamy dziś, godziny nie zaznaczamy. */
  passed: boolean;
}

const FRESH_SLOT_REQUEST: SlotRequestProgress = {
  service: false,
  employee: false,
  date: false,
  time: false,
  passed: false,
};

// ---------------------------------------------------------------------------
// Hook — useBookingData
// ---------------------------------------------------------------------------

export function useBookingData(): UseBookingDataReturn {
  const params = useParams();
  const salonId = params.id as string;
  const { data: session } = useSession();

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  // Salon data
  const [salon, setSalon] = useState<SalonDetail | null>(null);
  const [loadingSalon, setLoadingSalon] = useState(true);

  // Step 1: Service selection
  const [selectedServiceId, setSelectedServiceId] = useState<string>("");
  const [expandedServices, setExpandedServices] = useState<Set<string>>(new Set());

  // Step 2: Variant selection (only if service has variants)
  const [selectedVariantId, setSelectedVariantId] = useState<string>("");

  // Step 3: Employee selection
  const [assignedEmployees, setAssignedEmployees] = useState<AssignedEmployee[]>([]);
  const [loadingEmployees, setLoadingEmployees] = useState(false);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>("");

  // Step 4: Date & time
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [slotsData, setSlotsData] = useState<AvailableSlotsData | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedTimeSlot, setSelectedTimeSlot] = useState<string>("");

  // Booking state
  const [isBooking, setIsBooking] = useState(false);
  const [bookingSuccess, setBookingSuccess] = useState(false);

  // Deposit payment state
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<string>("stripe");
  const [blikPhoneNumber, setBlikPhoneNumber] = useState<string>("");
  const [blikPhoneError, setBlikPhoneError] = useState<string>("");
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const [_depositPaymentId, setDepositPaymentId] = useState<string>("");
  const [_depositSessionId, setDepositSessionId] = useState<string>("");
  // Dane przelewu BLIK na telefon salonu — tylko z odpowiedzi 201 serwera
  const [blikInstructions, setBlikInstructions] = useState<BlikInstructions | null>(null);
  // Link „Twoja wizyta” z odpowiedzi 201 (tylko przy włączonej fladze na serwerze).
  const [visitLink, setVisitLink] = useState<BookingVisitLinkState | null>(null);

  // Guest booking info (when not logged in)
  const [guestName, setGuestName] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  // Zgoda na wiadomości o wolnych terminach (rejestr zgód): domyślnie niezaznaczona,
  // wysyłana tylko zaznaczona i tylko przy włączonej fladze na serwerze.
  const [slotOffersConsent, setSlotOffersConsent] = useState(false);

  // Client-specific deposit settings (fetched from salon's client record)
  const [clientDepositSettings, setClientDepositSettings] =
    useState<ClientDepositSettings | null>(null);

  // Promotion state
  const [happyHoursPromo, setHappyHoursPromo] = useState<HappyHoursPromo | null>(null);

  // Termin wskazany linkiem okienka albo paskiem „Wolne dziś i jutro”.
  // Odczyt adresu w inicjalizatorze: na serwerze i przy hydratacji strona
  // pokazuje ładowanie salonu, więc stan nie zmienia pierwszego widoku.
  const [requestedSlot, setRequestedSlot] = useState<SlotRequest | null>(slotRequestFromLocation);
  const [requestedSlotIssue, setRequestedSlotIssue] = useState<RequestedSlotIssue | null>(null);
  const slotRequestProgress = useRef<SlotRequestProgress>({ ...FRESH_SLOT_REQUEST });

  // Step card refs for auto-scroll on progressive disclosure
  const variantStepRef = useRef<HTMLDivElement>(null);
  const employeeStepRef = useRef<HTMLDivElement>(null);
  const dateStepRef = useRef<HTMLDivElement>(null);
  const summaryStepRef = useRef<HTMLDivElement>(null);

  // -------------------------------------------------------------------------
  // Derived values
  // -------------------------------------------------------------------------

  const selectedService = salon?.services.find((s) => s.id === selectedServiceId) ?? null;
  const selectedVariant =
    selectedService?.variants.find((v) => v.id === selectedVariantId) ?? null;

  const hasVariants = (selectedService?.variants.length ?? 0) > 0;

  // Effective price and duration accounting for variant modifiers
  const baseEffectivePrice = selectedService
    ? parseFloat(selectedService.basePrice) +
      (selectedVariant?.priceModifier ? parseFloat(selectedVariant.priceModifier) : 0)
    : 0;

  // Apply happy hours discount if applicable
  const happyHoursDiscountAmount =
    happyHoursPromo?.eligible && happyHoursPromo.discountPercent
      ? Math.round(baseEffectivePrice * happyHoursPromo.discountPercent) / 100
      : 0;

  // Rabat pierwszej wizyty nie jest juz sprawdzany po stronie klienta:
  // wymagal wyslania e-maila w URL (dane osobowe w logach zadan), a typ
  // first_visit jest zamrozony (FROZEN_PROMOTION_TYPES; trasa
  // check-first-visit odpowiada 404, aneks B2).
  // Pola zostaja w kontrakcie hooka jako stale, zeby nie ruszac UI.
  const firstVisitPromo: FirstVisitPromo | null = null;
  const firstVisitDiscountAmount = 0;

  const bestDiscountAmount = happyHoursDiscountAmount;
  const activePromoType: ActivePromoType = bestDiscountAmount === 0 ? "none" : "happy_hours";
  const effectivePrice = baseEffectivePrice - bestDiscountAmount;

  const effectiveDuration = selectedService
    ? selectedService.baseDuration + (selectedVariant?.durationModifier ?? 0)
    : 0;

  // Zadatek wyłączony (isDepositEnabled): portal nie liczy zadatku i nie
  // pokazuje kroku zadatku, nawet gdy dane salonu niosą stare flagi.
  // Flagę czytamy przy każdym renderze, bez kopii.
  const depositsEnabled = isDepositEnabled();

  // Deposit calculation - client-level settings override service-level
  const serviceDepositRequired = depositsEnabled && (selectedService?.depositRequired ?? false);
  const serviceDepositPercentage =
    selectedService?.depositPercentage ?? DEFAULT_DEPOSIT_PERCENTAGE;

  // Client deposit settings take priority over service settings
  const clientRequiresDeposit = depositsEnabled && (clientDepositSettings?.requireDeposit ?? false);
  const clientDepositType = clientDepositSettings?.depositType ?? "percentage";
  const clientDepositValue = clientDepositSettings?.depositValue
    ? parseFloat(clientDepositSettings.depositValue)
    : 0;

  // Deposit is required if either the service or the client requires it
  const depositRequired = serviceDepositRequired || clientRequiresDeposit;

  // Calculate deposit amount based on source (client settings have priority)
  let depositAmount = 0;
  let depositPercentage = serviceDepositPercentage;

  if (clientRequiresDeposit && clientDepositValue > 0) {
    if (clientDepositType === "fixed") {
      depositAmount = clientDepositValue;
      depositPercentage = 0; // Not percentage-based
    } else {
      depositPercentage = clientDepositValue;
      depositAmount = Math.ceil(effectivePrice * (clientDepositValue / 100));
    }
  } else if (serviceDepositRequired) {
    depositPercentage = serviceDepositPercentage;
    depositAmount = Math.ceil(effectivePrice * (serviceDepositPercentage / 100));
  }

  // Whether variant step is required and satisfied
  const variantStepRequired = hasVariants;
  const variantStepSatisfied = !variantStepRequired || selectedVariantId !== "";

  // Determine which step is currently active for progressive disclosure
  const canShowVariantStep = selectedServiceId !== "" && hasVariants;
  const canShowEmployeeStep = selectedServiceId !== "" && variantStepSatisfied;
  const canShowDateStep = canShowEmployeeStep && selectedEmployeeId !== "";
  const canShowSummaryStep =
    canShowDateStep && selectedDate !== "" && selectedTimeSlot !== "";

  // -------------------------------------------------------------------------
  // Data fetching
  // -------------------------------------------------------------------------

  const fetchSalon = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`/api/salons/${salonId}`, signal ? { signal } : {});
        const json = await res.json();
        if (json.success) {
          setSalon(json.data);
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      } finally {
        setLoadingSalon(false);
      }
    },
    [salonId],
  );

  useEffect(() => {
    const abortController = new AbortController();
    fetchSalon(abortController.signal);
    return () => abortController.abort();
  }, [fetchSalon]);

  // Handle the return from Stripe Checkout (?deposit=success|cancelled).
  // Uses window.location instead of useSearchParams to avoid requiring a
  // Suspense boundary for this client page.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const searchParams = new URLSearchParams(window.location.search);
    const depositResult = searchParams.get("deposit");
    if (!depositResult) return;

    if (depositResult === "success") {
      toast.success(
        "Zadatek opłacony! Wizyta została potwierdzona. Szczegóły wyślemy SMS-em.",
        { duration: 8000 },
      );
    } else if (depositResult === "cancelled") {
      toast.warning(
        "Płatność zadatku została anulowana. Rezerwacja nie jest potwierdzona — spróbuj ponownie.",
        { duration: 8000 },
      );
    }

    // Remove the query param so a refresh doesn't repeat the toast
    const url = new URL(window.location.href);
    url.searchParams.delete("deposit");
    window.history.replaceState({}, "", url.toString());
  }, []);

  // Fetch client-specific deposit settings when session and salon are available
  // (bez zapytania, gdy zadatek jest wyłączony — wynik i tak nie jest używany)
  useEffect(() => {
    if (!depositsEnabled || !session?.user?.email || !salonId) return;

    const abortController = new AbortController();

    async function fetchClientDepositSettings() {
      try {
        const res = await fetch(
          `/api/clients/deposit-settings?salonId=${salonId}`,
          { signal: abortController.signal },
        );
        const json = await res.json();
        if (json.success) {
          setClientDepositSettings(json.data);
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }
    fetchClientDepositSettings();

    return () => abortController.abort();
  }, [depositsEnabled, session?.user?.email, salonId]);

  const fetchAssignedEmployees = useCallback(
    async (serviceId: string, signal?: AbortSignal) => {
      if (!serviceId || !salonId) {
        setAssignedEmployees([]);
        return;
      }
      setLoadingEmployees(true);
      try {
        const res = await fetch(
          `/api/salons/${salonId}/services/${serviceId}`,
          signal ? { signal } : {},
        );
        const json = await res.json();
        if (json.success && json.data.employees) {
          const emps: AssignedEmployee[] = json.data.employees.map(
            (emp: {
              id: string;
              firstName: string;
              lastName: string;
              role: string;
              color: string | null;
            }) => ({
              id: emp.id,
              firstName: emp.firstName,
              lastName: emp.lastName,
              role: emp.role,
              isActive: true,
              color: emp.color,
            }),
          );
          setAssignedEmployees(emps);
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      } finally {
        setLoadingEmployees(false);
      }
    },
    [salonId],
  );

  const fetchAvailableSlots = useCallback(
    async (employeeId: string, date: string, duration: number, signal?: AbortSignal) => {
      // Bez salonu z adresu nie pytamy o terminy — trasa bedzie je liczyc
      // w obrebie salonu.
      if (!salonId || !employeeId || !date || !duration) {
        setSlotsData(null);
        return;
      }
      setLoadingSlots(true);
      setSelectedTimeSlot("");
      try {
        const res = await fetch(
          `/api/available-slots?salonId=${encodeURIComponent(salonId)}&employeeId=${employeeId}&date=${date}&duration=${duration}`,
          signal ? { signal } : {},
        );
        const json = await res.json();
        if (json.success) {
          setSlotsData(json.data);
        } else {
          toast.error(json.error || "Nie udało się załadować dostępnych terminów");
          setSlotsData(null);
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        toast.error("Błąd pobierania dostępnych terminów");
        setSlotsData(null);
      } finally {
        setLoadingSlots(false);
      }
    },
    [salonId],
  );

  // Auto-fetch slots when employee, date or effective duration changes
  useEffect(() => {
    if (selectedEmployeeId && selectedDate && effectiveDuration > 0) {
      const abortController = new AbortController();
      fetchAvailableSlots(
        selectedEmployeeId,
        selectedDate,
        effectiveDuration,
        abortController.signal,
      );
      return () => abortController.abort();
    }

    setSlotsData(null);
    setSelectedTimeSlot("");
    return undefined;
  }, [selectedEmployeeId, selectedDate, effectiveDuration, fetchAvailableSlots]);

  // Check happy hours promotion when time slot is selected. Happy hours sa
  // zamrozone (FROZEN_PROMOTION_TYPES) — bez zapytania, cena pelna; zadatek
  // liczony przez serwer tez nie daje rabatu (src/lib/deposit-calculation.ts).
  useEffect(() => {
    if (
      isPromotionTypeFrozen("happy_hours") ||
      !selectedDate ||
      !selectedTimeSlot ||
      !salonId
    ) {
      setHappyHoursPromo(null);
      return;
    }

    const abortController = new AbortController();

    async function checkHappyHours() {
      try {
        const res = await fetch(
          `/api/promotions/check-happy-hours?salonId=${salonId}&date=${selectedDate}&time=${selectedTimeSlot}`,
          { signal: abortController.signal },
        );
        const json = await res.json();
        if (json.success) {
          setHappyHoursPromo(json.data);
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        setHappyHoursPromo(null);
      }
    }
    checkHappyHours();

    return () => abortController.abort();
  }, [selectedDate, selectedTimeSlot, salonId]);

  // -------------------------------------------------------------------------
  // Auto-scroll to next step when a selection is made
  // -------------------------------------------------------------------------

  useEffect(() => {
    if (!selectedServiceId) return;
    const service = salon?.services.find((s) => s.id === selectedServiceId);
    if (!service) return;

    const hasServiceVariants = service.variants.length > 0;
    const targetRef = hasServiceVariants ? variantStepRef : employeeStepRef;
    const timer = setTimeout(() => {
      targetRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 100);
    return () => clearTimeout(timer);
  }, [selectedServiceId, salon?.services]);

  useEffect(() => {
    if (!selectedVariantId) return;
    const timer = setTimeout(() => {
      employeeStepRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 100);
    return () => clearTimeout(timer);
  }, [selectedVariantId]);

  useEffect(() => {
    if (!selectedEmployeeId) return;
    const timer = setTimeout(() => {
      dateStepRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 100);
    return () => clearTimeout(timer);
  }, [selectedEmployeeId]);

  useEffect(() => {
    if (!selectedTimeSlot) return;
    const timer = setTimeout(() => {
      summaryStepRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 100);
    return () => clearTimeout(timer);
  }, [selectedTimeSlot]);

  // -------------------------------------------------------------------------
  // Handlers
  // -------------------------------------------------------------------------

  function handleServiceSelect(serviceId: string) {
    setSelectedServiceId(serviceId);
    setSelectedVariantId("");
    setSelectedEmployeeId("");
    setSelectedDate("");
    setSelectedTimeSlot("");
    setSlotsData(null);
    setAssignedEmployees([]);

    const service = salon?.services.find((s) => s.id === serviceId);
    if (service && service.variants.length === 0) {
      fetchAssignedEmployees(serviceId);
    }
  }

  function handleVariantSelect(variantId: string) {
    setSelectedVariantId(variantId);
    setSelectedEmployeeId("");
    setSelectedDate("");
    setSelectedTimeSlot("");
    setSlotsData(null);

    if (selectedServiceId) {
      fetchAssignedEmployees(selectedServiceId);
    }
  }

  function handleEmployeeSelect(empId: string) {
    setSelectedEmployeeId(empId);
    setSelectedDate("");
    setSelectedTimeSlot("");
    setSlotsData(null);
  }

  function handleDateChange(newDate: string) {
    setSelectedDate(newDate);
    setSelectedTimeSlot("");
  }

  function navigateDate(direction: number) {
    const current = selectedDate ? new Date(selectedDate) : new Date();
    current.setDate(current.getDate() + direction);
    const yyyy = current.getFullYear();
    const mm = String(current.getMonth() + 1).padStart(2, "0");
    const dd = String(current.getDate()).padStart(2, "0");
    handleDateChange(`${yyyy}-${mm}-${dd}`);
  }

  function handleBackToService() {
    setSelectedServiceId("");
    setSelectedVariantId("");
    setSelectedEmployeeId("");
    setSelectedDate("");
    setSelectedTimeSlot("");
    setSlotsData(null);
    setAssignedEmployees([]);
  }

  function handleBackToEmployee() {
    setSelectedEmployeeId("");
    setSelectedDate("");
    setSelectedTimeSlot("");
    setSlotsData(null);
  }

  function handleBackToDateTime() {
    setSelectedDate("");
    setSelectedTimeSlot("");
    setSlotsData(null);
  }

  // -------------------------------------------------------------------------
  // Termin z linku okienka / paska „Wolne dziś i jutro”
  // -------------------------------------------------------------------------
  // Części terminu zaznaczamy po kolei, gdy pojawią się dane do nich: usługa (z linku)
  // po wczytaniu salonu, pracownik (z linku) po wczytaniu przypisanych osób,
  // dzień po wyborze pracownika, godzina po wczytaniu wolnych terminów tego
  // dnia. Każdą tylko raz — później klient zmienia wybór sam. Godzina
  // zajęta: komunikat, a wybór godziny pokazuje inne wolne terminy tego dnia.
  // Termin miniony (zegar salonu): komunikat od razu, usługa i pracownik z linku
  // zostają, a zamiast dnia z linku zaznaczamy dziś — zapytanie o dzień
  // przeszły trasa odrzuciłaby błędem.

  useEffect(() => {
    if (!requestedSlot || !hasSlotRequestPassed(requestedSlot, new Date())) return;
    const progress = slotRequestProgress.current;
    progress.passed = true;
    progress.time = true;
    setRequestedSlotIssue({ slot: requestedSlot, reason: "past" });
  }, [requestedSlot]);

  useEffect(() => {
    const progress = slotRequestProgress.current;
    if (!requestedSlot?.serviceId || progress.service || !salon) return;
    progress.service = true;
    if (selectedServiceId) return;
    if (salon.services.some((s) => s.id === requestedSlot.serviceId)) {
      handleServiceSelect(requestedSlot.serviceId);
    }
    // handleServiceSelect jest zwykłą funkcją komponentu — zaznaczenie i tak biegnie raz.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [salon, requestedSlot, selectedServiceId]);

  useEffect(() => {
    const progress = slotRequestProgress.current;
    if (!requestedSlot?.employeeId || progress.employee || selectedEmployeeId) return;
    if (!assignedEmployees.some((e) => e.id === requestedSlot.employeeId)) return;
    progress.employee = true;
    handleEmployeeSelect(requestedSlot.employeeId);
  }, [assignedEmployees, requestedSlot, selectedEmployeeId]);

  useEffect(() => {
    const progress = slotRequestProgress.current;
    if (!requestedSlot || progress.date || !selectedEmployeeId || selectedDate) return;
    progress.date = true;
    handleDateChange(progress.passed ? dayKeyInSalonZone(new Date()) : requestedSlot.date);
  }, [requestedSlot, selectedEmployeeId, selectedDate]);

  useEffect(() => {
    const progress = slotRequestProgress.current;
    if (!requestedSlot || progress.time || loadingSlots) return;
    if (selectedDate !== requestedSlot.date || slotsData?.date !== requestedSlot.date) return;
    progress.time = true;
    if (isRequestedTimeFree(slotsData, requestedSlot)) {
      setSelectedTimeSlot(requestedSlot.time);
      setRequestedSlotIssue(null);
    } else {
      setRequestedSlotIssue({ slot: requestedSlot, reason: slotRequestMissReason(requestedSlot) });
    }
  }, [requestedSlot, selectedDate, slotsData, loadingSlots]);

  /**
   * Godzina z paska na stronie rezerwacji. Przy wybranej usłudze od razu
   * zaznacza pracownika (jeśli wykonuje tę usługę) i dzień; bez usługi termin
   * czeka, aż klient ją wybierze.
   */
  function applySlotRequest(slot: SlotRequest) {
    const progress: SlotRequestProgress = { ...FRESH_SLOT_REQUEST, service: true };
    slotRequestProgress.current = progress;
    setRequestedSlot(slot);
    setRequestedSlotIssue(null);
    // Godzina z paska minęła, gdy strona była otwarta: komunikat ustawia efekt
    // terminu minionego; bieżący wybór dnia zostaje.
    if (!selectedServiceId || hasSlotRequestPassed(slot, new Date())) return;

    const canPickEmployee = slot.employeeId !== null && assignedEmployees.some((e) => e.id === slot.employeeId);
    if (canPickEmployee && slot.employeeId !== selectedEmployeeId) {
      progress.employee = true;
      handleEmployeeSelect(slot.employeeId as string);
      return;
    }
    if (!selectedEmployeeId) return;
    progress.employee = true;
    progress.date = true;
    if (selectedDate !== slot.date) handleDateChange(slot.date);
  }

  function toggleServiceExpanded(serviceId: string) {
    setExpandedServices((prev) => {
      const next = new Set(prev);
      if (next.has(serviceId)) {
        next.delete(serviceId);
      } else {
        next.add(serviceId);
      }
      return next;
    });
  }

  /**
   * Rezerwacja z zadatkiem BLIK na telefon salonu (POST /api/deposits/blik-booking).
   * Dane przelewu (numer, odbiorca, tytul, kwota) bierzemy WYLACZNIE z odpowiedzi
   * 201 — kwote liczy serwer, kwota hooka sluzy mu tylko do porownania.
   * Zwraca true, gdy serwer uznal, ze zadatku nie pobierze (zwykla rezerwacja).
   * Przy bledzie formularz zostaje na miejscu z komunikatem.
   */
  async function bookWithBlikDeposit(
    startTime: Date,
    endTime: Date,
    notesText: string,
  ): Promise<boolean> {
    setIsProcessingPayment(true);
    setBlikInstructions(null);
    try {
      // Ten sam payload co create-session, bez metody platnosci — trasa BLIK
      // jej nie przyjmuje.
      const { paymentMethod, ...blikBody } = buildDepositBody({
        salonId,
        employeeId: selectedEmployeeId,
        serviceId: selectedServiceId,
        variantId: selectedVariantId,
        startTime,
        endTime,
        notes: notesText,
        depositAmount,
        paymentMethod: selectedPaymentMethod,
        isLoggedIn: !!session,
        guestName,
        guestPhone,
        guestEmail,
      });
      void paymentMethod;

      const res = await mutationFetch("/api/deposits/blik-booking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(blikBody),
      });
      const json = await res.json();

      if (json.success) {
        // Wizyta juz istnieje — sukces takze wtedy, gdy danych przelewu nie
        // da sie odczytac; wtedy klient dostaje polecenie kontaktu z salonem.
        const instructions = toBlikInstructions(json.data);
        setBlikInstructions(instructions);
        setVisitLink(toBookingVisitLink(json));
        setBookingSuccess(true);
        if (instructions) {
          toast.success("Wizyta zarezerwowana. Oplac zadatek BLIK-iem wedlug instrukcji.");
        } else {
          toast.warning(
            "Wizyta zarezerwowana, ale nie udało się wyświetlić danych przelewu zadatku. Skontaktuj się z salonem.",
          );
        }
        return false;
      }

      if (isDepositNotApplicable(res.status, json)) return true;

      if (res.status === 409) {
        // Brak numeru BLIK w salonie: serwer podaje w komunikacie telefon
        // salonu. Inne 409 to zajety termin albo niedostepny pracownik.
        toast.error(
          json.code === DEPOSIT_BLIK_NOT_CONFIGURED_CODE
            ? json.error || BLIK_BOOKING_FAILED_MESSAGE
            : json.error || "Wybrany termin jest już zajęty. Wybierz inny termin.",
        );
      } else {
        toast.error(json.error || BLIK_BOOKING_FAILED_MESSAGE);
      }
      return false;
    } catch {
      toast.error("Błąd rezerwacji z zadatkiem");
      return false;
    } finally {
      setIsProcessingPayment(false);
    }
  }

  async function handleBookAppointment() {
    if (
      !selectedService ||
      !selectedEmployeeId ||
      !selectedDate ||
      !selectedTimeSlot
    ) {
      toast.error("Wypelnij wszystkie wymagane pola");
      return;
    }

    if (!session) {
      if (!guestName.trim() || !guestPhone.trim()) {
        toast.error("Podaj imie i numer telefonu");
        return;
      }
    }

    const startTime = new Date(`${selectedDate}T${selectedTimeSlot}:00`);
    const endTime = new Date(startTime.getTime() + effectiveDuration * 60000);
    const variantName = selectedVariant?.name ?? "";
    const notesText = `Rezerwacja online: ${selectedService.name}${variantName ? ` - ${variantName}` : ""}`;

    // #67: create-session odpowiada DEPOSIT_NOT_APPLICABLE, gdy serwer nie
    // pobierze zadatku — wtedy zwykła rezerwacja poniżej, bez błędu.
    let fallBackToStandardBooking = false;

    // If deposit is required, use the deposit flow: BLIK to the salon's phone
    // (no Stripe, no redirect) or online payment, chosen in one place.
    const depositFlow =
      depositRequired && depositAmount > 0
        ? isBlikDepositFlow()
          ? "blik"
          : "online"
        : "none";

    if (depositFlow === "blik") {
      fallBackToStandardBooking = await bookWithBlikDeposit(startTime, endTime, notesText);
      if (!fallBackToStandardBooking) return;
    }

    if (depositFlow === "online") {
      // NOTE: the "Blik P2P" mock (payment request to a phone number) was
      // removed — BLIK is available as a payment method inside Stripe Checkout.

      setIsProcessingPayment(true);
      let redirectingToStripe = false;
      try {
        const depositBody = buildDepositBody({
          salonId,
          employeeId: selectedEmployeeId,
          serviceId: selectedServiceId,
          variantId: selectedVariantId,
          startTime,
          endTime,
          notes: notesText,
          depositAmount,
          paymentMethod: selectedPaymentMethod,
          isLoggedIn: !!session,
          guestName,
          guestPhone,
          guestEmail,
        });

        // Step 1: Create deposit session (which also creates the appointment)
        const sessionRes = await mutationFetch("/api/deposits/create-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(depositBody),
        });

        const sessionJson = await sessionRes.json();
        if (!sessionJson.success && isDepositNotApplicable(sessionRes.status, sessionJson)) {
          fallBackToStandardBooking = true;
        } else if (!sessionJson.success) {
          if (sessionRes.status === 409) {
            toast.error(conflictMessage(sessionJson));
          } else {
            toast.error(
              sessionJson.error || "Nie udało się utworzyć sesji płatności",
            );
          }
          setIsProcessingPayment(false);
          return;
        }

        if (!fallBackToStandardBooking) {
          const {
            depositPaymentId: payId,
            sessionId: sessId,
            paymentUrl,
            simulated,
          } = sessionJson.data;
          setDepositPaymentId(payId);
          setDepositSessionId(sessId);

          // Step 2a: Real Stripe Checkout — redirect the browser to Stripe.
          // Confirmation happens via the signed Stripe webhook; the user comes
          // back to this page with ?deposit=success|cancelled.
          if (!simulated && paymentUrl) {
            redirectingToStripe = true;
            toast.info("Przekierowanie do bezpiecznej płatności...", {
              duration: 3000,
            });
            window.location.href = paymentUrl;
            return;
          }

          // Step 2b: Dev fallback (Stripe not configured) — simulate processing
          toast.info("Przetwarzanie płatności zadatku...", { duration: 2000 });
          await new Promise((resolve) => setTimeout(resolve, 1500));

          // Step 3: Confirm the payment via the dev-only endpoint
          const confirmRes = await mutationFetch("/api/deposits/confirm", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ depositPaymentId: payId, sessionId: sessId }),
          });

          const confirmJson = await confirmRes.json();
          if (confirmJson.success) {
            toast.success("Zadatek oplacony! Wizyta potwierdzona.", {
              duration: 4000,
            });
            setBookingSuccess(true);
          } else {
            toast.error(
              confirmJson.error || "Nie udało się potwierdzić płatności",
            );
          }
        }
      } catch {
        toast.error("Błąd przetwarzania płatności");
      } finally {
        // Keep the processing state while the browser navigates to Stripe
        if (!redirectingToStripe) {
          setIsProcessingPayment(false);
        }
      }
      if (!fallBackToStandardBooking) return;
    }

    // Standard booking without deposit
    setIsBooking(true);
    try {
      const body: Record<string, unknown> = {
        salonId,
        clientId: null,
        employeeId: selectedEmployeeId,
        serviceId: selectedServiceId,
        startTime: startTime.toISOString(),
        endTime: endTime.toISOString(),
        notes: notesText,
        // Źródło rezerwacji z adresu (`?zrodlo=`), czytane w chwili wysłania —
        // nic nie jest zapisywane w przeglądarce. Spoza listy: pole pominięte.
        ...withSourceFromLocation(),
        ...(slotOffersConsent && salon?.consentRegistryOn && salon.slotOffersNoticeUrl ? { slotOffersConsent: true } : {}),
        ...(!session
          ? {
              guestName: guestName.trim(),
              guestPhone: guestPhone.trim(),
              guestEmail: guestEmail.trim() || null,
            }
          : {}),
      };

      if (selectedVariantId) {
        body.variantId = selectedVariantId;
      }

      const res = await mutationFetch("/api/appointments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      const json = await res.json();
      if (json.success) {
        setVisitLink(toBookingVisitLink(json));
        toast.success("Wizyta zarezerwowana pomyślnie!", { duration: 4000 });
        setBookingSuccess(true);
      } else {
        if (res.status === 409) {
          toast.error(conflictMessage(json));
        } else {
          toast.error(json.error || "Nie udało się zarezerwować wizyty");
        }
      }
    } catch {
      toast.error("Błąd rezerwacji wizyty");
    } finally {
      setIsBooking(false);
    }
  }

  function resetBooking() {
    setRequestedSlot(null);
    setRequestedSlotIssue(null);
    setSelectedServiceId("");
    setSelectedVariantId("");
    setSelectedEmployeeId("");
    setSelectedDate("");
    setSelectedTimeSlot("");
    setSlotsData(null);
    setAssignedEmployees([]);
    setExpandedServices(new Set());
    setBookingSuccess(false);
    setSelectedPaymentMethod("stripe");
    setBlikPhoneNumber("");
    setBlikPhoneError("");
    setIsProcessingPayment(false);
    setDepositPaymentId("");
    setDepositSessionId("");
    setBlikInstructions(null);
    setVisitLink(null);
    setHappyHoursPromo(null);
    setGuestName("");
    setGuestPhone("");
    setGuestEmail("");
    setSlotOffersConsent(false);
  }

  // Suppress unused variable warnings for deposit IDs stored for future use
  void _depositPaymentId;
  void _depositSessionId;

  // -------------------------------------------------------------------------
  // Return
  // -------------------------------------------------------------------------

  return {
    // Salon
    salon,
    loadingSalon,

    // Selections
    selectedServiceId,
    selectedVariantId,
    selectedEmployeeId,
    selectedDate,
    selectedTimeSlot,
    expandedServices,

    // Employee data
    assignedEmployees,
    loadingEmployees,

    // Slots data
    slotsData,
    loadingSlots,

    // Booking state
    isBooking,
    bookingSuccess,
    isProcessingPayment,
    blikInstructions,
    visitLink,
    requestedSlotIssue,

    // Payment
    selectedPaymentMethod,
    blikPhoneNumber,
    blikPhoneError,

    // Guest info
    guestName,
    guestPhone,
    guestEmail,
    slotOffersConsent,

    // Promotions
    happyHoursPromo,
    firstVisitPromo,

    // Session
    isLoggedIn: !!session,
    // Pole zgody na wiadomości: gość (zgoda czeka na potwierdzenie numeru) albo konto ze
    // zweryfikowanym e-mailem. Konto bez weryfikacji nie ma kontaktu, do którego zgoda by
    // się odnosiła — serwer nic by nie zapisał, więc pole byłoby mylące.
    canGiveSlotOffersConsent: !session || session.user?.emailVerified === true,

    // Derived values
    derived: {
      selectedService,
      selectedVariant,
      hasVariants,
      baseEffectivePrice,
      effectivePrice,
      effectiveDuration,
      happyHoursDiscountAmount,
      firstVisitDiscountAmount,
      bestDiscountAmount,
      activePromoType,
      depositRequired,
      depositAmount,
      depositPercentage,
      variantStepRequired,
      variantStepSatisfied,
      canShowVariantStep,
      canShowEmployeeStep,
      canShowDateStep,
      canShowSummaryStep,
    },

    // Step card refs
    variantStepRef,
    employeeStepRef,
    dateStepRef,
    summaryStepRef,

    // Handlers
    handleServiceSelect,
    handleVariantSelect,
    handleEmployeeSelect,
    handleDateChange,
    navigateDate,
    handleBackToService,
    handleBackToEmployee,
    handleBackToDateTime,
    toggleServiceExpanded,
    handleBookAppointment,
    resetBooking,
    setSelectedPaymentMethod,
    setBlikPhoneNumber,
    setBlikPhoneError,
    setGuestName,
    setGuestPhone,
    setGuestEmail,
    setSlotOffersConsent,
    setSelectedTimeSlot,
    applySlotRequest,
  };
}
