import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("web-push module", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("isPushConfigured", () => {
    it("should return false when VAPID keys are not set", async () => {
      delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      delete process.env.VAPID_PRIVATE_KEY;
      const { isPushConfigured } = await import("@/lib/web-push");
      expect(isPushConfigured()).toBe(false);
    });

    it("should return false when only public key is set", async () => {
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "public-key";
      delete process.env.VAPID_PRIVATE_KEY;
      const { isPushConfigured } = await import("@/lib/web-push");
      expect(isPushConfigured()).toBe(false);
    });

    it("should return false when only private key is set", async () => {
      delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      process.env.VAPID_PRIVATE_KEY = "private-key";
      const { isPushConfigured } = await import("@/lib/web-push");
      expect(isPushConfigured()).toBe(false);
    });

    it("should return true when both VAPID keys are set", async () => {
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "public-key";
      process.env.VAPID_PRIVATE_KEY = "private-key";
      const { isPushConfigured } = await import("@/lib/web-push");
      expect(isPushConfigured()).toBe(true);
    });
  });
});
