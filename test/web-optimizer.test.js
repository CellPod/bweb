const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const sharp = require('sharp');
const { inspectImages, optimizeImage, getOutputDimensions } = require('../src/main/webOptimizer');

test('fit inside dimension limits without cropping or enlarging', () => {
    assert.deepEqual(getOutputDimensions(7000, 5000, { width: 3840, height: 2160 }), { width: 3024, height: 2160 });
    assert.deepEqual(getOutputDimensions(5000, 7000, { longEdge: 3840 }), { width: 2743, height: 3840 });
    assert.deepEqual(getOutputDimensions(100, 200, { longEdge: 3840 }), { width: 100, height: 200 });
});

test('inspect nested inputs and resize an EXIF-rotated portrait into a separate file', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bweb-images-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const nested = path.join(dir, 'photos');
    await fs.mkdir(nested);
    const input = path.join(nested, 'Portrait.JPG');
    await sharp({ create: { width: 800, height: 500, channels: 3, background: '#456789' } })
        .withMetadata({ orientation: 6 }).jpeg().toFile(input);
    await fs.writeFile(path.join(nested, 'ignore.txt'), 'not an image');
    const images = await inspectImages([dir, input]);
    assert.equal(images.length, 1);
    assert.deepEqual([images[0].width, images[0].height], [500, 800]);

    const original = await fs.readFile(input);
    const output = await optimizeImage(input, { format: 'jpeg', quality: 82, longEdge: 400, allowLarger: true });
    const metadata = await sharp(output.outputPath).metadata();
    assert.deepEqual([metadata.width, metadata.height, metadata.orientation], [250, 400, undefined]);
    assert.deepEqual(await fs.readFile(input), original);
    const second = await optimizeImage(input, { format: 'jpeg', quality: 82, longEdge: 400, allowLarger: true });
    assert.notEqual(second.outputPath, output.outputPath);
});

test('reach the requested edge after rounding the proportional dimension', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bweb-edge-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const input = path.join(dir, 'photo.jpg');
    await sharp({ create: { width: 1011, height: 454, channels: 3, background: '#456789' } })
        .jpeg().toFile(input);
    const output = await optimizeImage(input, { format: 'jpeg', longEdge: 384, allowLarger: true });
    const { width, height } = await sharp(output.outputPath).metadata();
    assert.deepEqual([width, height], [384, 172]);
});

test('keep the original if encoding is heavier unless explicitly requested', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bweb-size-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const input = path.join(dir, 'small.png');
    await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } }).png().toFile(input);
    const skipped = await optimizeImage(input, { format: 'jpeg' });
    assert.equal(skipped.keptOriginal, true);
    assert.equal(skipped.outputPath, input);
    assert.ok(skipped.optimizedSize > skipped.originalSize);
    assert.deepEqual(await fs.readdir(dir), ['small.png']);
    const saved = await optimizeImage(input, { format: 'jpeg', allowLarger: true });
    assert.equal(saved.keptOriginal, false);
    assert.equal(path.basename(saved.outputPath), 'small_web.jpg');
});

test('export the chosen side of a landscape photo as a vertical crop before resizing', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bweb-crop-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const input = path.join(dir, 'landscape.png');
    await sharp(Buffer.from('<svg width="1280" height="720"><rect width="640" height="720" fill="red"/><rect x="640" width="640" height="720" fill="blue"/></svg>'))
        .png().toFile(input);

    const result = await optimizeImage(input, {
        format: 'webp', crop: { ratio: '9:16', x: 1, y: 0.5 }, longEdge: 640,
    });
    assert.equal(result.keptOriginal, false);
    const { data, info } = await sharp(result.outputPath).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [360, 640]);
    assert.ok(data[2] > 240 && data[0] < 15, 'the export must contain the blue side, not the red side');
    assert.equal((await sharp(input).metadata()).width, 1280);
});

test('use the visible orientation for the crop position and export an explicitly cropped file', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bweb-crop-orientation-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const input = path.join(dir, 'rotated.jpg');
    await sharp(Buffer.from('<svg width="100" height="200"><rect width="100" height="100" fill="red"/><rect y="100" width="100" height="100" fill="blue"/></svg>'))
        .withMetadata({ orientation: 6 }).jpeg().toFile(input);
    const cropped = await optimizeImage(input, { format: 'webp', crop: { ratio: '1:1', x: 1 } });
    const { data, info } = await sharp(cropped.outputPath).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [100, 100]);
    const center = (50 * info.width + 50) * info.channels;
    assert.ok(data[center] > 240 && data[center + 2] < 15);

    const tiny = path.join(dir, 'small.png');
    await sharp({ create: { width: 32, height: 16, channels: 3, background: '#59516e' } }).png().toFile(tiny);
    const larger = await optimizeImage(tiny, { format: 'jpeg', crop: { ratio: '1:1' } });
    assert.ok(larger.optimizedSize > larger.originalSize);
    assert.equal(larger.keptOriginal, false);
    assert.deepEqual([larger.width, larger.height], [16, 16]);
});

test('export a custom rectangle in the coordinates of the rotated preview', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bweb-crop-rectangle-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const input = path.join(dir, 'landscape.png');
    await sharp(Buffer.from('<svg width="400" height="240"><rect width="400" height="240" fill="blue"/><rect x="60" y="80" width="160" height="110" fill="red"/></svg>'))
        .png().toFile(input);
    const result = await optimizeImage(input, {
        format: 'webp',
        crop: { turns: 1, rect: { left: 70, top: 80, width: 64, height: 91 } },
    });
    const { data, info } = await sharp(result.outputPath).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [64, 91]);
    const center = (45 * info.width + 32) * info.channels;
    assert.ok(data[center] > 240 && data[center + 2] < 15);
    const rotated = await optimizeImage(input, { format: 'webp', crop: { turns: -1 }, longEdge: 200 });
    assert.deepEqual([rotated.width, rotated.height, rotated.keptOriginal], [120, 200, false]);
    const source = await sharp(input).metadata();
    assert.deepEqual([source.width, source.height], [400, 240]);
});
