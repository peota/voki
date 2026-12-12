import { describe, expect, it } from "vitest";
import { createSessionGuard } from "./dictationSession";

describe("createSessionGuard", () => {
  it("a running session is current until it is cancelled", () => {
    const guard = createSessionGuard();
    const id = guard.begin();
    expect(guard.isCurrent(id)).toBe(true);
    guard.cancel();
    expect(guard.isCurrent(id)).toBe(false);
  });

  it("a new session supersedes the old one", () => {
    const guard = createSessionGuard();
    const first = guard.begin();
    const second = guard.begin();
    expect(guard.isCurrent(first)).toBe(false);
    expect(guard.isCurrent(second)).toBe(true);
  });

  it("current() is the running session, or null after a cancel", () => {
    const guard = createSessionGuard();
    expect(guard.current()).toBeNull();
    const id = guard.begin();
    expect(guard.current()).toBe(id);
    guard.cancel();
    expect(guard.current()).toBeNull();
  });
});
