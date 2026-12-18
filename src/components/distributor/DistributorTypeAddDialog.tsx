import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AlertTriangle, Loader2, Plus } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import type { DistributorType } from "@/hooks/useDistributorTypes";

/**
 * Add a rung to the distributor hierarchy, from the screen that needs it.
 *
 * `distributor_types` is the only definition of who may sit under whom, and
 * until now nothing in either app could write to it — every reference was a
 * read, so adding a tier meant someone running SQL by hand. The triggers on
 * `distributors` already enforce whatever this table says, so a row added here
 * takes effect immediately with no code change and no deploy.
 *
 * Writes are governed by the `module_distributor_master` RLS policies on the
 * table; this dialog is only rendered when the caller holds `can_create`, and a
 * refusal from the database is still reported rather than swallowed.
 */

const NO_PARENT = "__none__";

/** `snake_case` guess for the legacy column, offered and overridable.
 *  `distributors.distribution_level` is mirrored from this value by
 *  `trg_distributors_mirror_level`; left empty, the trigger leaves that column
 *  alone, which is valid but means the old text never lines up with the type. */
function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function DistributorTypeAddDialog({
  open,
  onOpenChange,
  types,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Every existing type, for the parent picker and the duplicate check. */
  types: DistributorType[];
  /** The row the database actually stored, so the caller can select it. */
  onCreated: (created: DistributorType) => void;
}) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [parentCode, setParentCode] = useState<string>(NO_PARENT);
  const [legacyMapping, setLegacyMapping] = useState("");
  const [legacyTouched, setLegacyTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);

  const parent = parentCode === NO_PARENT ? null : types.find((t) => t.code === parentCode) ?? null;

  // A child sits one rung below its parent; a root starts at 1. Derived rather
  // than typed, because `level` only ever orders the tiers and a hand-entered
  // number is one more thing to get wrong.
  const level = parent ? parent.level + 1 : 1;
  const nextSortOrder = useMemo(
    () => (types.length ? Math.max(...types.map((t) => t.sort_order)) + 1 : 0),
    [types],
  );

  const normalisedCode = code.trim().toUpperCase().replace(/\s+/g, "_");
  const duplicate = normalisedCode
    ? types.some((t) => t.code.toUpperCase() === normalisedCode)
    : false;

  const effectiveLegacy = legacyTouched ? legacyMapping.trim() : slugify(name);

  const reset = () => {
    setCode("");
    setName("");
    setParentCode(NO_PARENT);
    setLegacyMapping("");
    setLegacyTouched(false);
    setDescription("");
  };

  const close = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const handleSave = async () => {
    if (!normalisedCode) {
      toast.error("Give the type a short code, for example SS.");
      return;
    }
    if (!name.trim()) {
      toast.error("Give the type a name.");
      return;
    }
    if (duplicate) {
      toast.error(`A type with the code ${normalisedCode} already exists.`);
      return;
    }

    setSaving(true);
    const { data, error } = await supabase
      .from("distributor_types")
      .insert({
        code: normalisedCode,
        name: name.trim(),
        level,
        // A type given a parent may have one; a root may not, and the trigger
        // on `distributors` refuses a parent for it.
        parent_allowed: !!parent,
        parent_type_code: parent?.code ?? null,
        sort_order: nextSortOrder,
        legacy_mapping: effectiveLegacy || null,
        description: description.trim() || null,
      })
      .select(
        "id, code, name, level, sort_order, parent_allowed, parent_type_code, legacy_mapping, description",
      )
      .single();
    setSaving(false);

    if (error) {
      // 23505 is the UNIQUE (code) constraint; 42501 is the RLS policy. Both
      // are ordinary outcomes here and deserve a sentence, not a raw code.
      if (error.code === "23505") {
        toast.error(`A type with the code ${normalisedCode} already exists.`);
      } else if (error.code === "42501") {
        toast.error(
          "You do not have permission to add a distributor type. This needs create rights on Distributor Master.",
        );
      } else {
        toast.error("Could not add the type: " + error.message);
      }
      return;
    }

    toast.success(`${data.name} added to the hierarchy.`);
    onCreated(data as DistributorType);
    reset();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-[520px] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add a distributor type</DialogTitle>
          <DialogDescription>
            A new tier in the distribution hierarchy. It becomes selectable straight away — no
            deploy needed.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="dt-code">Code *</Label>
              <Input
                id="dt-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="SS"
                className="uppercase"
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Short and permanent. Used by the rules, not shown to the field team.
              </p>
              {duplicate && (
                <p className="text-xs text-destructive mt-1">
                  {normalisedCode} is already taken.
                </p>
              )}
            </div>
            <div>
              <Label htmlFor="dt-name">Name *</Label>
              <Input
                id="dt-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Super Stockist"
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground mt-1">
                The label everyone sees in the dropdown.
              </p>
            </div>
          </div>

          <div>
            <Label>Sits under</Label>
            <Select value={parentCode} onValueChange={setParentCode}>
              <SelectTrigger>
                <SelectValue placeholder="Choose the tier above" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PARENT}>Nothing — top of the hierarchy</SelectItem>
                {[...types]
                  .sort((a, b) => a.level - b.level || a.sort_order - b.sort_order)
                  .map((t) => (
                    <SelectItem key={t.id} value={t.code}>
                      {t.name} (level {t.level})
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground mt-1">
              {parent
                ? `Every ${name.trim() || "one of these"} must be linked to a ${parent.name}. It lands at level ${level}.`
                : "A top tier cannot be given a parent."}
            </p>
          </div>

          {/* The one genuine trap in this table, stated where it is decided:
              the type dropdown is built from the types that take part in the
              parent/child chain, so a root nobody points at is stored but never
              offered. Worth knowing before saving, not after. */}
          {!parent && (
            <div className="flex gap-2 rounded-md border border-warning/40 bg-warning/10 p-3">
              <AlertTriangle className="h-4 w-4 text-warning shrink-0 mt-0.5" />
              <p className="text-xs text-warning-foreground">
                A top tier only appears in the Distributor Type dropdown once another type is set
                to sit under it. On its own it is saved but not offered — the same reason Agents
                does not show today.
              </p>
            </div>
          )}

          <div>
            <Label htmlFor="dt-legacy">Legacy level value</Label>
            <Input
              id="dt-legacy"
              value={effectiveLegacy}
              onChange={(e) => {
                setLegacyTouched(true);
                setLegacyMapping(e.target.value);
              }}
              placeholder="super_stockist"
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Written to the old <code>distribution_level</code> column on every distributor of
              this type. Suggested from the name; clear it only if you want that column left
              untouched.
            </p>
          </div>

          <div>
            <Label htmlFor="dt-desc">Description</Label>
            <Textarea
              id="dt-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Who this tier is, in a sentence."
              rows={2}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving || duplicate}>
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Adding…
              </>
            ) : (
              <>
                <Plus className="h-4 w-4 mr-2" />
                Add type
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
