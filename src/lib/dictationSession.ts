/**
 * Tags each dictation so work that finishes after a cancel (a transcription,
 * a translation) can tell it no longer matters and must not paste.
 */
export function createSessionGuard() {
  let counter = 0;
  let active: number | null = null;
  return {
    /** A new dictation started; returns its id. */
    begin(): number {
      counter += 1;
      active = counter;
      return counter;
    },
    /** The running dictation was cancelled. */
    cancel(): void {
      active = null;
    },
    isCurrent(id: number): boolean {
      return active === id;
    },
    current(): number | null {
      return active;
    },
  };
}
