/** Projection of the rc.4 live LLM registry into the panel's model picker contract. */
import type { Context } from '@deepseek-ai/cordis'

export interface ModelSelectionView {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

export interface ModelReasoningEffort {
  readonly id: string
  readonly name: string
  readonly description?: string
}

export interface ModelReasoning {
  readonly efforts: readonly ModelReasoningEffort[]
  readonly defaultEffort?: string
}

export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly reasoning?: ModelReasoning
}

export interface ModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogModel[]
}

export interface ModelCatalogFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

export interface ModelCatalog {
  readonly default: ModelSelectionView
  readonly routableProviders: readonly string[]
  readonly groups: readonly ModelProviderGroup[]
  readonly failures: readonly ModelCatalogFailure[]
}

interface DefaultModelSource {
  currentSelection(): ModelSelectionView
}

/**
 * Build the browser model catalog from the live rc.4 LLM registry.
 * A provider that fails discovery is reported separately without hiding healthy providers.
 */
export async function buildModelCatalog(ctx: Context): Promise<ModelCatalog> {
  const providers = ctx.llm.listProviders()
  const groups: ModelProviderGroup[] = []
  const failures: ModelCatalogFailure[] = []
  for (const provider of providers) {
    try {
      const models = await ctx.llm.listModels(provider.id)
      const entries: ModelCatalogModel[] = []
      for (const model of models) {
        const resolved = await ctx.llm.resolveModelInfo(provider.id, model.id)
        const reasoning: ModelReasoning | undefined = resolved.reasoning === undefined
          ? undefined
          : {
              efforts: resolved.reasoning.efforts.map(effort => ({
                id: String(effort.id),
                name: effort.name,
                ...(effort.description === undefined ? {} : { description: effort.description }),
              })),
              ...(resolved.reasoning.defaultEffort === undefined ? {} : { defaultEffort: String(resolved.reasoning.defaultEffort) }),
            }
        entries.push({
          id: model.id,
          name: model.name,
          ...(model.description === undefined ? {} : { description: model.description }),
          ...(reasoning === undefined ? {} : { reasoning }),
        })
      }
      if (entries.length > 0) groups.push({ id: provider.id, name: provider.name, models: entries })
    } catch (error) {
      failures.push({ id: provider.id, name: provider.name, message: error instanceof Error ? error.message : String(error) })
    }
  }
  const selection = (ctx.get('agentDefaultModel') as DefaultModelSource | undefined)?.currentSelection()
  return {
    default: selection === undefined ? { provider: '', model: '' } : { ...selection },
    routableProviders: groups.map(group => group.id),
    groups,
    failures,
  }
}
