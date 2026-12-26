export interface ConversationModelSubstitution {
  requestedModelId: string;
  answeredModelId: string | null;
  reason: string;
}

/** Reads the note the backend stores when the model the person selected could not be used and another model answered. */
export function conversationModelSubstitution(metadata: Record<string, unknown>): ConversationModelSubstitution | null {
  const raw = metadata.model_substitution;
  if (typeof raw !== 'object' || raw === null) return null;
  const details = raw as Record<string, unknown>;
  const requestedModelId = typeof details.requested_model_id === 'string' ? details.requested_model_id.trim() : '';
  if (!requestedModelId) return null;
  const answeredModelId = typeof details.answered_model_id === 'string' && details.answered_model_id.trim()
    ? details.answered_model_id.trim()
    : null;
  const reason = typeof details.reason === 'string' ? details.reason.trim() : '';
  return { requestedModelId, answeredModelId, reason };
}

/** One sentence naming the unavailable model, why, and the model that answered instead. */
export function conversationModelSubstitutionText(
  substitution: ConversationModelSubstitution,
  modelDisplayNames: ReadonlyMap<string, string>,
): string {
  const requestedName = modelDisplayNames.get(substitution.requestedModelId) ?? substitution.requestedModelId;
  const reason = substitution.reason ? ` (${substitution.reason})` : '';
  if (!substitution.answeredModelId) return `${requestedName} was unavailable${reason}, so a different model answered.`;
  const answeredName = modelDisplayNames.get(substitution.answeredModelId) ?? substitution.answeredModelId;
  return `${requestedName} was unavailable${reason}. This reply was written by ${answeredName}.`;
}
