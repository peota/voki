/** A checkmark that draws itself in; no enclosing circle. */
export function CheckmarkIndicator() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true" className="shrink-0">
      <path
        d="M4.5 12.5l5 5L19.5 7"
        stroke="#34d399"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{
          strokeDasharray: 24,
          strokeDashoffset: 24,
          animation: "checkmark-draw 0.4s 0.05s cubic-bezier(0.65, 0, 0.35, 1) forwards",
        }}
      />
    </svg>
  );
}
