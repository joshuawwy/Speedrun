import { describe, expect, it } from "vitest";
import { trackStatus } from "./loop.ts";

describe("trackStatus", () => {
  it("keeps upstream's rules when no cap is set", () => {
    expect(trackStatus(true, 1, 1)).toBe("enough");
    expect(trackStatus(true, 0, 5)).toBeNull();
    expect(trackStatus(false, 2, 2)).toBe("thin");
    expect(trackStatus(false, 1, 9)).toBeNull();
  });

  it("settles an open track at the round cap", () => {
    expect(trackStatus(true, 0, 3, 3)).toBe("enough");
    expect(trackStatus(false, 1, 3, 3)).toBe("thin");
    expect(trackStatus(false, 0, 2, 3)).toBeNull();
  });
});
