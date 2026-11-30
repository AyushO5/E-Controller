const _posNum = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
};

class HapticEngine {
    constructor() {
        this.supported = typeof navigator !== 'undefined' &&
                         typeof navigator.vibrate === 'function';
        this.enabled   = true;

        this.visualEnabled = true;
        this._overlayEl = null;
        this._visualDecayTimer = null;

        this._lastRumbleAt = 0;
        this._RUMBLE_THROTTLE_MS = 50;

        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('blur', () => this.resetVisualRumble());
        }
    }

    pulse(type = 'click') {
        if (!this.supported || !this.enabled) return;
        try {
            switch (type) {
                case 'click':   navigator.vibrate(12); break;
                case 'dpad':    navigator.vibrate(8);  break;
                case 'heavy':   navigator.vibrate(25); break;
                case 'trigger': navigator.vibrate(18); break;
                default:        navigator.vibrate(10); break;
            }
        } catch (_) { }
    }

    receiveRumble(data) {
        if (!data) return;

        this._triggerVisualRumble(data);

        if (!this.supported || !this.enabled) return;

        const now = performance.now();
        if (now - this._lastRumbleAt < this._RUMBLE_THROTTLE_MS) return;

        const lowFreq  = _posNum(data.lowFreq  ?? data.weak);
        const highFreq = _posNum(data.highFreq ?? data.strong);
        const lo = lowFreq  > 1 ? lowFreq  / 255 : lowFreq;
        const hi = highFreq > 1 ? highFreq / 255 : highFreq;

        if (lo === 0 && hi === 0) {
            try { navigator.vibrate(0); } catch (_) {}
            return;
        }

        const duration = Math.min(Math.max(_posNum(data.duration) || 100, 20), 1000);

        try {
            if (hi > 0.5) {
                navigator.vibrate(duration);
            } else if (lo > 0.1) {
                const on  = 15;
                const off = 15;
                const reps = Math.min(Math.ceil(duration / (on + off)), 20);
                const pattern = [];
                for (let i = 0; i < reps; i++) {
                    pattern.push(on);
                    if (i < reps - 1) pattern.push(off);
                }
                navigator.vibrate(pattern);
            } else {
                navigator.vibrate(Math.min(duration, 40));
            }
            this._lastRumbleAt = performance.now();
        } catch (_) {}
    }

    _getOverlay() {
        if (!this._overlayEl && typeof document !== 'undefined') {
            this._overlayEl = document.getElementById('visual-rumble-overlay');
        }
        return this._overlayEl;
    }

    _setOverlayIntensity(value) {
        const el = this._getOverlay();
        if (el) el.style.setProperty('--rumble-intensity', String(value));
    }

    resetVisualRumble() {
        if (this._visualDecayTimer) {
            clearTimeout(this._visualDecayTimer);
            this._visualDecayTimer = null;
        }
        this._setOverlayIntensity(0);
    }

    setVisualEnabled(val) {
        this.visualEnabled = Boolean(val);
        if (!this.visualEnabled) this.resetVisualRumble();
    }

    _triggerVisualRumble(data) {
        if (!this.visualEnabled || !data) return;
        const rawLow  = _posNum(data.lowFreq  ?? data.weak);
        const rawHigh = _posNum(data.highFreq ?? data.strong);
        const lowByte  = (!Number.isInteger(rawLow)  && rawLow  > 0 && rawLow  < 1) ? rawLow  * 255 : rawLow;
        const highByte = (!Number.isInteger(rawHigh) && rawHigh > 0 && rawHigh < 1) ? rawHigh * 255 : rawHigh;
        const intensity = Math.min(1, Math.max(lowByte / 255, (highByte / 255) * 0.85));

        if (intensity <= 0) {
            this.resetVisualRumble();
            return;
        }

        this._setOverlayIntensity(intensity);
        if (this._visualDecayTimer) clearTimeout(this._visualDecayTimer);
        const decayMs = Math.min(_posNum(data.duration) || 160, 1000);
        this._visualDecayTimer = setTimeout(() => {
            this._visualDecayTimer = null;
            this._setOverlayIntensity(0);
        }, decayMs);
    }

    setEnabled(val) {
        this.enabled = Boolean(val);
        if (!this.enabled) {
            try { navigator.vibrate?.(0); } catch (_) {}
        }
    }
}

window.Haptics = new HapticEngine();
