"use client";

import { useState, useEffect, useRef } from "react";
import { aiDenialMessage } from "@/lib/ai/access-message";

// ────────────────────────────────────────────────────────────
// useAISearch — debounced hook that sends natural language queries
// (> 3 words) to the AI search endpoint and returns grouped results.
//
// Activates only when the input has more than 3 words to distinguish
// natural language queries from simple keyword navigation.
// ────────────────────────────────────────────────────────────

interface AISearchResultItem {
  id: string;
  title: string;
  subtitle: string;
  href: string;
}

export interface AISearchResultGroup {
  type: string;
  label: string;
  items: AISearchResultItem[];
}

interface UseAISearchReturn {
  results: AISearchResultGroup[];
  isSearching: boolean;
  description: string;
  /**
   * Odmowa wyszukiwania AI do pokazania w palecie (403 — funkcja poza planem
   * albo AI wyłączone, 429 — limit wywołań albo zbyt wiele zapytań): tekst
   * serwera, a bez niego ogólny komunikat. Inne błędy → null (paleta zostaje
   * przy zwykłym wyszukiwaniu stron).
   */
  error: string | null;
}

/** Minimum word count to trigger AI search (natural language threshold) */
const MIN_WORD_COUNT = 4;
/** Minimum character count to trigger AI search */
const MIN_CHAR_COUNT = 10;
/** Debounce delay in milliseconds */
const DEBOUNCE_MS = 500;
/** Statusy odmowy bramki AI: brak dostępu (403) i limit (429). */
const DENIAL_STATUSES = new Set([403, 429]);
/** Odmowa bez tekstu serwera. */
export const AI_SEARCH_DENIED_FALLBACK = "Wyszukiwanie AI jest teraz niedostępne.";

interface UseAISearchOptions {
  /**
   * Czy wyszukiwanie AI może pytać serwer. `false` (np. serwer potwierdził
   * brak AI dla salonu) = bez zapytania i bez komunikatu odmowy, jak przy
   * krótkim zapytaniu. Domyślnie `true`.
   */
  enabled?: boolean;
}

export function useAISearch(query: string, { enabled = true }: UseAISearchOptions = {}): UseAISearchReturn {
  const [results, setResults] = useState<AISearchResultGroup[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    // Only activate AI search when input looks like natural language
    const trimmed = query.trim();
    const wordCount = trimmed.split(/\s+/).length;

    if (!enabled || wordCount < MIN_WORD_COUNT || trimmed.length < MIN_CHAR_COUNT) {
      setResults([]);
      setDescription("");
      setError(null);
      return;
    }

    // Debounce to avoid hammering the API on every keystroke
    const timer = setTimeout(async () => {
      // Cancel any in-flight request before starting a new one
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setIsSearching(true);
      // Odmowa poprzedniego zapytania nie dotyczy nowego — bez tego alert
      // stałby obok „Szukanie AI...”.
      setError(null);
      try {
        const res = await fetch("/api/ai/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: trimmed }),
          signal: controller.signal,
        });

        if (!res.ok) {
          setResults([]);
          setDescription("");
          // Odmowa bramki (np. wykorzystany limit) musi być widoczna — bez niej
          // salon widzi „brak wyników” i nie wie dlaczego.
          if (DENIAL_STATUSES.has(res.status)) {
            const body: unknown = await res.json().catch(() => null);
            setError(aiDenialMessage(body, AI_SEARCH_DENIED_FALLBACK));
          } else {
            setError(null);
          }
          return;
        }

        const data = await res.json();
        setError(null);
        if (data.success) {
          setResults(data.results ?? []);
          setDescription(data.description ?? "");
        }
      } catch (error: unknown) {
        // AbortError is expected when a newer request supersedes this one
        if (error instanceof Error && error.name === "AbortError") return;
        setResults([]);
        setDescription("");
        setError(null);
      } finally {
        setIsSearching(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [query, enabled]);

  return { results, isSearching, description, error };
}
