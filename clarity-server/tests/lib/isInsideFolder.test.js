// Folder containment by path segments, not text (lib/routes/projects.js).
import path from 'path';
import { isInsideFolder } from '../../lib/routes/projects.js';

const root = path.resolve('/srv/projects');

describe('isInsideFolder', () => {
    test('a folder inside the root', () => {
        expect(isInsideFolder(path.join(root, 'app'), root)).toBe(true);
        expect(isInsideFolder(path.join(root, 'a', 'b'), root)).toBe(true);
    });

    test('a sibling whose name starts with the root\'s is NOT inside', () => {
        expect(isInsideFolder(root + '-old', root)).toBe(false);
        expect(isInsideFolder(root + 'x' + path.sep + 'app', root)).toBe(false);
    });

    test('escaping with .. is not inside', () => {
        expect(isInsideFolder(path.join(root, '..', 'elsewhere'), root)).toBe(false);
    });

    test('the root itself counts only when allowed', () => {
        expect(isInsideFolder(root, root)).toBe(true);
        expect(isInsideFolder(root, root, { allowSame: false })).toBe(false);
    });
});
