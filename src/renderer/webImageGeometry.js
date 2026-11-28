const webImageGeometry = (() => {
    const ratios = Object.freeze({ '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:5': 4 / 5 });
    const clamp = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.5;
    const limitTo = (value, min, max) => Math.max(min, Math.min(value, max));

    function normalizeTurns(turns) {
        return Number.isInteger(turns) ? (turns % 4 + 4) % 4 : 0;
    }

    function getOrientedSize(size, turns) {
        return normalizeTurns(turns) % 2 ? { width: size.height, height: size.width }
            : { width: size.width, height: size.height };
    }

    function moveCrop(rect, size, dx, dy) {
        return {
            ...rect,
            left: limitTo(rect.left + dx, 0, Math.max(0, size.width - rect.width)),
            top: limitTo(rect.top + dy, 0, Math.max(0, size.height - rect.height)),
        };
    }

    function fitCrop(rect, size, aspect) {
        const width = Math.min(Math.sqrt(rect.width * rect.height * aspect), size.width, size.height * aspect);
        const height = width / aspect;
        return moveCrop({
            left: rect.left + (rect.width - width) / 2,
            top: rect.top + (rect.height - height) / 2,
            width,
            height,
        }, size, 0, 0);
    }

    function turnCrop(rect, size, direction) {
        return {
            left: direction === 1 ? size.height - rect.top - rect.height : rect.top,
            top: direction === 1 ? rect.left : size.width - rect.left - rect.width,
            width: rect.height,
            height: rect.width,
        };
    }

    function resizeCrop(rect, size, handle, dx, dy, aspect) {
        const x = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0;
        const y = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const maxWidth = x === 1 ? size.width - rect.left : x === -1 ? rect.left + rect.width
            : 2 * Math.min(cx, size.width - cx);
        const maxHeight = y === 1 ? size.height - rect.top : y === -1 ? rect.top + rect.height
            : 2 * Math.min(cy, size.height - cy);
        const minWidth = Math.min(1, maxWidth);
        const minHeight = Math.min(1, maxHeight);
        let width = limitTo(rect.width + dx * x, minWidth, maxWidth);
        let height = limitTo(rect.height + dy * y, minHeight, maxHeight);
        if (aspect) {
            const requested = x && y
                ? (rect.width + dx * x + (rect.height + dy * y) / aspect) / (1 + 1 / (aspect * aspect))
                : x ? width : height * aspect;
            const maximum = Math.min(maxWidth, maxHeight * aspect);
            width = limitTo(requested, Math.min(maximum, Math.max(minWidth, minHeight * aspect)), maximum);
            height = width / aspect;
        }
        return {
            left: x === 1 ? rect.left : x === -1 ? rect.left + rect.width - width : cx - width / 2,
            top: y === 1 ? rect.top : y === -1 ? rect.top + rect.height - height : cy - height / 2,
            width,
            height,
        };
    }

    function getCropRegion(width, height, crop) {
        if (crop?.rect && ['left', 'top', 'width', 'height'].every(key => Number.isFinite(crop.rect[key]))) {
            const rect = crop.rect;
            const left = limitTo(Math.round(rect.left), 0, width - 1);
            const top = limitTo(Math.round(rect.top), 0, height - 1);
            return {
                left,
                top,
                width: limitTo(Math.round(rect.left + rect.width) - left, 1, width - left),
                height: limitTo(Math.round(rect.top + rect.height) - top, 1, height - top),
            };
        }
        if (!crop || !Object.hasOwn(ratios, crop.ratio)) return null;
        const ratio = ratios[crop.ratio];
        const cropWidth = Math.max(1, Math.min(width, Math.round(height * ratio)));
        const cropHeight = Math.max(1, Math.min(height, Math.round(width / ratio)));
        return {
            left: Math.round((width - cropWidth) * clamp(crop.x)),
            top: Math.round((height - cropHeight) * clamp(crop.y)),
            width: cropWidth,
            height: cropHeight,
        };
    }

    function dimensionBounds({ longEdge, width, height }) {
        const limit = value => Number.isSafeInteger(value) && value > 0 ? value : Infinity;
        return { width: Math.min(limit(longEdge), limit(width)), height: Math.min(limit(longEdge), limit(height)) };
    }

    function getOutputDimensions(width, height, options) {
        const bounds = dimensionBounds(options);
        const scale = Math.min(1, bounds.width / width, bounds.height / height);
        return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    }

    return { getCropRegion, dimensionBounds, getOutputDimensions, normalizeTurns, getOrientedSize, moveCrop, fitCrop, turnCrop, resizeCrop };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = webImageGeometry;
