import { memo, useState } from 'react';
import {
  CheckmarkIcon,
  MarkdownCopyIcon,
  RichTextCopyIcon,
} from '@agent-task/components/result/CopyButtons';
import AnimatedBubble from '@shared/bubble/AnimatedBubble';
import ConversationMessage from '@shared/conversation/ConversationMessage';
import CollapsibleRegion from '@shared/disclosure/CollapsibleRegion';
import { useDateDisplayPreferences } from '@shared/format/dateDisplayStore';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';
import type { ConversationMessageItem } from '../../contracts';
import HomeMarkdown from '../../home/HomeMarkdown';
import AgentTaskStatusCard from '../agentTasks/AgentTaskStatusCard';
import {
  conversationAttachments,
  conversationDisplayMarkdown,
  formatConversationTimestamp,
} from '../chats/chatsPresentation';
import { shouldShowAgentTaskStatusCard } from './conversationAgentStatusPresentation';
import { conversationModelSubstitution, conversationModelSubstitutionText } from './conversationModelSubstitution';
import { usePacedStreamingText } from '../usePacedStreamingText';

const THINKING_BUBBLE_SIZE = 22;

export interface ConversationMessageRowProps {
  message: ConversationMessageItem;
  modelDisplayNames: ReadonlyMap<string, string>;
  copiedFormat?: 'markdown' | 'richText';
  onCopy: (messageId: string, content: string, format: 'markdown' | 'richText') => void;
  onPreviewArtifact: (agentTaskId: string, artifactId: string) => void;
  onViewAllArtifacts: (agentTaskId: string) => void;
}

function ConversationMessageRowComponent({
  message,
  modelDisplayNames,
  copiedFormat,
  onCopy,
  onPreviewArtifact,
  onViewAllArtifacts,
}: ConversationMessageRowProps) {
  const dateDisplay = useDateDisplayPreferences();
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const isUser = message.role === 'user';
  const isLoading = message.metadata.loading === true;
  const isStreaming = message.metadata.streaming === true;
  const isCanceled = message.metadata.canceled === true;
  const pacedContent = usePacedStreamingText(message.id, isUser ? '' : message.content, !isUser && isStreaming);
  const [streamedInView] = useState(() => !isUser && isStreaming);
  const thinking = typeof message.metadata.thinking === 'string' ? message.metadata.thinking : '';
  const answeredByFallbackModel = typeof message.metadata.answered_by_fallback_model === 'string'
    ? message.metadata.answered_by_fallback_model
    : '';
  const modelSubstitution = isUser ? null : conversationModelSubstitution(message.metadata);
  const answeringModelId = modelSubstitution?.answeredModelId ?? message.model_id;
  const attachments = conversationAttachments(message);
  const showAgentTaskCard = !isUser && shouldShowAgentTaskStatusCard(message);

  const bubble = !showAgentTaskCard || isLoading || message.content.trim() ? (
    isLoading ? (
      <span className="chats-thinking-placeholder" role="status" aria-label="Thinking">
        <AnimatedBubble
          size={THINKING_BUBBLE_SIZE}
          mode="processing"
          title=""
          baseColor="var(--processing-base)"
          accentColor="var(--processing-accent)"
          accentDeepen={0.55}
        />
        Thinking
      </span>
    ) : isCanceled && !message.content.trim() ? (
      <span>Response canceled before content was generated.</span>
    ) : (
      <HomeMarkdown
        content={isUser ? conversationDisplayMarkdown(message) : pacedContent}
        variant={isUser ? 'user' : 'assistant'}
      />
    )
  ) : undefined;

  const copyActions = !isUser && !isLoading && message.content.trim() ? (
    <span className="chats-copy-actions">
      {(['richText', 'markdown'] as const).map((format) => {
        const copied = copiedFormat === format;
        const label = format === 'richText' ? 'Copy rich text' : 'Copy Markdown';
        return (
          <button
            key={format}
            type="button"
            onClick={() => onCopy(message.id, message.content, format)}
            aria-label={copied ? `${label} copied` : label}
            title={copied ? 'Copied' : label}
          >
            {copied ? <CheckmarkIcon /> : (
              format === 'richText' ? <RichTextCopyIcon /> : <MarkdownCopyIcon />
            )}
          </button>
        );
      })}
      <span className="sr-only" aria-live="polite">
        {copiedFormat ? 'Copied to clipboard.' : ''}
      </span>
    </span>
  ) : null;

  return (
    <ConversationMessage
      role={isUser ? 'user' : 'assistant'}
      presentation="card"
      bandLabel="Basil"
      bandActions={copyActions}
      label={`${isUser ? 'You' : 'Basil'} at ${formatConversationTimestamp(message.timestamp, dateDisplay)}`}
      messageId={message.id}
      streamStable={streamedInView}
      above={(
        <>
          {thinking ? (
            <div className="chats-thinking">
              <button
                type="button"
                className="chats-thinking-toggle"
                aria-expanded={thinkingExpanded}
                onClick={() => setThinkingExpanded((prev) => !prev)}
              >
                <span className="chats-thinking-chevron" aria-hidden="true">
                  <ExecutionDisclosureChevron expanded={thinkingExpanded} color="var(--secondary, #33559b)" />
                </span>
                <span>{isStreaming ? 'Thinking...' : 'View thinking'}</span>
              </button>
              <CollapsibleRegion expanded={thinkingExpanded}>
                <p>{thinking}</p>
              </CollapsibleRegion>
            </div>
          ) : null}
          {showAgentTaskCard ? (
            <AgentTaskStatusCard
              message={message}
              onPreviewArtifact={onPreviewArtifact}
              onViewAllArtifacts={onViewAllArtifacts}
            />
          ) : null}
        </>
      )}
      bubble={bubble}
      below={modelSubstitution || attachments.length > 0 ? (
        <>
          {modelSubstitution ? (
            <p className="chats-model-substitution-note" role="note">
              {conversationModelSubstitutionText(modelSubstitution, modelDisplayNames)}
            </p>
          ) : null}
          {attachments.length > 0 ? (
            <div className="chats-attachments" aria-label="Attachments">
              {attachments.map((file) => (
                <span key={`${message.id}-${file.path}`} title={file.path}>
                  {file.filename}
                </span>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
      footer={(
        <>
          <time dateTime={message.timestamp}>
            {formatConversationTimestamp(message.timestamp, dateDisplay)}
            {!isUser && answeringModelId ? ` · ${modelDisplayNames.get(answeringModelId) ?? answeringModelId}` : ''}
          </time>
          {isCanceled ? <span className="chats-canceled-label">Canceled</span> : null}
          {answeredByFallbackModel ? (
            <span className="chats-canceled-label" title={`Preferred model was unreachable; answered by local fallback: ${answeredByFallbackModel}`}>
              Answered with local fallback
            </span>
          ) : null}
        </>
      )}
    />
  );
}

export default memo(ConversationMessageRowComponent);
