import logo from "../assets/logo.svg";

/** The bare white wave mark (1000 × 633.5). Size it by width; height follows. */
export function LogoMark({ className = "" }: { className?: string }) {
  return <img src={logo} alt="" draggable={false} className={`h-auto pointer-events-none ${className}`} />;
}

/** The app icon: black tile with light from the top and the white wave. */
export function AppIcon({ size, className = "" }: { size: number; className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`shrink-0 grid place-items-center ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: "22.5%",
        background:
          "radial-gradient(130% 85% at 50% -5%, rgba(255,255,255,.17), rgba(255,255,255,.045) 55%, rgba(255,255,255,0) 76%), #050507",
        boxShadow:
          "inset 0 0 0 1px rgba(255,255,255,.09), inset 0 1px 0 rgba(255,255,255,.15), 0 8px 20px rgba(0,0,0,.45)",
      }}
    >
      <LogoMark className="w-[66%]" />
    </div>
  );
}
