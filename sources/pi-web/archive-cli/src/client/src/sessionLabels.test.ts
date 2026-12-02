import { describe, expect, it } from "vitest";
import { sessionLabel } from "./sessionLabels";

describe("sessionLabel", () => {
  it("uses the session name", () => {
    expect(sessionLabel({ name: " Fix login ", created: "2026-10-22T14:05:31.123Z" })).toBe("Fix login");
  });

  it("labels unnamed sessions with their local creation date and time", () => {
    const created = new Date(2026, 9, 22, 14, 5, 31, 123).toISOString();
    expect(sessionLabel({ created })).toBe("2026-10-22 14:05:31");
    expect(sessionLabel({ name: "  ", created })).toBe("2026-10-22 14:05:31");
  });

  it("falls back to a fixed label when the creation time is invalid", () => {
    expect(sessionLabel({ created: "" })).toBe("Unnamed session");
  });
});
