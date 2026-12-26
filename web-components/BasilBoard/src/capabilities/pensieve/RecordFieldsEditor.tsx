import { useEffect, useRef, useState } from 'react';
import TokenizedSelect from '@shared/inputs/TokenizedSelect';
import type { EditableField } from './entityDetailsApi';
import { RecordConflictError, saveAliases, saveRecordField, type EditTarget, type EditValue } from './recordEditAdapters';
import { titleFieldOf } from './titleField';
import './record-fields-editor.css';

export interface RecordFieldsEditorProps {
  target: EditTarget;
  fields: EditableField[];
  aliases: string[];
  onSaved: () => void;
  /** A save lost a revision race. The host reloads the details so the latest values arrive. */
  onConflict: () => void;
}

type Draft = string | boolean;

const ALIASES_KEY = 'aliases';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** An ISO time as the text a `datetime-local` input takes, in the local time zone. */
export function isoToLocalInput(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function localInputToIso(local: string): string {
  if (!local) return '';
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/** A list typed as text, split on commas. This is parsing a delimited field, not reading meaning into prose. */
export function parseListText(text: string): string[] {
  return text.split(',').map((item) => item.trim()).filter(Boolean);
}

function draftOf(field: EditableField): Draft {
  if (field.kind === 'list') return (field.value as string[]).join(', ');
  if (field.kind === 'datetime') return isoToLocalInput(String(field.value));
  return field.value as Draft;
}

function storedDrafts(fields: EditableField[], aliases: string[]): Record<string, Draft> {
  const stored: Record<string, Draft> = {};
  for (const field of fields) stored[field.key] = draftOf(field);
  stored[ALIASES_KEY] = aliases.join(', ');
  return stored;
}

/** The "Edit" section of the inspector: every field the item's own main UI lets the owner change, saved to the same endpoint that UI uses. The item's name is not listed here: it is edited in place on the inspector heading. */
export default function RecordFieldsEditor({ target, fields, aliases, onSaved, onConflict }: RecordFieldsEditorProps) {
  const stored = storedDrafts(fields, target.record.aliases_editable ? aliases : []);
  const storedKey = JSON.stringify(stored);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(stored);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const previousStored = useRef(stored);

  // When the stored values change (after a save, or a reload that follows a conflict) a field takes the new stored value, unless the owner has typed something that differs from the value it had before. What they typed is kept so it can be saved again.
  useEffect(() => {
    const previous = previousStored.current;
    previousStored.current = stored;
    setDrafts((current) => {
      const next: Record<string, Draft> = { ...stored };
      for (const key of Object.keys(stored)) {
        if (key in current && current[key] !== previous[key]) next[key] = current[key];
      }
      return next;
    });
    // `stored` is rebuilt on every render, so the effect is keyed on its serialized value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedKey]);

  const setDraft = (key: string, value: Draft) => setDrafts((current) => ({ ...current, [key]: value }));

  const commit = async (key: string, value: Draft) => {
    const field = fields.find((entry) => entry.key === key);
    const isAlias = key === ALIASES_KEY;
    if (!field && !isAlias) return;
    if (value === stored[key]) return;
    setBusyKey(key);
    setErrors((current) => ({ ...current, [key]: '' }));
    try {
      if (isAlias) {
        await saveAliases(target, parseListText(String(value)), aliases);
      } else if (field) {
        let toSave: EditValue = value;
        if (field.kind === 'list') toSave = parseListText(String(value));
        if (field.kind === 'datetime') toSave = localInputToIso(String(value));
        const current: Record<string, EditValue> = {};
        for (const entry of fields) current[entry.key] = entry.value;
        await saveRecordField(target, key, toSave, current);
      }
      onSaved();
    } catch (error) {
      setErrors((current) => ({ ...current, [key]: error instanceof Error && error.message ? error.message : 'That change could not be saved.' }));
      if (error instanceof RecordConflictError) onConflict();
    } finally {
      setBusyKey(null);
    }
  };

  const renderControl = (field: EditableField) => {
    const id = `record-field-${target.entityId}-${field.key}`;
    const value = drafts[field.key] ?? '';
    const disabled = busyKey === field.key;
    if (field.kind === 'boolean') {
      return (
        <label className="record-fields__check">
          <input
            id={id}
            type="checkbox"
            checked={Boolean(value)}
            disabled={disabled}
            onChange={(event) => { setDraft(field.key, event.target.checked); void commit(field.key, event.target.checked); }}
          />
          <span>{field.label}</span>
        </label>
      );
    }
    if (field.kind === 'select') {
      const options = (field.options ?? []).map((option) => ({ value: option.value, label: option.label }));
      return (
        <TokenizedSelect<string>
          value={String(value)}
          options={options}
          ariaLabel={field.label}
          className="record-fields__select"
          disabled={disabled}
          onValueChange={(next) => { setDraft(field.key, next); void commit(field.key, next); }}
        />
      );
    }
    if (field.kind === 'multiline') {
      return (
        <textarea
          id={id}
          className="record-fields__input record-fields__input--multiline"
          value={String(value)}
          rows={3}
          maxLength={field.max_length ?? undefined}
          disabled={disabled}
          onChange={(event) => setDraft(field.key, event.target.value)}
          onBlur={() => void commit(field.key, String(drafts[field.key] ?? ''))}
        />
      );
    }
    const inputType = field.kind === 'datetime' ? 'datetime-local' : field.kind === 'date' ? 'date' : 'text';
    return (
      <input
        id={id}
        type={inputType}
        className="record-fields__input"
        value={String(value)}
        maxLength={field.max_length ?? undefined}
        placeholder={field.kind === 'list' ? 'Separate with commas' : undefined}
        disabled={disabled}
        onChange={(event) => setDraft(field.key, event.target.value)}
        onBlur={() => void commit(field.key, String(drafts[field.key] ?? ''))}
      />
    );
  };

  const aliasesEditable = target.record.aliases_editable;
  const nameField = titleFieldOf(fields);
  const listedFields = fields.filter((field) => field !== nameField);
  if (listedFields.length === 0 && !aliasesEditable) return null;

  return (
    <div className="constellation-inspector__section record-fields" aria-label="Edit" data-capability="edit_fields">
      <h4 className="constellation-inspector__section-label">Edit</h4>
      {listedFields.map((field) => (
        <div key={field.key} className="record-fields__row">
          {field.kind !== 'boolean' && (
            <label className="record-fields__label" htmlFor={`record-field-${target.entityId}-${field.key}`}>{field.label}</label>
          )}
          {renderControl(field)}
          {errors[field.key] && <p className="shared-graph-error" role="alert">{errors[field.key]}</p>}
        </div>
      ))}
      {aliasesEditable && (
        <div className="record-fields__row">
          <label className="record-fields__label" htmlFor={`record-field-${target.entityId}-aliases`}>Also known as</label>
          <input
            id={`record-field-${target.entityId}-aliases`}
            className="record-fields__input"
            value={String(drafts[ALIASES_KEY] ?? '')}
            placeholder="Separate with commas"
            disabled={busyKey === ALIASES_KEY}
            onChange={(event) => setDraft(ALIASES_KEY, event.target.value)}
            onBlur={() => void commit(ALIASES_KEY, String(drafts[ALIASES_KEY] ?? ''))}
          />
          {errors[ALIASES_KEY] && <p className="shared-graph-error" role="alert">{errors[ALIASES_KEY]}</p>}
        </div>
      )}
    </div>
  );
}
