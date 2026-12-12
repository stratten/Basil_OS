import { useState } from 'react';
import type { ExecutionApprovalRequest } from '../../types';
import * as api from '../../services/api';
import { agentStore } from '../../store/agentStore';
import { ContinueCircleIcon, DockCircleIcon, PopOutCircleIcon, StopCircleIcon } from '@shared/windowChrome/CircleControlIcons';
import { DecisionActions, DecisionButton } from './DecisionButton';
import ResponseCountdown from './ResponseCountdown';
import { parseResponseTimeLimit } from './responseTimeLimit';
import { formatTimeOfDayForDisplay } from '@shared/format/timestampDisplay';
import { getDateDisplayPreferences } from '@shared/format/dateDisplayStore';

interface Props {
  agentTaskId: string;
  approval: ExecutionApprovalRequest;
  embedded?: boolean;
  /** Draws the card in the flow of the task, with no backdrop and no claim on the window's size, instead of as a popup over it. */
  inline?: boolean;
  /** Moves the request between the popup and the task. Absent inside a stack, where the stack's own row has the button. */
  onChangePresentation?: () => void;
}

function formatExpiry(expiresAt?: number): string | null {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null;
  return formatTimeOfDayForDisplay(expiresAt * 1000, getDateDisplayPreferences());
}

export default function CommandInputRequestCard({ agentTaskId, approval, embedded = false, inline = false, onChangePresentation }: Props) {
  const metadata = approval.command_input;
  const [value, setValue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const secret = metadata?.secret ?? false;
  const prompt = metadata?.prompt || approval.reason;
  const timeLimit = parseResponseTimeLimit(metadata?.time_limit);
  // Older backends send only the expiry time, so the plain "Waiting until" line stays as their fallback.
  const expiry = timeLimit ? null : formatExpiry(metadata?.expires_at);
  const inputId = `command-input-${approval.approval_id}`;

  const finish = (message: string) => {
    agentStore.removeApproval(agentTaskId, approval.approval_id);
    agentStore.updateProgressStep(agentTaskId, message, true, false);
  };

  const submit = async (action: 'answer' | 'cancel') => {
    if (!metadata) {
      setError('This input request is missing its details. Stop the task and try again.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.submitCommandInput({
        request_id: metadata.request_id,
        agent_task_id: metadata.agent_task_id,
        action,
        value: action === 'answer' ? value : undefined,
      });
      setValue('');
      finish(action === 'answer' ? 'Input sent, continuing...' : 'Command stopped, continuing...');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/\((404|409)\)|not pending/i.test(message)) {
        setValue('');
        finish('The command is no longer waiting for input.');
        return;
      }
      setError(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={embedded ? 'approval-set-card' : inline ? 'approval-inline' : 'overlay-backdrop'}>
      <form
        className={`overlay-card${inline && !embedded ? ' approval-card--inline' : ''}`}
        aria-label="Command input request"
        data-agent-desk-interactive-overlay={inline ? undefined : 'true'}
        data-preferred-content-width={inline ? undefined : 480}
        style={inline ? undefined : { maxWidth: 'clamp(360px, 60vw, 480px)' }}
        onSubmit={event => {
          event.preventDefault();
          void submit('answer');
        }}
      >
        <div className="overlay-title">Command Needs Your Input</div>
        <div className="overlay-body">
          <div
            className="command-display"
            style={{ marginBottom: 'var(--padding-m)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 120, overflowY: 'auto' }}
          >
            {approval.command}
          </div>
          <label
            htmlFor={inputId}
            style={{
              display: 'block',
              fontWeight: 600,
              color: 'var(--text-primary)',
              marginBottom: 'var(--padding-xs)',
              wordBreak: 'break-word',
            }}
          >
            {prompt}
          </label>
          <input
            id={inputId}
            type={secret ? 'password' : 'text'}
            value={value}
            onChange={event => setValue(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            disabled={submitting}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: 'var(--padding-s)',
              borderRadius: 'var(--corner-radius-small)',
              border: '1px solid var(--primary)',
              background: 'var(--surface)',
              color: 'var(--text-primary)',
            }}
          />
          {secret && (
            <p style={{ color: 'var(--text-primary)', fontSize: 'var(--font-size-status-small)', marginTop: 'var(--padding-xs)' }}>
              Sent only to this command. Basil does not save or log it.
            </p>
          )}
          {expiry && (
            <p style={{ color: 'var(--text-primary)', fontSize: 'var(--font-size-status-small)', marginTop: 'var(--padding-xs)' }}>
              {`Waiting until ${expiry}`}
            </p>
          )}
          {timeLimit && <ResponseCountdown timeLimit={timeLimit} />}
          {error && (
            <div
              role="alert"
              style={{
                marginTop: 'var(--padding-m)',
                padding: 'var(--padding-s)',
                borderRadius: 'var(--corner-radius-small)',
                border: '1px solid var(--error-base)',
                color: 'var(--error-base)',
                fontSize: 'var(--font-size-status-small)',
                wordBreak: 'break-word',
              }}
            >
              {error}
            </div>
          )}
        </div>
        <DecisionActions>
          {onChangePresentation && (
            <DecisionButton
              tone="neutral"
              icon={inline ? <PopOutCircleIcon /> : <DockCircleIcon />}
              label={inline ? 'Show as a popup' : 'Show in the task'}
              onClick={onChangePresentation}
              disabled={submitting}
              lead
              title={inline ? 'move this request out of the task into a popup' : 'move this request into the task, below the latest turn'}
            />
          )}
          <DecisionButton
            tone="deny"
            icon={<StopCircleIcon />}
            label="Stop Command"
            onClick={() => void submit('cancel')}
            disabled={submitting}
            title="end the command without sending anything"
          />
          <DecisionButton
            tone="approve"
            icon={<ContinueCircleIcon />}
            label="Send"
            submit
            disabled={submitting}
            title="send your reply to the command"
          />
        </DecisionActions>
      </form>
    </div>
  );
}
