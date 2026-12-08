import type { PublicationErrorCode } from "./publication";

/** Odpowiedź dla błędu kolejki, który salon może zrozumieć (bez szczegółów zdjęcia). */
export const PUBLICATION_ERRORS: Record<PublicationErrorCode, { status: number; error: string }> = {
  NOT_FOUND: { status: 404, error: "Nie znaleziono zdjęcia" },
  NO_SOCIAL_CONSENT: {
    status: 409,
    error: "Brak aktywnej zgody na publikację tego zdjęcia w mediach społecznościowych.",
  },
  NO_GALLERY_CONSENT: {
    status: 409,
    error: "Brak aktywnej zgody na pokazanie tego zdjęcia w galerii salonu.",
  },
  ALREADY_IN_GALLERY: { status: 409, error: "To zdjęcie jest już w galerii salonu." },
  PHOTO_UNAVAILABLE: {
    status: 409,
    error: "Pliku zdjęcia już nie ma (zdjęcia są przechowywane 30 dni). Dodaj nowe zdjęcie pracy.",
  },
  PUBLIC_COPY_UNRECOGNIZED: {
    status: 500,
    error: "Nie udało się dodać zdjęcia do galerii. Spróbuj ponownie później.",
  },
};
