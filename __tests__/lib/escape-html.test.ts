import { describe, it, expect } from "vitest";
import { escapeHtml, safeHttpUrl } from "@/lib/escape-html";

describe("escapeHtml", () => {
  it("escapuje pięć znaków specjalnych HTML", () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'y'`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;",
    );
  });

  it("nie zamyka atrybutu w cudzysłowie", () => {
    expect(escapeHtml('"><img src=x onerror=alert(1)>')).toBe(
      "&quot;&gt;&lt;img src=x onerror=alert(1)&gt;",
    );
  });

  it("& escapowany raz (bez podwójnego escapowania encji)", () => {
    expect(escapeHtml("&amp;")).toBe("&amp;amp;");
  });

  it("tekst bez znaków specjalnych (także polskie litery) bez zmian", () => {
    expect(escapeHtml("Zażółć gęślą jaźń 123")).toBe("Zażółć gęślą jaźń 123");
    expect(escapeHtml("")).toBe("");
  });

  it("liczba zamieniona na tekst", () => {
    expect(escapeHtml(23)).toBe("23");
  });
});

describe("safeHttpUrl", () => {
  it.each([
    "https://app.pl/verify?token=abc",
    "http://localhost:3000/reset?token=x&y=1",
  ])("dopuszcza %s", (url) => {
    expect(safeHttpUrl(url)).toBe(url);
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    " javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "/relative/path",
    "//evil.example.com/x",
    "",
    "nie adres",
  ])("odrzuca %j", (url) => {
    expect(safeHttpUrl(url)).toBeNull();
  });
});
