const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { writeDownloadMetadata } = require('../src/main/downloadMetadata');

test('write searchable metadata next to each final media filename', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bweb-metadata-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const name = 'Épisode [abc] (10-20).mp3';
    const media = path.join(dir, name);
    await fs.writeFile(media, 'media bytes');
    const description = 'Première ligne\nDeuxième ligne 🎬';
    await writeDownloadMetadata({ filepath: media, id: 'abc', title: 'Épisode', description }, dir, 'https://example.org/watch/abc');
    const json = JSON.parse(await fs.readFile(media + '.json', 'utf8'));
    assert.deepEqual(json, {
        media_file: name,
        id: 'abc',
        title: 'Épisode',
        description,
        source_url: 'https://example.org/watch/abc',
    });
});
