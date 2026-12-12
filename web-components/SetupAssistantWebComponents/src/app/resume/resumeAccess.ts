import type {
  SetupAgentModelAccess,
  SetupAgentModelAccessOptionsResponse,
  SetupAgentModelAccessSelectRequest,
  SetupAgentModelAccessSelectResponse,
} from '@/types'

interface ResumeAccessDependencies {
  fetchOptions: () => Promise<SetupAgentModelAccessOptionsResponse>
  selectAccess: (request: SetupAgentModelAccessSelectRequest) => Promise<SetupAgentModelAccessSelectResponse>
}

/**
 * The model route a resumed setup session should use.
 *
 * A saved local route is only as good as the model on disk. When that model has since been deleted, resuming it would load nothing and fail on the first message, so this switches to a provider key the person already saved. With no such key the saved route is returned unchanged, and the setup conversation's own failure banner offers the other routes.
 */
export async function resolveResumeAccess(
  saved: SetupAgentModelAccess,
  { fetchOptions, selectAccess }: ResumeAccessDependencies,
): Promise<SetupAgentModelAccess> {
  if (saved.mode !== 'local') return saved
  try {
    const { options } = await fetchOptions()
    const local = options.find(option => option.mode === 'local')
    if (!local || local.downloaded !== false) return saved
    const provider = options.find(option => option.mode === 'provider_key')
    if (!provider || provider.requires_provider_key_input || !provider.provider || !provider.model_id) return saved
    const response = await selectAccess({ mode: 'provider_key', provider: provider.provider, model_id: provider.model_id })
    return response.access.resolved ? response.access : saved
  } catch {
    return saved
  }
}
