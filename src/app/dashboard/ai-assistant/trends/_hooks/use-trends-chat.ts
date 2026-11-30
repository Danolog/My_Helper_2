"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { mutationFetch } from "@/lib/api-client";
import { parseUIStreamLine } from "@/lib/ai/ui-stream";
import { getUserFriendlyMessage } from "@/lib/error-messages";
import type { ChatMessage, TrendsData } from "../_types";

interface UseTrendsChatReturn {
  messages: ChatMessage[];
  input: string;
  setInput: (value: string) => void;
  loading: boolean;
  sendMessage: () => Promise<void>;
  chatEndRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * Builds a context string from the current trends data so the AI
 * can reference concrete numbers when answering user questions.
 * Pracownicy tylko jako `employeeLabel`, wnioski jako `messageForModel`:
 * pełne nazwisko (`employeeName`, `message`) zostaje w interfejsie.
 */
function buildTrendsContext(data: TrendsData): string {
  return (
    `\nAKTUALNE TRENDY BIZNESOWE:\n` +
    `Okres: ${data.period.currentMonth} vs ${data.period.previousMonth}\n` +
    `Przychod: ${data.revenue.currentMonth} PLN (${data.revenue.trend === "up" ? "wzrost" : data.revenue.trend === "down" ? "spadek" : "stabilny"} ${data.revenue.changePercent}%)\n` +
    `Wizyty: ${data.appointments.currentMonth} (${data.appointments.trend === "up" ? "wzrost" : data.appointments.trend === "down" ? "spadek" : "stabilny"} ${data.appointments.changePercent}%)\n` +
    `Nowi klienci: ${data.clients.newClientsThisMonth} (${data.clients.trend === "up" ? "wzrost" : data.clients.trend === "down" ? "spadek" : "stabilny"} ${data.clients.changePercent}%)\n` +
    `Klienci ogolem: ${data.clients.totalClients}, powracajacy: ${data.clients.returningClientsThisMonth}\n` +
    `Wskaznik anulacji: ${data.cancellations.currentRate}% (poprzednio: ${data.cancellations.previousRate}%)\n` +
    `Srednia ocena: ${data.ratings.currentAvg}/5 (poprzednio: ${data.ratings.previousAvg}/5)\n` +
    `\nPopularnosc uslug:\n${data.servicePopularity.map((s) => `  - ${s.serviceName}: ${s.currentCount} wizyt (${s.trend === "up" ? "\u2191" : s.trend === "down" ? "\u2193" : "\u2192"} ${s.changePercent}%)`).join("\n")}\n` +
    `\nWyniki pracownikow:\n${data.employeePerformance.map((e) => `  - ${e.employeeLabel}: ${e.currentRevenue} PLN (${e.trend === "up" ? "\u2191" : e.trend === "down" ? "\u2193" : "\u2192"} ${e.changePercent}%)`).join("\n")}\n` +
    `\nWnioski AI:\n${data.insights.map((i) => `  [${i.type}] ${i.messageForModel}`).join("\n")}`
  );
}

/**
 * Encapsulates all chat state and streaming logic for the
 * "Zapytaj AI" trends conversation tab.
 */
export function useTrendsChat(data: TrendsData | null): UseTrendsChatReturn {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Scroll chat to bottom when messages change
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const sendMessage = useCallback(async () => {
    const text = input.trim();
    if (!text || loading) return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      text,
      timestamp: new Date(),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setLoading(true);

    try {
      const trendsContext = data ? buildTrendsContext(data) : "";

      // Kontekst trendow idzie w wiadomosci uzytkownika — prompt systemowy
      // buduje wylacznie serwer (trasa przyjmuje tylko role user/assistant).
      const contextParts = trendsContext
        ? [
            {
              type: "text",
              text:
                `Odpowiedz na podstawie ponizszych danych trendow salonu: uzywaj konkretnych liczb, ` +
                `porownuj okresy, wskaz trendy wzrostowe i spadkowe, daj praktyczne rekomendacje.` +
                trendsContext,
            },
          ]
        : [];

      const userMessage = {
        role: "user" as const,
        parts: [...contextParts, { type: "text", text }],
      };

      const res = await mutationFetch("/api/ai/business/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [userMessage],
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error || "Błąd komunikacji z AI");
      }

      // Read streaming response
      const reader = res.body?.getReader();
      if (!reader) throw new Error("No response body");

      const decoder = new TextDecoder();
      let fullText = "";
      const assistantId = crypto.randomUUID();

      // Add empty assistant message placeholder
      setMessages((prev) => [
        ...prev,
        { id: assistantId, role: "assistant", text: "", timestamp: new Date() },
      ]);

      // Buffer for partial lines across chunks
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        // Keep the last potentially incomplete line in buffer
        buffer = lines.pop() || "";

        for (const line of lines) {
          const { textDelta, error } = parseUIStreamLine(line);
          if (error) throw new Error(error);
          if (textDelta) fullText += textDelta;
        }

        setMessages((prev) =>
          prev.map((msg) => (msg.id === assistantId ? { ...msg, text: fullText } : msg))
        );
      }
    } catch (e) {
      const errorMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        text: getUserFriendlyMessage(e, "Wystąpił błąd podczas komunikacji z asystentem AI. Spróbuj ponownie."),
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setLoading(false);
    }
  }, [input, loading, data]);

  return {
    messages,
    input,
    setInput,
    loading,
    sendMessage,
    chatEndRef,
  };
}
