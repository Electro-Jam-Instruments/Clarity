/**
 * Fuzzy matching utility for session list search.
 *
 * Matches characters of a query in order (but not necessarily consecutively)
 * against a target string, similar to VS Code's Command Palette / file picker.
 *
 * Scoring rewards:
 *   +10  match at the very start of the string
 *   +5   match at a word boundary (after space, -, _, /, \)
 *   +3   consecutive match (character immediately follows previous match)
 *   +1   base score per matched character
 */

// Characters that count as word separators for boundary-bonus purposes.
const WORD_SEPARATORS = new Set([' ', '-', '_', '/', '\\', '.']);

/**
 * Determine whether a position in the text sits at a word boundary.
 *
 * A position is a word boundary when:
 *   - It is the very first character (index 0), OR
 *   - The preceding character is one of the recognised separators.
 *
 * @param {string} text - The full target string (already lower-cased).
 * @param {number} index - The position to check.
 * @returns {boolean}
 */
function isWordBoundary(text, index) {
  if (index === 0) return true;
  return WORD_SEPARATORS.has(text[index - 1]);
}

/**
 * Fuzzy match a query against a text string.
 * Returns null if no match, or a score object if matched.
 *
 * @param {string} query - The search query (user's typed characters).
 * @param {string} text  - The target text to match against.
 * @returns {{ score: number, matchedIndices: number[] } | null}
 *   - score: Higher is better. Used for sorting results.
 *   - matchedIndices: Character indices in `text` that matched (for highlighting).
 *   - null when the query does not match the text.
 */
export function fuzzyMatch(query, text) {
  // Empty query never matches (caller decides "show all" behaviour).
  if (!query) return null;

  // Quick rejection: query can never match if it has more characters than text.
  if (query.length > text.length) return null;

  const lowerQuery = query.toLowerCase();
  const lowerText = text.toLowerCase();

  const matchedIndices = [];
  let score = 0;
  let textIndex = 0;

  for (let qi = 0; qi < lowerQuery.length; qi++) {
    const qChar = lowerQuery[qi];

    // Walk through the remaining text looking for this query character.
    const foundIndex = lowerText.indexOf(qChar, textIndex);

    if (foundIndex === -1) {
      // Character not found -- query does not match.
      return null;
    }

    // Base score: +1 per matched character.
    score += 1;

    // Bonus: match at the very start of the string.
    if (foundIndex === 0 && qi === 0) {
      score += 10;
    }

    // Bonus: match at a word boundary.
    if (isWordBoundary(lowerText, foundIndex)) {
      score += 5;
    }

    // Bonus: consecutive match (immediately follows previous matched char).
    if (matchedIndices.length > 0) {
      const prevIndex = matchedIndices[matchedIndices.length - 1];
      if (foundIndex === prevIndex + 1) {
        score += 3;
      }
    }

    matchedIndices.push(foundIndex);
    textIndex = foundIndex + 1;
  }

  return { score, matchedIndices };
}

/**
 * Extract the last meaningful segment from a file path.
 * e.g. "C:\Users\foo\Projects\my-app" → "my-app"
 *      "/home/user/code/my-app" → "my-app"
 */
function pathBasename(fullPath) {
  if (!fullPath) return '';
  // Split on both forward and back slashes, take last non-empty segment
  const parts = fullPath.split(/[/\\]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : fullPath;
}

/**
 * Match a query against a session item, checking name and working directory.
 * Returns the best match (name preferred over path on equal score).
 *
 * For workingDir, only the last path segment (directory name) is matched
 * to avoid spurious matches against long absolute paths.
 *
 * @param {string} query - The search query.
 * @param {{ label: string, workingDir?: string }} item - Session tree item.
 * @returns {{ score: number, matchedIndices: number[], field: 'label' | 'workingDir' } | null}
 */
export function fuzzyMatchSession(query, item) {
  const nameResult = fuzzyMatch(query, item.label || '');
  // Only match against the directory name, not the full absolute path
  const dirName = pathBasename(item.working_dir);
  const pathResult = dirName ? fuzzyMatch(query, dirName) : null;

  if (nameResult && pathResult) {
    // Both matched -- return the higher score; prefer name on tie.
    if (pathResult.score > nameResult.score) {
      return { ...pathResult, field: 'workingDir' };
    }
    return { ...nameResult, field: 'label' };
  }

  if (nameResult) {
    return { ...nameResult, field: 'label' };
  }

  if (pathResult) {
    return { ...pathResult, field: 'workingDir' };
  }

  return null;
}
