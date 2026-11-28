const webCropEditor = (() => {
    const el = suffix => document.getElementById('webOptCrop' + suffix);
    const { getCropRegion, getOutputDimensions, normalizeTurns, getOrientedSize, moveCrop, fitCrop, turnCrop, resizeCrop } = webImageGeometry;
    const frame = el('Box');
    const stage = el('Stage');
    const viewport = el('Viewport');
    let edit = null;
    let drag = null;

    function fullImage({ width, height }) {
        return { left: 0, top: 0, width, height };
    }

    function aspect() {
        if (edit.ratio === 'free') return null;
        if (edit.ratio === 'original') return edit.size.width / edit.size.height;
        const [w, h] = edit.ratio === 'custom'
            ? [edit.ratioWidth, edit.ratioHeight] : edit.ratio.split(':').map(Number);
        return w / h;
    }

    function dimensions({ width, height }) {
        return width + ' × ' + height + ' px';
    }

    function positionStage(centerFrame = false) {
        if (!edit?.loaded || !el('Dialog').open) return;
        const { width, height } = edit.size;
        const scale = Number(el('Zoom').value) * Math.min(
            Math.max(1, viewport.clientWidth - 32) / width,
            Math.max(1, viewport.clientHeight - 32) / height,
        );
        stage.style.width = Math.max(1, width * scale) + 'px';
        stage.style.height = Math.max(1, height * scale) + 'px';
        if (centerFrame) {
            const bounds = frame.getBoundingClientRect();
            const view = viewport.getBoundingClientRect();
            viewport.scrollLeft += bounds.left + bounds.width / 2 - view.left - viewport.clientWidth / 2;
            viewport.scrollTop += bounds.top + bounds.height / 2 - view.top - viewport.clientHeight / 2;
        }
    }

    function render() {
        const { width, height } = edit.size;
        const rect = getCropRegion(width, height, { rect: edit.rect });
        Object.assign(frame.style, {
            left: rect.left / width * 100 + '%',
            top: rect.top / height * 100 + '%',
            width: rect.width / width * 100 + '%',
            height: rect.height / height * 100 + '%',
        });
        frame.classList.toggle('with-grid', el('Grid').checked);
        const image = el('Image');
        const sideways = edit.turns % 2 !== 0;
        image.style.width = sideways ? 100 * height / width + '%' : '100%';
        image.style.height = sideways ? 100 * width / height + '%' : '100%';
        image.style.transform = 'translate(-50%, -50%) rotate(' + edit.turns * 90 + 'deg)';
        el('Custom').hidden = edit.ratio !== 'custom';
        el('Selection').textContent = dimensions(rect);
        el('Output').textContent = dimensions(getOutputDimensions(rect.width, rect.height, edit.exportSettings));
        el('Apply').disabled = !edit.loaded ||
            (edit.ratio === 'custom' && (!el('RatioW').validity.valid || !el('RatioH').validity.valid));
    }

    function reset() {
        edit.turns = 0;
        edit.ratio = 'free';
        edit.size = getOrientedSize(edit.item, 0);
        edit.rect = fullImage(edit.size);
        el('Ratio').value = 'free';
        el('Zoom').value = '1';
        render();
        positionStage(true);
    }

    async function open(item, exportSettings, onApply) {
        const previous = item.crop;
        const turns = normalizeTurns(previous?.turns);
        const size = getOrientedSize(item, turns);
        const current = {
            item, turns, size, exportSettings, onApply, loaded: false,
            rect: getCropRegion(size.width, size.height, previous) || fullImage(size),
            ratio: previous?.ratio || 'free',
            ratioWidth: previous?.ratioWidth || 4,
            ratioHeight: previous?.ratioHeight || 3,
        };
        edit = current;
        el('Name').textContent = item.name;
        el('Ratio').value = current.ratio;
        el('RatioW').value = current.ratioWidth;
        el('RatioH').value = current.ratioHeight;
        el('Zoom').value = '1';
        el('Zoom').disabled = true;
        el('Reset').disabled = true;
        el('Settings').disabled = true;
        el('Apply').disabled = true;
        el('Message').textContent = t('webopt.loadingPreview');
        stage.hidden = true;
        frame.setAttribute('aria-label', t('webopt.frame'));
        el('Left').setAttribute('aria-label', t('webopt.rotateLeft'));
        el('Right').setAttribute('aria-label', t('webopt.rotateRight'));
        for (const handle of frame.querySelectorAll('[data-crop-handle]')) {
            const label = t('webopt.handle.' + handle.dataset.cropHandle);
            handle.setAttribute('aria-label', label);
            handle.title = label;
        }
        render();
        el('Dialog').showModal();
        try {
            const source = await window.api.webOptPreview(item.path, true);
            if (edit !== current || !el('Dialog').open) return;
            el('Image').src = source;
            await el('Image').decode();
            if (edit !== current || !el('Dialog').open) return;
            current.loaded = true;
            stage.hidden = false;
            el('Settings').disabled = false;
            el('Zoom').disabled = false;
            el('Reset').disabled = false;
            el('Message').textContent = '';
            render();
            positionStage(true);
        } catch (error) {
            if (edit === current) el('Message').textContent = error.message;
        }
    }

    function rotate(direction) {
        edit.rect = turnCrop(edit.rect, edit.size, direction);
        edit.turns = normalizeTurns(edit.turns + direction);
        edit.size = getOrientedSize(edit.item, edit.turns);
        if (edit.ratio === 'custom') {
            [edit.ratioWidth, edit.ratioHeight] = [edit.ratioHeight, edit.ratioWidth];
            el('RatioW').value = edit.ratioWidth;
            el('RatioH').value = edit.ratioHeight;
        } else if (edit.ratio.includes(':')) {
            edit.ratio = edit.ratio.split(':').reverse().join(':');
            el('Ratio').value = edit.ratio;
        }
        render();
        positionStage(true);
    }

    function changeRatio() {
        edit.ratio = el('Ratio').value;
        if (edit.ratio === 'custom' && el('RatioW').validity.valid && el('RatioH').validity.valid) {
            edit.ratioWidth = el('RatioW').valueAsNumber;
            edit.ratioHeight = el('RatioH').valueAsNumber;
        }
        const lock = aspect();
        if (lock) edit.rect = fitCrop(edit.rect, edit.size, lock);
        render();
    }

    function changeRect(rect, handle, dx, dy) {
        edit.rect = handle ? resizeCrop(rect, edit.size, handle, dx, dy, aspect())
            : moveCrop(rect, edit.size, dx, dy);
        render();
    }

    stage.addEventListener('pointerdown', event => {
        if (!edit?.loaded || event.button !== 0) return;
        event.preventDefault();
        const handleButton = event.target.closest('[data-crop-handle]');
        const handle = handleButton?.dataset.cropHandle;
        (handleButton || frame).focus({ preventScroll: true });
        const bounds = stage.getBoundingClientRect();
        const scaleX = edit.size.width / bounds.width;
        const scaleY = edit.size.height / bounds.height;
        if (!frame.contains(event.target)) {
            const { left, top, width, height } = edit.rect;
            changeRect(edit.rect, null, (event.clientX - bounds.left) * scaleX - left - width / 2,
                (event.clientY - bounds.top) * scaleY - top - height / 2);
        }
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, rect: edit.rect, handle, scaleX, scaleY };
        stage.setPointerCapture(event.pointerId);
    });
    stage.addEventListener('pointermove', event => {
        if (event.pointerId !== drag?.id) return;
        changeRect(drag.rect, drag.handle, (event.clientX - drag.x) * drag.scaleX, (event.clientY - drag.y) * drag.scaleY);
    });
    stage.addEventListener('lostpointercapture', () => { drag = null; });
    frame.addEventListener('keydown', event => {
        const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        const delta = directions[event.key];
        if (!edit?.loaded || !delta) return;
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        changeRect(edit.rect, event.target.dataset.cropHandle, delta[0] * step, delta[1] * step);
    });

    const observer = new ResizeObserver(() => positionStage());
    observer.observe(viewport);
    el('Ratio').addEventListener('change', changeRatio);
    el('RatioW').addEventListener('input', changeRatio);
    el('RatioH').addEventListener('input', changeRatio);
    el('Grid').addEventListener('change', render);
    el('Zoom').addEventListener('change', () => positionStage(true));
    el('Left').addEventListener('click', () => rotate(-1));
    el('Right').addEventListener('click', () => rotate(1));
    el('Reset').addEventListener('click', reset);
    el('Cancel').addEventListener('click', () => el('Dialog').close());
    el('Dialog').addEventListener('close', () => {
        if (el('Dialog').open) return;
        edit = null;
        drag = null;
        el('Image').removeAttribute('src');
    });
    el('Apply').addEventListener('click', () => {
        const { item, turns, size, ratio, onApply } = edit;
        const rect = getCropRegion(size.width, size.height, { rect: edit.rect });
        const crop = (turns || rect.width !== item.width || rect.height !== item.height) ? { turns, rect, ratio } : null;
        if (crop && ratio === 'custom') {
            crop.ratioWidth = edit.ratioWidth;
            crop.ratioHeight = edit.ratioHeight;
        }
        el('Dialog').close();
        onApply(crop);
    });

    return { open };
})();
