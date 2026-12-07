/**
 * Wzór informacji salonu o przetwarzaniu danych klientów, wersja 1.
 *
 * Plik niezmienny: opublikowanej wersji nie edytujemy ani nie usuwamy, bo
 * salon serwuje wersję, którą zaakceptował, a tekst jest dowodem, co klient
 * widział. Zmiana treści = nowy plik (v2) i nowy wpis w rejestrze.
 *
 * Źródło: dokument 7 „Wzór klauzuli informacyjnej salonu” z pakietu dokumentów
 * dla społeczności (poza repozytorium), z poprawkami CRCO (zdanie zakresu, wzór
 * w linii wersji, stopka).
 *
 * Zmienne w nawiasach klamrowych podstawia buildSalonNotice jako czysty tekst:
 * dane salonu z SalonNoticeData, a stałe teksty wersji z `constants` (część
 * treści v1, pilnowana tym samym testem niezmienności).
 * Fragment z `field` znika, gdy salon nie podał tej danej; fragment z
 * `module` znika, gdy moduł jest wyłączony.
 */
import type { SalonNoticeTemplate } from "./index";

export const SALON_NOTICE_V1_ID = "klauzula-salonu.v1";

export const SALON_NOTICE_V1: SalonNoticeTemplate = {
  id: SALON_NOTICE_V1_ID,
  title: "Jak {NAZWA_SALONU} przetwarza Twoje dane",
  constants: {
    IOD: "Salon nie wyznaczył inspektora ochrony danych.",
  },
  intro: [
    ["Ta informacja dotyczy danych, które salon przetwarza w systemie rezerwacji MyHelper."],
    ["Wersja: {DATA_WERSJI_KLAUZULI} (wzór {ID_WZORU})"],
  ],
  sections: [
    {
      heading: "1. Administrator",
      blocks: [
        {
          kind: "paragraph",
          text: [
            "Administratorem Twoich danych jest {SPRZEDAWCA}",
            { text: ", {ADRES}", field: "address" },
            { text: ", NIP {NIP}", field: "nip" },
            " (salon {NAZWA_SALONU}). Kontakt w sprawie danych: {EMAIL}",
            { text: ", tel. {TELEFON}", field: "phone" },
            ". {IOD}",
          ],
        },
      ],
    },
    {
      heading: "2. Cele i podstawy przetwarzania",
      blocks: [
        {
          kind: "table",
          columns: ["Cel", "Podstawa (RODO)"],
          rows: [
            {
              cells: [
                "Rezerwacja i obsługa wizyty, w tym źródło rezerwacji online",
                "art. 6 ust. 1 lit. b (umowa o usługę); źródło rezerwacji: art. 6 ust. 1 lit. f (prawnie uzasadniony interes: wiedza, skąd przychodzą klienci)",
              ],
            },
            {
              cells: [
                "Kartoteka klienta: historia wizyt, preferencje, notatki",
                "art. 6 ust. 1 lit. b; notatki i preferencje: art. 6 ust. 1 lit. f (wykonanie usługi zgodnie z Twoimi wcześniejszymi wyborami)",
              ],
            },
            {
              cells: [
                "Informacje o zdrowiu potrzebne do zabiegu",
                "art. 9 ust. 2 lit. a (Twoja wyraźna zgoda)",
              ],
            },
            {
              cells: [
                "Lista oczekujących",
                "art. 6 ust. 1 lit. b (działania na Twoje żądanie przed zawarciem umowy)",
              ],
            },
            {
              cells: [
                "Opinie",
                "art. 6 ust. 1 lit. f (prawnie uzasadniony interes: zbieranie i pokazywanie opinii o usługach)",
              ],
            },
            {
              module: "freeSlots",
              cells: [
                "Wiadomości o wolnych terminach",
                "art. 6 ust. 1 lit. a (Twoja zgoda)",
              ],
            },
            {
              module: "vouchers",
              cells: [
                "Sprzedaż i realizacja bonu",
                "art. 6 ust. 1 lit. b (umowa z kupującym); wobec osoby obdarowanej art. 6 ust. 1 lit. f (wykonanie bonu na jej rzecz)",
              ],
            },
            {
              module: "visitPhotos",
              cells: [
                "Zdjęcie pracy z wizyty, zanim zdecydujesz o zgodzie (do 30 dni)",
                "art. 6 ust. 1 lit. f (zapytanie Cię o zgodę na pokazanie zdjęcia)",
              ],
            },
            {
              module: "visitPhotos",
              cells: [
                "Pokazanie zdjęcia pracy z Twojej wizyty",
                "art. 6 ust. 1 lit. a (Twoja zgoda) i art. 81 ustawy o prawie autorskim i prawach pokrewnych",
              ],
            },
            {
              cells: [
                "Wykazanie zgód, ustalenie, dochodzenie i obrona roszczeń",
                "art. 6 ust. 1 lit. c (art. 7 ust. 1 RODO) i lit. f",
              ],
            },
          ],
        },
        {
          kind: "paragraph",
          module: "vouchers",
          text: [
            "Jeśli ktoś kupił dla Ciebie bon, Twoje imię, dedykację i ewentualnie adres e-mail podała nam ta osoba.",
          ],
        },
      ],
    },
    {
      heading: "3. Odbiorcy",
      blocks: [
        {
          kind: "list",
          items: [
            {
              text: [
                "MyHelper (AMD Dariusz Gradzik) i jego podwykonawcy, na nasze polecenie. Lista: https://app.nordsignal.cc/podprocesorzy.",
              ],
            },
            {
              module: "visitPhotos",
              text: [
                "Meta Platforms Ireland Limited, gdy opublikujemy zdjęcie na Instagramie albo Facebooku za Twoją zgodą.",
              ],
            },
            {
              module: "visitPhotos",
              text: [
                "Osoby odwiedzające stronę salonu, gdy pokażemy zdjęcie w galerii za Twoją zgodą.",
              ],
            },
            {
              text: [
                "Biuro rachunkowe salonu i organy publiczne, gdy wymaga tego prawo.",
              ],
            },
          ],
        },
      ],
    },
    {
      heading: "4. Przekazywanie danych poza Europejski Obszar Gospodarczy",
      blocks: [
        {
          kind: "paragraph",
          text: [
            "E-maile wysyła Resend (Plus Five Five, Inc., USA) na podstawie decyzji Komisji (UE) 2023/1795 (EU-U.S. Data Privacy Framework).",
            {
              text: " Meta może przekazywać dane opublikowanych treści do USA na zasadach opisanych przez Meta.",
              module: "visitPhotos",
            },
            " Pozostałe dane są przetwarzane w EOG.",
          ],
        },
      ],
    },
    {
      heading: "5. Jak długo przechowujemy dane",
      blocks: [
        {
          kind: "list",
          items: [
            { text: ["Wizyty: 3 lata od końca roku, w którym odbyła się wizyta."] },
            {
              text: [
                "Kartoteka i opinie: do usunięcia przez salon, najpóźniej do zakończenia korzystania z systemu przez salon.",
              ],
            },
            {
              text: [
                "Lista oczekujących: do usunięcia wpisu przez Ciebie albo salon, najpóźniej razem z kartoteką.",
              ],
            },
            { text: ["Historia SMS-ów: 12 miesięcy od wysłania."] },
            {
              text: [
                "Zgody: do wycofania, a potem do upływu terminu przedawnienia roszczeń.",
              ],
            },
            {
              module: "vouchers",
              text: [
                "Bony: 5 lat od końca roku, w którym bon wygasł, został wykorzystany albo anulowany; potem usuwamy imiona, adres e-mail i dedykację.",
              ],
            },
            {
              module: "visitPhotos",
              text: [
                "Zdjęcia z wizyty: 30 dni od dodania, a po Twojej odmowie od razu; zdjęcie pokazane za Twoją zgodą: do wycofania zgody.",
              ],
            },
          ],
        },
      ],
    },
    {
      heading: "6. Twoje prawa",
      blocks: [
        { kind: "paragraph", text: ["Masz prawo:"] },
        {
          kind: "list",
          items: [
            { text: ["dostać dostęp do swoich danych i ich kopię,"] },
            { text: ["poprawić dane (sprostowanie),"] },
            { text: ["żądać usunięcia danych,"] },
            { text: ["żądać ograniczenia przetwarzania,"] },
            { text: ["przenieść dane,"] },
            {
              text: [
                "sprzeciwić się przetwarzaniu opartemu na prawnie uzasadnionym interesie,",
              ],
            },
            {
              text: [
                "wycofać zgodę w każdej chwili. Wycofanie nie wpływa na zgodność z prawem przetwarzania przed wycofaniem.",
              ],
            },
          ],
        },
        {
          kind: "paragraph",
          text: [
            "Napisz do nas: {EMAIL}. Masz też prawo wnieść skargę do Prezesa Urzędu Ochrony Danych Osobowych (ul. Stawki 2, 00-193 Warszawa).",
          ],
        },
      ],
    },
    {
      heading: "7. Czy musisz podać dane",
      blocks: [
        {
          kind: "paragraph",
          text: [
            "Do rezerwacji potrzebujemy imienia i nazwiska oraz numeru telefonu",
            { text: "; do zamówienia bonu imienia i adresu e-mail", module: "vouchers" },
            ". Bez nich nie zarezerwujesz wizyty",
            { text: " ani nie zamówisz bonu", module: "vouchers" },
            ". Zgody są dobrowolne.",
          ],
        },
      ],
    },
    {
      heading: "8. Decyzje automatyczne",
      blocks: [
        {
          kind: "paragraph",
          text: [
            "Nie podejmujemy wobec Ciebie decyzji opartych wyłącznie na zautomatyzowanym przetwarzaniu, które wywołują skutki prawne albo podobnie istotnie na Ciebie wpływają.",
          ],
        },
      ],
    },
  ],
  footer: [
    [
      "Administratorem danych jest salon wskazany w pkt 1. MyHelper udostępnia tę stronę na polecenie salonu.",
    ],
  ],
};
