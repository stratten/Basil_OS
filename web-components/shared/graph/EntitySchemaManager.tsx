import { useCallback, useEffect, useMemo, useState } from 'react';
import TokenizedSelect, { type TokenizedSelectOption } from '../inputs/TokenizedSelect';
import { SettingsSubTabs } from '../inputs/SettingsSubTabs';
import { Switch } from '../inputs/Switch';
import '../inputs/switch.css';
import {
  defineAttributeDefinition,
  defineEntityType,
  deleteAttributeDefinition,
  deleteEntityType,
  listAttributeDefinitions,
  listEntityTypeDefinitions,
  resolveGraphEntity,
  sweepEntityLinks,
  updateEntityType,
} from './entityGraphApi';
import EntityRecordsTable from './EntityRecordsTable';
import type { AttributeDefinition, EntityTypeDefinition } from './types';
import './entity-schema-manager.css';

export interface EntitySchemaManagerProps {
  /** Compact height constraints for modal embedding inside Pensieve. */
  compact?: boolean;
  /** Host surface framing so Settings and Pensieve modals match their native chrome. */
  surface?: 'modal' | 'settings';
  /** Optional callback fired whenever types, fields, entities, or links are mutated. */
  onSchemaChanged?: () => void;
}

const LAYOUT_OPTIONS: readonly TokenizedSelectOption<string>[] = [
  { value: 'constellation_3d', label: 'Constellation (3D)' },
  { value: 'grouped_cards', label: 'Grouped Cards' },
  { value: 'table', label: 'Table' },
];

const VALUE_TYPE_OPTIONS: readonly TokenizedSelectOption<string>[] = [
  { value: 'string', label: 'Text' },
  { value: 'enum', label: 'Enum (choices)' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Yes / No' },
  { value: 'date', label: 'Date' },
  { value: 'string_list', label: 'Tag list' },
  { value: 'url', label: 'URL' },
];

function slugifyKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

type TypeDetailTab = 'definition' | 'records';

const TYPE_DETAIL_TABS = [
  { id: 'definition', label: 'Definition' },
  { id: 'records', label: 'Records' },
] as const;

export default function EntitySchemaManager({
  compact = false,
  surface = 'modal',
  onSchemaChanged,
}: EntitySchemaManagerProps) {
  const [types, setTypes] = useState<EntityTypeDefinition[]>([]);
  const [attributes, setAttributes] = useState<AttributeDefinition[]>([]);
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [detailTab, setDetailTab] = useState<TypeDetailTab>('definition');
  const [selectedTypeKey, setSelectedTypeKey] = useState<string | null>(null);
  const [creatingNewType, setCreatingNewType] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [confirmingDeleteType, setConfirmingDeleteType] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Selected-type edit draft
  const [editLabel, setEditLabel] = useState<string>('');
  const [editPluralLabel, setEditPluralLabel] = useState<string>('');
  const [editDescription, setEditDescription] = useState<string>('');
  const [editIsHub, setEditIsHub] = useState<boolean>(true);
  const [editDefaultLayout, setEditDefaultLayout] = useState<string>('grouped_cards');

  // Create-new-type draft
  const [newTypeKey, setNewTypeKey] = useState<string>('');
  const [newTypeLabel, setNewTypeLabel] = useState<string>('');
  const [newTypePlural, setNewTypePlural] = useState<string>('');
  const [newTypeDesc, setNewTypeDesc] = useState<string>('');
  const [newTypeHub, setNewTypeHub] = useState<boolean>(true);
  const [newTypeLayout, setNewTypeLayout] = useState<string>('constellation_3d');

  // Add-field draft
  const [attrLabel, setAttrLabel] = useState<string>('');
  const [attrKey, setAttrKey] = useState<string>('');
  const [attrValueType, setAttrValueType] = useState<string>('string');
  const [attrOptionsText, setAttrOptionsText] = useState<string>('');
  const [attrDescription, setAttrDescription] = useState<string>('');

  // Quick create entity + sweep local links draft
  const [entityName, setEntityName] = useState<string>('');
  const [entityTermsText, setEntityTermsText] = useState<string>('');
  const [entitySummary, setEntitySummary] = useState<string>('');
  const [sweeping, setSweeping] = useState<boolean>(false);

  const loadSchema = useCallback(async (includeArchivedFlag: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const [fetchedTypes, fetchedAttrs] = await Promise.all([
        listEntityTypeDefinitions(includeArchivedFlag),
        listAttributeDefinitions(),
      ]);
      setTypes(fetchedTypes);
      setAttributes(fetchedAttrs);
      setSelectedTypeKey((current) => {
        if (current && fetchedTypes.some((item) => item.type_key === current)) return current;
        return fetchedTypes[0]?.type_key ?? null;
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not load entity schema.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSchema(showArchived);
  }, [loadSchema, showArchived]);

  const selectedType = useMemo(
    () => types.find((t) => t.type_key === selectedTypeKey) ?? null,
    [selectedTypeKey, types],
  );

  useEffect(() => {
    if (!selectedType) return;
    setEditLabel(selectedType.label);
    setEditPluralLabel(selectedType.plural_label);
    setEditDescription(selectedType.description ?? '');
    setEditIsHub(Boolean(selectedType.is_hub));
    setEditDefaultLayout(selectedType.default_layout || 'grouped_cards');
    setConfirmingDeleteType(false);
  }, [selectedType]);

  const scopedAttributes = useMemo(() => {
    if (!selectedType) return [];
    return attributes.filter(
      (def) => def.entity_type === selectedType.type_key || def.entity_type === null,
    );
  }, [attributes, selectedType]);

  const handleCreateType = async () => {
    const cleanLabel = newTypeLabel.trim();
    const cleanKey = slugifyKey(newTypeKey || cleanLabel);
    if (!cleanKey || !cleanLabel) {
      setError('Enter a label (and optional key) for the new entity type.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await defineEntityType({
        type_key: cleanKey,
        label: cleanLabel,
        plural_label: newTypePlural.trim() || `${cleanLabel}s`,
        description: newTypeDesc.trim(),
        is_hub: newTypeHub,
        default_layout: newTypeLayout,
      });
      await loadSchema(showArchived);
      setCreatingNewType(false);
      setSelectedTypeKey(created.type_key);
      setNewTypeKey('');
      setNewTypeLabel('');
      setNewTypePlural('');
      setNewTypeDesc('');
      setNotice(`Created entity type "${created.label}".`);
      onSchemaChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create entity type.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTypeMetadata = async () => {
    if (!selectedType) return;
    const cleanLabel = editLabel.trim();
    if (!cleanLabel) {
      setError('Entity type label cannot be empty.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await updateEntityType(selectedType.type_key, {
        label: cleanLabel,
        plural_label: editPluralLabel.trim() || `${cleanLabel}s`,
        description: editDescription.trim(),
        is_hub: editIsHub,
        default_layout: editDefaultLayout,
      });
      await loadSchema(showArchived);
      setNotice(`Updated "${updated.label}".`);
      onSchemaChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update entity type.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleArchiveType = async () => {
    if (!selectedType || selectedType.is_builtin) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const nextArchived = selectedType.status !== 'archived';
      await updateEntityType(selectedType.type_key, { status: nextArchived ? 'archived' : 'active' });
      await loadSchema(showArchived);
      setNotice(nextArchived ? `Archived "${selectedType.label}".` : `Restored "${selectedType.label}".`);
      onSchemaChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update archive state.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteTypePermanently = async () => {
    if (!selectedType || selectedType.is_builtin) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const removedLabel = selectedType.label;
      const res = await deleteEntityType(selectedType.type_key, true);
      setConfirmingDeleteType(false);
      setSelectedTypeKey(null);
      await loadSchema(showArchived);
      const countText = res.entities_deleted > 0
        ? ` and ${res.entities_deleted} ${res.entities_deleted === 1 ? 'entity' : 'entities'}`
        : '';
      setNotice(`Permanently deleted "${removedLabel}"${countText}.`);
      onSchemaChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete entity type.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddAttribute = async () => {
    if (!selectedType) return;
    const cleanLabel = attrLabel.trim();
    const cleanKey = slugifyKey(attrKey || cleanLabel);
    if (!cleanKey || !cleanLabel) {
      setError('Enter a field name to add.');
      return;
    }
    const enumValues =
      attrValueType === 'enum'
        ? attrOptionsText
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        : [];
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await defineAttributeDefinition({
        key: cleanKey,
        label: cleanLabel,
        entity_type: selectedType.type_key,
        value_type: attrValueType,
        enum_values: enumValues,
        description: attrDescription.trim(),
      });
      await loadSchema(showArchived);
      setAttrLabel('');
      setAttrKey('');
      setAttrOptionsText('');
      setAttrDescription('');
      setAttrValueType('string');
      setNotice(`Added field "${cleanLabel}" to ${selectedType.label}.`);
      onSchemaChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to add field.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAttribute = async (def: AttributeDefinition) => {
    if (def.is_builtin) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await deleteAttributeDefinition(def.id);
      await loadSchema(showArchived);
      setNotice(`Removed field "${def.label}".`);
      onSchemaChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete field.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAndSweep = async () => {
    if (!selectedType) return;
    const cleanName = entityName.trim();
    if (!cleanName) {
      setError(`Enter a ${selectedType.label.toLowerCase()} name to create and sweep.`);
      return;
    }
    const terms = entityTermsText
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    setSweeping(true);
    setError(null);
    setNotice(null);
    try {
      const entity = await resolveGraphEntity({
        entity_type: selectedType.type_key,
        display_name: cleanName,
        summary: entitySummary.trim(),
      });
      const sweep = await sweepEntityLinks(entity.id, {
        terms,
        include_turn_content: true,
        score_with_model: true,
      });
      setEntityName('');
      setEntityTermsText('');
      setEntitySummary('');
      setNotice(
        `Created "${entity.display_name}" and swept ${sweep.candidates_scanned} local matches: ${sweep.auto_linked_count} auto-linked, ${sweep.suggested_count} suggested for review.`,
      );
      onSchemaChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create entity and sweep links.');
    } finally {
      setSweeping(false);
    }
  };

  const typeDetailTabs = (
    <SettingsSubTabs<TypeDetailTab>
      tabs={TYPE_DETAIL_TABS}
      selected={detailTab}
      onSelect={setDetailTab}
      ariaLabel="Entity type sections"
      getTabId={(id) => `entity-type-tab-${id}`}
      getPanelId={(id) => `entity-type-panel-${id}`}
    />
  );

  return (
    <div
      className={[
        'entity-schema-manager',
        compact ? 'entity-schema-manager--compact' : '',
        surface === 'settings' ? 'entity-schema-manager--settings' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid="entity-schema-manager"
    >
      {error && (
        <p className="entity-schema-manager__error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="entity-schema-manager__notice" role="status">
          {notice}
        </p>
      )}

      <div className="entity-schema-manager__split">
        <aside className="entity-schema-manager__sidebar" aria-label="Entity types">
          <div className="entity-schema-manager__sidebar-header">
            <h3 className="entity-schema-manager__pane-title">Entity Types</h3>
            <button
              type="button"
              className="entity-schema-manager__btn entity-schema-manager__btn--primary entity-schema-manager__btn--compact"
              onClick={() => {
                setCreatingNewType(true);
                setError(null);
                setNotice(null);
              }}
            >
              + New type
            </button>
          </div>

          <div className="entity-schema-manager__type-list" role="listbox" aria-label="Defined entity types">
            {loading && types.length === 0 ? (
              <p className="entity-schema-manager__empty">Loading entity types...</p>
            ) : (
              types.map((item) => {
                const isSelected = !creatingNewType && item.type_key === selectedTypeKey;
                return (
                  <button
                    key={item.type_key}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={[
                      'entity-schema-manager__type-item',
                      isSelected ? 'entity-schema-manager__type-item--selected' : '',
                      item.status === 'archived' ? 'entity-schema-manager__type-item--archived' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => {
                      setCreatingNewType(false);
                      setSelectedTypeKey(item.type_key);
                      setError(null);
                    }}
                  >
                    <span className="entity-schema-manager__type-label">{item.label}</span>
                    {item.status === 'archived' ? (
                      <span className="entity-schema-manager__badge">Archived</span>
                    ) : item.is_hub ? (
                      <span className="entity-schema-manager__badge entity-schema-manager__badge--hub">Hub</span>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>

          <div className="entity-schema-manager__sidebar-footer">
            <Switch
              id="entity-schema-show-archived"
              checked={showArchived}
              onChange={setShowArchived}
              label="Show archived"
            />
          </div>
        </aside>

        <section className="entity-schema-manager__detail" aria-label="Entity type details">
          {creatingNewType ? (
            <div className="entity-schema-manager__section">
              <div className="entity-schema-manager__section-header">
                <h3 className="entity-schema-manager__section-title">New entity type</h3>
              </div>
              <p className="entity-schema-manager__section-hint">
                Define a custom hub or work record type (such as Client, Deliverable, Opportunity, or Vendor) to organize Pensieve views and custom fields.
              </p>
              <div className="entity-schema-manager__grid">
                <label className="entity-schema-manager__field">
                  <span className="entity-schema-manager__label">Label</span>
                  <input
                    type="text"
                    className="entity-schema-manager__input"
                    value={newTypeLabel}
                    onChange={(event) => setNewTypeLabel(event.target.value)}
                    placeholder="e.g. Client"
                  />
                </label>
                <label className="entity-schema-manager__field">
                  <span className="entity-schema-manager__label">Type key</span>
                  <input
                    type="text"
                    className="entity-schema-manager__input"
                    value={newTypeKey}
                    onChange={(event) => setNewTypeKey(event.target.value)}
                    placeholder={slugifyKey(newTypeLabel) || 'client'}
                  />
                </label>
                <label className="entity-schema-manager__field">
                  <span className="entity-schema-manager__label">Plural label</span>
                  <input
                    type="text"
                    className="entity-schema-manager__input"
                    value={newTypePlural}
                    onChange={(event) => setNewTypePlural(event.target.value)}
                    placeholder={newTypeLabel ? `${newTypeLabel}s` : 'Clients'}
                  />
                </label>
                <div className="entity-schema-manager__field">
                  <span className="entity-schema-manager__label">Default layout</span>
                  <TokenizedSelect
                    value={newTypeLayout}
                    options={LAYOUT_OPTIONS}
                    onValueChange={setNewTypeLayout}
                    ariaLabel="New type default layout"
                    disabled={busy}
                  />
                </div>
                <label className="entity-schema-manager__field entity-schema-manager__field--full">
                  <span className="entity-schema-manager__label">Description</span>
                  <input
                    type="text"
                    className="entity-schema-manager__input"
                    value={newTypeDesc}
                    onChange={(event) => setNewTypeDesc(event.target.value)}
                    placeholder="What this entity type represents in your work"
                  />
                </label>
              </div>
              <Switch
                id="entity-schema-new-hub"
                checked={newTypeHub}
                onChange={setNewTypeHub}
                label="Hub type (groups related tasks, meetings, and conversations)"
                disabled={busy}
              />
              <div className="entity-schema-manager__actions">
                <button
                  type="button"
                  className="entity-schema-manager__btn entity-schema-manager__btn--primary"
                  disabled={busy}
                  onClick={() => void handleCreateType()}
                >
                  {busy ? 'Creating...' : 'Create entity type'}
                </button>
                <button
                  type="button"
                  className="entity-schema-manager__btn"
                  disabled={busy}
                  onClick={() => setCreatingNewType(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : selectedType && detailTab === 'records' ? (
            <>
              {typeDetailTabs}
              <div
                id="entity-type-panel-records"
                role="tabpanel"
                aria-labelledby="entity-type-tab-records"
                className="entity-schema-manager__records-panel"
              >
                <EntityRecordsTable
                  entityType={selectedType.type_key}
                  typeLabel={selectedType.label.toLowerCase()}
                  attributeDefinitions={attributes.filter(
                    (definition) => definition.entity_type === selectedType.type_key || !definition.entity_type,
                  )}
                />
              </div>
            </>
          ) : selectedType ? (
            <>
              {typeDetailTabs}
              <div className="entity-schema-manager__section">
                <div className="entity-schema-manager__section-header">
                  <h3 className="entity-schema-manager__section-title">{selectedType.label}</h3>
                  <span className="entity-schema-manager__mono-key">
                    {selectedType.type_key}
                    {selectedType.is_builtin ? ' · built-in' : ' · custom'}
                  </span>
                </div>

                <div className="entity-schema-manager__grid">
                  <label className="entity-schema-manager__field">
                    <span className="entity-schema-manager__label">Label</span>
                    <input
                      type="text"
                      className="entity-schema-manager__input"
                      value={editLabel}
                      onChange={(event) => setEditLabel(event.target.value)}
                      disabled={busy}
                    />
                  </label>
                  <label className="entity-schema-manager__field">
                    <span className="entity-schema-manager__label">Plural label</span>
                    <input
                      type="text"
                      className="entity-schema-manager__input"
                      value={editPluralLabel}
                      onChange={(event) => setEditPluralLabel(event.target.value)}
                      disabled={busy}
                    />
                  </label>
                  <div className="entity-schema-manager__field">
                    <span className="entity-schema-manager__label">Default layout</span>
                    <TokenizedSelect
                      value={editDefaultLayout}
                      options={LAYOUT_OPTIONS}
                      onValueChange={setEditDefaultLayout}
                      ariaLabel="Default layout"
                      disabled={busy}
                    />
                  </div>
                  <div className="entity-schema-manager__field entity-schema-manager__field--bottom">
                    <Switch
                      id="entity-schema-edit-hub"
                      checked={editIsHub}
                      onChange={setEditIsHub}
                      label="Hub type"
                      disabled={busy}
                    />
                  </div>
                  <label className="entity-schema-manager__field entity-schema-manager__field--full">
                    <span className="entity-schema-manager__label">Description</span>
                    <input
                      type="text"
                      className="entity-schema-manager__input"
                      value={editDescription}
                      onChange={(event) => setEditDescription(event.target.value)}
                      placeholder="Short guidance used by Basil when classifying items"
                      disabled={busy}
                    />
                  </label>
                </div>

                <div className="entity-schema-manager__actions">
                  <button
                    type="button"
                    className="entity-schema-manager__btn entity-schema-manager__btn--primary"
                    disabled={busy}
                    onClick={() => void handleSaveTypeMetadata()}
                  >
                    {busy ? 'Saving...' : 'Save type details'}
                  </button>
                  {!selectedType.is_builtin && (
                    <>
                      <button
                        type="button"
                        className="entity-schema-manager__btn"
                        disabled={busy}
                        onClick={() => void handleToggleArchiveType()}
                      >
                        {selectedType.status === 'archived' ? 'Restore type' : 'Archive type'}
                      </button>
                      {confirmingDeleteType ? (
                        <>
                          <button
                            type="button"
                            className="entity-schema-manager__btn entity-schema-manager__btn--danger"
                            disabled={busy}
                            onClick={() => void handleDeleteTypePermanently()}
                          >
                            {busy
                              ? 'Deleting...'
                              : `Confirm delete${(selectedType.entity_count ?? 0) > 0 ? ` (+${selectedType.entity_count} items)` : ''}`}
                          </button>
                          <button
                            type="button"
                            className="entity-schema-manager__btn"
                            disabled={busy}
                            onClick={() => setConfirmingDeleteType(false)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="entity-schema-manager__btn entity-schema-manager__btn--danger"
                          disabled={busy}
                          onClick={() => setConfirmingDeleteType(true)}
                        >
                          Delete permanently
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              <div className="entity-schema-manager__section">
                <div className="entity-schema-manager__section-header">
                  <h4 className="entity-schema-manager__section-title">Fields & Attributes</h4>
                  <span className="entity-schema-manager__mono-key">
                    {scopedAttributes.length} {scopedAttributes.length === 1 ? 'field' : 'fields'}
                  </span>
                </div>

                {scopedAttributes.length === 0 ? (
                  <p className="entity-schema-manager__empty">No fields defined for {selectedType.plural_label.toLowerCase()} yet.</p>
                ) : (
                  <div className="entity-schema-manager__attr-list">
                    {scopedAttributes.map((def) => (
                      <div key={def.id} className="entity-schema-manager__attr-row">
                        <div className="entity-schema-manager__attr-main">
                          <div className="entity-schema-manager__attr-title">
                            <span>{def.label}</span>
                            <span className="entity-schema-manager__mono-key">{def.key}</span>
                            <span className="entity-schema-manager__badge">{def.value_type}</span>
                            {def.entity_type === null && (
                              <span className="entity-schema-manager__badge">All types</span>
                            )}
                          </div>
                          {((def.enum_values?.length ?? 0) > 0 || def.description) && (
                            <span className="entity-schema-manager__attr-meta">
                              {(def.enum_values?.length ?? 0) > 0 ? `Choices: ${def.enum_values!.join(', ')}` : ''}
                              {(def.enum_values?.length ?? 0) > 0 && def.description ? ' · ' : ''}
                              {def.description}
                            </span>
                          )}
                        </div>
                        {!def.is_builtin && (
                          <button
                            type="button"
                            className="entity-schema-manager__btn entity-schema-manager__btn--danger entity-schema-manager__btn--compact"
                            disabled={busy}
                            onClick={() => void handleDeleteAttribute(def)}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="entity-schema-manager__inline-form">
                  <span className="entity-schema-manager__label">Add field for {selectedType.label}</span>
                  <div className="entity-schema-manager__grid">
                    <label className="entity-schema-manager__field">
                      <span className="entity-schema-manager__label">Field label</span>
                      <input
                        type="text"
                        className="entity-schema-manager__input"
                        value={attrLabel}
                        onChange={(event) => setAttrLabel(event.target.value)}
                        placeholder="e.g. Delivery Stage"
                        disabled={busy}
                      />
                    </label>
                    <div className="entity-schema-manager__field">
                      <span className="entity-schema-manager__label">Field type</span>
                      <TokenizedSelect
                        value={attrValueType}
                        options={VALUE_TYPE_OPTIONS}
                        onValueChange={setAttrValueType}
                        ariaLabel="Field value type"
                        disabled={busy}
                      />
                    </div>
                    <label className="entity-schema-manager__field">
                      <span className="entity-schema-manager__label">Key (optional)</span>
                      <input
                        type="text"
                        className="entity-schema-manager__input"
                        value={attrKey}
                        onChange={(event) => setAttrKey(event.target.value)}
                        placeholder={slugifyKey(attrLabel) || 'delivery_stage'}
                        disabled={busy}
                      />
                    </label>
                    {attrValueType === 'enum' ? (
                      <label className="entity-schema-manager__field">
                        <span className="entity-schema-manager__label">Choices (comma-separated)</span>
                        <input
                          type="text"
                          className="entity-schema-manager__input"
                          value={attrOptionsText}
                          onChange={(event) => setAttrOptionsText(event.target.value)}
                          placeholder="draft, in_review, shipped"
                          disabled={busy}
                        />
                      </label>
                    ) : (
                      <label className="entity-schema-manager__field">
                        <span className="entity-schema-manager__label">Description (optional)</span>
                        <input
                          type="text"
                          className="entity-schema-manager__input"
                          value={attrDescription}
                          onChange={(event) => setAttrDescription(event.target.value)}
                          placeholder="How this field is used"
                          disabled={busy}
                        />
                      </label>
                    )}
                  </div>
                  <div className="entity-schema-manager__actions">
                    <button
                      type="button"
                      className="entity-schema-manager__btn entity-schema-manager__btn--primary entity-schema-manager__btn--compact"
                      disabled={busy || !attrLabel.trim()}
                      onClick={() => void handleAddAttribute()}
                    >
                      Add field
                    </button>
                  </div>
                </div>
              </div>

              {selectedType.is_hub && selectedType.status !== 'archived' && (
                <div className="entity-schema-manager__section">
                  <div className="entity-schema-manager__section-header">
                    <h4 className="entity-schema-manager__section-title">
                      Create {selectedType.label.toLowerCase()} &amp; sweep local links
                    </h4>
                  </div>
                  <p className="entity-schema-manager__section-hint">
                    Creates (or resolves) a {selectedType.label.toLowerCase()} hub, searches your tasks, to-dos, meetings, and conversations for matching references, and scores candidate links with Basil.
                  </p>
                  <div className="entity-schema-manager__grid">
                    <label className="entity-schema-manager__field">
                      <span className="entity-schema-manager__label">{selectedType.label} name</span>
                      <input
                        type="text"
                        className="entity-schema-manager__input"
                        value={entityName}
                        onChange={(event) => setEntityName(event.target.value)}
                        placeholder={`e.g. Cloud First`}
                        disabled={sweeping}
                      />
                    </label>
                    <label className="entity-schema-manager__field">
                      <span className="entity-schema-manager__label">Aliases / search terms (comma-separated)</span>
                      <input
                        type="text"
                        className="entity-schema-manager__input"
                        value={entityTermsText}
                        onChange={(event) => setEntityTermsText(event.target.value)}
                        placeholder="e.g. CF, CloudFirst, Cloud First Inc"
                        disabled={sweeping}
                      />
                    </label>
                    <label className="entity-schema-manager__field entity-schema-manager__field--full">
                      <span className="entity-schema-manager__label">Summary (optional)</span>
                      <input
                        type="text"
                        className="entity-schema-manager__input"
                        value={entitySummary}
                        onChange={(event) => setEntitySummary(event.target.value)}
                        placeholder="Short description to guide link scoring"
                        disabled={sweeping}
                      />
                    </label>
                  </div>
                  <div className="entity-schema-manager__actions">
                    <button
                      type="button"
                      className="entity-schema-manager__btn entity-schema-manager__btn--primary"
                      disabled={sweeping || !entityName.trim()}
                      onClick={() => void handleCreateAndSweep()}
                    >
                      {sweeping ? 'Sweeping local links...' : `Create ${selectedType.label.toLowerCase()} & sweep links`}
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className="entity-schema-manager__empty">Select an entity type on the left or create a new type.</p>
          )}
        </section>
      </div>
    </div>
  );
}
