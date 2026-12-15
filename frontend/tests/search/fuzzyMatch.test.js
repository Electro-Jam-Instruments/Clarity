/**
 * Comprehensive tests for the fuzzy matching utility used by session list search.
 *
 * Scoring reference (from fuzzyMatch.js):
 *   +10  match at start of string (first query char matches index 0)
 *   +5   match at a word boundary (after space, -, _, /, \, .)
 *   +3   consecutive match (immediately follows previous matched character)
 *   +1   base score per matched character
 */

import { fuzzyMatch, fuzzyMatchSession } from '../../src/utils/fuzzyMatch.js';

// ---------------------------------------------------------------------------
// fuzzyMatch
// ---------------------------------------------------------------------------

describe('fuzzyMatch', () => {
  // ---- Basic matching ----

  test('exact match: "abc" matches "abc"', () => {
    const result = fuzzyMatch('abc', 'abc');
    expect(result).not.toBeNull();
    expect(result.matchedIndices).toEqual([0, 1, 2]);
  });

  test('fuzzy match: "jsseq" matches "Jam Session SEQ"', () => {
    const result = fuzzyMatch('jsseq', 'Jam Session SEQ');
    expect(result).not.toBeNull();
    expect(result.matchedIndices.length).toBe(5);
  });

  test('fuzzy match: "alx" matches "A11Y AI - Lexical"', () => {
    const result = fuzzyMatch('alx', 'A11Y AI - Lexical');
    expect(result).not.toBeNull();
    expect(result.matchedIndices.length).toBe(3);
  });

  // ---- Case insensitivity ----

  test('case insensitive: "ABC" matches "abc"', () => {
    const result = fuzzyMatch('ABC', 'abc');
    expect(result).not.toBeNull();
    expect(result.matchedIndices).toEqual([0, 1, 2]);
  });

  test('case insensitive: "abc" matches "ABC"', () => {
    const result = fuzzyMatch('abc', 'ABC');
    expect(result).not.toBeNull();
  });

  // ---- No match ----

  test('no match: "xyz" does not match "abc"', () => {
    expect(fuzzyMatch('xyz', 'abc')).toBeNull();
  });

  test('no match: characters present but out of order', () => {
    // "ba" cannot match "ab" in order
    expect(fuzzyMatch('ba', 'ab')).toBeNull();
  });

  // ---- Edge cases ----

  test('empty query returns null', () => {
    expect(fuzzyMatch('', 'anything')).toBeNull();
  });

  test('single character: "j" matches "Jam Session"', () => {
    const result = fuzzyMatch('j', 'Jam Session');
    expect(result).not.toBeNull();
    expect(result.matchedIndices).toEqual([0]);
  });

  test('query longer than text returns null', () => {
    expect(fuzzyMatch('abcdef', 'abc')).toBeNull();
  });

  test('query same length as text matches when identical', () => {
    const result = fuzzyMatch('hello', 'hello');
    expect(result).not.toBeNull();
    expect(result.matchedIndices).toEqual([0, 1, 2, 3, 4]);
  });

  // ---- Score bonuses ----

  describe('scoring', () => {
    test('start-of-string bonus: "jam" at start scores higher than mid-string', () => {
      const startResult = fuzzyMatch('jam', 'Jam Session');
      const midResult = fuzzyMatch('jam', 'Big Jam Pot');
      expect(startResult).not.toBeNull();
      expect(midResult).not.toBeNull();
      // "Jam Session" gets the +10 start bonus; "Big Jam Pot" does not.
      expect(startResult.score).toBeGreaterThan(midResult.score);
    });

    test('word boundary bonus: "AI" in "A11Y AI" scores higher than "ai" in "bait"', () => {
      const boundaryResult = fuzzyMatch('AI', 'A11Y AI');
      const midWordResult = fuzzyMatch('ai', 'bait');
      expect(boundaryResult).not.toBeNull();
      expect(midWordResult).not.toBeNull();
      expect(boundaryResult.score).toBeGreaterThan(midWordResult.score);
    });

    test('consecutive bonus: "seq" in "SEQ" scores higher than spread "s...e...q"', () => {
      const consecutiveResult = fuzzyMatch('seq', 'SEQ');
      const spreadResult = fuzzyMatch('seq', 'SomEthingQ');
      expect(consecutiveResult).not.toBeNull();
      expect(spreadResult).not.toBeNull();
      expect(consecutiveResult.score).toBeGreaterThan(spreadResult.score);
    });

    test('base score increases with more matched characters', () => {
      const short = fuzzyMatch('ab', 'abcdef');
      const long = fuzzyMatch('abcde', 'abcdef');
      expect(short).not.toBeNull();
      expect(long).not.toBeNull();
      expect(long.score).toBeGreaterThan(short.score);
    });

    test('exact start-of-string score is deterministic', () => {
      // "abc" in "abc": start(+10) + boundary(+5) + base(+1)
      //                 + consecutive(+3) + base(+1)
      //                 + consecutive(+3) + base(+1)
      // = 10 + 5 + 1 + 3 + 1 + 3 + 1 = 24
      const result = fuzzyMatch('abc', 'abc');
      expect(result.score).toBe(24);
    });
  });

  // ---- Special characters in target ----

  describe('special characters', () => {
    test('matches through hyphens', () => {
      const result = fuzzyMatch('jsinv', 'JS-Inventory');
      expect(result).not.toBeNull();
    });

    test('matches through dots', () => {
      const result = fuzzyMatch('cfg', 'my.config.file');
      expect(result).not.toBeNull();
    });

    test('matches through slashes (file paths)', () => {
      const result = fuzzyMatch('src', 'C:/Users/src/app');
      expect(result).not.toBeNull();
    });

    test('matches through backslashes (Windows paths)', () => {
      const result = fuzzyMatch('usr', 'C:\\Users\\app');
      expect(result).not.toBeNull();
    });

    test('matches through underscores', () => {
      const result = fuzzyMatch('mt', 'my_test');
      expect(result).not.toBeNull();
    });
  });

  // ---- matchedIndices accuracy ----

  describe('matchedIndices', () => {
    test('indices point to correct characters in text', () => {
      const text = 'Hello World';
      const result = fuzzyMatch('hw', text);
      expect(result).not.toBeNull();
      // 'h' at index 0, 'w' at index 6
      const reconstructed = result.matchedIndices.map(i => text[i].toLowerCase());
      expect(reconstructed).toEqual(['h', 'w']);
    });

    test('indices are sorted in ascending order', () => {
      const result = fuzzyMatch('jsseq', 'Jam Session SEQ');
      expect(result).not.toBeNull();
      for (let i = 1; i < result.matchedIndices.length; i++) {
        expect(result.matchedIndices[i]).toBeGreaterThan(result.matchedIndices[i - 1]);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// fuzzyMatchSession
// ---------------------------------------------------------------------------

describe('fuzzyMatchSession', () => {
  test('matches by label (name)', () => {
    const item = { label: 'My Cool Project', working_dir: '/some/path' };
    const result = fuzzyMatchSession('cool', item);
    expect(result).not.toBeNull();
    expect(result.field).toBe('label');
  });

  test('matches by workingDir when label does not match', () => {
    const item = { label: 'My Project', working_dir: '/home/user/coolstuff' };
    const result = fuzzyMatchSession('coolstuff', item);
    expect(result).not.toBeNull();
    expect(result.field).toBe('workingDir');
  });

  test('prefers label match over workingDir match on same or lower score', () => {
    // Both label and workingDir contain "test"
    const item = { label: 'test', working_dir: '/test' };
    const result = fuzzyMatchSession('test', item);
    expect(result).not.toBeNull();
    expect(result.field).toBe('label');
  });

  test('returns workingDir match when its score is strictly higher', () => {
    // Label barely matches (spread out), workingDir matches tightly at start
    const item = { label: 'xaybzc', working_dir: 'abc-project' };
    const result = fuzzyMatchSession('abc', item);
    expect(result).not.toBeNull();
    // workingDir match "abc" at start should outscore the spread match in label
    expect(result.field).toBe('workingDir');
  });

  test('returns null when neither label nor workingDir matches', () => {
    const item = { label: 'Project Alpha', working_dir: '/home/user/alpha' };
    const result = fuzzyMatchSession('zzz', item);
    expect(result).toBeNull();
  });

  test('handles missing workingDir gracefully', () => {
    const item = { label: 'Some Session' };
    const result = fuzzyMatchSession('ses', item);
    expect(result).not.toBeNull();
    expect(result.field).toBe('label');
  });

  test('handles empty label gracefully', () => {
    const item = { label: '', working_dir: '/projects/cool' };
    const result = fuzzyMatchSession('cool', item);
    expect(result).not.toBeNull();
    expect(result.field).toBe('workingDir');
  });

  test('handles item with no matching fields', () => {
    const item = { label: '', working_dir: '' };
    expect(fuzzyMatchSession('anything', item)).toBeNull();
  });

  // ---- Real-world examples ----

  describe('real-world session names', () => {
    test('"jsinv" matches item with label "JS-Inventory"', () => {
      const item = { label: 'JS-Inventory', working_dir: '/code/inventory' };
      const result = fuzzyMatchSession('jsinv', item);
      expect(result).not.toBeNull();
      expect(result.field).toBe('label');
    });

    test('"a11y" matches item with label "A11Y AI (dev)"', () => {
      const item = { label: 'A11Y AI (dev)', working_dir: '/code/a11y-ai' };
      const result = fuzzyMatchSession('a11y', item);
      expect(result).not.toBeNull();
      expect(result.field).toBe('label');
    });

    test('"lexical" matches item with label "Clarity (Lexical)"', () => {
      const item = { label: 'Clarity (Lexical)', working_dir: '/code/clarity' };
      const result = fuzzyMatchSession('lexical', item);
      expect(result).not.toBeNull();
      expect(result.field).toBe('label');
    });

    test('"clar" matches "Clarity (Lexical)" by label', () => {
      const item = { label: 'Clarity (Lexical)', working_dir: '/code/clarity' };
      const result = fuzzyMatchSession('clar', item);
      expect(result).not.toBeNull();
      expect(result.field).toBe('label');
    });

    test('path-based search: "inv" matches via workingDir basename', () => {
      const item = { label: 'My Project', working_dir: '/code/inventory' };
      const result = fuzzyMatchSession('inv', item);
      expect(result).not.toBeNull();
      // Matches against basename "inventory", not full path
      expect(result.field).toBe('workingDir');
    });

    test('full path does not cause spurious matches', () => {
      // "testing" should NOT match "My Accounting" via a long absolute path
      const item = { label: 'My Accounting', working_dir: 'C:\\Users\\YourName\\Projects\\Accounting' };
      const result = fuzzyMatchSession('testing', item);
      expect(result).toBeNull();
    });
  });
});
