/** Port of `ReactAppearanceColorPickerRequest` and `presentAppearanceColorPicker`. Chromium on macOS backs `<input type="color">` with the shared `NSColorPanel`, so a hidden color input in the Settings page opens the same panel Swift opens through its hidden `NSColorWell`, and each change streams back as `colorPicked`. */

export type AppearanceColorPickerField = 'background' | 'primary' | 'secondary' | 'text';

export interface AppearanceColorPickerRequest {
  fieldId: AppearanceColorPickerField;
  red: number;
  green: number;
  blue: number;
}

const FIELDS: ReadonlySet<string> = new Set(['background', 'primary', 'secondary', 'text']);

function component(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

export function parseColorPickerRequest(body: Record<string, unknown>): AppearanceColorPickerRequest | null {
  const fieldId = body.fieldId;
  const red = component(body.red);
  const green = component(body.green);
  const blue = component(body.blue);
  if (typeof fieldId !== 'string' || !FIELDS.has(fieldId) || red === null || green === null || blue === null) return null;
  return { fieldId: fieldId as AppearanceColorPickerField, red, green, blue };
}

export function colorHex({ red, green, blue }: Pick<AppearanceColorPickerRequest, 'red' | 'green' | 'blue'>): string {
  return `#${[red, green, blue].map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** Runs with a user gesture. Opening a new picker removes the previous input, as Swift dismisses the previous color well, so only the newest field receives changes. */
export function buildColorPickerScript(request: AppearanceColorPickerRequest): string {
  return `(() => {
  const previous = window.__basilAppearanceColorInput;
  if (previous) previous.remove();
  const anchor = document.activeElement instanceof HTMLElement ? document.activeElement.getBoundingClientRect() : null;
  const input = document.createElement('input');
  input.type = 'color';
  input.value = ${JSON.stringify(colorHex(request))};
  input.tabIndex = -1;
  input.setAttribute('aria-hidden', 'true');
  input.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;border:0;padding:0;';
  input.style.left = (anchor ? anchor.left : window.innerWidth / 2) + 'px';
  input.style.top = (anchor ? anchor.bottom : window.innerHeight / 2) + 'px';
  const relay = () => {
    const hex = input.value;
    const read = (offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255;
    const target = window.basilAppearanceSettings;
    if (target && typeof target.onEvent === 'function') {
      target.onEvent({ type: 'colorPicked', fieldId: ${JSON.stringify(request.fieldId)}, red: read(1), green: read(3), blue: read(5) });
    }
  };
  input.addEventListener('input', relay);
  input.addEventListener('change', relay);
  document.body.appendChild(input);
  window.__basilAppearanceColorInput = input;
  if (typeof input.showPicker === 'function') input.showPicker(); else input.click();
})();`;
}
