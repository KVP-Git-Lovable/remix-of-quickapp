import { Headset } from "lucide-react";

/**
 * Shared inactive Madad control. Help calls are disabled on every placement.
 */
export function MadadHelpButton() {
  return (
    <button
      type="button"
      disabled
      title="Madad help calls are disabled"
      aria-label="Madad help call"
      className="relative flex h-8 w-8 items-center justify-center rounded-full bg-warning text-warning-foreground shadow-sm disabled:cursor-not-allowed disabled:opacity-70"
    >
          <Headset className="h-4 w-4" />
          <span className="absolute -right-0.5 -top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-foreground text-[9px] font-bold leading-none text-background">
            ?
          </span>
    </button>
  );
}
