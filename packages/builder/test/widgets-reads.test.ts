import { describe, expect, it } from 'vitest';
import { Reads } from '../src/widgets/reads.js';

describe('a widget\'s reads', () => {
  it('draw only the one begun last, whichever comes back first', () => {
    const reads = new Reads();
    const refresh = reads.begin();
    const more = reads.begin();
    expect(refresh()).toBe(false);
    expect(more()).toBe(true);
    const again = reads.begin();
    expect(more()).toBe(false);
    expect(again()).toBe(true);
  });

  it('never lower the block a later read must reach', () => {
    const reads = new Reads();
    expect(reads.raise(100)).toBe(100);
    expect(reads.raise(105, 101)).toBe(105);
    expect(reads.raise(102)).toBe(105);
    expect(reads.floor).toBe(105);
  });
});
