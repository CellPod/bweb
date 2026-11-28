// yt-dlp Engine
// Handles: binary resolution, video info fetching, downloading with structured progress output.

const { app } = require('electron');
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { createInterface } = require('node:readline');
const { writeDownloadMetadata } = require('./downloadMetadata');
const { log, logError } = require('./utils');
const cookies = require('./cookies');

function isInstagramUrl(url) {
    try {
        const { hostname, protocol } = new URL(url);
        return protocol === 'instagram:' || /(?:^|\.)(?:instagram\.com|instagr\.am)$/i.test(hostname);
    } catch {
        return false;
    }
}

// The Instagram sign-in session belongs to the collection browser only.
async function appendCookieArgs(args, url) {
    if (isInstagramUrl(url)) {
        args.push('--no-cookies', '--no-cookies-from-browser');
        return;
    }

    try {
        if (url && url.includes('vimeo.com')) {
            const cookieFile = await cookies.getVimeoCookieFile();
            if (cookieFile) {
                args.push('--cookies', cookieFile);
                log('Using Vimeo cookie file:', cookieFile);
            }
        } else {
            const cookieFile = await cookies.getCookieFile();
            if (cookieFile) {
                args.push('--cookies', cookieFile);
                log('Using cookie file:', cookieFile);
            }
        }
    } catch (err) {
        logError('Cookie file error:', err.message);
    }
}

function instagramMediaError(message) {
    if (/HTTP(?: Error)? 429\b|Too Many Requests|exceeded the rate[ -]limit|Please wait a few minutes before you try again/i.test(message)) {
        const error = new Error('Instagram is limiting requests. The download queue was paused.');
        error.code = 'INSTAGRAM_RATE_LIMIT';
        return error;
    }
    if (/login required|restricted video|private (?:video|post)|registered users who follow|redirected to the login page|check if this post is accessible in your browser without being logged-in/i.test(message)) {
        return new Error('This Instagram video could not be accessed without signing in.');
    }
    return new Error(message);
}

// Resolves a bundled binary by name, checking (in order): depUpdater.js's auto-updated
// copy in userData/bin (always preferred when present, since it's never older than what
// shipped with this build), electron-builder's extraResources copy, then the dev-tree
// bin/ folder. Checks both the expected name and its counterpart on Windows — cheap
// insurance against a packaging-side naming mismatch (this bit us once already: v1.1.0's
// Windows build shipped yt-dlp as plain "yt-dlp" instead of "yt-dlp.exe").
function resolveBundledBinary(baseName, label) {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const names = ext ? [baseName + ext, baseName] : [baseName];

    try {
        const userBase = path.join(app.getPath('userData'), 'bin');
        for (const name of names) {
            const p = path.join(userBase, name);
            if (fs.existsSync(p)) {
                log(`Using auto-updated ${label}:`, p);
                return p;
            }
        }
    } catch {
        //
    }

    try {
        const resBase = path.join(process.resourcesPath || '', 'bin');
        for (const name of names) {
            const p = path.join(resBase, name);
            if (fs.existsSync(p)) {
                log(`Using extraResources ${label}:`, p);
                return p;
            }
        }
    } catch {
        //
    }

    const devBase = path.join(__dirname, '..', '..', 'bin');
    for (const name of names) {
        const p = path.join(devBase, name);
        if (fs.existsSync(p)) {
            log(`Using dev ${label}:`, p);
            return p;
        }
    }

    return null;
}

function getFfmpegPath() {
    const found = resolveBundledBinary('ffmpeg', 'ffmpeg');
    if (found) return found;
    log('Falling back to system ffmpeg');
    return 'ffmpeg';
}

function getOxipngPath() {
    return resolveBundledBinary('oxipng', 'Oxipng');
}

function getYtdlpPath() {
    const found = resolveBundledBinary('yt-dlp', 'yt-dlp');
    if (found) return found;
    logError('yt-dlp binary not found!');
    return null;
}

function getDenoPath() {
    const found = resolveBundledBinary('deno', 'deno');
    if (found) return found;
    log('Bundled deno not found, hoping system PATH has it');
    return null;
}

// Build env with bundled Deno on PATH so yt-dlp can find it
function getSpawnEnv() {
    const env = { ...process.env };
    const deno = getDenoPath();
    if (deno) {
        const denoDir = path.dirname(deno);
        env.PATH = denoDir + path.delimiter + (env.PATH || '');
        log('Injected deno dir into PATH:', denoDir);
    }
    return env;
}

function checkDeps() {
    const ytdlp = getYtdlpPath();
    const ffmpeg = getFfmpegPath();
    const deno = getDenoPath();

    const result = {
        ytdlp: { found: !!ytdlp, path: ytdlp },
        ffmpeg: { found: !!ffmpeg && ffmpeg !== 'ffmpeg', path: ffmpeg },
        deno: { found: !!deno, path: deno },
    };

    log('Dependencies:', JSON.stringify(result, null, 2));
    return result;
}

function execVersion(binPath, args) {
    return new Promise((resolve) => {
        const proc = execFile(binPath, args, { encoding: 'utf8', timeout: 1000000 }, (err, stdout) => {
            if (err) return resolve(null);
            resolve(stdout);
        });
    });
}

async function getVersions() {
    const versions = { ytdlp: null, ffmpeg: null, deno: null };

    const ytdlpPath = getYtdlpPath();
    if (ytdlpPath) {
        try {
            const out = await execVersion(ytdlpPath, ['--version']);
            if (out) versions.ytdlp = out.trim();
        } catch (err) {
            logError('yt-dlp version check failed:', err.message);
        }
    }

    const ffmpegPath = getFfmpegPath();
    if (ffmpegPath && ffmpegPath !== 'ffmpeg') {
        try {
            const out = await execVersion(ffmpegPath, ['-version']);
            if (out) {
                // BtbN's builds report "n9.0-<hash>" (git-describe style) while
                // martin-riedl.de's report a plain "9.0.1" — strip the optional leading "n"
                // and any trailing hash/suffix so both compare cleanly via isNewer().
                const match = out.match(/ffmpeg version n?(\d+(?:\.\d+)*)/);
                versions.ffmpeg = match ? match[1] : out.split('\n')[0].trim();
            }
        } catch (err) {
            logError('ffmpeg version check failed:', err.message);
        }
    }

    const denoPath = getDenoPath();
    if (denoPath) {
        try {
            const out = await execVersion(denoPath, ['--version']);
            if (out) {
                versions.deno = out
                    .split('\n')[0]
                    .replace(/^deno\s+/, '')
                    .trim();
            }
        } catch (err) {
            logError('deno version check failed:', err.message);
        }
    }

    log('Versions:', JSON.stringify(versions));
    return versions;
}

async function fetchInfo(url, { onLog } = {}) {
    const ytdlp = getYtdlpPath();
    if (!ytdlp) {
        throw new Error('yt-dlp not found. Run npm install to download it.');
    }

    const _log = (msg) => {
        log(msg);
        if (onLog) onLog(msg);
    };

    _log('Launching yt-dlp...');
    log('Fetching info:', url);

    const args = ['--dump-json', '--no-playlist', '--no-warnings', '--ignore-config', '--no-check-formats', '--socket-timeout', '30'];
    const ffmpeg = getFfmpegPath();
    if (ffmpeg && ffmpeg !== 'ffmpeg') {
        args.push('--ffmpeg-location', path.dirname(ffmpeg));
    }
    await appendCookieArgs(args, url);
    args.push('--');
    args.push(url);

    return new Promise((resolve, reject) => {
        const proc = spawn(ytdlp, args, { env: getSpawnEnv() });
        let stdout = '';
        let stderr = '';
        let killed = false;

        // Process timeout - spawn() doesn't support timeout option
        const timer = setTimeout(() => {
            killed = true;
            try {
                proc.kill('SIGTERM');
            } catch {
                /* */
            }
            reject(new Error('Fetch timed out after 60 seconds'));
        }, 60000);

        proc.stdout.on('data', (d) => {
            stdout += d.toString();
            _log('Receiving video data...');
        });

        proc.stderr.on('data', (d) => {
            const text = d.toString();
            stderr += text;
            const lines = text.split('\n');
            for (const line of lines) {
                const t = line.trim();
                if (t && t.length < 200) {
                    _log(t);
                }
            }
        });

        proc.on('close', (code) => {
            clearTimeout(timer);
            if (killed) return; // already rejected by timeout

            if (code !== 0) {
                const msg = stderr.trim() || `yt-dlp exited with code ${code}`;
                logError('Fetch failed:', msg);
                _log(`[diag] exit code: ${code}`);
                _log(`[diag] stderr: ${stderr.trim().slice(0, 500)}`);
                return reject(new Error(msg));
            }

            try {
                const raw = JSON.parse(stdout);
                const info = cleanInfo(raw);
                _log(`Found: ${info.title}`);
                log('Fetched:', info.title, `(${info.formats.length} formats)`);
                resolve({ info, raw });
            } catch (e) {
                logError('Parse failed:', e.message);
                reject(new Error('Failed to parse video info'));
            }
        });

        proc.on('error', (err) => {
            clearTimeout(timer);
            if (killed) return;
            logError('Spawn error:', err.message);
            reject(new Error(`Cannot run yt-dlp: ${err.message}`));
        });
    });
}

// Picks a small progressive (muxed, single-file, non-fragmented) format to use as an
// in-app scrub preview for trim marking. DASH/HLS formats can't be played directly by a
// plain <video> tag, and most live streams only expose those — this simply returns null
// for them, and the caller falls back to the (live-only) YouTube iframe embed instead.
function pickPreviewUrl(rawFormats) {
    const progressive = (rawFormats || []).filter(
        (f) => f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none' && f.url && !f.fragments && (f.protocol === 'https' || f.protocol === 'http'),
    );
    if (progressive.length === 0) return null;
    progressive.sort((a, b) => (a.height || 0) - (b.height || 0));
    return (progressive.find((f) => (f.height || 0) >= 240) || progressive[progressive.length - 1]).url;
}

function cleanInfo(raw) {
    const formats = (raw.formats || []).map((f) => ({
        format_id: f.format_id,
        ext: f.ext,
        height: f.height || null,
        fps: f.fps || null,
        vcodec: f.vcodec || 'none',
        acodec: f.acodec || 'none',
        filesize: f.filesize || f.filesize_approx || null,
        tbr: f.tbr || null,
        format_note: f.format_note || '',
    }));

    return {
        id: raw.id,
        title: raw.title || raw.id,
        thumbnail: raw.thumbnail || null,
        duration: raw.duration || null,
        duration_string: raw.duration_string || null,
        uploader: raw.uploader || raw.channel || '',
        uploader_id: raw.uploader_id || raw.channel_id || '',
        channel: raw.channel || '',
        channel_url: raw.channel_url || '',
        view_count: raw.view_count || null,
        like_count: raw.like_count || null,
        upload_date: raw.upload_date || null,
        description: raw.description || null,
        categories: raw.categories || [],
        tags: raw.tags || [],
        extractor: raw.extractor || '',
        extractor_key: raw.extractor_key || '',
        webpage_url: raw.webpage_url || '',
        webpage_url_domain: raw.webpage_url_domain || '',
        age_limit: raw.age_limit || 0,
        live_status: raw.live_status || 'not_live',
        release_timestamp: raw.release_timestamp || raw.timestamp || null,
        preview_url: pickPreviewUrl(raw.formats),
        formats,
        _fetched_at: Date.now(),
    };
}

function buildPresets(formats, durationSeconds) {
    // Collect every unique height yt-dlp reports
    // Any format with a height is video, regardless of codec reporting.
    // Some sites report vcodec/acodec as 'none' for muxed streams.
    const heightSet = new Set();
    for (const f of formats) {
        if (f.height) heightSet.add(f.height);
    }

    // Sort descending so highest quality appears first; exclude anything below 240p
    const heights = [...heightSet].filter((h) => h >= 240).sort((a, b) => b - a);

    // Friendly tags for well-known resolutions
    const tags = { 2160: '4K', 1440: '2K', 1080: 'Full HD', 720: 'HD' };

    function estimateSize(h) {
        const matching = formats.filter((f) => f.height === h && f.filesize);
        if (matching.length === 0) return null;
        return Math.max(...matching.map((f) => f.filesize));
    }

    function formatBytes(bytes) {
        if (!bytes) return null;
        if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + ' GB';
        if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
        return (bytes / 1e3).toFixed(0) + ' KB';
    }

    const presets = [];

    // Only shown when video formats exist
    if (heights.length > 0) {
        presets.push({
            id: 'best',
            label: 'Best',
            tag: '',
            size: null,
            formatId: 'bv*+ba/b',
            type: 'video',
        });
    }

    // One preset per unique height yt-dlp found
    for (const h of heights) {
        presets.push({
            id: `${h}p`,
            label: `${h}p`,
            tag: tags[h] || '',
            size: formatBytes(estimateSize(h)),
            formatId: `bv*[height<=${h}]+ba/b[height<=${h}]/b`,
            type: 'video',
        });
    }

    // Audio extraction and estimate size per format
    const audioStreams = formats
        .filter((f) => f.vcodec === 'none' && f.acodec !== 'none' && f.filesize)
        .sort((a, b) => (b.tbr || 0) - (a.tbr || 0));

    const audioSize = (filterFn) => {
        const match = audioStreams.find(filterFn);
        return (match || audioStreams[0])?.filesize || null;
    };

    presets.push({
        id: 'audio-mp3',
        label: 'MP3',
        tag: '',
        size: formatBytes(audioSize(() => true)),
        formatId: 'ba/b',
        type: 'audio',
        audioFormat: 'mp3',
    });

    presets.push({
        id: 'audio-opus',
        label: 'OPUS',
        tag: '',
        size: formatBytes(audioSize((f) => f.acodec?.includes('opus'))),
        formatId: 'ba[acodec*=opus]/ba/b',
        type: 'audio',
        audioFormat: 'opus',
    });

    presets.push({
        id: 'audio-m4a',
        label: 'M4A',
        tag: '',
        size: formatBytes(audioSize((f) => f.ext === 'm4a')),
        formatId: 'ba[ext=m4a]/ba/b',
        type: 'audio',
        audioFormat: 'm4a',
    });

    // FLAC/WAV are lossless: their output size tracks the PCM duration (sample rate × bit
    // depth × channels), not the compressed source stream's filesize — using the source
    // stream size here (like the lossy presets above) would understate the real output size
    // by 5-10x. Estimate from duration instead (44.1kHz/16-bit/stereo), and show nothing
    // rather than a confidently wrong number when duration isn't known.
    const pcmBytesEstimate = durationSeconds ? Math.round(durationSeconds * 44100 * 2 * 2) : null;

    presets.push({
        id: 'audio-flac',
        label: 'FLAC',
        tag: '⚠ source lossy',
        size: formatBytes(pcmBytesEstimate ? Math.round(pcmBytesEstimate * 0.6) : null),
        formatId: 'ba/b',
        type: 'audio',
        audioFormat: 'flac',
    });

    presets.push({
        id: 'audio-wav',
        label: 'WAV',
        tag: '⚠ source lossy',
        size: formatBytes(pcmBytesEstimate),
        formatId: 'ba/b',
        type: 'audio',
        audioFormat: 'wav',
    });

    return presets;
}

async function download({ url, formatId, outputDir, extractAudio, audioFormat, videoCodec, noReencode, trimSegments, liveFromStart, metadataJson, embedMetadata }, callbacks) {
    const { onProgress, onLog } = callbacks;

    const ytdlp = getYtdlpPath();
    const isInstagram = isInstagramUrl(url);
    if (!ytdlp) throw new Error('yt-dlp not found');

    log('Starting download:', url);
    onLog('Starting download...');

    const fileTitle = metadataJson ? '%(title).175B' : '%(title)s';
    const args = [
        '--newline',
        '--no-warnings',
        '--ignore-config',
        '--socket-timeout',
        '30',
        '--progress-template',
        'download:DLPROG %(progress._percent_str)s %(progress._speed_str)s %(progress._eta_str)s',
        '-o',
        // Multiple --download-sections resolve to the same filename otherwise (they share
        // title/id), so the second segment silently overwrites the first — include the
        // section range in the name whenever there's more than one segment to disambiguate them.
        trimSegments && trimSegments.length > 1
            ? path.join(outputDir, fileTitle + ' [%(id)s] (%(section_start)s-%(section_end)s).%(ext)s')
            : path.join(outputDir, fileTitle + ' [%(id)s].%(ext)s'),
    ];

    if (isInstagram) args.push('--retries', '0', '--extractor-retries', '0', '--fragment-retries', '0');

    const metadataPrefix = 'BWEB_METADATA ';
    if (metadataJson) {
        args.push('--print', 'after_move:' + metadataPrefix + '%(.{filepath,id,title,description,webpage_url})j',
            '--no-quiet', '--no-simulate');
    }
    if (embedMetadata) {
        args.push('--embed-metadata', '--no-embed-chapters', '--no-embed-info-json',
            '--postprocessor-args', 'Metadata+ffmpeg_o:-c copy');
    }

    const ffmpeg = getFfmpegPath();
    if (ffmpeg && ffmpeg !== 'ffmpeg') {
        args.push('--ffmpeg-location', path.dirname(ffmpeg));
    }

    if (extractAudio) {
        args.push('-x', '--audio-format', audioFormat || 'mp3', '--audio-quality', '0', '--add-metadata');
        // yt-dlp only supports thumbnail embedding for mp3, mkv/mka, ogg/opus/flac, m4a/mp4/m4v/mov.
        // WAV isn't one of them — embedding there fails postprocessing even though the download itself succeeded.
        const THUMBNAIL_EMBED_FORMATS = new Set(['mp3', 'opus', 'flac', 'm4a']);
        if (THUMBNAIL_EMBED_FORMATS.has(audioFormat || 'mp3')) {
            args.push('--embed-thumbnail');
        }
    } else if (formatId) {
        // Normalize the quality presets used by Batch, playlists and saved queues.
        // yt-dlp's res sort uses the shorter edge, so 1080x1920 is 1080p too.
        const resolutionPreset = formatId.match(/^(?:bv\*|bestvideo)\[height<=(\d+)\]\+(?:ba|bestaudio)\/(?:b|best)\[height<=\1\](?:\/b)?$/);
        const selectedFormat = resolutionPreset ? 'bv*+ba/b' : formatId;
        if (resolutionPreset) args.push('-S', `res:${resolutionPreset[1]}`);

        if (noReencode) {
            // Lossless preset: mkv natively holds whatever video/audio codec the source
            // serves, so ffmpeg can merge with a straight stream copy — no re-encode.
            args.push('-f', selectedFormat, '--merge-output-format', 'mkv');
        } else {
            args.push('-f', selectedFormat, '--merge-output-format', 'mp4');
            // Re-encode audio to AAC for universal playback.
            // YouTube serves Opus audio which Windows Media Player can't decode in MP4.
            // AAC is fast to encode and works on every player on every OS.
            const ALLOWED_CODECS = new Set(['copy', 'libx264', 'libx265', 'libvpx-vp9', 'libav1']);
            const vcodec = ALLOWED_CODECS.has(videoCodec) ? videoCodec : 'copy';
            args.push('--postprocessor-args', `ffmpeg:-c:v ${vcodec} -c:a aac`);
        }
    }

    if (trimSegments && trimSegments.length > 0) {
        // Live streams have no known total duration, so sections must be downloaded
        // as the broadcast plays out from its actual start rather than from "now".
        if (liveFromStart) args.push('--live-from-start');
        for (const seg of trimSegments) {
            const start = seg.start || '0';
            const end = seg.end || 'inf';
            args.push('--download-sections', `*${start}-${end}`);
        }
    }

    await appendCookieArgs(args, url);
    args.push('--');
    args.push(url);
    log('Download args:', args.join(' '));

    return new Promise((resolve, reject) => {
        const proc = spawn(ytdlp, args, { env: getSpawnEnv() });

        // Kill the process if yt-dlp produces zero output for this long — a dead socket or a
        // stuck ffmpeg postprocess otherwise hangs the whole sequential queue indefinitely.
        const STALL_TIMEOUT_MS = 5 * 60 * 1000;
        let lastActivity = Date.now();
        let stalled = false;
        const stallTimer = setInterval(() => {
            if (Date.now() - lastActivity > STALL_TIMEOUT_MS) {
                stalled = true;
                clearInterval(stallTimer);
                logError('Download stalled — no output for', STALL_TIMEOUT_MS / 1000, 's, killing process');
                onLog('Download stalled — no progress, cancelling.');
                try {
                    proc.kill('SIGTERM');
                } catch { /**/ }
            }
        }, 30000);

        // Set when yt-dlp skips a section because its output file already exists — without this,
        // the queue item gets marked COMPLETED even though nothing new was written to disk.
        let alreadyDownloaded = false;

        // Parse progress from both stdout and stderr
        function parseOutput(data) {
            lastActivity = Date.now();
            const text = data.toString();
            const lines = text.split('\n');
            for (const line of lines) {
                if (line.startsWith('DLPROG ')) {
                    const parts = line.slice(7).trim().split(/\s+/);
                    const percent = (parts[0] || '0%').trim();
                    const speed = (parts[1] || '').trim();
                    const eta = (parts[2] || '').trim();
                    log('Progress:', percent, speed, eta);
                    onProgress({ percent, speed, eta });
                    continue;
                }

                const trimmed = line.trim();
                if (trimmed && !trimmed.startsWith('WARNING')) {
                    if (trimmed.includes('has already been downloaded')) {
                        alreadyDownloaded = true;
                    }
                    if (
                        trimmed.startsWith('[download]') ||
                        trimmed.startsWith('[Merger]') ||
                        trimmed.startsWith('[ExtractAudio]') ||
                        trimmed.startsWith('[info]') ||
                        trimmed.startsWith('Deleting')
                    ) {
                        onLog(trimmed);
                    }
                }
            }
        }

        proc.stdout.on('data', parseOutput);
        const metadataRecords = [];
        if (metadataJson) {
            createInterface({ input: proc.stdout, crlfDelay: Infinity }).on('line', line => {
                if (line.startsWith(metadataPrefix)) metadataRecords.push(line.slice(metadataPrefix.length));
            });
        }

        let stderrBuf = '';
        proc.stderr.on('data', (d) => {
            stderrBuf += d.toString();
            parseOutput(d);
        });

        proc.on('close', async (code, signal) => {
            clearInterval(stallTimer);
            if (stalled) {
                return reject(new Error(`Download stalled — no progress for ${STALL_TIMEOUT_MS / 60000} minutes`));
            }
            if (signal) {
                // Killed externally (pause/cancel) — reject silently, no user-facing log
                return reject(new Error(`killed:${signal}`));
            }
            if (code !== 0) {
                const msg = stderrBuf.trim() || `yt-dlp exited with code ${code}`;
                logError('Download failed:', msg);
                onLog('Download failed.');
                return reject(isInstagram ? instagramMediaError(msg) : new Error(msg));
            }
            if (alreadyDownloaded) {
                log('Download skipped — file already exists');
                onLog('Already downloaded — file already exists, skipped.');
            } else {
                log('Download completed');
                onLog('Download complete ✓');
            }
            let metadataWarning = false;
            if (metadataJson) {
                metadataWarning = metadataRecords.length === 0;
                for (const record of metadataRecords) {
                    try {
                        await writeDownloadMetadata(JSON.parse(record), outputDir, url);
                    } catch (error) {
                        metadataWarning = true;
                        onLog('Metadata export failed: ' + error.message);
                    }
                }
            }
            resolve({ ok: true, alreadyDownloaded, metadataWarning });
        });

        proc.on('error', (err) => {
            clearInterval(stallTimer);
            logError('Download spawn error:', err.message);
            reject(new Error(`Cannot run yt-dlp: ${err.message}`));
        });

        callbacks._proc = proc;
    });
}

async function fetchPlaylist(url, { onLog, onItem } = {}) {
    const ytdlp = getYtdlpPath();
    if (!ytdlp) {
        throw new Error('yt-dlp not found. Run npm install to download it.');
    }

    const _log = (msg) => {
        log(msg);
        if (onLog) onLog(msg);
    };

    _log('Fetching playlist info...');
    log('Fetching playlist:', url);

    const args = ['--flat-playlist', '--dump-json', '--no-warnings', '--ignore-config', '--socket-timeout', '30'];
    const ffmpeg = getFfmpegPath();
    if (ffmpeg && ffmpeg !== 'ffmpeg') {
        args.push('--ffmpeg-location', path.dirname(ffmpeg));
    }
    await appendCookieArgs(args, url);
    args.push('--');
    args.push(url);

    return new Promise((resolve, reject) => {
        const proc = spawn(ytdlp, args, { env: getSpawnEnv() });
        let stderr = '';
        const items = [];
        let buffer = '';
        let killed = false;

        // Process timeout - 3 minutes for large playlists
        const timer = setTimeout(() => {
            killed = true;
            try {
                proc.kill('SIGTERM');
            } catch {
                /* */
            }
            // Partial success - return whatever we got
            if (items.length > 0) {
                _log(`Playlist timed out after fetching ${items.length} items`);
                resolve({ items });
            } else {
                reject(new Error('Playlist fetch timed out after 3 minutes'));
            }
        }, 180000);

        proc.stdout.on('data', (d) => {
            buffer += d.toString();

            // yt-dlp outputs one JSON object per line
            const lines = buffer.split('\n');
            // Keep last (possibly incomplete) line in buffer
            buffer = lines.pop() || '';

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                try {
                    const raw = JSON.parse(trimmed);
                    const item = {
                        id: raw.id || '',
                        title: raw.title || raw.id || 'Untitled',
                        url: raw.url || raw.webpage_url || '',
                        webpage_url: raw.webpage_url || raw.url || '',
                        duration: raw.duration || null,
                        duration_string: raw.duration_string || null,
                        thumbnail: raw.thumbnails?.[0]?.url || raw.thumbnail || null,
                        uploader: raw.uploader || raw.channel || '',
                        extractor_key: raw.ie_key || raw.extractor_key || '',
                        _playlist_index: items.length + 1,
                    };
                    items.push(item);

                    if (onItem) onItem(item, items.length);
                    _log(`Found: ${items.length}. ${item.title}`);
                } catch {
                    // Not valid JSON line, skip
                }
            }
        });

        proc.stderr.on('data', (d) => {
            const text = d.toString();
            stderr += text;
            const lines = text.split('\n');
            for (const line of lines) {
                const t = line.trim();
                if (t && !t.startsWith('WARNING') && t.length < 200) {
                    _log(t);
                }
            }
        });

        proc.on('close', (code) => {
            clearTimeout(timer);
            if (killed) return; // already resolved/rejected by timeout

            // Process any remaining buffer
            if (buffer.trim()) {
                try {
                    const raw = JSON.parse(buffer.trim());
                    const item = {
                        id: raw.id || '',
                        title: raw.title || raw.id || 'Untitled',
                        url: raw.url || raw.webpage_url || '',
                        webpage_url: raw.webpage_url || raw.url || '',
                        duration: raw.duration || null,
                        duration_string: raw.duration_string || null,
                        thumbnail: raw.thumbnails?.[0]?.url || raw.thumbnail || null,
                        uploader: raw.uploader || raw.channel || '',
                        extractor_key: raw.ie_key || raw.extractor_key || '',
                        _playlist_index: items.length + 1,
                    };
                    items.push(item);
                    if (onItem) onItem(item, items.length);
                } catch {
                    /* */
                }
            }

            if (code !== 0 && items.length === 0) {
                const msg = stderr.trim() || `yt-dlp exited with code ${code}`;
                logError('Playlist fetch failed:', msg);
                return reject(new Error(msg));
            }

            // Even if exit code is non-zero, if we got items, return them (partial success)
            if (items.length > 0) {
                _log(`Found ${items.length} item${items.length !== 1 ? 's' : ''} in playlist`);
                log('Playlist fetched:', items.length, 'items');
            }

            resolve({ items });
        });

        proc.on('error', (err) => {
            clearTimeout(timer);
            if (killed) return;
            logError('Playlist spawn error:', err.message);
            reject(new Error(`Cannot run yt-dlp: ${err.message}`));
        });
    });
}

// Detect if a URL looks like a playlist
function looksLikePlaylist(url) {
    if (!url) return false;
    const u = url.toLowerCase();
    // YouTube playlists
    if (u.includes('list=')) return true;
    if (u.includes('/playlist')) return true;
    // YouTube channel/user pages (uploads = implicit playlist)
    if (u.includes('/channel/') || u.includes('/c/') || u.includes('/@')) {
        return true;
    }
    // SoundCloud sets
    if (u.includes('/sets/')) return true;
    // Generic patterns
    if (u.includes('/album/') || u.includes('/albums/')) return true;
    // Instagram saved collections
    if (u.includes('instagram.com') && u.includes('/saved/')) return true;
    // Vimeo showcases
    if (u.includes('vimeo.com') && u.includes('/showcase/')) return true;
    return false;
}

// Lightweight metadata fetch — title + thumbnail only, no format parsing.
// Used for batch queue to get real titles without the full --dump-json cost.
async function fetchMeta(url) {
    const ytdlp = getYtdlpPath();
    if (!ytdlp) throw new Error('yt-dlp not found');

    const args = [
        '--no-playlist', '--no-warnings', '--ignore-config',
        '--socket-timeout', '20',
        '--print', '%(title)s\t%(thumbnail)s',
    ];
    await appendCookieArgs(args, url);
    args.push('--');
    args.push(url);

    return new Promise((resolve, reject) => {
        const proc = spawn(ytdlp, args, { env: getSpawnEnv() });
        let out = '';
        const timer = setTimeout(() => {
            try { proc.kill('SIGTERM'); } catch { /* */ }
            reject(new Error('Metadata fetch timed out'));
        }, 25000);

        proc.stdout.on('data', (d) => { out += d.toString(); });
        proc.on('close', (code) => {
            clearTimeout(timer);
            const line = out.trim().split('\n').find(l => l.includes('\t')) || out.trim();
            const tabIdx = line.indexOf('\t');
            if (tabIdx > 0) {
                resolve({ title: line.slice(0, tabIdx).trim(), thumbnail: line.slice(tabIdx + 1).trim() || null });
            } else if (line) {
                resolve({ title: line.trim(), thumbnail: null });
            } else {
                reject(new Error('No metadata returned'));
            }
        });
        proc.on('error', (err) => { clearTimeout(timer); reject(err); });
    });
}

module.exports = {
    getOxipngPath,
    checkDeps,
    getVersions,
    fetchInfo,
    fetchMeta,
    fetchPlaylist,
    looksLikePlaylist,
    buildPresets,
    download,
    getFfmpegPath,
};
