// Agentic Marketing — object descriptors. One edge function (agentic-marketing)
// serves 4 audience objects by looking up the right descriptor instead of forking
// into 4 files. Each descriptor's `fields`/`operators` are deliberately narrower
// than "every column on the table" — they list exactly what journey-actions.ts /
// process-journeys.ts (or, for Leads, this feature's own new tables) can actually
// resolve into a real audience. Proposing a condition outside this list is refused
// before it ever reaches a draft, so a draft's filters are always re-resolvable later.

export type AgentFieldType = 'text' | 'picklist' | 'number' | 'date';

export interface AgentFieldDef {
  key: string;
  label: string;
  type: AgentFieldType;
  /** Exactly the operators this field can actually be resolved with downstream. */
  operators: string[];
  picklistValues?: string[];
}

export interface AgentCondition {
  field: string;
  operator: string;
  value?: string;
  value2?: string;
  values?: string[];
}

/** Validates one model-proposed condition against a field list. Throws a message the model can act on. */
export function normalizeCondition(fields: AgentFieldDef[], raw: Record<string, unknown>): AgentCondition {
  const key = String(raw.field ?? '');
  const def = fields.find((f) => f.key === key);
  if (!def) throw new Error(`Unknown field "${key}". Valid fields: ${fields.map((f) => f.key).join(', ')}`);
  const op = String(raw.operator ?? '');
  if (!def.operators.includes(op)) throw new Error(`Operator "${op}" is not valid for ${key}. Use one of: ${def.operators.join(', ')}`);
  const needsValue = !['is_empty', 'is_not_empty'].includes(op);
  const cond: AgentCondition = { field: key, operator: op };
  if (op === 'is_any_of' || op === 'in') {
    const list = Array.isArray(raw.values) ? raw.values.map(String) : typeof raw.value === 'string' ? [raw.value] : [];
    if (!list.length) throw new Error(`${key} ${op} needs at least one value`);
    cond.values = list;
    return cond;
  }
  if (needsValue) {
    const value = raw.value === undefined || raw.value === null ? '' : String(raw.value);
    if (!value) throw new Error(`${key} ${op} needs a value`);
    cond.value = value;
    if (op === 'between') {
      const value2 = raw.value2 === undefined || raw.value2 === null ? '' : String(raw.value2);
      if (!value2) throw new Error(`${key} between needs value and value2`);
      cond.value2 = value2;
    }
  }
  if (def.type === 'picklist' && def.picklistValues && cond.value && op !== 'not_equals' && !def.picklistValues.includes(cond.value)) {
    throw new Error(`Invalid value "${cond.value}" for ${key}. Valid values: ${def.picklistValues.join(', ')}`);
  }
  return cond;
}

export function describeCondition(fields: AgentFieldDef[], c: AgentCondition): string {
  const label = fields.find((f) => f.key === c.field)?.label ?? c.field;
  const vals = c.values?.length ? c.values.join(' or ') : c.value;
  const rng = c.value2 ? ` and ${c.value2}` : '';
  return `${label} ${c.operator.replace(/_/g, ' ')} ${vals ?? ''}${rng}`.trim();
}

export type AgentObjectKey = 'retailers' | 'distributors' | 'event_leads' | 'leads';

export const OBJECT_LABELS: Record<AgentObjectKey, string> = {
  retailers: 'Retailers',
  distributors: 'Distributors',
  event_leads: 'Event leads',
  leads: 'Leads',
};
