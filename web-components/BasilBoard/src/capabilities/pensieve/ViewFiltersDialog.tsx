import { useId, useState } from 'react';
import { BasilModalDialog } from '@shared/dialogs/BasilModalDialog';
import { SettingsSubTabs, type SettingsSubTabDefinition } from '@shared/inputs/SettingsSubTabs';
import { Switch } from '@shared/inputs/Switch';
import TokenizedSelect, { type TokenizedSelectOption } from '@shared/inputs/TokenizedSelect';
import AttributeFilterSection from '@shared/graph/AttributeFilterSection';
import type { AttributeDefinitionItem, GraphRenderColor, GraphRenderGlow, SortableField } from './pensieveApi';
import { hasSortableField, isHighlightConditionRelevant } from './fieldRelevance';
import type { PensieveLayoutMode } from './pensieveViews';
import type { StartupPrefs } from './startupPrefs';
import { formatWorkState } from './pensieveFormat';
import {
  ACTIVE_WITHIN_CHOICES,
  EMPTY_USER_CONTROLS,
  HIGHLIGHT_CONDITIONS,
  THRESHOLD_CHOICES,
  WORK_STATE_CHOICES,
  countActiveFilters,
  newHighlightDraft,
  type HighlightCondition,
  type HighlightRuleDraft,
  type UserScope,
  type UserViewControls,
} from './viewFilters';
import './view-filters-dialog.css';

type DialogTab = 'show' | 'highlight' | 'startup';

const TABS: readonly SettingsSubTabDefinition<DialogTab>[] = [
  { id: 'show', label: 'Show' },
  { id: 'highlight', label: 'Highlight' },
];

const STARTUP_TAB: SettingsSubTabDefinition<DialogTab> = { id: 'startup', label: 'Start-up' };

const STARTUP_DEFAULT = 'default';

const STARTUP_LAYOUT_OPTIONS: TokenizedSelectOption<string>[] = [
  { value: STARTUP_DEFAULT, label: "The view's layout" },
  { value: 'grouped_cards', label: 'Cards' },
  { value: 'table', label: 'Table' },
  { value: 'constellation', label: 'Constellation' },
];

const STARTUP_HIDE_FINISHED_OPTIONS: TokenizedSelectOption<string>[] = [
  { value: STARTUP_DEFAULT, label: 'Follow the view' },
  { value: 'hidden', label: 'Hidden' },
  { value: 'shown', label: 'Shown' },
];

const ANY = 'any';
const KEEP_COLOR = 'keep';

const THRESHOLD_OPTIONS: TokenizedSelectOption<string>[] = [
  { value: ANY, label: 'Any' },
  ...THRESHOLD_CHOICES.map((value) => ({ value: String(value), label: `${value} or above` })),
];

const RECENCY_OPTIONS: TokenizedSelectOption<string>[] = [
  { value: ANY, label: 'Any time' },
  ...ACTIVE_WITHIN_CHOICES.map((choice) => ({ value: String(choice.days), label: choice.label })),
];

const CONDITION_OPTIONS: TokenizedSelectOption<string>[] = HIGHLIGHT_CONDITIONS.map((choice) => ({
  value: choice.value,
  label: choice.label,
}));

const THRESHOLD_ONLY_OPTIONS: TokenizedSelectOption<string>[] = THRESHOLD_CHOICES.map((value) => ({
  value: String(value),
  label: String(value),
}));

const RING_OPTIONS: TokenizedSelectOption<string>[] = [
  { value: 'none', label: 'No ring' },
  { value: 'soft', label: 'Steady ring' },
  { value: 'pulse', label: 'Pulsing ring' },
];

const COLOR_OPTIONS: TokenizedSelectOption<string>[] = [
  { value: KEEP_COLOR, label: 'Keep its color' },
  { value: 'danger', label: 'Red' },
  { value: 'warning', label: 'Amber' },
  { value: 'success', label: 'Green' },
  { value: 'primary', label: 'Blue' },
  { value: 'secondary', label: 'Secondary' },
  { value: 'muted', label: 'Muted' },
];

function numberFromOption(value: string): number | null {
  return value === ANY ? null : Number(value);
}

interface ViewFiltersDialogProps {
  /** What is applied now. The dialog edits a copy and hands the copy back on Apply. */
  controls: UserViewControls;
  onApply: (controls: UserViewControls) => void;
  onClose: () => void;
  /** Fields the items in view can be ordered by. A control for a field is offered only when the field is here; undefined offers every control. */
  fields?: readonly SortableField[];
  /** The fields defined for the items in view, from the view result. Those not switched off for filtering get a place in the Fields section. */
  attributeDefinitions?: readonly AttributeDefinitionItem[];
  /** The entity types in view, so the Fields section offers only values the visible items hold. */
  entityTypes?: readonly string[];
  /** Per-device start-up preferences. The Start-up tab appears only when this is given. */
  startup?: {
    value: StartupPrefs;
    /** The views Pensieve can open on, built-in and saved, as `{ value: view id, label }`. */
    viewChoices: ReadonlyArray<{ value: string; label: string }>;
    onChange: (next: StartupPrefs) => void;
  };
}

export default function ViewFiltersDialog({ controls, onApply, onClose, fields, attributeDefinitions, entityTypes, startup }: ViewFiltersDialogProps) {
  const idBase = useId();
  const [tab, setTab] = useState<DialogTab>('show');
  const [draft, setDraft] = useState<UserViewControls>(controls);
  const [startupDraft, setStartupDraft] = useState<StartupPrefs | null>(startup ? startup.value : null);
  const tabs = startup ? [...TABS, STARTUP_TAB] : TABS;
  const { scope, highlights } = draft;
  const isEmpty = countActiveFilters(scope) === 0 && highlights.length === 0;
  // A threshold is offered only when something in view has that field, but one that is already set stays so it can be cleared.
  const showMinPriority = hasSortableField(fields, 'priority') || scope.minPriority !== null;
  const showMinSeverity = hasSortableField(fields, 'severity') || scope.minSeverity !== null;
  // A field scoped to a type that is not in view has no items to filter, so it is left out.
  const inScopeDefinitions = attributeDefinitions?.filter((definition) => definition.entity_type === null || !entityTypes || entityTypes.includes(definition.entity_type));
  const conditionOptions = (current: HighlightCondition): TokenizedSelectOption<string>[] =>
    CONDITION_OPTIONS.filter((option) => option.value === current || isHighlightConditionRelevant(option.value as HighlightCondition, fields));
  const startupViewOptions: TokenizedSelectOption<string>[] = [
    { value: STARTUP_DEFAULT, label: 'The default view' },
    ...(startup ? startup.viewChoices.map((choice) => ({ value: choice.value, label: choice.label })) : []),
  ];

  function patchScope(patch: Partial<UserScope>) {
    setDraft((current) => ({ ...current, scope: { ...current.scope, ...patch } }));
  }

  function toggleWorkState(state: string) {
    const next = scope.workStates.includes(state)
      ? scope.workStates.filter((candidate) => candidate !== state)
      : [...scope.workStates, state];
    patchScope({ workStates: next });
  }

  function patchRule(id: string, patch: Partial<HighlightRuleDraft>) {
    setDraft((current) => ({
      ...current,
      highlights: current.highlights.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
    }));
  }

  function addRule() {
    const starter = newHighlightDraft();
    const firstRelevant = HIGHLIGHT_CONDITIONS.find((choice) => isHighlightConditionRelevant(choice.value, fields));
    if (firstRelevant) starter.condition = firstRelevant.value;
    setDraft((current) => ({ ...current, highlights: [...current.highlights, starter] }));
  }

  function patchStartup(patch: Partial<StartupPrefs>) {
    setStartupDraft((current) => (current ? { ...current, ...patch } : current));
  }

  function removeRule(id: string) {
    setDraft((current) => ({ ...current, highlights: current.highlights.filter((rule) => rule.id !== id) }));
  }

  function apply() {
    onApply(draft);
    if (startup && startupDraft) {
      const before = startup.value;
      const changed = before.viewId !== startupDraft.viewId || before.layout !== startupDraft.layout || before.hideFinished !== startupDraft.hideFinished;
      if (changed) startup.onChange(startupDraft);
    }
    onClose();
  }

  const getTabId = (id: DialogTab) => `${idBase}-tab-${id}`;
  const getPanelId = (id: DialogTab) => `${idBase}-panel-${id}`;

  return (
    <BasilModalDialog title="Filters" size="wide" dialogClassName="view-filters" onClose={onClose} testId="view-filters-dialog">
      <p className="view-filters__intro">
        These settings narrow and color the view you are looking at. They stay on until you reset them, and saving the view keeps them.
      </p>
      <SettingsSubTabs
        tabs={tabs}
        selected={tab}
        onSelect={setTab}
        ariaLabel="Filter settings"
        getTabId={getTabId}
        getPanelId={getPanelId}
      />

      {tab === 'show' && (
        <div role="tabpanel" id={getPanelId('show')} aria-labelledby={getTabId('show')} className="view-filters__panel">
          <fieldset className="view-filters__group">
            <legend className="view-filters__legend">Work state</legend>
            <div className="view-filters__chips" role="group" aria-label="Work state">
              {WORK_STATE_CHOICES.map((state) => {
                const on = scope.workStates.includes(state);
                return (
                  <button
                    key={state}
                    type="button"
                    className={`pensieve-btn pensieve-btn--subtle${on ? ' pensieve-btn--active' : ''}`}
                    aria-pressed={on}
                    onClick={() => toggleWorkState(state)}
                  >
                    {formatWorkState(state)}
                  </button>
                );
              })}
            </div>
            <p className="view-filters__hint">Pick none to keep the view's own states.</p>
          </fieldset>

          <div className="view-filters__switches">
            <Switch
              label="Only items waiting on you"
              checked={scope.waitingOnUserOnly}
              onChange={(checked) => patchScope({ waitingOnUserOnly: checked })}
            />
            <Switch
              label="Only items with an open decision"
              checked={scope.decisionPendingOnly}
              onChange={(checked) => patchScope({ decisionPendingOnly: checked })}
            />
            <Switch
              label="Keep finished items that belong to open tasks"
              checked={scope.keepFinishedOnOpenTasks}
              onChange={(checked) => patchScope({ keepFinishedOnOpenTasks: checked })}
            />
          </div>

          <div className="view-filters__fields">
            {showMinPriority && (
              <label className="view-filters__field">
                <span className="view-filters__field-label">Minimum priority</span>
                <TokenizedSelect
                  ariaLabel="Minimum priority"
                  value={scope.minPriority === null ? ANY : String(scope.minPriority)}
                  options={THRESHOLD_OPTIONS}
                  onValueChange={(value) => patchScope({ minPriority: numberFromOption(value) })}
                />
              </label>
            )}
            {showMinSeverity && (
              <label className="view-filters__field">
                <span className="view-filters__field-label">Minimum severity</span>
                <TokenizedSelect
                  ariaLabel="Minimum severity"
                  value={scope.minSeverity === null ? ANY : String(scope.minSeverity)}
                  options={THRESHOLD_OPTIONS}
                  onValueChange={(value) => patchScope({ minSeverity: numberFromOption(value) })}
                />
              </label>
            )}
            <label className="view-filters__field">
              <span className="view-filters__field-label">Active within</span>
              <TokenizedSelect
                ariaLabel="Active within"
                value={scope.activeWithinDays === null ? ANY : String(scope.activeWithinDays)}
                options={RECENCY_OPTIONS}
                onValueChange={(value) => patchScope({ activeWithinDays: numberFromOption(value) })}
              />
            </label>
          </div>
          {(showMinPriority || showMinSeverity) && (
            <p className="view-filters__hint">Items with no priority or severity number are left out when you set a minimum.</p>
          )}
          <p className="view-filters__hint">Keeping finished items on open tasks works when finished items are hidden, which is the default. The toolbar's Show finished brings them all back.</p>

          <AttributeFilterSection
            definitions={inScopeDefinitions}
            entityTypes={entityTypes}
            selections={scope.attributeFilters}
            onChange={(attributeFilters) => patchScope({ attributeFilters })}
          />
        </div>
      )}

      {tab === 'highlight' && (
        <div role="tabpanel" id={getPanelId('highlight')} aria-labelledby={getTabId('highlight')} className="view-filters__panel">
          <p className="view-filters__hint">
            Items with an open decision always get the amber ring. A highlight adds to that, and wins when it styles the same thing. Highlights show in the constellation.
          </p>
          {highlights.length === 0 && <p className="view-filters__empty">No highlights yet.</p>}
          <ul className="view-filters__rules">
            {highlights.map((rule, index) => {
              const needsThreshold = HIGHLIGHT_CONDITIONS.find((choice) => choice.value === rule.condition)?.needsThreshold ?? false;
              const label = `Highlight ${index + 1}`;
              return (
                <li key={rule.id} className="view-filters__rule">
                  <div className="view-filters__rule-row">
                    <span className="view-filters__field-label">When</span>
                    <TokenizedSelect
                      ariaLabel={`${label} condition`}
                      value={rule.condition}
                      options={conditionOptions(rule.condition)}
                      onValueChange={(value) => patchRule(rule.id, { condition: value as HighlightCondition })}
                    />
                    {needsThreshold && (
                      <TokenizedSelect
                        ariaLabel={`${label} threshold`}
                        value={String(rule.threshold)}
                        options={THRESHOLD_ONLY_OPTIONS}
                        onValueChange={(value) => patchRule(rule.id, { threshold: Number(value) })}
                      />
                    )}
                  </div>
                  <div className="view-filters__rule-row">
                    <span className="view-filters__field-label">Show</span>
                    <TokenizedSelect
                      ariaLabel={`${label} ring`}
                      value={rule.ring}
                      options={RING_OPTIONS}
                      onValueChange={(value) => patchRule(rule.id, { ring: value as GraphRenderGlow })}
                    />
                    <TokenizedSelect
                      ariaLabel={`${label} color`}
                      value={rule.color ?? KEEP_COLOR}
                      options={COLOR_OPTIONS}
                      onValueChange={(value) => patchRule(rule.id, { color: value === KEEP_COLOR ? null : (value as GraphRenderColor) })}
                    />
                    <Switch
                      label="Fade"
                      ariaLabel={`${label} fade`}
                      checked={rule.fade}
                      onChange={(checked) => patchRule(rule.id, { fade: checked })}
                    />
                    <button
                      type="button"
                      className="basil-modal-button basil-modal-button--quiet"
                      aria-label={`Remove ${label.toLowerCase()}`}
                      onClick={() => removeRule(rule.id)}
                    >
                      Remove
                    </button>
                  </div>
                  {rule.ring === 'none' && rule.color === null && !rule.fade && (
                    <p className="view-filters__problem">This highlight changes nothing yet. Pick a ring, a color, or Fade.</p>
                  )}
                </li>
              );
            })}
          </ul>
          <button type="button" className="basil-modal-button basil-modal-button--quiet" onClick={addRule}>
            Add highlight
          </button>
        </div>
      )}

      {tab === 'startup' && startup && startupDraft && (
        <div role="tabpanel" id={getPanelId('startup')} aria-labelledby={getTabId('startup')} className="view-filters__panel">
          <p className="view-filters__hint">
            What Pensieve opens with on this device. These choices are not shared with your other devices. The filters on the Show tab are already kept between launches.
          </p>
          <div className="view-filters__fields">
            <label className="view-filters__field">
              <span className="view-filters__field-label">Opens on</span>
              <TokenizedSelect
                ariaLabel="Opens on"
                value={startupViewOptions.some((option) => option.value === startupDraft.viewId) ? (startupDraft.viewId as string) : STARTUP_DEFAULT}
                options={startupViewOptions}
                onValueChange={(value) => patchStartup({ viewId: value === STARTUP_DEFAULT ? null : value })}
              />
            </label>
            <label className="view-filters__field">
              <span className="view-filters__field-label">Layout</span>
              <TokenizedSelect
                ariaLabel="Start-up layout"
                value={startupDraft.layout ?? STARTUP_DEFAULT}
                options={STARTUP_LAYOUT_OPTIONS}
                onValueChange={(value) => patchStartup({ layout: value === STARTUP_DEFAULT ? null : (value as PensieveLayoutMode) })}
              />
            </label>
            <label className="view-filters__field">
              <span className="view-filters__field-label">Finished items</span>
              <TokenizedSelect
                ariaLabel="Start-up finished items"
                value={startupDraft.hideFinished === null ? STARTUP_DEFAULT : startupDraft.hideFinished ? 'hidden' : 'shown'}
                options={STARTUP_HIDE_FINISHED_OPTIONS}
                onValueChange={(value) => patchStartup({ hideFinished: value === STARTUP_DEFAULT ? null : value === 'hidden' })}
              />
            </label>
          </div>
          <p className="view-filters__hint">
            To open on only the items that are open or that belong to open tasks, keep finished items hidden here and turn on "Keep finished items that belong to open tasks" on the Show tab.
          </p>
        </div>
      )}

      <div className="basil-modal-actions">
        <button
          type="button"
          className="basil-modal-button basil-modal-button--quiet"
          disabled={isEmpty}
          onClick={() => setDraft(EMPTY_USER_CONTROLS)}
        >
          Reset
        </button>
        <button type="button" className="basil-modal-button basil-modal-button--quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="basil-modal-button" onClick={apply}>
          Apply
        </button>
      </div>
    </BasilModalDialog>
  );
}
