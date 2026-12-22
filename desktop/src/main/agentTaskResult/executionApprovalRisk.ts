import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';

export const RISK_CONFIRMATION_HEADER = 'X-Basil-Risk-Confirmed';
export const RISK_CONFIRMATION_DECLINED_MESSAGE = 'The change was not confirmed.';

export interface RiskConfirmationPrompt {
  title: string;
  message: string;
}

/** Reads the backend's 428 `risk_confirmation_required` body, as `ExecutionApprovalRiskConfirmation.confirmationPrompt` does. */
export function riskConfirmationPrompt(status: number, data: unknown): RiskConfirmationPrompt | null {
  if (status !== 428 || !data || typeof data !== 'object') return null;
  const detail = (data as { detail?: unknown }).detail;
  if (!detail || typeof detail !== 'object') return null;
  const { code, title, message } = detail as Record<string, unknown>;
  if (code !== 'risk_confirmation_required' || typeof title !== 'string' || !title || typeof message !== 'string' || !message) return null;
  return { title, message };
}

/** `ExecutionApprovalRiskConfirmationError.declined`. */
export class RiskConfirmationDeclinedError extends Error {
  constructor() {
    super(RISK_CONFIRMATION_DECLINED_MESSAGE);
    this.name = 'RiskConfirmationDeclinedError';
  }
}

/** `ExecutionApprovalRiskConfirmation.send`: a 428 risk prompt is put to the user, and only an explicit Allow resends the request with the confirmation header. Any status of 400 or more afterward throws `BackendHttpError`. */
export async function requestConfirmingExecutionApprovalRisk(
  api: Pick<BackendApiClient, 'requestRaw'>,
  method: 'POST' | 'PUT',
  routePath: string,
  body: unknown,
  confirm: (prompt: RiskConfirmationPrompt) => Promise<boolean>,
  timeoutMs = 120_000,
): Promise<unknown> {
  let response = await api.requestRaw(method, routePath, body, {}, timeoutMs);
  const prompt = riskConfirmationPrompt(response.status, response.data);
  if (prompt) {
    if (!(await confirm(prompt))) throw new RiskConfirmationDeclinedError();
    response = await api.requestRaw(method, routePath, body, { [RISK_CONFIRMATION_HEADER]: 'true' }, timeoutMs);
  }
  if (response.status >= 400) throw new BackendHttpError(response.status, method, routePath, JSON.stringify(response.data ?? ''));
  return response.data;
}
