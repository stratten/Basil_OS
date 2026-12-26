import { describe, expect, it } from 'vitest';
import { CAPABILITIES, EXCLUSIONS, capabilitiesFor, capabilityKeyForEntityType, offeredOn } from '../capabilityRegistry';

describe('capability registry', () => {
  it('gives every main-UI capability a Pensieve surface or a registered exclusion', () => {
    for (const [type, capabilities] of Object.entries(CAPABILITIES)) {
      for (const capability of capabilities.filter(entry => entry.mainUi)) {
        const offered = capability.surfaces.length > 0;
        const excluded = capability.exclusion !== undefined;
        expect({ type, key: capability.key, offered: offered || excluded }).toEqual({ type, key: capability.key, offered: true });
        if (excluded) {
          expect(capability.surfaces).toEqual([]);
          expect(Object.keys(EXCLUSIONS).map(Number)).toContain(capability.exclusion);
        }
      }
    }
  });

  it('uses each exclusion at least once, so the register has no dead rows', () => {
    const used = new Set(Object.values(CAPABILITIES).flat().map(capability => capability.exclusion).filter(Boolean));
    expect([...used].sort()).toEqual(Object.keys(EXCLUSIONS).map(Number).sort());
  });

  it('puts a data control in the data group and never mixes it into respond or record', () => {
    for (const capability of Object.values(CAPABILITIES).flat()) {
      if (['archive', 'remove_link', 'delete_record', 'remove_from_pensieve', 'clear_messages'].includes(capability.key)) {
        expect(capability.group).toBe('data');
      }
    }
  });

  it('treats an owner-defined type as custom and lists what each surface must draw', () => {
    expect(capabilityKeyForEntityType('vendor')).toBe('custom');
    expect(capabilitiesFor('vendor')).toBe(CAPABILITIES.custom);
    expect(offeredOn('checklist_item', 'menu').map(capability => capability.key)).toContain('delete_record');
    expect(offeredOn('checklist_item', 'inspector').map(capability => capability.key)).toContain('edit_fields');
    expect(offeredOn('external_record', 'inspector').map(capability => capability.key)).not.toContain('edit_fields');
  });
});
