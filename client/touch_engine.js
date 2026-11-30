const BUTTON_MASKS = {
    A:          1 << 0,
    B:          1 << 1,
    X:          1 << 2,
    Y:          1 << 3,
    LB:         1 << 4,
    RB:         1 << 5,
    BACK:       1 << 6,
    START:      1 << 7,
    GUIDE:      1 << 8,
    THUMBL:     1 << 9,
    THUMBR:     1 << 10,
    DPAD_UP:    1 << 11,
    DPAD_DOWN:  1 << 12,
    DPAD_LEFT:  1 << 13,
    DPAD_RIGHT: 1 << 14,
};

const HAPTIC_TYPE = {
    A: 'click', B: 'click', X: 'click', Y: 'click',
    LB: 'heavy', RB: 'heavy',
    THUMBL: 'heavy', THUMBR: 'heavy',
    BACK: 'click', START: 'click', GUIDE: 'click',
    DPAD_UP: 'dpad', DPAD_DOWN: 'dpad', DPAD_LEFT: 'dpad', DPAD_RIGHT: 'dpad',
};

const _clampAxis = (v) => (typeof v === 'number' && Number.isFinite(v)) ? Math.max(-1.0, Math.min(1.0, v)) : 0;
const _axisToInt16 = (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));

class TouchEngine {
    constructor() {
        this.buttons = 0;
        this.lx = 0;  this.ly = 0;
        this.rx = 0;  this.ry = 0;
        this.lt = 0;  this.rt = 0;

        this.normLx = 0;  this.normLy = 0;
        this.normRx = 0;  this.normRy = 0;
        this._blendedState = { buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 };
        this._rawState = { buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 };

        this._ptrToButtons = new Map();
        this._btnToPtr     = new Map();
        this._btnElements  = new Map();

        this._triggerPtrs  = new Map();

        this._stickStates  = { left: null, right: null };

        this.DEADZONE        = 0.08;
        this.curve           = 'linear';
        this.sensitivity     = 1.0;
        this.paused          = false;
        this.MAX_STICK_PX    = 48;

        this._ROLLABLE = new Set(['A', 'B', 'X', 'Y',
                                  'DPAD_UP', 'DPAD_DOWN', 'DPAD_LEFT', 'DPAD_RIGHT']);
    }

    applySettings({ deadzone, sensitivity, curve } = {}) {
        if (typeof deadzone === 'number' && !Number.isNaN(deadzone)) {
            this.DEADZONE = Math.max(0.0, Math.min(0.25, deadzone));
        }
        if (typeof sensitivity === 'number' && !Number.isNaN(sensitivity)) {
            this.sensitivity = Math.max(0.6, Math.min(1.4, sensitivity));
        }
        if (curve === 'linear' || curve === 'exponential') {
            this.curve = curve;
        }
    }

    setPaused(paused) {
        this.paused = Boolean(paused);
        if (this.paused) {
            this.forceResetZeroTouch();
        }
    }

    init() {
        this._lockRootGestures();
        this._bindDigitalButtons();
        this._bindTriggers();
        this._bindSticks();
        this._bindZeroTouchFailsafe();
    }

    _lockRootGestures() {
        const root = document.documentElement;
        const body = document.body;
        const shell = document.getElementById('controller-shell') || document.querySelector('.controller-shell');

        const targets = [
            root, body, shell,
            ...document.querySelectorAll(
                '.trigger-paddle, .bumper-paddle, .console-btn, .guide-jewel, ' +
                '.thumbstick-housing, .stick-well, .stick-nub, .stick-concave-cap, ' +
                '.dpad-housing, .dpad-btn, .action-diamond-housing, .face-btn, [data-button], .fullscreen-pill, ' +
                '#btn-gyro-clutch, .gyro-clutch-btn'
            )
        ].filter(Boolean);

        targets.forEach(el => {
            el.style.touchAction = 'none';
            el.style.userSelect = 'none';
            el.style.webkitUserSelect = 'none';
            el.style.webkitTouchCallout = 'none';
            el.style.overscrollBehavior = 'none';
        });

        if (shell) {
            const blockSafariGestures = e => {
                if (e.target && e.target.closest && e.target.closest('#btn-fullscreen, .fullscreen-pill, #btn-settings, #settings-drawer, #settings-backdrop')) {
                    return;
                }
                e.preventDefault();
            };
            shell.addEventListener('touchstart', blockSafariGestures, { passive: false });
            shell.addEventListener('touchmove', blockSafariGestures, { passive: false });
        }
    }

    _bindDigitalButtons() {
        document.querySelectorAll('[data-button]').forEach(el => {
            const name = el.dataset.button;
            const mask = BUTTON_MASKS[name];
            if (mask === undefined) return;

            this._btnElements.set(name, el);
            const rollable = this._ROLLABLE.has(name);

            el.addEventListener('pointerdown', e => {
                if (this.paused) return;
                e.preventDefault(); e.stopPropagation();
                this._pressButton(e.pointerId, name, mask, el, rollable);
            }, { passive: false });

            const release = e => {
                e.preventDefault(); e.stopPropagation();
                this._releaseButton(e.pointerId, name, mask, el);
            };
            el.addEventListener('pointerup',         release, { passive: false });
            el.addEventListener('pointercancel',      release, { passive: false });
            el.addEventListener('lostpointercapture', release, { passive: false });

            if (rollable) {
                el.addEventListener('pointerenter', e => {
                    if (this.paused) return;
                    if (e.buttons === 0) return;
                    e.preventDefault();
                    const prevBtns = this._ptrToButtons.get(e.pointerId);
                    if (prevBtns && !prevBtns.has(name)) {
                        this._pressButton(e.pointerId, name, mask, el, true);
                    } else if (!prevBtns) {
                        this._pressButton(e.pointerId, name, mask, el, true);
                    }
                }, { passive: false });

                el.addEventListener('pointerleave', e => {
                    if (e.buttons === 0) return;
                    e.preventDefault();
                    this._releaseButton(e.pointerId, name, mask, el);
                }, { passive: false });
            }
        });

        const releaseAllForPointer = e => {
            const held = this._ptrToButtons.get(e.pointerId);
            if (!held || held.size === 0) return;
            for (const name of held) {
                const mask = BUTTON_MASKS[name];
                const el = this._btnElements.get(name);
                if (mask !== undefined && el) {
                    this._releaseButton(e.pointerId, name, mask, el);
                }
            }
        };
        window.addEventListener('pointerup',     releaseAllForPointer, { passive: false });
        window.addEventListener('pointercancel', releaseAllForPointer, { passive: false });
        window.addEventListener('lostpointercapture', releaseAllForPointer, { passive: false });
    }

    _pressButton(pointerId, name, mask, el, noCapture = false) {
        if (!noCapture && el.setPointerCapture) {
            try { el.setPointerCapture(pointerId); } catch (_) {}
        }

        if (!this._ptrToButtons.has(pointerId)) {
            this._ptrToButtons.set(pointerId, new Set());
        }
        this._ptrToButtons.get(pointerId).add(name);
        this._btnToPtr.set(name, pointerId);

        this.buttons |= mask;
        el.classList.add('active');

        window.Haptics?.pulse(HAPTIC_TYPE[name] ?? 'click');
    }

    _releaseButton(pointerId, name, mask, el) {
        const owned = this._ptrToButtons.get(pointerId);
        if (!owned || !owned.has(name)) return;

        owned.delete(name);
        if (owned.size === 0) this._ptrToButtons.delete(pointerId);

        let holderPtr = null;
        for (const [pid, btns] of this._ptrToButtons) {
            if (btns.has(name)) {
                holderPtr = pid;
                break;
            }
        }
        if (holderPtr !== null) {
            this._btnToPtr.set(name, holderPtr);
            return;
        }

        this._btnToPtr.delete(name);
        this.buttons &= ~mask;
        el.classList.remove('active');
    }

    _bindTriggers() {
        this._setupTrigger('trigger-lt', 'lt');
        this._setupTrigger('trigger-rt', 'rt');
    }

    _setupTrigger(elId, side) {
        const el = document.getElementById(elId);
        if (!el) return;

        const isLeft = side === 'lt';

        el.addEventListener('pointerdown', e => {
            if (this.paused) return;
            e.preventDefault(); e.stopPropagation();
            if (this._triggerPtrs.has(side)) return;
            try { el.setPointerCapture(e.pointerId); } catch (_) {}
            this._triggerPtrs.set(side, e.pointerId);
            el.classList.add('active');
            if (isLeft) this.lt = 255; else this.rt = 255;
            window.Haptics?.pulse('trigger');
        }, { passive: false });

        const up = e => {
            e.preventDefault(); e.stopPropagation();
            if (this._triggerPtrs.get(side) !== e.pointerId) return;
            this._triggerPtrs.delete(side);
            el.classList.remove('active');
            if (isLeft) this.lt = 0; else this.rt = 0;
        };
        el.addEventListener('pointerup',          up, { passive: false });
        el.addEventListener('pointercancel',       up, { passive: false });
        el.addEventListener('lostpointercapture',  up, { passive: false });

        const upWindow = e => {
            if (this._triggerPtrs.get(side) !== e.pointerId) return;
            up(e);
        };
        window.addEventListener('pointerup',          upWindow, { passive: false });
        window.addEventListener('pointercancel',      upWindow, { passive: false });
        window.addEventListener('lostpointercapture', upWindow, { passive: false });
    }

    _bindSticks() {
        this._setupStick('left-stick-zone',  'left-stick-nub',  'left');
        this._setupStick('right-stick-zone', 'right-stick-nub', 'right');
    }

    _setupStick(zoneId, nubId, side) {
        const socketElement = document.getElementById(zoneId);
        const nub           = document.getElementById(nubId);
        if (!socketElement || !nub) return;

        const stickState = {
            side,
            socketElement,
            nub,
            activePointerId: null,
            originX: 0,
            originY: 0,
            maxR: 0,
        };
        this._stickStates[side] = stickState;

        socketElement.addEventListener('pointerdown', e => {
            if (this.paused) return;
            e.preventDefault();
            e.stopPropagation();
            if (stickState.activePointerId !== null) return;

            stickState.activePointerId = e.pointerId;
            try {
                socketElement.setPointerCapture(e.pointerId);
            } catch (_) {}

            const rect = socketElement.getBoundingClientRect();
            const nubRect = nub.getBoundingClientRect();
            stickState.originX = rect.left + rect.width  / 2;
            stickState.originY = rect.top  + rect.height / 2;
            stickState.maxR    = Math.max(16, (rect.width - nubRect.width) / 2);

            socketElement.classList.add('active');
            this._moveStick(side, e.clientX, e.clientY);
        }, { passive: false });

        const onPointerMove = e => {
            if (stickState.activePointerId === null || e.pointerId !== stickState.activePointerId) return;
            e.preventDefault();
            e.stopPropagation();
            this._moveStick(side, e.clientX, e.clientY);
        };

        const onPointerRelease = e => {
            if (stickState.activePointerId === null || e.pointerId !== stickState.activePointerId) return;
            e.preventDefault();
            e.stopPropagation();
            this._releaseStick(side);
        };

        window.addEventListener('pointermove', onPointerMove, { passive: false });
        window.addEventListener('pointerup', onPointerRelease, { passive: false });
        window.addEventListener('pointercancel', onPointerRelease, { passive: false });
        window.addEventListener('lostpointercapture', onPointerRelease, { passive: false });
        socketElement.addEventListener('lostpointercapture', onPointerRelease, { passive: false });
    }

    _releaseStick(side) {
        const st = this._stickStates[side];
        if (!st) return;

        st.activePointerId = null;
        st.socketElement.classList.remove('active');
        st.nub.style.transform = 'translate(0px, 0px)';

        const wasNonZero = side === 'left'
            ? (this.lx !== 0 || this.ly !== 0)
            : (this.rx !== 0 || this.ry !== 0);

        if (side === 'left') {
            this.lx = 0;
            this.ly = 0;
            this.normLx = 0;
            this.normLy = 0;
        } else {
            this.rx = 0;
            this.ry = 0;
            this.normRx = 0;
            this.normRy = 0;
        }

        if (wasNonZero) {
            window.App?.flushReturnToCenter?.();
        }
    }

    _moveStick(side, clientX, clientY) {
        const st = this._stickStates[side];
        if (!st) return;
        if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;

        const dx  = clientX - st.originX;
        const dy  = clientY - st.originY;
        const len = Math.hypot(dx, dy);
        const maxR = st.maxR || this.MAX_STICK_PX;

        const scale  = len > maxR ? maxR / len : 1;
        const cx = dx * scale;
        const cy = dy * scale;

        st.nub.style.transform = `translate(${cx.toFixed(1)}px, ${cy.toFixed(1)}px)`;

        const r = Math.min(len / maxR, 1.0);
        if (len === 0 || r < this.DEADZONE) {
            const wasNonZero = side === 'left'
                ? (this.lx !== 0 || this.ly !== 0)
                : (this.rx !== 0 || this.ry !== 0);

            if (side === 'left') { this.lx = 0; this.ly = 0; this.normLx = 0; this.normLy = 0; }
            else                 { this.rx = 0; this.ry = 0; this.normRx = 0; this.normRy = 0; }

            if (wasNonZero) {
                window.App?.flushReturnToCenter?.();
            }
            return;
        }

        const m = this.DEADZONE < 1.0 ? (r - this.DEADZONE) / (1.0 - this.DEADZONE) : 0;
        const curved = this.curve === 'exponential' ? Math.pow(m, 1.65) : m;
        const angle  = Math.atan2(dy, dx);

        const nx = Math.max(-1.0, Math.min(1.0,  Math.cos(angle) * curved * this.sensitivity));
        const ny = Math.max(-1.0, Math.min(1.0, -Math.sin(angle) * curved * this.sensitivity));

        const ix = Math.round(nx * 32767);
        const iy = Math.round(ny * 32767);

        if (side === 'left') {
            this.lx = Math.max(-32768, Math.min(32767, ix));
            this.ly = Math.max(-32768, Math.min(32767, iy));
            this.normLx = nx;
            this.normLy = ny;
        } else {
            this.rx = Math.max(-32768, Math.min(32767, ix));
            this.ry = Math.max(-32768, Math.min(32767, iy));
            this.normRx = nx;
            this.normRy = ny;
        }
    }

    _bindZeroTouchFailsafe() {
        const onZeroTouch = e => {
            if (!this.paused && e.touches && e.touches.length === 0) {
                this.forceResetZeroTouch();
            }
        };
        window.addEventListener('touchend', onZeroTouch, { passive: true });
        window.addEventListener('touchcancel', onZeroTouch, { passive: true });
        window.addEventListener('blur', () => this.forceResetZeroTouch());
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) this.forceResetZeroTouch();
        });
    }

    forceResetZeroTouch() {
        const hadNonZeroStick = (this.lx !== 0 || this.ly !== 0 || this.rx !== 0 || this.ry !== 0);

        if (this._stickStates.left) {
            this._releaseStick('left');
        } else {
            this.lx = 0; this.ly = 0; this.normLx = 0; this.normLy = 0;
        }

        if (this._stickStates.right) {
            this._releaseStick('right');
        } else {
            this.rx = 0; this.ry = 0; this.normRx = 0; this.normRy = 0;
        }

        this.buttons = 0;
        this.lt = 0;
        this.rt = 0;
        this._ptrToButtons.clear();
        this._btnToPtr.clear();
        this._triggerPtrs.clear();

        document.querySelectorAll(
            '[data-button].active, .trigger-paddle.active, .bumper-paddle.active, ' +
            '.console-btn.active, .guide-jewel.active, .stick-well.active'
        ).forEach(el => el.classList.remove('active'));

        if (hadNonZeroStick) {
            window.App?.flushReturnToCenter?.();
        }
    }

    getState() {
        const s = this._rawState;
        s.buttons = this.buttons;
        s.lx = this.lx; s.ly = this.ly;
        s.rx = this.rx; s.ry = this.ry;
        s.lt = this.lt; s.rt = this.rt;
        return s;
    }

    getBlendedState(gyroOut) {
        const s = this._blendedState;
        s.buttons = this.buttons;
        s.lx = _axisToInt16(_clampAxis(this.normLx + (gyroOut ? gyroOut.lx : 0)));
        s.ly = _axisToInt16(_clampAxis(this.normLy + (gyroOut ? gyroOut.ly : 0)));
        s.rx = _axisToInt16(_clampAxis(this.normRx + (gyroOut ? gyroOut.rx : 0)));
        s.ry = _axisToInt16(_clampAxis(this.normRy + (gyroOut ? gyroOut.ry : 0)));
        s.lt = this.lt;
        s.rt = this.rt;
        return s;
    }

    releaseAll() {
        this.forceResetZeroTouch();
    }
}

window.TouchEngine = new TouchEngine();
