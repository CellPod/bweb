const webOpt = (() => {
    const el = suffix => document.getElementById('webOpt' + suffix);
    const items = new Map();
    let destination = '';
    let running = false;
    let inspecting = false;
    let batch = null;
    let previewRequest = 0;

    function options() {
        const limit = el('Limit').value;
        return {
            format: el('Format').value,
            quality: Number(el('Quality').value),
            longEdge: limit === 'custom' ? 0 : Number(limit),
            width: limit === 'custom' ? el('Width').valueAsNumber : 0,
            height: limit === 'custom' ? el('Height').valueAsNumber : 0,
            keepMetadata: el('KeepMetadata').checked,
            allowLarger: el('AllowLarger').checked,
            destination,
        };
    }

    function dimensions({ width, height }) {
        return width + ' × ' + height + ' px';
    }

    function plannedSize(image, settings, crop = image.crop) {
        const size = webImageGeometry.getOrientedSize(image, crop?.turns);
        const framing = webImageGeometry.getCropRegion(size.width, size.height, crop) || size;
        return webImageGeometry.getOutputDimensions(framing.width, framing.height, settings);
    }

    function savings(before, after) {
        const percent = before ? Math.round((before - after) * 100 / before) : 0;
        return formatBytes(before) + ' → ' + formatBytes(after) + ' (' + percent + ' %)';
    }

    function rowButton(key, handler, disabled = false) {
        const button = document.createElement('button');
        button.className = 'btn-sm';
        button.textContent = t(key);
        button.disabled = disabled;
        button.addEventListener('click', handler);
        return button;
    }

    function clearPreview() {
        previewRequest++;
        el('Preview').hidden = true;
        el('Before').removeAttribute('src');
        el('After').removeAttribute('src');
    }

    function clearItems() {
        items.clear();
        batch = null;
        clearPreview();
        el('Status').textContent = '';
    }

    function render() {
        const settings = options();
        const busy = running || inspecting;
        const enabled = items.size > 0;
        const pending = [...items.values()].filter(item => !item.result && !item.error).length;
        el('Settings').hidden = !enabled;
        el('Settings').disabled = busy;
        el('Files').disabled = busy;
        el('Folders').disabled = busy;
        el('Queue').hidden = !enabled;
        el('Run').hidden = !enabled;
        el('Run').disabled = busy || !pending;
        el('Clear').hidden = !enabled;
        el('Clear').disabled = busy;
        el('Custom').hidden = el('Limit').value !== 'custom';
        el('QualityValue').value = settings.quality;
        el('Destination').textContent = destination || t('webopt.beside');
        el('Destination').title = destination;
        el('ResetDestination').hidden = !destination;

        const processed = batch?.filter(item => item.result || item.error).length || 0;
        const exports = batch?.filter(item => item.result && !item.result.keptOriginal).length || 0;
        el('BatchStatus').textContent = running ? t('webopt.batchProgress')(processed, batch.length)
            : pending ? t('webopt.batchReady')(pending)
            : batch ? t('webopt.batchDone')(exports, batch.length) : '';
        el('BatchProgress').hidden = !running;
        if (running) {
            el('BatchProgress').max = batch.length;
            el('BatchProgress').value = processed;
        }

        let before = 0;
        let after = 0;
        let finished = 0;
        const rows = [];
        for (const item of items.values()) {
            const row = document.createElement('div');
            row.className = 'webopt-row';
            const icon = document.createElement('span');
            icon.className = 'webopt-file-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.innerHTML = '<svg class="icon-svg" width="19" height="19"><use href="#ic-image"/></svg>';
            const file = document.createElement('div');
            file.className = 'webopt-file';
            const name = document.createElement('strong');
            name.textContent = item.name;
            name.title = item.path;
            const details = document.createElement('span');
            details.className = 'webopt-row-detail';
            file.append(name, details);
            const status = document.createElement('span');
            status.className = 'webopt-file-status';
            const actions = document.createElement('div');
            actions.className = 'webopt-row-actions';
            row.append(icon, file, status, actions);
            if (item.error) {
                details.textContent = item.error;
                details.classList.add('webopt-error');
                status.dataset.state = 'error';
                status.textContent = t('webopt.failed');
            } else if (item.result) {
                const result = item.result;
                const fileSize = result.keptOriginal ? result.originalSize : result.optimizedSize;
                before += result.originalSize;
                after += fileSize;
                finished++;
                details.textContent = dimensions(result.keptOriginal ? item : result) + ' · ' + savings(result.originalSize, fileSize);
                if (result.keptOriginal) {
                    status.dataset.state = 'kept';
                    status.textContent = t('webopt.kept');
                } else {
                    status.dataset.state = 'saved';
                    status.textContent = t('webopt.exported');
                    actions.append(rowButton('webopt.preview', () => showPreview(item)));
                }
            } else {
                const source = dimensions(item);
                const output = dimensions(plannedSize(item, settings));
                details.textContent = (source === output ? source : source + ' → ' + output)
                    + ' · ' + formatBytes(item.size);
                status.dataset.state = item.active ? 'active' : 'waiting';
                status.textContent = t(item.active ? 'webopt.processing' : running ? 'webopt.queued' : 'webopt.ready');
            }
            if (!item.error) {
                const cropLabel = item.crop ? 'webopt.editCrop' : 'webopt.crop';
                const cropButton = rowButton(cropLabel, () => openCrop(item), busy);
                if (item.crop?.ratio.includes(':')) cropButton.textContent += ' ' + item.crop.ratio;
                if (item.crop?.ratio === 'custom') cropButton.textContent += ' ' + item.crop.ratioWidth + ':' + item.crop.ratioHeight;
                actions.append(cropButton);
            }
            if (!item.result) actions.append(rowButton('webopt.remove', () => {
                items.delete(item.path);
                render();
            }, busy));
            rows.push(row);
        }
        el('List').replaceChildren(...rows);
        el('Total').textContent = finished ? t('webopt.total') + ' · ' + savings(before, after) : '';
    }

    async function inspect(paths) {
        if (!paths.length || inspecting || running) return;
        inspecting = true;
        el('Status').textContent = t('webopt.inspecting');
        render();
        try {
            const results = await window.api.webOptInspect(paths);
            if (batch && results.some(item => !item.error)) clearItems();
            for (const item of results) if (!items.has(item.path)) items.set(item.path, item);
            el('Status').textContent = results.length ? '' : t('webopt.noImages');
        } catch (error) {
            el('Status').textContent = error.message;
        } finally {
            inspecting = false;
            render();
        }
    }

    function openCrop(item) {
        webCropEditor.open(item, options(), crop => {
            if (JSON.stringify(item.crop || null) === JSON.stringify(crop)) return;
            item.crop = crop;
            if (item.result) {
                item.result = null;
                batch = null;
                clearPreview();
            }
            render();
        });
    }

    async function showPreview(item) {
        const request = ++previewRequest;
        el('Status').textContent = t('webopt.loadingPreview');
        try {
            const [before, after] = await Promise.all([
                window.api.webOptPreview(item.path),
                window.api.webOptPreview(item.result.outputPath),
            ]);
            if (request !== previewRequest) return;
            el('Before').src = before;
            el('After').src = after;
            el('Preview').hidden = false;
            el('Status').textContent = '';
            el('Preview').scrollIntoView({ block: 'nearest' });
        } catch (error) {
            if (request === previewRequest) el('Status').textContent = error.message;
        }
    }

    async function runBatch() {
        if (running || inspecting) return;
        if (el('Limit').value === 'custom' && (!el('Width').reportValidity() || !el('Height').reportValidity())) return;
        batch = [...items.values()].filter(item => !item.result && !item.error);
        if (!batch.length) return;
        running = true;
        const settings = options();
        el('Status').textContent = '';
        try {
            for (const item of batch) {
                item.active = true;
                render();
                try {
                    item.result = await window.api.webOptRun(item.path, { ...settings, crop: item.crop });
                } catch (error) {
                    item.error = error.message;
                } finally {
                    item.active = false;
                }
            }
        } finally {
            running = false;
            render();
        }
    }

    async function choose(kind) {
        try {
            const paths = await window.api.webOptChoose(kind);
            if (kind === 'destination') {
                if (paths.length) destination = paths[0];
                render();
            } else {
                await inspect(paths);
            }
        } catch (error) {
            el('Status').textContent = error.message;
        }
    }

    wireDropZone('webOptDropZone', inspect);
    el('Files').addEventListener('click', () => choose('files'));
    el('Folders').addEventListener('click', () => choose('folders'));
    el('ChooseDestination').addEventListener('click', () => choose('destination'));
    el('ResetDestination').addEventListener('click', () => {
        destination = '';
        render();
    });
    el('Run').addEventListener('click', runBatch);
    el('Clear').addEventListener('click', () => {
        clearItems();
        render();
    });
    el('Settings').addEventListener('input', render);
    el('Format').addEventListener('change', () => {
        el('Quality').value = el('Format').value === 'avif' ? 55 : 82;
        render();
    });
    return { render };
})();
