import { describe, it, expect } from 'vitest';
import { otherSourceLabel } from '@/lib/srd-edition';

describe('otherSourceLabel [VEG-692]', () => {
  it.each(['PHB 2014', 'SRD 5.1'])('labels a row from %s with its source', source => {
    expect(otherSourceLabel(source)).toBe(source);
  });

  it.each(['SRD 5.2.1', 'Homebrew', 'Shared', '', undefined, null])(
    'returns null for %o',
    source => {
      expect(otherSourceLabel(source)).toBeNull();
    }
  );
});
