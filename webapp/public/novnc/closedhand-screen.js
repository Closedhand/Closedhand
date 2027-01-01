// Closedhand's additions to noVNC for the sandbox computer's screen
// (vnc_lite.html), kept apart from noVNC's own files.

// The server sends a frame when asked, and noVNC asks for the next one only
// once the last has arrived: one frame per round trip to the computer
// running Closedhand. Watched from a phone over the internet, that was 4 to 7
// frames a second while scrolling, 140 ms apart (2026-11-06). Asking ahead,
// two frames at most, lets it send each frame as soon as the screen changes.
// A frame that takes longer to arrive than frames come means the connection
// is what is slow, and asking ahead would only queue frames behind each
// other, so it asks ahead less, then not at all.
//
// Xvnc can send frames unasked instead (continuous updates), but it waits
// for each one's fence to come back before the next: one frame per round
// trip again. Over a 110 ms one that was 5 to 7 frames a second while
// scrolling, when the sandbox itself made 59; asked ahead, the same scroll
// came at 27 to 37 (2026-11-06). So neither is offered to it.
export const AHEAD_EVERY_MS = 33;
const FENCE = -312, CONTINUOUS_UPDATES = -313;

// A finger dragged on a phone: one scroll wheel step per SCROLL_STEP pixels
// it moves, at most MAX_STEPS at once, and a flick carries on for FLICK_MS.
export const SCROLL_STEP = 45, MAX_STEPS = 40, FLICK_MS = 250;

// No picture at all after connecting. The screen server has sent nothing to a
// new viewer for as long as it stayed (a phone over the personal URL, 33
// seconds of noVNC's empty grey) while the next connection drew at once. The
// whole screen is asked for again after ASK_AGAIN_MS, and after NO_PICTURE_MS
// the page is told (onNoPicture) and starts a new connection. Time out of
// sight does not count; a first frame still arriving is given twice as long.
export const ASK_AGAIN_MS = 4000, NO_PICTURE_MS = 12000;

// A tap on a phone reaches the page as a hand's click does: the pointer comes
// to the spot in TAP_STEPS moves TAP_STEP_MS apart from TAP_FROM pixels away,
// presses, and lets go TAP_HOLD_MS later. noVNC's own tap jumped there and
// clicked in the same instant, and Cloudflare's "Verify you are human" box
// took no notice of it, while a click that moved there first passed at once.
export const TAP_STEPS = 5, TAP_STEP_MS = 20, TAP_FROM = 36, TAP_HOLD_MS = 60;

// The person's own pointer goes in and out of the screen as over any page. The
// sandbox sends its pointer as a small picture, and the three shapes met
// everywhere are shown as their own computer draws them: the arrow, the hand
// over a link, the bar over text. Told by where a shape is held (its hot spot)
// within what is drawn: an arrow by its top left corner, a hand by a fingertip
// along the top, a bar by the middle of a thin stem with a wide top and foot.
// Any other shape, or one a site made, is shown as the sandbox sent it (null).
export function ownPointer({ rgbaPixels, hotx, hoty, w, h }) {
    const rows = [];
    let left = w, right = -1, top = -1, bottom = -1;
    for (let y = 0; y < h; y++) {
        let a = -1, b = -1;
        for (let x = 0; x < w; x++) if (rgbaPixels[(y * w + x) * 4 + 3] > 127) { if (a < 0) a = x; b = x; }
        rows.push(a < 0 ? 0 : b - a + 1);
        if (a < 0) continue;
        if (top < 0) top = y;
        bottom = y; left = Math.min(left, a); right = Math.max(right, b);
    }
    if (top < 0) return null;
    const wide = right - left + 1, tall = bottom - top + 1, x = hotx - left, y = hoty - top;
    if (wide > 40 || tall > 40 || tall < 8) return null;
    if (y <= 3 && y >= -1 && x >= -1 && x <= 3 && tall > wide) return 'default';
    if (y <= 3 && y >= -1 && x > wide * 0.2 && x < wide * 0.7 && wide >= 10 && rows[top] <= wide * 0.5) return 'pointer';
    const ends = Math.min(Math.max(rows[top], rows[top + 1]), Math.max(rows[bottom], rows[bottom - 1]));
    if (tall >= wide * 1.4 && Math.abs(x - wide / 2) <= 2 && Math.abs(y - tall / 2) <= tall * 0.2
        && rows[top] >= wide * 0.6 && ends >= wide * 0.8 && rows[top + (tall >> 1)] <= Math.max(1, wide * 0.6)) return 'text';
    return null;
}

export function aheadFor(arrivalMs) {
    return arrivalMs > 120 ? 0 : arrivalMs > 40 ? 1 : 2;
}

// Base is noVNC's RFB; messages is RFB.messages; clock, visible and every
// stand in for the page's in the tests.
export function makeScreen(Base, messages, {
    clock = () => performance.now(),
    visible = () => !document.hidden,
    every = (fn, ms) => setInterval(fn, ms),
    coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches,
    later = (fn, ms) => setTimeout(fn, ms),
    frame = (fn) => requestAnimationFrame(fn),
} = {}) {
    return class Screen extends Base {
        constructor(target, channel, options) {
            super(target, channel, options);
            this._ahead = 0;
            this._aheadMax = 2;
            this._arrival = 0;
            this._frameStart = null;
            // Told the screen's size (width, height, drawn) when it changes,
            // and again once a frame of that size is drawn.
            this.onScreenSize = null;
            this._sizeToTell = false;
            this._aheadTimer = every(() => this._askAhead(), AHEAD_EVERY_MS);
            // Told once the first frame is drawn (onFrame), where a tap
            // landed (onTap) and that a drag's scroll has ended (onScrolled).
            this.onFrame = null;
            this.onNoPicture = null;
            this._pictured = false;
            this._waitingSince = null;
            this._askedAgain = false;
            this.onTap = null;
            this.onScrolled = null;
            this.dragScrolls = false;
            // A phone has no mouse: no pointer is drawn for it (noVNC draws
            // the sandbox's pointer itself on a touch screen). Done once by
            // taking noVNC's pointer away, an empty pointer (the sandbox hides
            // it while something types) then threw in the middle of a frame:
            // the frame never finished, nothing more was asked for, and the
            // screen stayed grey. So the pointer stays and is never drawn.
            this._noPointer = coarse();
            this._tuckNext = true;
            if (this._canvas && this._canvas.addEventListener) this._canvas.addEventListener('mouseleave', () => { if (!this._mouseButtonMask) this._tuckPointer(); });
            if (this._noPointer && this._cursor && this._cursor._canvas) { this._cursor._canvas.width = 0; this._cursor._canvas.height = 0; }
        }

        _refreshCursor() {
            if (this._noPointer) return;
            super._refreshCursor();
            if (!this._cursor || !this._cursor._target || !this._canvas || !this._canvas.style) return;
            // Before the sandbox has sent one, the arrow: no pointer at all
            // looked as if the mouse had gone.
            const sent = this._cursorImage, own = !sent || sent === (Base.cursors && Base.cursors.none) ? 'default' : sent.w && sent.h ? ownPointer(sent) : null;
            if (!own) return;
            this._cursor.clear();
            this._canvas.style.cursor = own;
        }

        // While the person's pointer is elsewhere, the sandbox's own is put
        // away in the bottom right corner. The screen server paints it into the
        // picture for any viewer whose last word is not where it stands
        // (TigerVNC's needRenderedCursor), so a second, black pointer stood in
        // the middle of the screen beside Closedhand's until the person's
        // mouse had been in there (2026-12-26). Every viewer puts it in the
        // same corner, so none is shown another's.
        _tuckPointer() {
            if (this._rfbConnectionState !== 'connected' || this._viewOnly || !this._fbWidth || !this._fbHeight) return;
            clearTimeout(this._mouseMoveTimer);
            this._mouseMoveTimer = null;
            messages.pointerEvent(this._sock, this._fbWidth - 1, this._fbHeight - 1, 0);
        }

        // The picture fits the frame whatever size the frame had before.
        // noVNC skips a resize to the size it last kept, and it kept that size
        // only on connecting or when the sandbox computer's screen changed
        // size, so back from full screen to the size it connected at, the
        // picture stayed scaled for full screen until the next connection
        // (2026-12-08). The size is kept again once the picture fits it, in
        // the same frame, as noVNC itself now does (upstream rfb.js
        // _handleResize); here, so noVNC's own files stay as they came.
        _handleResize() {
            if (this._clientHasExpectedSize()) return;
            super._handleResize();
            frame(() => this._saveExpectedClientSize());
        }

        _askAhead() {
            if (this._rfbConnectionState === 'disconnected') { clearInterval(this._aheadTimer); return; }
            if (this._rfbConnectionState !== 'connected') return;
            this._watchFirst();
            if (!visible() || this._ahead >= this._aheadMax) return;
            messages.fbUpdateRequest(this._sock, true, 0, 0, this._fbWidth, this._fbHeight);
            this._ahead++;
        }

        _watchFirst() {
            if (this._pictured) return;
            const now = clock();
            if (!visible() || this._waitingSince === null) { this._waitingSince = now; return; }
            const waited = now - this._waitingSince;
            if (waited >= ASK_AGAIN_MS && !this._askedAgain && this._frameStart === null) {
                this._askedAgain = true;
                messages.fbUpdateRequest(this._sock, false, 0, 0, this._fbWidth, this._fbHeight);
            }
            // A first frame that started and never finished counts too, given
            // longer, as a slow connection may still be bringing it.
            if (waited >= (this._frameStart !== null ? NO_PICTURE_MS * 2 : NO_PICTURE_MS) && this.onNoPicture) { const told = this.onNoPicture; this.onNoPicture = null; told(); }
        }

        // A picture, as against the size or the pointer's shape, which come
        // as rectangles of their own (negative encodings).
        _handleRect() {
            const done = super._handleRect();
            if (done && this._FBU.encoding >= 0) this._pictured = true;
            return done;
        }

        // noVNC's list without fences and continuous updates (above).
        _sendEncodings() {
            const send = messages.clientEncodings;
            messages.clientEncodings = (sock, encs) => send(sock, encs.filter((e) => e !== FENCE && e !== CONTINUOUS_UPDATES));
            try { super._sendEncodings(); } finally { messages.clientEncodings = send; }
        }

        _framebufferUpdate() {
            if (this._frameStart === null) this._frameStart = clock();
            const done = super._framebufferUpdate();
            if (!done) return false;
            const took = clock() - this._frameStart;
            this._frameStart = null;
            this._ahead = 0;
            this._arrival = this._arrival ? this._arrival * 0.7 + took * 0.3 : took;
            this._aheadMax = aheadFor(this._arrival);
            if (this._sizeToTell) {
                this._sizeToTell = false;
                if (this.onScreenSize) this.onScreenSize(this._fbWidth, this._fbHeight, true);
            }
            // Once there is a picture, and again after a change of shape, which
            // moves the sandbox's pointer to stay on the screen.
            if (this._tuckNext && this._pictured) {
                this._tuckNext = false;
                if (!this._mouseButtonMask) this._tuckPointer();
            }
            if (this.onFrame && this._pictured) { const told = this.onFrame; this.onFrame = null; told(); }
            return true;
        }

        // Full screen on a phone (vnc_lite.html sets dragScrolls), a finger
        // dragged scrolls the page under it by the scroll wheel, as a phone's
        // own browser does, and a flick carries on a little. As noVNC's drag
        // it was a held mouse button the page took for a finger, moved one
        // round trip to the computer at a time: laggy, and it looked as if
        // the mouse was meant. A tap says where it landed first (onTap, in
        // the screen's pixels), so a text box tapped can open the phone's
        // keyboard while the tap is still the person's own.
        _handleGesture(ev) {
            const d = ev.detail || {};
            if (ev.type === 'gesturestart' && d.type === 'onetap' && this.onTap) {
                const p = this._screenPoint(d.clientX, d.clientY);
                if (p) this.onTap(p.x, p.y);
            }
            if (!this.dragScrolls || d.type !== 'drag') return super._handleGesture(ev);
            const now = clock();
            if (ev.type === 'gesturestart') {
                this._dragY = d.clientY;
                this._dragLeft = 0;
                this._dragTrail = [[now, d.clientY]];
                this._dragAt = this._elementPoint(d.clientX, d.clientY);
                if (this._dragAt) this._handleMouseMove(this._dragAt.x, this._dragAt.y);
            } else if (ev.type === 'gesturemove') {
                this._dragLeft += this._dragY - d.clientY;
                this._dragY = d.clientY;
                this._dragTrail.push([now, d.clientY]);
                while (this._dragTrail.length > 6) this._dragTrail.shift();
                this._wheelSteps();
            } else if (ev.type === 'gestureend') {
                // A flick: the speed of the last moments, carried on for a
                // quarter of a second.
                const t = this._dragTrail || [], first = t[0], last = t[t.length - 1];
                const speed = first && last && last[0] > first[0] ? (first[1] - last[1]) / (last[0] - first[0]) : 0;
                if (Math.abs(speed) > 0.5) this._dragLeft += speed * FLICK_MS;
                this._wheelSteps();
                this._dragLeft = 0;
                if (this.onScrolled) this.onScrolled();
            }
        }

        // A one-finger tap on a touch screen (see TAP_STEPS); a second tap
        // close by within a second lands on the first one's spot, as noVNC's
        // does, so a double tap is a double click.
        _handleTapEvent(ev, bmask) {
            if (!this._noPointer || bmask !== 0x1) return super._handleTapEvent(ev, bmask);
            const d = ev.detail || {};
            let p = this._elementPoint(d.clientX, d.clientY);
            if (!p) return;
            const now = clock(), last = this._lastTap;
            if (last && now - last.at < 1000 && Math.hypot(p.x - last.x, p.y - last.y) < 50) p = { x: last.x, y: last.y };
            this._lastTap = { x: p.x, y: p.y, at: now };
            const c = this._canvas && this._canvas.getBoundingClientRect ? this._canvas.getBoundingClientRect() : null;
            const fit = (v, max) => Math.min(Math.max(v, 0), Math.max(0, (max || v + 1) - 1));
            const from = { x: fit(p.x - TAP_FROM, c && c.width), y: fit(p.y + TAP_FROM * 0.6, c && c.height) };
            for (let i = 1; i <= TAP_STEPS; i++) {
                const t = i / TAP_STEPS, ease = 1 - (1 - t) * (1 - t);
                const x = from.x + (p.x - from.x) * ease, y = from.y + (p.y - from.y) * ease;
                later(() => this._handleMouseMove(x, y), (i - 1) * TAP_STEP_MS);
            }
            later(() => this._handleMouseButton(p.x, p.y, true, bmask), TAP_STEPS * TAP_STEP_MS);
            later(() => this._handleMouseButton(p.x, p.y, false, bmask), TAP_STEPS * TAP_STEP_MS + TAP_HOLD_MS);
        }

        // One scroll wheel step for every SCROLL_STEP pixels the finger went:
        // about what a step scrolls a page there, so the page keeps up with
        // the finger.
        _wheelSteps() {
            const at = this._dragAt;
            if (!at) return;
            for (let n = 0; n < MAX_STEPS && this._dragLeft >= SCROLL_STEP; n++) { this._wheel(at, 0x10); this._dragLeft -= SCROLL_STEP; }
            for (let n = 0; n < MAX_STEPS && this._dragLeft <= -SCROLL_STEP; n++) { this._wheel(at, 0x8); this._dragLeft += SCROLL_STEP; }
        }

        _wheel(at, bmask) {
            this._handleMouseButton(at.x, at.y, true, bmask);
            this._handleMouseButton(at.x, at.y, false, bmask);
        }

        _elementPoint(clientX, clientY) {
            const c = this._canvas;
            if (!c) return null;
            const b = c.getBoundingClientRect();
            return { x: Math.min(Math.max(clientX - b.left, 0), b.width - 1), y: Math.min(Math.max(clientY - b.top, 0), b.height - 1) };
        }

        _screenPoint(clientX, clientY) {
            const p = this._elementPoint(clientX, clientY);
            return p && this._display ? { x: this._display.absX(p.x), y: this._display.absY(p.y) } : null;
        }

        // A new size (the phone shape and back) is drawn whole. noVNC asks
        // only for what changes after it, so wherever a server sent nothing
        // the picture of the old shape stayed: half a phone-shaped page
        // beside the laptop-shaped one. Only a size that changed: a server
        // answers every whole-frame request with the size again, and asking
        // again on that sent whole frames for ever.
        _resize(width, height) {
            const changed = width !== this._fbWidth || height !== this._fbHeight;
            super._resize(width, height);
            if (!changed) return;
            this._sizeToTell = true;
            this._tuckNext = true;
            if (this.onScreenSize) this.onScreenSize(width, height, false);
            if (this._rfbConnectionState === 'connected') messages.fbUpdateRequest(this._sock, false, 0, 0, width, height);
        }
    };
}
