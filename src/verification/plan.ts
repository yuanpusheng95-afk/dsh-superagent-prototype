/** Per-application verification policy: which evidence layers apply to a phase and set of changed paths. */
import { z } from 'zod'

const Identifier = (label: string) => z.string().trim().min(1).max(64).regex(/^[a-z][a-z0-9-]*$/, `${label} must be lowercase letters, digits and hyphens, starting with a letter`)

export const VerificationPhaseSchema = z.enum(['ready', 'merge', 'release', 'nightly'])
export type VerificationPhase = z.infer<typeof VerificationPhaseSchema>

export const VerificationLayerSchema = z.object({
  id: Identifier('Layer id'),
  name: z.string().trim().min(1).max(160),
  kind: z.enum(['host-command', 'browser-e2e', 'desktop-e2e', 'manual-evidence']),
  phases: z.array(VerificationPhaseSchema).min(1).default(['ready']),
  /** When present, the layer applies only if at least one changed path matches one of these globs. */
  anyChangedPaths: z.array(z.string().trim().min(1).max(300)).max(100).optional(),
  /** When present, the change must also include at least one path matching one of these globs (e.g. src + tests). */
  alsoAnyChangedPaths: z.array(z.string().trim().min(1).max(300)).max(100).optional(),
  gateId: Identifier('Gate id').optional(),
  command: z.string().trim().min(1).max(2000).optional(),
  recipe: z.string().trim().min(1).max(300).optional(),
  required: z.boolean().default(true),
  /** `planned` is visible policy, but not yet enforced by the Host gate runner. */
  status: z.enum(['active', 'planned']).default('active'),
  evidence: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
  timeoutSeconds: z.number().int().min(1).max(1800).optional(),
}).strict().superRefine((layer, context) => {
  if (layer.kind === 'host-command') {
    if (!layer.gateId && !layer.command) context.addIssue({ code: 'custom', path: ['gateId'], message: 'host-command layers need a gateId or command' })
  } else if (layer.kind !== 'manual-evidence' && !layer.command && !layer.recipe) {
    context.addIssue({ code: 'custom', path: ['recipe'], message: `${layer.kind} layers need a command or recipe` })
  }
})
export type VerificationLayer = z.infer<typeof VerificationLayerSchema>

export const VerificationPlanSchema = z.object({
  version: z.literal(1),
  profile: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  layers: z.array(VerificationLayerSchema).min(1).max(64),
}).strict().superRefine((plan, context) => {
  const seen = new Set<string>()
  for (const [index, layer] of plan.layers.entries()) {
    if (seen.has(layer.id)) context.addIssue({ code: 'custom', path: ['layers', index, 'id'], message: `Duplicate verification layer id: ${layer.id}` })
    seen.add(layer.id)
  }
})
export type VerificationPlan = z.infer<typeof VerificationPlanSchema>

export interface VerificationSelectionContext {
  phase: VerificationPhase
  changedPaths?: readonly string[]
}

function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '')
}

/** Convert a small, documented glob subset (`*`, `**`, `?`) into an anchored RegExp. */
export function verificationGlob(pattern: string): RegExp {
  const glob = normalizePath(pattern)
  let source = ''
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]!
    if (char === '*') {
      if (glob[index + 1] === '*') {
        if (glob[index + 2] === '/') { source += '(?:.*/)?'; index += 2 } else { source += '.*'; index += 1 }
      } else source += '[^/]*'
    } else if (char === '?') source += '[^/]'
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

function layerMatches(layer: VerificationLayer, changedPaths: readonly string[]): boolean {
  const matches = (globs: readonly string[] | undefined): boolean => {
    if (!globs?.length) return true
    const patterns = globs.map(verificationGlob)
    return changedPaths.some(path => patterns.some(pattern => pattern.test(normalizePath(path))))
  }
  return matches(layer.anyChangedPaths) && matches(layer.alsoAnyChangedPaths)
}

/** Select layers for a phase and optional changed-path set; planned layers are selected too, with their status intact. */
export function selectVerificationLayers(plan: VerificationPlan, context: VerificationSelectionContext): VerificationLayer[] {
  const parsed = VerificationPlanSchema.parse(plan)
  const changedPaths = context.changedPaths ?? []
  return parsed.layers.filter(layer => layer.phases.includes(context.phase) && layerMatches(layer, changedPaths))
}

/** Required selected layers that are declared but not yet runnable/enforced. */
export function plannedRequiredLayers(layers: readonly VerificationLayer[]): VerificationLayer[] {
  return layers.filter(layer => layer.required && layer.status === 'planned')
}
