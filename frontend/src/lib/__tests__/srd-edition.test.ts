import { describe, it, expect } from 'vitest';
import { legacyEditionLabel } from '@/lib/srd-edition';

describe('legacyEditionLabel [VEG-692]', () => {
  it('labels a row from an older SRD edition with its source', () => {
    expect(legacyEditionLabel('SRD 5.1')).toBe('SRD 5.1');
  });

  it.each(['SRD 5.2.1', 'Homebrew', '', undefined, null])('returns null for %o', source => {
    expect(legacyEditionLabel(source)).toBeNull();
  });
});
