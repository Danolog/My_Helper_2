"use client";

import { useEffect, useState } from "react";
import { Save, RefreshCw, Building2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";
import { HostedSalonNoticeCard } from "@/components/settings/hosted-salon-notice-card";
import { NoShowAutoBlockCard } from "@/components/settings/no-show-auto-block-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { mutationFetch } from "@/lib/api-client";
import { useSession } from "@/lib/auth-client";
import {
  SALON_PRIVACY_NOTICE_URL_MAX_LENGTH,
  salonPrivacyNoticeUrlError,
} from "@/lib/consents/salon-notice";
import type { HostedSalonNoticePanel } from "@/lib/legal/salon-notice/panel";
import {
  SALON_CITY_INVALID_MESSAGE,
  SALON_CITY_MAX_LENGTH,
  SALON_DISTRICT_INVALID_MESSAGE,
  SALON_DISTRICT_MAX_LENGTH,
  salonCityField,
  salonDistrictField,
} from "@/lib/salon-city";
import {
  SALON_NAME_INVALID_MESSAGE,
  SALON_NAME_MAX_LENGTH,
  isValidSalonName,
} from "@/lib/salon-name";
import { SALON_NIP_INPUT_MAX_LENGTH, SALON_NIP_INVALID_MESSAGE, parseSalonNip } from "@/lib/salon-nip";
import {
  SALON_SELLER_LEGAL_NAME_INVALID_MESSAGE,
  SALON_SELLER_LEGAL_NAME_MAX_LENGTH,
  parseSalonSellerLegalName,
} from "@/lib/salon-seller-legal-name";

interface SalonData {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  city?: string | null;
  district?: string | null;
  industryType: string | null;
  nip?: string | null;
  sellerLegalName?: string | null;
}

const INDUSTRY_TYPES = [
  { value: "hair_salon", label: "Salon fryzjerski" },
  { value: "beauty_salon", label: "Salon kosmetyczny" },
  { value: "nails", label: "Salon paznokci" },
  { value: "barbershop", label: "Barber shop" },
  { value: "spa", label: "SPA & Wellness" },
  { value: "medical", label: "Gabinet medyczny" },
] as const;

/**
 * Stan odczytu adresu klauzuli salonu (GET /api/salon/privacy-notice):
 * `hidden` — 403 (nie właściciel), sekcji nie pokazujemy; `error` — pole
 * zablokowane, a zapis go nie wysyła, żeby nie skasować adresu, którego
 * nie udało się wczytać.
 */
type NoticeLoadState = "loading" | "ready" | "hidden" | "error";

interface PrivacyNoticeResponse {
  success?: boolean;
  data?: { privacyNoticeUrl?: string | null; hosted?: HostedSalonNoticePanel };
}

export default function SalonSettingsPage() {
  const { data: session } = useSession();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [salon, setSalon] = useState<SalonData | null>(null);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [district, setDistrict] = useState("");
  const [industryType, setIndustryType] = useState("");
  const [nip, setNip] = useState("");
  const [legalName, setLegalName] = useState("");
  // Nazwa zapisana w salonie — zapis wysyła pole tylko, gdy wpisana się różni (pusty odczyt nie usuwa).
  const [savedLegalName, setSavedLegalName] = useState("");
  const [noticeLoad, setNoticeLoad] = useState<NoticeLoadState>("loading");
  // Adres zapisany w salonie — zapis wysyła pole tylko, gdy wpisany się różni.
  const [savedNoticeUrl, setSavedNoticeUrl] = useState("");
  const [noticeUrl, setNoticeUrl] = useState("");
  // Informacja przygotowana przez MyHelper (z tej samej odpowiedzi); nigdy nie trafia do noticeUrl.
  const [hostedInitial, setHostedInitial] = useState<HostedSalonNoticePanel | null>(null);
  // Po zapisie danych salonu panel informacji MyHelper czyta stan od nowa (braki mogły zniknąć).
  const [hostedRefreshKey, setHostedRefreshKey] = useState(0);

  useEffect(() => {
    async function fetchSalon() {
      try {
        const res = await fetch("/api/salons/mine");
        const data = await res.json();
        if (data.success && data.salon) {
          setSalon(data.salon);
          setName(data.salon.name || "");
          setPhone(data.salon.phone || "");
          setEmail(data.salon.email || "");
          setAddress(data.salon.address || "");
          setCity(data.salon.city || "");
          setDistrict(data.salon.district || "");
          setIndustryType(data.salon.industryType || "");
          setNip(data.salon.nip || "");
          setLegalName(data.salon.sellerLegalName || "");
          setSavedLegalName(data.salon.sellerLegalName || "");
        }
      } catch {
        toast.error("Nie można załadować danych salonu");
      } finally {
        setLoading(false);
      }
    }

    async function fetchPrivacyNotice() {
      try {
        const res = await fetch("/api/salon/privacy-notice");
        if (res.status === 403) {
          setNoticeLoad("hidden");
          return;
        }
        const data = (await res.json()) as PrivacyNoticeResponse;
        if (!res.ok || !data.success || !data.data || !("privacyNoticeUrl" in data.data)) {
          setNoticeLoad("error");
          return;
        }
        const url = data.data.privacyNoticeUrl ?? "";
        setSavedNoticeUrl(url);
        setNoticeUrl(url);
        setHostedInitial(data.data.hosted ?? null);
        setNoticeLoad("ready");
      } catch {
        setNoticeLoad("error");
      }
    }

    if (session?.user) {
      fetchSalon();
      fetchPrivacyNotice();
    }
  }, [session]);

  const handleSave = async () => {
    if (!salon) return;
    if (!isValidSalonName(name)) {
      toast.error(SALON_NAME_INVALID_MESSAGE);
      return;
    }
    // Ta sama reguła co w API (src/lib/salon-city.ts): błąd od razu, bez wysyłania.
    const parsedCity = salonCityField.safeParse(city);
    if (!parsedCity.success) {
      toast.error(SALON_CITY_INVALID_MESSAGE);
      return;
    }
    const parsedDistrict = salonDistrictField.safeParse(district);
    if (!parsedDistrict.success) {
      toast.error(SALON_DISTRICT_INVALID_MESSAGE);
      return;
    }
    const trimmedLegalName = legalName.trim();
    const legalNameChanged = trimmedLegalName !== savedLegalName;
    if (legalNameChanged && trimmedLegalName !== "" && parseSalonSellerLegalName(trimmedLegalName) === null) {
      toast.error(SALON_SELLER_LEGAL_NAME_INVALID_MESSAGE);
      return;
    }
    const trimmedNip = nip.trim();
    if (trimmedNip !== "" && parseSalonNip(trimmedNip) === null) {
      toast.error(SALON_NIP_INVALID_MESSAGE);
      return;
    }
    const trimmedNoticeUrl = noticeUrl.trim();
    const noticeChanged = noticeLoad === "ready" && trimmedNoticeUrl !== savedNoticeUrl;
    const noticeUrlError = noticeChanged ? salonPrivacyNoticeUrlError(trimmedNoticeUrl) : null;
    if (noticeUrlError) {
      toast.error(noticeUrlError);
      return;
    }

    setSaving(true);
    try {
      const res = await mutationFetch(`/api/salons/${salon.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          phone: phone.trim() || null,
          email: email.trim() || null,
          address: address.trim() || null,
          city: parsedCity.data ?? null,
          district: parsedDistrict.data ?? null,
          industryType: industryType || null,
          nip: trimmedNip || null,
          ...(legalNameChanged ? { sellerLegalName: trimmedLegalName || null } : {}),
          ...(noticeChanged ? { privacyNoticeUrl: trimmedNoticeUrl || null } : {}),
        }),
      });
      const data = await res.json();
      if (data.success) {
        toast.success("Dane salonu zapisane!");
        setSalon(data.data);
        // Serwer zwraca miasto i dzielnicę po normalizacji (np. „Bielsko-Biała”).
        setCity(data.data?.city ?? "");
        setDistrict(data.data?.district ?? "");
        // Serwer zwraca NIP jako 10 cyfr (bez kresek i „PL”).
        setNip(data.data?.nip ?? "");
        if (legalNameChanged) {
          // Serwer zwraca nazwę tylko wtedy, gdy wysłaliśmy pole.
          const storedLegalName: string = data.data?.sellerLegalName ?? "";
          setLegalName(storedLegalName);
          setSavedLegalName(storedLegalName);
        }
        if (noticeChanged) {
          // Serwer zwraca adres po normalizacji (np. z ukośnikiem na końcu).
          const storedUrl: string = data.data?.privacyNoticeUrl ?? "";
          setSavedNoticeUrl(storedUrl);
          setNoticeUrl(storedUrl);
        }
        setHostedRefreshKey((key) => key + 1);
      } else {
        toast.error(
          data.details?.name ?? data.details?.city ?? data.details?.district ?? data.details?.sellerLegalName ?? data.details?.nip ?? data.details?.privacyNoticeUrl ?? data.error ?? "Błąd zapisywania danych"
        );
      }
    } catch {
      toast.error("Błąd zapisywania danych");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="container mx-auto p-6">
        <div className="flex justify-center items-center py-12">
          <RefreshCw className="h-5 w-5 animate-spin text-muted-foreground mr-2" />
          <span className="text-muted-foreground">Ładowanie danych salonu...</span>
        </div>
      </div>
    );
  }

  if (!salon) {
    return (
      <div className="container mx-auto p-6">
        <div className="text-center py-12">
          <Building2 className="h-10 w-10 text-muted-foreground/40 mx-auto mb-3" />
          <p className="text-muted-foreground">Nie znaleziono salonu</p>
          <BackLink {...BACK_TARGETS.settings} className="mt-4" />
        </div>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-6 max-w-2xl">
      {/* Header */}
      <BackLink {...BACK_TARGETS.settings} className="mb-2" />
      <div className="flex items-center gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-bold">Dane salonu</h1>
          <p className="text-muted-foreground">
            Podstawowe informacje o Twoim salonie
          </p>
        </div>
      </div>

      <Card className="mb-6">
        <CardHeader>
          <div className="flex items-center gap-3">
            <Building2 className="h-5 w-5 text-primary" />
            <div>
              <CardTitle className="text-lg">Informacje podstawowe</CardTitle>
              <CardDescription>Nazwa, kontakt i adres salonu</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label htmlFor="salon-name">Nazwa salonu *</Label>
            <Input
              id="salon-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="np. Salon Piękności Anna"
              maxLength={SALON_NAME_MAX_LENGTH}
            />
          </div>

          <div>
            <Label htmlFor="salon-phone">Telefon</Label>
            <Input
              id="salon-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="np. +48 123 456 789"
              maxLength={20}
            />
          </div>

          <div>
            <Label htmlFor="salon-email">Email kontaktowy</Label>
            <Input
              id="salon-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="np. kontakt@salon.pl"
              maxLength={100}
            />
          </div>

          <div>
            <Label htmlFor="salon-address">Adres</Label>
            <Input
              id="salon-address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="np. ul. Kwiatowa 15, 00-001 Warszawa"
              maxLength={200}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="salon-city">Miasto</Label>
              <Input
                id="salon-city"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="np. Szczecin"
                autoComplete="address-level2"
                maxLength={SALON_CITY_MAX_LENGTH}
                aria-describedby="salon-city-help"
              />
              <p id="salon-city-help" className="mt-1 text-sm text-muted-foreground">
                Widoczne na wizytówce salonu.
              </p>
            </div>
            <div>
              <Label htmlFor="salon-district">Dzielnica (opcjonalnie)</Label>
              <Input
                id="salon-district"
                value={district}
                onChange={(e) => setDistrict(e.target.value)}
                placeholder="np. Pogodno"
                autoComplete="address-level3"
                maxLength={SALON_DISTRICT_MAX_LENGTH}
                aria-describedby="salon-district-help"
              />
              <p id="salon-district-help" className="mt-1 text-sm text-muted-foreground">
                Widoczne na wizytówce salonu.
              </p>
            </div>
          </div>

          <div>
            <Label htmlFor="salon-legal-name">Pełna nazwa firmy (jak w CEIDG albo KRS)</Label>
            <Input
              id="salon-legal-name"
              value={legalName}
              onChange={(e) => setLegalName(e.target.value)}
              placeholder="np. Anna Kowalska Studio Ania"
              maxLength={SALON_SELLER_LEGAL_NAME_MAX_LENGTH}
              autoComplete="organization"
              aria-describedby="salon-legal-name-help"
            />
            <p id="salon-legal-name-help" className="mt-1 text-sm text-muted-foreground">
              Jednoosobowa działalność: imię i nazwisko oraz nazwa firmy, jeśli ją masz, np. Anna Kowalska
              Studio Ania. Spółka: nazwa z formą prawną, np. Studio Ania sp. z o.o. Ta nazwa trafia na bony
              i do informacji o danych klientów.
            </p>
          </div>

          <div>
            <Label htmlFor="salon-nip">NIP</Label>
            <Input
              id="salon-nip"
              inputMode="numeric"
              value={nip}
              onChange={(e) => setNip(e.target.value)}
              placeholder="np. 123-456-32-18"
              maxLength={SALON_NIP_INPUT_MAX_LENGTH}
              aria-describedby="salon-nip-help"
            />
            <p id="salon-nip-help" className="mt-1 text-sm text-muted-foreground">
              Potrzebny do bonów podarunkowych: salon jest ich sprzedawcą, a NIP trafia na bon.
            </p>
          </div>

          <div>
            <Label htmlFor="salon-industry">Typ działalności</Label>
            <Select value={industryType} onValueChange={setIndustryType}>
              <SelectTrigger id="salon-industry">
                <SelectValue placeholder="Wybierz typ" />
              </SelectTrigger>
              <SelectContent>
                {INDUSTRY_TYPES.map((type) => (
                  <SelectItem key={type.value} value={type.value}>
                    {type.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {noticeLoad !== "hidden" && (
        <Card className="mb-6">
          <CardHeader>
            <div className="flex items-center gap-3">
              <ShieldCheck className="h-5 w-5 text-primary" />
              <div>
                <CardTitle className="text-lg">Informacja o danych klientów</CardTitle>
                <CardDescription>Klauzula RODO Twojego salonu</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            <Label htmlFor="salon-privacy-notice-url">
              Adres informacji o przetwarzaniu danych (klauzula RODO salonu)
            </Label>
            <Input
              id="salon-privacy-notice-url"
              type="url"
              inputMode="url"
              value={noticeUrl}
              onChange={(e) => setNoticeUrl(e.target.value)}
              placeholder="https://twojsalon.pl/klauzula"
              maxLength={SALON_PRIVACY_NOTICE_URL_MAX_LENGTH}
              disabled={noticeLoad !== "ready"}
              aria-describedby="salon-privacy-notice-url-help"
            />
            <p id="salon-privacy-notice-url-help" className="text-sm text-muted-foreground">
              {noticeLoad === "error"
                ? "Nie udało się wczytać adresu. Odśwież stronę, żeby go zmienić."
                : "Adres musi zaczynać się od https:// i prowadzić do informacji Twojego salonu o przetwarzaniu danych (np. dokumentu opublikowanego w sieci). Osoba rezerwująca zobaczy go przy rezerwacji obok zgody na wiadomości o wolnych terminach, a osoba kupująca bon przed zamówieniem. Zamiast własnego adresu możesz użyć informacji przygotowanej przez MyHelper (niżej). Bez adresu i bez tej informacji pole zgody przy rezerwacji jest ukryte, a sprzedaż bonów online wyłączona."}
            </p>
            {noticeLoad === "ready" && hostedInitial ? (
              <HostedSalonNoticeCard
                initial={hostedInitial}
                ownNoticeActive={savedNoticeUrl !== ""}
                refreshKey={hostedRefreshKey}
              />
            ) : null}
          </CardContent>
        </Card>
      )}

      {/* Save Button */}
      <div className="flex items-center gap-3">
        <Button onClick={handleSave} disabled={saving} size="lg">
          {saving ? (
            <>
              <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
              Zapisywanie...
            </>
          ) : (
            <>
              <Save className="h-4 w-4 mr-2" />
              Zapisz dane salonu
            </>
          )}
        </Button>
      </div>

      {/* Osobny zapis (od razu po wyborze), tylko dla właściciela. */}
      <div className="mt-8">
        <NoShowAutoBlockCard salonId={salon.id} />
      </div>
    </div>
  );
}