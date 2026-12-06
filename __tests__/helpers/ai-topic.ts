/**
 * Po czym poznać, że tekst mówi o AI, nawet bez słowa „AI”: nazwy funkcji AI
 * z list planów (wyszukiwanie, opisy usług, podpisy zdjęć, asystent, czat,
 * analiza trendów, rekomendacje, podsumowanie wizyty).
 *
 * Wspólny wzorzec strażników tekstów o AI: `marketing-truth.test.ts` (o AI
 * mówią tylko wiersze AI list planów) i `ai-access-message.test.ts` (teksty AI z list planów
 * i z kart planów w rejestracji i w oknie zakładania salonu tylko z listy
 * zatwierdzonej przez recenzję ryzyka). Jedna kopia, żeby
 * strażniki nie rozjechały się przy dopisaniu nowej funkcji AI.
 */
export const AI_TOPIC =
  /\bAI\b|asystent|czat|wyszukiw|podsumowan|opis\w* us[łl]ug|podpis\w* zdj[ęe]|rekomendac|trend/i;
