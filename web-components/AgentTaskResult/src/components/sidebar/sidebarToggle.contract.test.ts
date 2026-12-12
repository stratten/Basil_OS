// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../../styles/components/sidebar.css'), 'utf8');
const sidebarHeader = readFileSync(resolve(here, './SidebarHeader.tsx'), 'utf8');

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `${selector} rule`).not.toBeNull();
  return match![1];
}

describe('Sidebar header toggles show when they are on', () => {
  it('marks the Scheduled and Archived toggles with aria-pressed, which the pressed style keys on', () => {
    expect(sidebarHeader).toContain("aria-pressed={viewMode === 'scheduled'}");
    expect(sidebarHeader).toContain("aria-pressed={viewMode === 'archived'}");
  });

  it('draws a pressed toggle with a fill and an even hairline outline on all four sides, never a one-sided edge', () => {
    const pressed = rule(".sidebar-toggle-btn[aria-pressed='true']");
    expect(pressed).toMatch(/background:\s*color-mix\(/);
    expect(pressed).toMatch(/box-shadow:\s*inset 0 0 0 var\(--border-thin\) var\(--primary\)/);
    expect(pressed).toMatch(/color:\s*var\(--primary\)/);
    expect(pressed).not.toMatch(/border-(top|left|right|bottom|inline|block)/);
  });
});
