import { Facebook, Instagram } from "lucide-react";

/**
 * Instrukcje wklejenia linku do rezerwacji na Instagramie i Facebooku — jedna
 * kopia kroków dla strony „Link do rezerwacji” w ustawieniach i ekranu
 * „Gotowe” kreatora (ten ma własne tytuły z `READY_SCREEN_COPY`).
 *
 * Nazwy przycisków w aplikacjach Meta zmieniają się między wersjami, więc
 * kroki opisują drogę, a nie dokładny napis.
 */
export const SOCIAL_GUIDES = [
  {
    key: "instagram",
    title: "Dodaj przycisk Zarezerwuj na Instagramie",
    icon: Instagram,
    steps: [
      "Otwórz swój profil na Instagramie i stuknij „Edytuj profil”.",
      "Wybierz „Linki”, potem „Dodaj link zewnętrzny”.",
      "Wklej swój link, w tytule wpisz „Zarezerwuj wizytę” i zapisz.",
    ],
  },
  {
    key: "facebook",
    title: "Dodaj przycisk Zarezerwuj na Facebooku",
    icon: Facebook,
    steps: [
      "Wejdź na stronę swojego salonu na Facebooku i stuknij „Dodaj przycisk” (albo „Edytuj przycisk”).",
      "Wybierz „Zarezerwuj teraz”, a jako sposób rezerwacji wybierz link do strony.",
      "Wklej swój link i zapisz.",
    ],
  },
] as const;

export type SocialGuideKey = (typeof SOCIAL_GUIDES)[number]["key"];
