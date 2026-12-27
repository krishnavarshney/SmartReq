/**
 * The plan a model may return, and everything that's checked about it.
 *
 * The format is the safety boundary: a step can only name a saved request, save response fields
 * under new names, fill variables from saved values and use the four kinds of check. There's no
 * way to write a script, URL, header, method or fixed value, whatever the model was told.
 */
import type { Check, CheckType, FlowNode } from '../../types';
import { parseJsonLoose } from '../../ai/client';
import { CHECK_TYPES, inputsOf, isCheck } from '../flowStep';
import { plainText, type Catalogue, type CatalogueEntry, type Need, type Supplier } from './catalogue';
import { ownerOf, resourceOf } from './names';
import { normalizePath, pathState } from './shapes';

export const MAX_STEPS = 20;
/** Beyond this an answer isn't a flow with too many steps, it's a runaway. */
const HARD_LIMIT = 60;
const MAX_CHECKS = 20;

export interface PlanStep {
  /** Catalogue key. */
  request: string;
  /** The model's reason, one line of plain text. */
  why: string;
  /** Request variable → name of the saved value (or variable) that fills it. */
  inputs: Record<string, string>;
  save: { name: string; path: string }[];
  checks: Check[];
  cleanup: boolean;
  /** The flow's own step this one stands for, when a plan changes an existing flow. */
  keep?: FlowNode;
}

export interface Plan {
  name: string;
  steps: PlanStep[];
  /** What the model says it couldn't do with the saved requests. */
  missing: string[];
}

export interface Problem {
  /** Counted from 1. Undefined when it's about the whole plan. */
  step?: number;
  /** `error` goes back to the model. `unconfirmed` and `note` are for the person reviewing. */
  severity: 'error' | 'unconfirmed' | 'note';
  message: string;
}

const lower = (s: string) => s.trim().toLowerCase();
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const NAME = /^[A-Za-z_][\w-]{0,59}$/;

/* ------------------------------------------------------------------ */
/* Reading an answer                                                   */
/* ------------------------------------------------------------------ */

export type ParsedPlan = { ok: true; plan: Plan; problems: Problem[] } | { ok: false; reason: string; problems: Problem[] };

const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'an array' : typeof v === 'object' ? 'an object' : `a ${typeof v}`);

const readCheck = (raw: unknown, at: string): { check?: Check; error?: string } => {
  if (!isObject(raw)) return { error: `${at} must be an object` };
  const { type } = raw;
  if (type !== 'status' && type !== 'exists' && type !== 'type' && type !== 'equals') return { error: `${at} has an unknown type. Use "status", "exists", "type" or "equals"` };
  if (type === 'status') {
    const check = { type, equals: raw.equals } as Check;
    return isCheck(check) ? { check } : { error: `${at}: "equals" must be a status code as a number, such as 201` };
  }
  const { path } = raw;
  if (typeof path !== 'string' || path.length > 200) return { error: `${at}: "path" must be a string` };
  if (type === 'exists') return { check: { type, path: tidyPath(path) } };
  if (type === 'type') return CHECK_TYPES.includes(raw.is as CheckType) ? { check: { type, path: tidyPath(path), is: raw.is as CheckType } } : { error: `${at}: "is" must be one of ${CHECK_TYPES.join(', ')}` };
  const check = { type, path: tidyPath(path), value: raw.value } as Check;
  if (!isCheck(check)) return { error: `${at}: "value" must be a string, number, boolean or null` };
  const { value } = check as Extract<Check, { type: 'equals' }>;
  if (typeof value === 'string' && value.length > 500) return { error: `${at}: "value" is too long` };
  if (typeof value === 'string' && /\{\{.*\}\}/.test(value)) return { error: `${at}: "value" can't use a variable. Check "exists" instead` };
  return { check };
};

/** `$.items[].id` → `items[0].id`. Only notation changes: the path still points at the same field. */
const tidyPath = (path: string) => path.trim().replace(/^\$\.?/, '').replace(/\[\s*\*?\s*\]/g, '[0]');

/** Read a model's answer. Unknown fields are dropped; wrong types are reported and left out, never converted. */
export const parsePlan = (text: string): ParsedPlan => {
  const raw = parseJsonLoose(text);
  if (raw === undefined) return { ok: false, reason: 'The answer was not JSON.', problems: [{ severity: 'error', message: 'The answer must be one JSON object and nothing else.' }] };
  if (!isObject(raw)) return { ok: false, reason: 'The answer was not a plan.', problems: [{ severity: 'error', message: `The answer must be a JSON object with "steps", not ${typeOf(raw)}.` }] };
  const problems: Problem[] = [];
  const missing = Array.isArray(raw.missing) ? raw.missing.filter((m): m is string => typeof m === 'string' && !!m.trim()).slice(0, 10).map((m) => plainText(m, 200)) : [];
  if (!Array.isArray(raw.steps)) {
    if (missing.length && raw.steps === undefined) return { ok: true, plan: { name: '', steps: [], missing }, problems };
    return { ok: false, reason: 'The answer had no list of steps.', problems: [{ severity: 'error', message: '"steps" must be an array.' }] };
  }
  if (raw.steps.length > HARD_LIMIT) return { ok: false, reason: `The answer had ${raw.steps.length} steps.`, problems: [{ severity: 'error', message: `Use at most ${MAX_STEPS} steps.` }] };

  const steps: PlanStep[] = [];
  raw.steps.forEach((rawStep: unknown, i) => {
    const step = i + 1;
    const report = (message: string) => problems.push({ step, severity: 'error', message });
    if (!isObject(rawStep) || typeof rawStep.requestId !== 'string') {
      report(isObject(rawStep) ? '"requestId" must be a string from the catalogue.' : 'A step must be an object.');
      // Kept as an empty place, so the steps after it keep the numbers the model gave them.
      steps.push({ request: '', why: '', inputs: {}, save: [], checks: [], cleanup: false });
      return;
    }
    const out: PlanStep = { request: rawStep.requestId.trim().slice(0, 200), why: typeof rawStep.why === 'string' ? plainText(rawStep.why, 160) : '', inputs: {}, save: [], checks: [], cleanup: false };

    if (rawStep.cleanup !== undefined) {
      if (typeof rawStep.cleanup === 'boolean') out.cleanup = rawStep.cleanup;
      else report('"cleanup" must be true or false.');
    }
    if (rawStep.inputs !== undefined) {
      if (!isObject(rawStep.inputs)) report('"inputs" must be an object such as {"id": "userId"}.');
      else
        for (const [name, value] of Object.entries(rawStep.inputs).slice(0, 40)) {
          const variable = typeof value === 'string' ? value.trim().replace(/^\{\{\s*|\s*\}\}$/g, '') : '';
          // A name, not a value: a literal here would let the model choose what goes in a URL.
          if (NAME.test(variable)) out.inputs[name.trim().replace(/^:|^\{\{\s*|\s*\}\}$/g, '')] = variable;
          else report(`The input "${plainText(name, 40)}" must be the name of a saved value, not a value.`);
        }
    }
    if (rawStep.save !== undefined) {
      if (!Array.isArray(rawStep.save)) report('"save" must be an array.');
      else
        rawStep.save.slice(0, 20).forEach((s: unknown) => {
          if (!isObject(s) || typeof s.name !== 'string' || typeof s.path !== 'string' || !s.path.trim() || s.path.length > 200) return report('Each "save" needs a "name" and a "path", both strings.');
          const name = s.name.trim();
          if (!NAME.test(name)) return report(`"${plainText(name, 40)}" can't be used as a name. Use letters, digits, "_" and "-".`);
          out.save.push({ name, path: tidyPath(s.path) });
        });
    }
    if (rawStep.checks !== undefined) {
      if (!Array.isArray(rawStep.checks)) report('"checks" must be an array.');
      else
        rawStep.checks.slice(0, MAX_CHECKS).forEach((c: unknown, n) => {
          const { check, error } = readCheck(c, `Check ${n + 1}`);
          if (check) out.checks.push(check);
          else report(`${error}.`);
        });
    }
    steps.push(out);
  });
  return { ok: true, plan: { name: typeof raw.name === 'string' ? plainText(raw.name, 80) : '', steps, missing }, problems };
};

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

const findEntry = (byKey: Map<string, CatalogueEntry>, request: string): CatalogueEntry | undefined => byKey.get(request) ?? byKey.get(lower(request));

/** Keys and real request ids both work: models copy either. */
export const indexEntries = (catalogue: Catalogue): Map<string, CatalogueEntry> => new Map([...catalogue.entries.map((e) => [e.requestId, e] as const), ...catalogue.entries.map((e) => [e.key, e] as const)]);

const headerSaves = (step: PlanStep) => (step.keep?.extractions ?? []).filter((e) => e.source === 'HEADER' && e.name.trim());
/** The variable a template is, when it's nothing but one: `{{userId}}`. */
export const variableOf = (template: string): string | undefined => /^\s*\{\{\s*([A-Za-z_][\w-]*)\s*\}\}\s*$/.exec(template)?.[1];
/** Inputs someone typed by hand that a plan can't express, such as a fixed value. They're kept as they are. */
const literalInputs = (step: PlanStep) => new Set((step.keep ? inputsOf(step.keep) : []).filter(([, t]) => !variableOf(t)).map(([name]) => lower(name)));

interface Saver {
  step: number;
  /** Undefined for a header, which the catalogue knows nothing about. */
  path?: string;
}

/** Who sets a variable before step `index`; the latest wins, as it does when the flow runs. */
const saverOf = (steps: PlanStep[], index: number, name: string): Saver | undefined => {
  for (let i = index - 1; i >= 0; i--) {
    const save = [...steps[i].save].reverse().find((s) => lower(s.name) === lower(name));
    if (save) return { step: i, path: save.path };
    if (headerSaves(steps[i]).some((e) => lower(e.name) === lower(name))) return { step: i };
  }
  return undefined;
};

const camel = (entity: string, attribute: string) => [...entity.split(' '), attribute].filter(Boolean).map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('');

/** Connect what the model left loose, using the catalogue. Returns a new plan. */
export const wirePlan = (plan: Plan, catalogue: Catalogue): Plan => {
  const byKey = indexEntries(catalogue);
  const steps: PlanStep[] = plan.steps.map((s) => ({ ...s, inputs: { ...s.inputs }, save: s.save.map((x) => ({ ...x })) }));

  steps.forEach((step) => {
    const entry = findEntry(byKey, step.request);
    if (!entry) return;
    step.request = entry.key;
    // `response.id` or `body.id` for `id`: how models talk about a response.
    const fix = (path: string) => {
      const inner = path.replace(/^(response|body|response\.body|res|json)\./i, '');
      return inner !== path && pathState(entry.shape, path) === 'missing' && pathState(entry.shape, inner) === 'confirmed' ? inner : path;
    };
    step.save.forEach((s) => (s.path = fix(s.path)));
    step.checks = step.checks.map((c) => (c.type === 'status' ? c : { ...c, path: fix(c.path) }));
    // Inputs for things the request doesn't use do nothing, so they'd only confuse the review.
    step.inputs = Object.fromEntries(
      Object.entries(step.inputs).flatMap(([name, variable]) => {
        const need = entry.needs.find((n) => lower(n.name) === lower(name));
        return need ? [[need.name, variable]] : [];
      })
    );
  });

  /** Save `supplier.path` on a step, reusing a save that's already there. Returns the variable's name. */
  const saveAs = (at: number, before: number, supplier: Supplier, need: Need, entry: CatalogueEntry): string => {
    const existing = steps[at].save.find((s) => normalizePath(s.path) === normalizePath(supplier.path));
    // Still the one that counts when the later step runs?
    if (existing && saverOf(steps, before, existing.name)?.step === at) return existing.name;
    const generic = need.meaning.kind === 'id' && !need.meaning.entity;
    const supplied = findEntry(byKey, steps[at].request);
    const base = generic ? camel((supplied && ownerName(supplied, need, entry)) || 'record', 'id') : /^[A-Za-z_][\w-]*$/.test(need.name) ? need.name : camel(need.meaning.text, '');
    const taken = (name: string) => catalogue.hostVariables.has(lower(name)) || steps.some((s, i) => i !== at && (s.save.some((x) => lower(x.name) === lower(name)) || headerSaves(s).some((x) => lower(x.name) === lower(name)))) || steps[at].save.some((x) => lower(x.name) === lower(name));
    let name = base;
    for (let n = 2; taken(name); n++) name = `${base}${n}`;
    steps[at].save.push({ name, path: supplier.path });
    return name;
  };

  steps.forEach((step, i) => {
    const entry = findEntry(byKey, step.request);
    if (!entry) return;
    for (const need of entry.needs) {
      // A fixed input someone typed in the flow stays theirs.
      if (step.inputs[need.name] === undefined && literalInputs(step).has(lower(need.name))) continue;
      /** The best earlier step that can supply this need; the later one when two are equal. */
      let best: { at: number; supplier: Supplier } | undefined;
      for (let at = 0; at < i; at++) {
        const supplier = need.suppliers.find((s) => s.key === findEntry(byKey, steps[at].request)?.key);
        if (supplier && (!best || supplier.score >= best.supplier.score)) best = { at, supplier };
      }
      const variable = step.inputs[need.name] ?? (need.pathVariable ? undefined : need.name);
      const saver = variable === undefined ? undefined : saverOf(steps, i, variable);
      if (saver) {
        // `{{id}}` saved from an order doesn't fill a user's `{{id}}`, though the name matches.
        const generic = step.inputs[need.name] === undefined && need.meaning.kind === 'id' && !need.meaning.entity;
        const from = findEntry(byKey, steps[saver.step].request);
        const offered = need.suppliers.find((s) => s.key === from?.key && s.confirmed);
        // The right step and name with a wrong path (`user.id` for `id`): the catalogue knows the path.
        if (from && offered && saver.path !== undefined && pathState(from.shape, saver.path) === 'missing') {
          const wrong = steps[saver.step].save.find((s) => s.path === saver.path && lower(s.name) === lower(variable!));
          if (wrong) wrong.path = offered.path;
          continue;
        }
        if (!generic || !best || step.keep || saver.path === undefined || need.suppliers.some((s) => s.key === from?.key && normalizePath(s.path) === normalizePath(saver.path!))) continue;
      } else {
        const has = step.inputs[need.name] === undefined ? need.value === 'set' || need.value === 'script' : catalogue.variables.has(lower(step.inputs[need.name]));
        // The environment has a user id, but this flow made its own user (or signed in): use that one.
        // In a flow that already exists, that choice was somebody's.
        if (has && (step.keep || !best?.supplier.creates)) continue;
      }
      if (!best) continue;
      const name = saveAs(best.at, i, best.supplier, need, entry);
      if (!need.pathVariable && lower(name) === lower(need.name)) delete step.inputs[need.name];
      else step.inputs[need.name] = name;
    }
  });
  return { ...plan, steps };
};

/** What to call an id saved for a plain `{{id}}`: the thing it belongs to. */
const ownerName = (supplier: CatalogueEntry, need: Need, consumer: CatalogueEntry): string => {
  const path = (need.place === 'path' ? consumer : supplier).url.split('?')[0];
  return need.place === 'path' ? ownerOf(path, need.name) || resourceOf(path) : resourceOf(path);
};

/* ------------------------------------------------------------------ */
/* Checking                                                            */
/* ------------------------------------------------------------------ */

const near = (entry: CatalogueEntry, path: string): string => {
  const last = path.split(/[.[\]]+/).filter(Boolean).pop()?.toLowerCase() ?? '';
  const fields = [...entry.shape.fields.keys()].filter(Boolean);
  const hits = fields.filter((f) => last && f.toLowerCase().includes(last));
  const shown = (hits.length ? hits : fields.filter((f) => !f.includes('.'))).slice(0, 8);
  return shown.length ? ` It has ${shown.join(', ')}.` : '';
};

/** Everything wrong with a plan, in words both the model and the person can use. */
export const checkPlan = (plan: Plan, catalogue: Catalogue): Problem[] => {
  const byKey = indexEntries(catalogue);
  const problems: Problem[] = [];
  if (plan.steps.length > MAX_STEPS) problems.push({ severity: 'error', message: `The flow has ${plan.steps.length} steps. The limit is ${MAX_STEPS}.` });
  plan.steps.forEach((step, i) => {
    const add = (severity: Problem['severity'], message: string) => problems.push({ step: i + 1, severity, message });
    const entry = findEntry(byKey, step.request);
    if (!entry) {
      if (step.request) add('error', `There is no request called "${plainText(step.request, 60)}".`);
      return;
    }

    for (const name of entry.unsetHost) add('note', `{{${name}}} has no value, so this can't be sent yet. Choose an environment that sets it.`);
    for (const need of entry.needs) {
      const label = need.pathVariable ? `:${need.name}` : `{{${need.name}}}`;
      const variable = step.inputs[need.name];
      if (variable === undefined && literalInputs(step).has(lower(need.name))) continue;
      const name = variable ?? (need.pathVariable ? undefined : need.name);
      if (name !== undefined && saverOf(plan.steps, i, name)) continue;
      const later = name === undefined ? -1 : plan.steps.findIndex((s, at) => at >= i && s.save.some((x) => lower(x.name) === lower(name)));
      const cause = later === i ? `"${name}" is saved by this same step, after it's needed` : later > i ? `"${name}" is saved by step ${later + 1}, which runs later` : undefined;
      if (variable !== undefined) {
        if (!catalogue.variables.has(lower(variable))) add('error', `${label} takes its value from "${variable}", but ${cause ?? 'no earlier step saves it'}.`);
      } else if (need.value === 'none') {
        const options = need.suppliers.slice(0, 2).map((s) => `"${s.path}" from ${s.key}`);
        add('error', `${label} has no value: ${cause ?? 'no earlier step or variable sets it'}.${options.length ? ` It could come from ${options.join(' or ')}.` : ''}`);
      } else if (need.value === 'empty') add('note', `${label} is empty in your variables.`);
    }

    for (const save of step.save) {
      if (catalogue.hostVariables.has(lower(save.name))) {
        add('error', `"${save.name}" decides which server requests go to, so a response can't set it. Use another name.`);
        continue;
      }
      const state = pathState(entry.shape, save.path);
      if (state === 'missing') add('error', `The response of ${entry.key} has no "${plainText(save.path, 80)}".${near(entry, save.path)}`);
      else if (state === 'unconfirmed') add('unconfirmed', `"${plainText(save.path, 80)}" hasn't been seen in this response, so "${save.name}" may stay empty.`);
    }
    const failing = step.checks.some((c) => c.type === 'status' && c.equals >= 300);
    for (const check of step.checks) {
      if (check.type === 'status') continue;
      const state = pathState(entry.shape, check.path);
      if (state === 'confirmed') continue;
      // Only successful responses are known, so nothing can be said about an expected 404's body.
      if (state === 'missing' && !failing) add('error', `A check reads "${plainText(check.path, 80)}", which the response of ${entry.key} doesn't have.${near(entry, check.path)}`);
      else add('unconfirmed', `A check reads "${plainText(check.path, 80)}", which hasn't been seen in this response.`);
    }
  });
  return problems;
};

/** A plan without the saves that would let a response pick the server. Applied even when the repairs ran out. */
export const dropUnsafeSaves = (plan: Plan, catalogue: Catalogue): Plan => ({
  ...plan,
  steps: plan.steps.map((s) => ({ ...s, save: s.save.filter((x) => !catalogue.hostVariables.has(lower(x.name))) })),
});
