import { useMemo } from "react";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { INDIAN_STATES, resolveState, stateCodeOf } from "@/lib/indianStates";

/**
 * The state picker, with the GST code on every option.
 *
 * `state` used to be a free-text box wherever it fed an invoice, so the code
 * that decides CGST+SGST vs IGST was being guessed from whatever spelling a
 * person typed. The value stored is still the plain state NAME -- the column is
 * text and the invoice resolves the code itself -- so this is safe to drop in
 * over an existing Input without a migration.
 *
 * Two things it does not do, on purpose:
 *  - it never discards a value it does not recognise. A legacy row reading
 *    "Kerela" keeps its value and is offered back, flagged, instead of being
 *    silently blanked the first time someone opens the form.
 *  - it never writes a value on its own. Pass `gstin` and an empty state shows
 *    what the GSTIN implies as a one-click suggestion, which the person
 *    accepts; nothing is saved behind their back.
 */

const NONE = "__none__";

interface Props {
  value?: string | null;
  onChange: (next: string) => void;
  /** When given, an empty state offers the state this GSTIN implies. */
  gstin?: string | null;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  /** Show the "Not set" option. Off where the field is effectively required. */
  allowEmpty?: boolean;
  id?: string;
}

export function StateSelect({
  value, onChange, gstin, disabled, placeholder = "Select state",
  className, allowEmpty = true, id,
}: Props) {
  const current = (value || "").trim();
  const known = resolveState(current);

  /** A stored spelling we do not recognise, kept so opening a form cannot lose it. */
  const unknown = current && !known ? current : null;

  /** What the GSTIN says, when the state itself is blank. */
  const impliedByGstin = useMemo(
    () => (!current && gstin ? resolveState(gstin) : null),
    [current, gstin],
  );

  // The select holds the canonical name once resolved, so "kerala" and
  // "Kerala" land on the same option instead of showing an empty trigger.
  const selected = known ? known.name : unknown ? unknown : NONE;

  return (
    <div className={className}>
      <Select
        value={selected}
        disabled={disabled}
        onValueChange={(v) => onChange(v === NONE ? "" : v)}
      >
        <SelectTrigger id={id}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent className="max-h-72">
          {allowEmpty && (
            <SelectItem value={NONE}>
              <span className="text-muted-foreground">Not set</span>
            </SelectItem>
          )}
          {unknown && (
            <SelectItem value={unknown}>
              {unknown} <span className="text-muted-foreground">— not a GST state</span>
            </SelectItem>
          )}
          {INDIAN_STATES.map((s) => (
            <SelectItem key={s.code} value={s.name}>
              {s.name} <span className="text-muted-foreground">({s.code})</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {known && (
        <p className="text-[11px] text-muted-foreground mt-1">
          GST state code <span className="font-medium">{known.code}</span>
          {gstin && stateCodeOf(gstin) && stateCodeOf(gstin) !== known.code && (
            <span className="text-amber-600 dark:text-amber-400">
              {" "}— the GSTIN starts {stateCodeOf(gstin)}, so these disagree
            </span>
          )}
        </p>
      )}

      {impliedByGstin && !disabled && (
        <button
          type="button"
          className="text-[11px] text-primary hover:underline mt-1"
          onClick={() => onChange(impliedByGstin.name)}
        >
          Use {impliedByGstin.name} ({impliedByGstin.code}), from the GSTIN
        </button>
      )}

      {unknown && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
          "{unknown}" is not a GST state name — pick one from the list so the
          invoice can work out CGST/SGST against IGST.
        </p>
      )}
    </div>
  );
}

export default StateSelect;
