// One stepper layout for every campaign type, so Search and the later types look and behave the same.
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export function Stepper({ steps, current, onStep, locked = false }: { steps: { id: string; label: string }[]; current: number; onStep?: (i: number) => void; locked?: boolean }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {steps.map((s, i) => {
        const done = i < current;
        const active = i === current;
        const clickable = !!onStep && !locked;
        return (
          <li key={s.id} className="flex items-center gap-2">
            <button
              type="button" disabled={!clickable} onClick={() => onStep?.(i)}
              className={cn("flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
                active ? "border-primary bg-primary/10 text-primary font-medium" : "text-muted-foreground",
                clickable && !active && "hover:bg-muted", !clickable && "cursor-default")}
            >
              <span className={cn("flex h-4 w-4 items-center justify-center rounded-full text-[10px]", done ? "bg-primary text-primary-foreground" : "bg-muted")}>
                {done ? <Check className="h-3 w-3" /> : i + 1}
              </span>
              {s.label}
            </button>
            {i < steps.length - 1 && <span className="hidden sm:block h-px w-4 bg-border" />}
          </li>
        );
      })}
    </ol>
  );
}
