const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const sharp = require('sharp');
const { decodeHeicToPng } = require('./imageConverter');
const { getUniqueOutputPath } = require('./utils');
const { getCropRegion, dimensionBounds, getOutputDimensions, normalizeTurns, getOrientedSize } = require('../renderer/webImageGeometry');

const run = promisify(execFile);
const formats = { jpeg: '.jpg', png: '.png', webp: '.webp', avif: '.avif', tiff: '.tiff' };
const extensions = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'tif', 'tiff', 'heic', 'heif'];
const isHeic = file => /\.hei[cf]$/i.test(file);

async function withSource(file, ffmpeg, callback) {
    if (!isHeic(file)) return callback(file);
    if (!ffmpeg) throw new Error('FFmpeg is required to read HEIC');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bweb-heic-'));
    const decoded = path.join(dir, 'decoded.png');
    try {
        await decodeHeicToPng(ffmpeg, file, decoded);
        return await callback(decoded);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}

async function inspectImages(paths, ffmpeg) {
    const images = [];
    const seen = new Set();
    async function visit(file) {
        if (typeof file !== 'string' || !path.isAbsolute(file) || seen.has(file)) return;
        seen.add(file);
        try {
            const stat = await fs.lstat(file);
            if (stat.isDirectory()) {
                for (const entry of await fs.readdir(file)) await visit(path.join(file, entry));
            } else if (stat.isFile() && extensions.includes(path.extname(file).slice(1).toLowerCase())) {
                const data = await withSource(file, ffmpeg, source => sharp(source).metadata());
                images.push({ path: file, name: path.basename(file), size: stat.size,
                    width: data.autoOrient.width, height: data.autoOrient.height,
                    format: isHeic(file) ? 'heic' : data.format === 'heif' ? 'avif' : data.format });
            }
        } catch (error) {
            images.push({ path: file, name: path.basename(file), error: error.message });
        }
    }
    for (const file of paths) {
        if (typeof file === 'string' && path.isAbsolute(file)) await visit(path.resolve(file));
    }
    return images;
}

async function optimizeImage(input, options, { oxipng, ffmpeg } = {}) {
    if (isHeic(input) && (options.format === 'original' || options.keepMetadata)) {
        throw new Error('HEIC requires JPG, WebP or AVIF output with metadata retention off');
    }
    return withSource(input, ffmpeg, async source => {
        const originalSize = (await fs.stat(input)).size;
        const image = sharp(source);
        const data = await image.metadata();
        if (data.pages > 1) throw new Error('Animated or multi-page images are not supported');
        const originalFormat = data.format === 'heif' ? 'avif' : data.format;
        const format = options.format === 'original' ? originalFormat : options.format;
        if (!Object.hasOwn(formats, format)) throw new Error('Unsupported output format');
        const turns = normalizeTurns(options.crop?.turns);
        const display = getOrientedSize(data.autoOrient, turns);
        const region = getCropRegion(display.width, display.height, options.crop);
        const cropping = region && (region.width !== display.width || region.height !== display.height);
        const edited = cropping || turns !== 0;
        const framing = cropping ? region : display;
        let dimensions = getOutputDimensions(framing.width, framing.height, options);
        const quality = Number.isInteger(options.quality) && options.quality >= 1 && options.quality <= 100
            ? options.quality : { avif: 55 }[format] || 82;
        const unchangedPng = !edited && format === 'png' && originalFormat === 'png' &&
            (!data.orientation || data.orientation === 1) &&
            dimensions.width === display.width && dimensions.height === display.height;
        let buffer;
        if (unchangedPng) {
            buffer = await fs.readFile(source);
        } else {
            const bounds = dimensionBounds(options);
            image.autoOrient();
            if (turns) image.rotate(turns * 90);
            if (edited) image.extract(cropping ? region : { left: 0, top: 0, ...display });
            image.resize({
                width: Number.isFinite(bounds.width) ? bounds.width : undefined,
                height: Number.isFinite(bounds.height) ? bounds.height : undefined,
                fit: 'inside',
                withoutEnlargement: true,
            });
            if (options.keepMetadata) image.withMetadata({ orientation: 1 });
            if (format === 'jpeg') image.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true });
            if (format === 'webp') image.webp({ quality, effort: 4 });
            if (format === 'avif') image.avif({ quality, effort: 4 });
            if (format === 'tiff') {
                if (data.bitsPerSample === 16) image.toColourspace('rgb16');
                image.tiff({ compression: 'lzw' });
            }
            if (format === 'png') {
                if (data.bitsPerSample === 16) image.toColourspace('rgb16');
                image.png({ compressionLevel: 9, adaptiveFiltering: true });
            }
            const encoded = await image.toBuffer({ resolveWithObject: true });
            buffer = encoded.data;
            dimensions = { width: encoded.info.width, height: encoded.info.height };
        }
        if (format === 'png') {
            if (!oxipng) throw new Error('Bundled Oxipng not found');
            const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bweb-png-'));
            try {
                const candidate = path.join(dir, 'input.png');
                await fs.writeFile(candidate, buffer);
                const args = ['-o', '2', '--threads', '2'];
                if (!options.keepMetadata) args.push('--strip', 'eXIf,tEXt,zTXt,iTXt,tIME');
                args.push('--stdout', candidate);
                const result = await run(oxipng, args, { encoding: 'buffer', maxBuffer: Math.max(buffer.length * 2, 1024 * 1024) });
                if (result.stdout.length <= buffer.length || (unchangedPng && !options.keepMetadata)) buffer = result.stdout;
            } finally {
                await fs.rm(dir, { recursive: true, force: true });
            }
        }
        const result = {
            ...dimensions, originalSize, optimizedSize: buffer.length,
            keptOriginal: !edited && buffer.length > originalSize && !options.allowLarger,
            outputPath: input,
        };
        if (result.keptOriginal) return result;
        const dir = options.destination || path.dirname(input);
        const base = path.basename(input, path.extname(input));
        for (;;) {
            const target = getUniqueOutputPath(dir, base, '_web', formats[format]);
            let handle;
            try {
                handle = await fs.open(target, 'wx');
            } catch (error) {
                if (error.code !== 'EEXIST') throw error;
                continue;
            }
            try {
                await handle.writeFile(buffer);
                await handle.close();
                return { ...result, outputPath: target };
            } catch (error) {
                await handle.close().catch(() => {});
                await fs.unlink(target).catch(() => {});
                throw error;
            }
        }
    });
}

function previewImage(input, ffmpeg, detail = false) {
    return withSource(input, ffmpeg, async source => {
        const buffer = await sharp(source).autoOrient()
            .resize({ width: detail ? 1600 : 640, height: detail ? 1600 : 480, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 90 }).toBuffer();
        return 'data:image/webp;base64,' + buffer.toString('base64');
    });
}

module.exports = { inspectImages, optimizeImage, getOutputDimensions, previewImage, extensions };
