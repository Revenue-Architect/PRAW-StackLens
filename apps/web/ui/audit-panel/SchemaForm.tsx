// Renders an interview answer schema (JSON Schema from the server) as direct controls: chips, steppers, segmented choices.
import { useState } from 'react';

type S = Record<string, any>;

const LABELS: Record<string, string> = {
  in_use: 'Still used', abandoned: 'No longer used', missing: 'Also using', tools: 'Tools', real: 'Real', not_real: 'Not real',
  title: 'Work', frequency: 'How often', from_tool: 'From', to_tool: 'To', what_moves: 'What moves', workflow_key: 'Workflow',
  runs_per_week: 'Times a week', minutes_per_run: 'Minutes each', pain: 'Pain', hourly_rate: 'Cost of one staff hour', currency: 'Currency',
  fixes_per_month: 'Fixes a month', minutes_per_fix: 'Minutes per fix', handles_personal_data: 'Personal data', regulations: 'Rules that apply',
  never_send_to_ai: 'Never send to AI', approver: 'Approver', approval_needed_for: 'Always needs approval', surface: 'Use it in', metric: 'Success looks like',
  target: 'Target', seats: 'Seats', tiers: 'AI may',
};
const VALUE_LABELS: Record<string, string> = {
  read_only: 'Read only', human_approval: 'Write after approval', autonomous_safe: 'Write on its own', ad_hoc: 'Now and then', biweekly: 'Every 2 weeks',
  chatgpt: 'ChatGPT', claude: 'Claude', hermes: 'Hermes', inside_existing_tools: 'Inside our tools', hours_saved: 'Hours saved', faster_response: 'Faster replies',
  fewer_errors: 'Fewer errors', more_revenue: 'More revenue', gdpr: 'GDPR', pipeda: 'PIPEDA', hipaa: 'HIPAA', pci_dss: 'PCI DSS', soc2: 'SOC 2', ccpa: 'CCPA',
};
const human = (s: string) => VALUE_LABELS[s] ?? s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const label = (k: string) => LABELS[k] ?? human(k);

/** Builds the starting value: defaults, plus one row per workflow for per-workflow questions so people only fill numbers. */
export function initialValue(schema: S): any {
  if (schema.type === 'object' && schema.properties) {
    const out: S = {};
    for (const [k, p] of Object.entries<S>(schema.properties)) {
      if (p.default !== undefined) out[k] = structuredClone(p.default);
      else if (p.type === 'array') {
        const keyEnum = p.items?.properties?.workflow_key?.enum as string[] | undefined;
        out[k] = keyEnum ? keyEnum.slice(0, Math.min(3, p.maxItems ?? 3)).map((w) => ({ workflow_key: w })) : p.items?.type === 'object' ? [{}] : [];
      } else if (p.type === 'object') out[k] = {};
    }
    return out;
  }
  return undefined;
}

/** Drops rows the person left blank so a half-filled form still saves what they did fill. */
export function cleanValue(schema: S, v: any): any {
  if (schema.type === 'object' && schema.properties && v && typeof v === 'object') {
    const out: S = {};
    for (const [k, p] of Object.entries<S>(schema.properties)) {
      let x = v[k];
      if (k.startsWith('_')) continue;
      if (x === undefined || x === '' || (typeof x === 'number' && Number.isNaN(x))) continue;
      if (p.type === 'array' && p.items?.type === 'object') {
        const req: string[] = p.items.required ?? [];
        x = (x as S[]).map((r) => cleanValue(p.items, r)).filter((r) => req.every((f) => r[f] !== undefined && r[f] !== ''));
      }
      out[k] = x;
    }
    return out;
  }
  return v;
}

type Extras = { xKeys?: string[]; xKeyLabels?: string[]; measured?: string[] };

export function SchemaForm({ schema, value, onChange, hide = [], extras }: { schema: S; value: any; onChange: (v: any) => void; hide?: string[]; extras?: Extras }) {
  if (schema.type !== 'object' || !schema.properties) return null;
  const ex: Extras = extras ?? { xKeys: schema['x-keys'], xKeyLabels: schema['x-key-labels'], measured: schema['x-measured'] };
  const order: string[] = schema['x-order'] ?? Object.keys(schema.properties);
  const entries = order.filter((k) => schema.properties[k] && !hide.includes(k)).map((k) => [k, schema.properties[k]] as [string, S]);
  return (
    <div className="fields">
      {entries.map(([k, p]) => (
        <Field key={k} name={k} schema={p} extras={ex} bare={entries.length === 1 && p.type === 'array' && p.items?.type === 'object'}
          value={value?.[k]} onChange={(x) => onChange({ ...value, [k]: x })} />
      ))}
    </div>
  );
}

function Field({ name, schema, value, onChange, extras, bare }: { name: string; schema: S; value: any; onChange: (v: any) => void; extras: Extras; bare: boolean }) {
  return (
    <div className="field" role="group" aria-label={label(name)}>
      {!bare && <span className="field-label">{label(name)}</span>}
      <Control schema={schema} value={value} onChange={onChange} extras={extras} name={name} />
    </div>
  );
}

function Control({ schema, value, onChange, extras, name }: { schema: S; value: any; onChange: (v: any) => void; extras: Extras; name: string }) {
  const xKeys = extras.xKeys;
  // Record keyed by tools (seat counts, risk tiers): one row per tool.
  if (schema.type === 'object' && schema.additionalProperties && xKeys?.length) {
    const inner = schema.additionalProperties as S;
    return (
      <div className="rows">
        {xKeys.map((k, i) => (
          <div className="row" key={k}>
            <span className="row-key">{extras.xKeyLabels?.[i] ?? k}</span>
            <Control schema={inner} value={value?.[k]} name={k} extras={{}} onChange={(x) => onChange({ ...(value ?? {}), [k]: x })} />
          </div>
        ))}
      </div>
    );
  }
  if (schema.type === 'array' && schema.items?.type === 'object') {
    const rows: S[] = value ?? [];
    const max = schema.maxItems ?? 5;
    return (
      <div className="rows">
        {rows.map((r, i) => {
          // A row already tied to one workflow shows it as its heading; the person only fills the numbers.
          const keyProp = schema.items.properties?.workflow_key;
          const fixed = keyProp?.enum && r.workflow_key && !r._picked ? (keyProp['x-labels']?.[keyProp.enum.indexOf(r.workflow_key)] ?? r.workflow_key) : null;
          const hide = [...(fixed ? ['workflow_key'] : []), ...(fixed && extras.measured?.includes(r.workflow_key) ? ['runs_per_week'] : [])];
          return (
          <div className="card-row" key={i} data-row={r.workflow_key ?? i}>
            {fixed && <b className="row-title">{fixed}</b>}
            <SchemaForm schema={schema.items} value={r} hide={hide} extras={{ ...extras, xKeys: undefined }} onChange={(x) => onChange(rows.map((y, j) => (j === i ? x : y)))} />
            {!fixed && rows.length > (schema.minItems ?? 0) && <button type="button" className="ghost small" onClick={() => onChange(rows.filter((_, j) => j !== i))}>Remove</button>}
          </div>
          );
        })}
        {rows.length < max && <button type="button" className="ghost" onClick={() => onChange([...rows, { _picked: true }])}>+ Add</button>}
      </div>
    );
  }
  if (schema.type === 'array' && schema.items?.enum) {
    const sel: string[] = value ?? [];
    const labels: string[] = schema.items['x-labels'] ?? [];
    return (
      <div className="chips">
        {(schema.items.enum as string[]).map((e, i) => (!schema['x-show'] || schema['x-show'].includes(e) || sel.includes(e)) && (
          <button type="button" key={e} aria-pressed={sel.includes(e)} className={`chip ${sel.includes(e) ? 'on' : ''}`}
            onClick={() => onChange(sel.includes(e) ? sel.filter((x) => x !== e) : [...sel, e])}>{labels[i] ?? human(e)}</button>
        ))}
      </div>
    );
  }
  if (schema.type === 'array') return <TagInput value={value ?? []} onChange={onChange} />;
  if (schema.enum) {
    const labels: string[] = schema['x-labels'] ?? [];
    return (
      <div className="segmented" role="radiogroup">
        {(schema.enum as string[]).map((e, i) => (
          <button type="button" role="radio" aria-checked={value === e} key={e} className={value === e ? 'on' : ''} onClick={() => onChange(e)}>{labels[i] ?? human(e)}</button>
        ))}
      </div>
    );
  }
  if (schema.type === 'integer' && schema.minimum === 1 && schema.maximum === 5) {
    return (
      <div className="segmented scale" role="radiogroup">
        {[1, 2, 3, 4, 5].map((n) => <button type="button" role="radio" aria-checked={value === n} key={n} className={value === n ? 'on' : ''} onClick={() => onChange(n)}>{n}</button>)}
      </div>
    );
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    return <input className="num" type="number" inputMode="decimal" min={schema.minimum} max={schema.maximum} step={schema.type === 'integer' ? 1 : 'any'}
      value={value ?? ''} name={name} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />;
  }
  if (schema.type === 'boolean') {
    return (
      <div className="segmented" role="radiogroup">
        {[true, false].map((b) => <button type="button" role="radio" aria-checked={value === b} key={String(b)} className={value === b ? 'on' : ''} onClick={() => onChange(b)}>{b ? 'Yes' : 'No'}</button>)}
      </div>
    );
  }
  return <input className="text" type="text" maxLength={schema.maxLength} value={value ?? ''} name={name} onChange={(e) => onChange(e.target.value)} />;
}

function TagInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const commit = () => { const t = draft.trim(); if (t && !value.includes(t)) onChange([...value, t]); setDraft(''); };
  return (
    <div className="chips">
      {value.map((t) => <button type="button" key={t} className="chip on" onClick={() => onChange(value.filter((x) => x !== t))}>{t} ×</button>)}
      <input className="tag" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); commit(); } }} />
    </div>
  );
}
