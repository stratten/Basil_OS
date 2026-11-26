import type { CheckpointOption } from '../../types';

export interface CheckpointAnswerInput {
  selectedValues: string[];
  otherText: string;
  labeled: boolean;
}

// The request_user_input description and the agent system prompt document this exact `Selected:` / `Other:` reply format; change all three together.
export function formatCheckpointAnswer({ selectedValues, otherText, labeled }: CheckpointAnswerInput): string {
  const values = selectedValues.map(value => value.trim()).filter(value => value.length > 0);
  const other = otherText.trim();
  if (!labeled) {
    return values[0] ?? other;
  }
  if (values.length === 1 && !other) {
    return values[0];
  }
  const lines: string[] = [];
  if (values.length > 0) {
    lines.push(`Selected: ${values.join('; ')}`);
  }
  if (other) {
    lines.push(`Other: ${other}`);
  }
  return lines.join('\n');
}

const SELECTED_PREFIX = 'Selected: ';

/** Lays a recorded answer out for reading in the transcript. Several selections get a line each under a "Selected:" heading, and typed text starts on its own line after a blank line, below everything else. A single pick, a bare option value, and any answer not in the `Selected:` / `Other:` format come back unchanged. The agent still receives the compact format above, so this is display only; an option value that itself contains "; " would be shown as two lines. */
export function formatCheckpointAnswerForDisplay(answer: string): string {
  const [firstLine, ...rest] = answer.split('\n');
  if (!firstLine.startsWith(SELECTED_PREFIX)) return answer;
  const selected = firstLine.slice(SELECTED_PREFIX.length).split('; ').map(value => value.trim()).filter(value => value.length > 0);
  const typed = rest.join('\n').trim();
  const selectedBlock = selected.length > 1 ? ['Selected:', ...selected.map(value => `• ${value}`)].join('\n') : firstLine;
  return typed ? `${selectedBlock}\n\n${typed}` : selectedBlock;
}

export function toggleCheckpointSelection(current: string[], value: string, allowMultiple: boolean): string[] {
  if (!allowMultiple) {
    // Choosing the selected option again clears it, so a reader who would rather answer in the free-text field is not stuck with a choice they can no longer take back.
    return current.includes(value) ? [] : [value];
  }
  return current.includes(value)
    ? current.filter(selected => selected !== value)
    : [...current, value];
}

export function orderSelectedValues(options: CheckpointOption[], selectedValues: string[]): string[] {
  const optionOrder = options.map(option => option.value);
  const known = optionOrder.filter(value => selectedValues.includes(value));
  const unknown = selectedValues.filter(value => !optionOrder.includes(value));
  return [...known, ...unknown];
}

const NUMERIC_ANSWER = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

export function isValidNumericAnswer(value: string): boolean {
  return NUMERIC_ANSWER.test(value.trim().replace(/,/g, ''));
}
