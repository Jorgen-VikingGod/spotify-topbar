// SPDX-License-Identifier: GPL-3.0-or-later
// Pixel-smooth scrolling label with a fixed width (no jitter while scrolling).

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

export const MarqueeLabel = GObject.registerClass(
class SpotifyTopbarMarqueeLabel extends St.Widget {
    _init() {
        super._init({
            style_class: 'spotify-topbar-marquee',
            clip_to_allocation: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._text = '';
        this._maxWidth = 260;
        this._speed = 30;
        this._pauseMs = 1500;
        this._enabled = true;
        this._running = true;
        this._scrolling = false;
        this._distance = 0;
        this._timeline = null;
        this._pauseId = 0;
        this._restartId = 0;

        // Two copies of the text side by side give a seamless loop.
        this._track = new St.BoxLayout({style_class: 'spotify-topbar-marquee-track'});
        this._label = this._makeLabel();
        this._copy = this._makeLabel();
        this._copy.visible = false;
        this._track.add_child(this._label);
        this._track.add_child(this._copy);
        this.add_child(this._track);

        this.connect('notify::mapped', () => this._queueRestart());
        this.connect('destroy', () => this._teardown());
    }

    _makeLabel() {
        const label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        label.clutter_text.line_wrap = false;
        return label;
    }

    get text() {
        return this._text;
    }

    setText(text) {
        text = text ?? '';
        if (text === this._text)
            return;
        this._text = text;
        this._label.text = text;
        this._copy.text = text;
        this._stop();
        this.queue_relayout();
        this._queueRestart();
    }

    configure({maxWidth, speed, pauseMs, enabled}) {
        let changed = false;
        if (maxWidth !== undefined && maxWidth !== this._maxWidth) {
            this._maxWidth = maxWidth;
            changed = true;
        }
        if (speed !== undefined && speed !== this._speed) {
            this._speed = speed;
            changed = true;
        }
        if (pauseMs !== undefined && pauseMs !== this._pauseMs) {
            this._pauseMs = pauseMs;
            changed = true;
        }
        if (enabled !== undefined && enabled !== this._enabled) {
            this._enabled = enabled;
            changed = true;
        }
        if (changed) {
            this._stop();
            this.queue_relayout();
            this._queueRestart();
        }
    }

    /** Pause/resume scrolling (e.g. while playback is paused). */
    setRunning(running) {
        if (running === this._running)
            return;
        this._running = running;
        this._stop();
        this._queueRestart();
    }

    _maxPx() {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return this._maxWidth * scale;
    }

    vfunc_get_preferred_width(_forHeight) {
        const [, natural] = this._label.get_preferred_width(-1);
        const width = Math.min(natural, this._maxPx());
        return [width, width];
    }

    vfunc_get_preferred_height(_forWidth) {
        return this._label.get_preferred_height(-1);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);

        const width = box.get_width();
        const height = box.get_height();
        // While scrolling the track gets its full natural width and is moved
        // with translation_x; otherwise it is clamped so the label ellipsizes.
        const [, trackNat] = this._track.get_preferred_width(-1);
        const trackWidth = this._scrolling ? trackNat : Math.min(trackNat, width);
        const [, trackHeight] = this._track.get_preferred_height(trackWidth);

        const childBox = new Clutter.ActorBox();
        childBox.x1 = 0;
        childBox.y1 = Math.max(0, Math.floor((height - trackHeight) / 2));
        childBox.x2 = trackWidth;
        childBox.y2 = childBox.y1 + Math.min(trackHeight, height);
        this._track.allocate(childBox);
    }

    _queueRestart() {
        if (this._restartId)
            return;
        this._restartId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._restartId = 0;
            this._restart();
            return GLib.SOURCE_REMOVE;
        });
    }

    _restart() {
        this._stop();
        if (!this.mapped || !this._text)
            return;

        const [, textWidth] = this._label.get_preferred_width(-1);
        const overflow = textWidth > this._maxPx() + 1;
        if (!overflow || !this._enabled || !this._running)
            return;

        const spacing = this._track.get_theme_node().get_length('spacing');
        this._distance = textWidth + spacing;
        this._setScrolling(true);
        this._schedulePause();
    }

    _setScrolling(scrolling) {
        if (this._scrolling === scrolling)
            return;
        this._scrolling = scrolling;
        this._copy.visible = scrolling;
        if (scrolling)
            this.add_style_class_name('scrolling');
        else
            this.remove_style_class_name('scrolling');
        this.queue_relayout();
    }

    _schedulePause() {
        // Never 0 ms: that would turn the loop into a busy loop.
        this._pauseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(this._pauseMs, 16), () => {
            this._pauseId = 0;
            this._startScroll();
            return GLib.SOURCE_REMOVE;
        });
    }

    _startScroll() {
        // A raw Clutter.Timeline (not actor.ease) so the marquee keeps moving
        // even when desktop animations are disabled.
        const duration = Math.max(1, Math.round(this._distance / Math.max(this._speed, 1) * 1000));
        const timeline = new Clutter.Timeline({actor: this, duration});
        timeline.connect('new-frame', tl => {
            this._track.translation_x = -this._distance * tl.get_progress();
        });
        timeline.connect('completed', () => {
            if (this._timeline !== timeline)
                return;
            this._timeline = null;
            this._track.translation_x = 0;
            this._schedulePause();
        });
        this._timeline = timeline;
        timeline.start();
    }

    _stop() {
        if (this._timeline) {
            const timeline = this._timeline;
            this._timeline = null;
            timeline.stop();
        }
        if (this._pauseId) {
            GLib.Source.remove(this._pauseId);
            this._pauseId = 0;
        }
        this._track.translation_x = 0;
        this._setScrolling(false);
    }

    _teardown() {
        if (this._restartId) {
            GLib.Source.remove(this._restartId);
            this._restartId = 0;
        }
        this._stop();
    }
});
