import fs from 'node:fs';
import path from 'node:path';
import { resolveAppSupportDir } from './platformPaths';

/**
 * The host's equivalent of the client's `UserDefaults`/`@AppStorage` values: small window and view preferences that belong to this install rather than to the backend. Stored as one JSON object in the app support folder and written synchronously so a preference set right before quitting survives.
 */
export class HostDefaults {
  private values: Record<string, unknown> | null = null;

  constructor(private readonly filePath: string = path.join(resolveAppSupportDir(), 'host-defaults.json')) {}

  getBoolean(key: string, fallback: boolean): boolean {
    const value = this.load()[key];
    return typeof value === 'boolean' ? value : fallback;
  }

  getString(key: string, fallback: string): string {
    const value = this.load()[key];
    return typeof value === 'string' ? value : fallback;
  }

  set(key: string, value: unknown): void {
    const values = this.load();
    if (values[key] === value) return;
    values[key] = value;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.tmp`;
      fs.writeFileSync(temporaryPath, JSON.stringify(values, null, 2), 'utf-8');
      fs.renameSync(temporaryPath, this.filePath);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[BasilDesktop] Could not save host defaults:', err instanceof Error ? err.message : String(err));
    }
  }

  private load(): Record<string, unknown> {
    if (this.values) return this.values;
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      this.values = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      this.values = {};
    }
    return this.values;
  }
}
