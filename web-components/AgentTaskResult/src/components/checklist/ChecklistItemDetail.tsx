import { useEffect, useState } from 'react';
import { useDateDisplayPreferences } from '@shared/format/dateDisplayStore';
import { formatBackendTimestampForDisplay } from '@shared/format/timestampDisplay';
import TokenizedSelect from '../../../../shared/inputs/TokenizedSelect';
import * as checklistApi from '../../services/checklistApi';
import type { ChecklistItem, ChecklistItemLog, ChecklistStatus } from '../../services/checklistApi';
import type { ChecklistActions } from '../../store/checklistStore';
import { useTaskGraphContext } from '../../store/entityGraphStore';
import { openDetachedAgentTask } from '../../services/bridge';
import EntityFactsList from '@shared/graph/EntityFactsList';
import { checklistFacts } from '@shared/graph/recordFacts';
import ChecklistItemDataControls from './ChecklistItemDataControls';
import {
  ApproveCircleIcon,
  ContinueCircleIcon,
  PopOutCircleIcon,
  RetryCircleIcon,
  WorkLogCircleIcon,
} from '../../../../shared/windowChrome/CircleControlIcons';
import { DecisionActions, DecisionButton } from '../interaction/DecisionButton';
import {
  CHECKLIST_STATUS_LABEL,
  CHECKLIST_TITLE_MAX_CHARS,
  CHECKLIST_STATUS_OPTIONS,
  checklistActorLabel,
  checklistAge,
  checklistEventSummary,
  checklistRefLabel,
  checklistRefSystem,
  isInferredDone,
  safeChecklistRefUrl,
} from './checklistPresentation';
import { useChecklistItemDraft, type ChecklistDraftField } from './useChecklistItemDraft';

interface Props {
  rootTaskId: string;
  item: ChecklistItem;
  actions: ChecklistActions;
  onNavigateRun?: (runId: string) => void;
  onReport: (message: string | null) => void;
}

const STATUS_OPTIONS = CHECKLIST_STATUS_OPTIONS.map(value => ({ value, label: CHECKLIST_STATUS_LABEL[value] }));

/** The facts the inspector lists that the card does not already show as a control: Status, Required, and Waiting on are controls here, and Created and Last updated have their own row. */
const EXTRA_FACT_KEYS: readonly string[] = ['origin', 'recheck_at', 'archived_at'];

type LogState = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; log: ChecklistItemLog };

function conflictMessage(error: unknown): string {
  if (checklistApi.isChecklistConflict(error)) return 'This changed while you were editing it. The latest version is shown, and anything you typed is kept so you can save it again.';
  return error instanceof Error ? error.message : 'That change could not be saved.';
}

/** The expanded half of a checklist row: edit fields, references, the item's step log, and the actions that apply to it. */
export default function ChecklistItemDetail({ rootTaskId, item, actions, onNavigateRun, onReport }: Props) {
  const { draft, setField, dirtyChanges, restoreBlankTitle } = useChecklistItemDraft(item);
  const [logState, setLogState] = useState<LogState>({ kind: 'loading' });
  const [todoNotice, setTodoNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const dateDisplay = useDateDisplayPreferences();
  const { context: graphContext } = useTaskGraphContext(rootTaskId);
  const itemAnnotations = (graphContext?.incoming_annotations ?? []).filter(
    (ann) => ann.target_checklist_item_id === item.id,
  );
  const sharedPeers = graphContext?.shared_with_tasks?.[item.id] ?? [];
  const waiting = item.status === 'waiting_user' || item.status === 'waiting_external';

  useEffect(() => {
    let current = true;
    setLogState(previous => (previous.kind === 'ready' ? previous : { kind: 'loading' }));
    checklistApi.getChecklistItemLog(rootTaskId, item.id)
      .then(log => { if (current) setLogState({ kind: 'ready', log }); })
      .catch(error => { if (current) setLogState({ kind: 'error', message: error instanceof Error ? error.message : 'The step log could not be loaded.' }); });
    return () => { current = false; };
  }, [rootTaskId, item.id, item.revision]);

  async function run(work: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    onReport(null);
    try {
      await work();
      return true;
    } catch (error) {
      onReport(conflictMessage(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function commitField(field: ChecklistDraftField) {
    const changes = dirtyChanges();
    if (field === 'title') restoreBlankTitle();
    if (Object.keys(changes).length === 0) return;
    await run(() => actions.updateItem(item.id, { ...changes, expected_revision: item.revision }));
  }

  const textField = (field: ChecklistDraftField, label: string, multiline: boolean, maxLength?: number) => {
    const id = `checklist-${item.id}-${field}`;
    return (
      <div className="checklist-field">
        <label className="checklist-field__label" htmlFor={id}>{label}</label>
        {multiline ? (
          <textarea
            id={id}
            className="checklist-field__input checklist-field__input--multiline"
            value={draft[field]}
            rows={3}
            maxLength={maxLength}
            onChange={event => setField(field, event.target.value)}
            onBlur={() => void commitField(field)}
          />
        ) : (
          <input
            id={id}
            className="checklist-field__input"
            value={draft[field]}
            maxLength={maxLength}
            onChange={event => setField(field, event.target.value)}
            onBlur={() => void commitField(field)}
          />
        )}
      </div>
    );
  };

  return (
    <div className="checklist-detail">
      <div className="checklist-detail__header">
        <dl className="checklist-detail__dates">
          {([['Created', item.created_at], ['Last updated', item.updated_at]] as const).map(([label, value]) => {
            const age = checklistAge(value);
            return (
              <div key={label} className="checklist-detail__date">
                <dt className="checklist-detail__date-label">{label}</dt>
                <dd className="checklist-detail__date-value">
                  {formatBackendTimestampForDisplay(value, dateDisplay)}
                  {age && <span className="checklist-detail__date-age"> ({age})</span>}
                </dd>
              </div>
            );
          })}
        </dl>
        <ChecklistItemDataControls item={item} actions={actions} busy={busy} run={run} />
      </div>
      <EntityFactsList className="checklist-detail__facts" fields={checklistFacts(item).filter(fact => EXTRA_FACT_KEYS.includes(fact.key))} ariaLabel="More facts" />
      <div className="checklist-detail__controls">
        <div className="checklist-field checklist-field--compact">
          <span className="checklist-field__label" id={`checklist-${item.id}-status-label`}>Status</span>
          <TokenizedSelect<ChecklistStatus>
            value={item.status}
            options={STATUS_OPTIONS}
            ariaLabel={`Status of ${item.title}`}
            className="checklist-status-select"
            menuClassName="checklist-status-select__menu"
            disabled={busy}
            onValueChange={status => void run(() => actions.updateItem(item.id, { status, expected_revision: item.revision }))}
          />
        </div>
        <label className="checklist-detail__required">
          <input
            type="checkbox"
            checked={item.required}
            disabled={busy}
            onChange={event => void run(() => actions.updateItem(item.id, { required: event.target.checked, expected_revision: item.revision }))}
          />
          <span>Required before the run is finished</span>
        </label>
      </div>
      {item.refs.length > 0 && (
        <div className="checklist-detail__section">
          <h4 className="checklist-detail__heading">References</h4>
          <ul className="checklist-refs">
            {item.refs.map(ref => {
              const url = safeChecklistRefUrl(ref);
              return (
                <li key={ref.id} className="checklist-refs__item">
                  <span className="checklist-refs__system">{checklistRefSystem(ref)}</span>
                  {url ? (
                    <a className="checklist-refs__label" href={url} target="_blank" rel="noreferrer">{checklistRefLabel(ref)}</a>
                  ) : (
                    <span className="checklist-refs__label">{checklistRefLabel(ref)}</span>
                  )}
                  {ref.last_known_status && <span className="checklist-refs__status">{ref.last_known_status}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <DecisionActions className="checklist-detail__actions">
        <DecisionButton
          tone="neutral"
          icon={<WorkLogCircleIcon />}
          label={showMore ? 'Hide details and history' : 'Edit details and history'}
          title={showMore ? 'close the fields and the step log' : 'edit this item\'s step, details and note, and read its step log'}
          pressed={showMore}
          onClick={() => setShowMore(!showMore)}
        />
        {item.updated_by_task_id && onNavigateRun && (
          <DecisionButton
            tone="neutral"
            icon={<PopOutCircleIcon />}
            label="Go to the run that last changed this"
            onClick={() => onNavigateRun(item.updated_by_task_id!)}
          />
        )}
        {isInferredDone(item) && (
          <>
            <DecisionButton
              tone="approve"
              icon={<ApproveCircleIcon />}
              label="Confirm done"
              title="keep this item done"
              disabled={busy}
              onClick={() => void run(() => actions.updateItem(item.id, { status: 'done', expected_revision: item.revision }))}
            />
            <DecisionButton
              tone="neutral"
              icon={<RetryCircleIcon />}
              label="Reopen"
              title="put this item back to pending"
              disabled={busy}
              onClick={() => void run(() => actions.updateItem(item.id, { status: 'pending', expected_revision: item.revision }))}
            />
          </>
        )}
        {item.status === 'waiting_user' && (
          <DecisionButton
            tone="neutral"
            icon={<ContinueCircleIcon />}
            label="Offer as a To-Do"
            title="offer this item in your To-Dos"
            disabled={busy || todoNotice !== null}
            onClick={() => void run(async () => {
              await actions.offerAsTodo(item.id);
              setTodoNotice('Offered as a To-Do. Accept it in your To-Dos to keep it.');
            })}
          />
        )}
      </DecisionActions>
      {isInferredDone(item) && <p className="checklist-detail__quiet">Basil marked this done from what it could see, not from a confirmed result. The step log says what it relied on.</p>}
      {todoNotice && <p className="checklist-detail__quiet" role="status">{todoNotice}</p>}
      {(sharedPeers.length > 0 || itemAnnotations.length > 0) && (
        <div className="checklist-detail__section" aria-label="Linked context">
          <h4 className="checklist-detail__heading">Linked Context</h4>
          {sharedPeers.length > 0 && (
            <p className="checklist-detail__quiet">
              Shared with:{' '}
              {sharedPeers.map((peer, idx) => (
                <span key={peer.task_entity_id}>
                  {idx > 0 ? ', ' : ''}
                  {peer.root_task_id ? (
                    <button
                      type="button"
                      className="checklist-button"
                      onClick={() => openDetachedAgentTask(peer.root_task_id)}
                    >
                      {peer.task_title}
                    </button>
                  ) : (
                    peer.task_title
                  )}
                </span>
              ))}
            </p>
          )}
          {itemAnnotations.length > 0 && (
            <ul className="checklist-log">
              {itemAnnotations.map((ann) => (
                <li key={ann.id} className="checklist-log__entry">
                  <span className="checklist-log__actor">{ann.from_display_name}</span>
                  <span className="checklist-log__text">{ann.reason}</span>
                  {ann.from_root_task_id && (
                    <button
                      type="button"
                      className="checklist-button"
                      onClick={() => openDetachedAgentTask(ann.from_root_task_id!)}
                    >
                      Open task
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {showMore && (
        <div className="checklist-detail__more">
          {textField('title', 'Step', true, CHECKLIST_TITLE_MAX_CHARS)}
          {waiting && textField('waiting_on', item.status === 'waiting_user' ? 'What you need to do' : 'Who or what it is waiting on', false)}
          {textField('detail', 'Details', true)}
          {textField('note', 'Note', true)}

          <div className="checklist-detail__section">
            <h4 className="checklist-detail__heading">Step log</h4>
            {logState.kind === 'loading' && <p className="checklist-detail__quiet">Loading the step log...</p>}
            {logState.kind === 'error' && <p className="checklist-detail__quiet" role="alert">{logState.message}</p>}
            {logState.kind === 'ready' && (
              <>
                {logState.log.events.length === 0 && <p className="checklist-detail__quiet">Nothing has been logged for this item yet.</p>}
                <ol className="checklist-log">
                  {logState.log.events.map(event => (
                    <li key={event.id} className="checklist-log__entry">
                      <span className="checklist-log__actor">{checklistActorLabel(event.actor)}</span>
                      <span className="checklist-log__text">{checklistEventSummary(event.kind, event.text)}</span>
                    </li>
                  ))}
                </ol>
                {logState.log.captured.length > 0 && (
                  <>
                    <h4 className="checklist-detail__heading">Actions Basil took for this item</h4>
                    <ul className="checklist-log">
                      {logState.log.captured.map((action, index) => (
                        <li key={`${action.service}.${action.method}.${action.created_at}.${index}`} className="checklist-log__entry">
                          <span className="checklist-log__actor">{action.material_write ? 'Changed something' : 'Read'}</span>
                          <span className="checklist-log__text">{action.service}.{action.method}: {action.execution_state}, {action.verification_status}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
