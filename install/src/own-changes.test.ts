import { describe, expect, it } from 'vitest';
import { addsOnlyThePackage, pathOfGitEntry } from './own-changes.ts';

describe('one line of git\'s list of changes', () => {
    it('gives the path of a plain file, whatever its state', () => {
        expect(pathOfGitEntry(' M src/main.tsx')).toBe('src/main.tsx');
        expect(pathOfGitEntry('?? app/ronza-chat.tsx')).toBe('app/ronza-chat.tsx');
        expect(pathOfGitEntry('MM pages/with space.html')).toBe('pages/with space.html');
    });

    it('gives nothing for a rename, a folder or a quoted path: those are not told with certainty', () => {
        expect(pathOfGitEntry('R  old.html -> index.html')).toBeNull();
        expect(pathOfGitEntry('?? drafts/')).toBeNull();
        expect(pathOfGitEntry(' M "pages/caf\\303\\251.html"')).toBeNull();
        expect(pathOfGitEntry('')).toBeNull();
    });
});

describe('a diff of package.json', () => {
    const header = 'diff --git a/package.json b/package.json\nindex 1..2 100644\n--- a/package.json\n+++ b/package.json\n@@ -10,3 +10,4 @@\n';

    it('is the installer\'s when it adds the package and nothing else, comma on the line before included', () => {
        expect(addsOnlyThePackage(`${header}     "dependencies": {\n+        "@ronza.ai/react": "^0.2.0",\n         "react": "18.3.1"\n`)).toBe(true);
        expect(addsOnlyThePackage(`${header}-        "react": "18.3.1"\n+        "react": "18.3.1",\n+        "@ronza.ai/react": "^0.2.0"\n`)).toBe(true);
    });

    it('is not when anything else changed, or there is no diff', () => {
        expect(addsOnlyThePackage(`${header}+        "@ronza.ai/react": "^0.2.0",\n+        "left-pad": "1.3.0",\n`)).toBe(false);
        expect(addsOnlyThePackage(`${header}-        "react": "18.3.1",\n+        "react": "19.0.0",\n+        "@ronza.ai/react": "^0.2.0",\n`)).toBe(false);
        expect(addsOnlyThePackage(`${header}-        "lint": "eslint ."\n`)).toBe(false);
        expect(addsOnlyThePackage(`${header}-        "react": "18.3.1"\n+        "react": "18.3.1",\n`)).toBe(false);
        expect(addsOnlyThePackage(null)).toBe(false);
    });
});
