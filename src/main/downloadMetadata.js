const fs = require('node:fs/promises');
const path = require('node:path');

async function writeDownloadMetadata(info, outputDir, url) {
    if (typeof info.filepath !== 'string') throw new Error('Final media path unavailable');
    const media = path.resolve(info.filepath);
    const relative = path.relative(path.resolve(outputDir), media);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        throw new Error('Final media path is outside the download folder');
    }
    if (!(await fs.stat(media)).isFile()) throw new Error('Final media file unavailable');
    const metadata = {
        media_file: path.basename(media),
        id: info.id ?? null,
        title: info.title ?? null,
        description: info.description ?? null,
        source_url: info.webpage_url || url,
    };
    const file = media + '.json';
    try {
        await fs.writeFile(file, JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx' });
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
    }
    return file;
}

module.exports = { writeDownloadMetadata };
