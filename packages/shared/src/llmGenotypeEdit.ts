import { LLMGenotypeSchema, type LLMGenotypeEdit } from './schemas.js';

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** Largest size (either sign) of each value of a joint on the shared rhythm. */
const LINKED_LIMITS = {
  delay: 2 * Math.PI,
  offset: 1,
  touchPhase: 8,
  touchOffset: 1,
  pitchOffset: 3,
  rollOffset: 3,
};

function coerceNodesArray(nodes: unknown): unknown[] | undefined {
  if (Array.isArray(nodes)) return nodes;
  if (nodes && typeof nodes === 'object') {
    return Object.values(nodes as Record<string, unknown>);
  }
  return undefined;
}

/** Coerce common LLM mistakes before Zod validation. */
export function normalizeGenotypeEdit(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const edit = { ...(raw as Record<string, unknown>) };

  for (const key of ['genotype', 'edit', 'body', 'bodyPlan'] as const) {
    const nested = edit[key];
    if (nested && typeof nested === 'object') {
      const n = nested as Record<string, unknown>;
      if (edit.nodes == null && n.nodes != null) edit.nodes = n.nodes;
      if (edit.rootId == null && n.rootId != null) edit.rootId = n.rootId;
      if (edit.frequency == null && n.frequency != null) edit.frequency = n.frequency;
    }
  }

  const nodes = coerceNodesArray(edit.nodes);
  if (!nodes) return edit;

  return {
    ...edit,
    frequency: edit.frequency == null ? undefined : clamp(Number(edit.frequency), 0.2, 1.6),
    rootId: String(edit.rootId ?? ''),
    reasoning: String(edit.reasoning ?? ''),
    nodes: nodes.map((node) => {
      if (!node || typeof node !== 'object') return node;
      const n = node as Record<string, unknown>;
      const shape = n.shape === 'box' || n.shape === 'capsule' ? n.shape : 'capsule';

      const dimsRaw = Array.isArray(n.dimensions) ? n.dimensions.map(Number) : [0.1, 0.1, 0.1];
      const dimensions = [
        clamp(dimsRaw[0] ?? 0.1, 0.02, 2),
        clamp(dimsRaw[1] ?? 0.1, 0.02, 2),
        clamp(dimsRaw[2] ?? 0.1, 0.02, 2),
      ];

      const jointRaw =
        n.joint && typeof n.joint === 'object' ? (n.joint as Record<string, unknown>) : {};
      const jointType =
        jointRaw.type === 'hinge' || jointRaw.type === 'universal' || jointRaw.type === 'fixed'
          ? jointRaw.type
          : 'hinge';
      const limitsRaw = Array.isArray(jointRaw.limits) ? jointRaw.limits.map(Number) : [-1, 1];
      const limits = [limitsRaw[0] ?? -1, limitsRaw[1] ?? 1];
      const axisRaw = Array.isArray(jointRaw.axis) ? jointRaw.axis.map(Number) : undefined;
      const axis =
        axisRaw && axisRaw.length >= 3
          ? [axisRaw[0] ?? 0, axisRaw[1] ?? 0, axisRaw[2] ?? 1]
          : undefined;

      const children = Array.isArray(n.children)
        ? n.children.map((c) => {
            if (typeof c === 'string') return c;
            if (c && typeof c === 'object') {
              const child = c as Record<string, unknown>;
              const id = String(child.id ?? child.childNodeId ?? '');
              const posRaw = Array.isArray(child.position) ? child.position.map(Number) : undefined;
              const rotRaw = Array.isArray(child.rotation) ? child.rotation.map(Number) : undefined;
              if (!posRaw || posRaw.length < 3) return id;
              return {
                id,
                position: [posRaw[0] ?? 0, posRaw[1] ?? 0, posRaw[2] ?? 0],
                ...(rotRaw && rotRaw.length >= 4
                  ? {
                      rotation: [
                        rotRaw[0] ?? 0,
                        rotRaw[1] ?? 0,
                        rotRaw[2] ?? 0,
                        rotRaw[3] ?? 1,
                      ],
                    }
                  : {}),
              };
            }
            return String(c);
          })
        : [];

      const neurons = Array.isArray(n.neurons)
        ? n.neurons.map((spec) => {
            if (!spec || typeof spec !== 'object') return spec;
            const s = spec as Record<string, unknown>;
            const kind =
              s.kind === 'oscillator' || s.kind === 'sensor' || s.kind === 'motor' || s.kind === 'linked'
                ? s.kind
                : 'motor';
            const out: Record<string, unknown> = { kind };
            if (s.frequency != null) out.frequency = Number(s.frequency);
            if (s.phase != null) out.phase = Number(s.phase);
            if (s.amplitude != null) out.amplitude = Number(s.amplitude);
            if (s.weight != null) out.weight = Number(s.weight);
            if (s.dutyCycle != null) {
              out.dutyCycle = clamp(Number(s.dutyCycle), 0.15, 1);
            }
            for (const [key, limit] of Object.entries(LINKED_LIMITS)) {
              if (s[key] != null) out[key] = clamp(Number(s[key]), -limit, limit);
            }
            if (s.ratio != null) out.ratio = Number(s.ratio) >= 1.5 ? 2 : 1;
            return out;
          })
        : undefined;

      return {
        id: String(n.id ?? ''),
        shape,
        dimensions,
        joint: axis ? { type: jointType, limits, axis } : { type: jointType, limits },
        children,
        ...(neurons ? { neurons } : {}),
      };
    }),
  };
}

/** Normalize LLM output, then validate against the canonical schema. */
export function parseGenotypeEdit(raw: unknown): LLMGenotypeEdit {
  return LLMGenotypeSchema.parse(normalizeGenotypeEdit(raw));
}

export function tryParseGenotypeEdit(
  raw: unknown,
): { ok: true; edit: LLMGenotypeEdit } | { ok: false; error: string } {
  try {
    return { ok: true, edit: parseGenotypeEdit(raw) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
