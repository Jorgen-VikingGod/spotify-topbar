// SPDX-License-Identifier: GPL-3.0-or-later
// Top bar indicator: icon + scrolling title + inline controls, and a
// now-playing card in the popup menu.
// Window-focus and icon logic based on sp-tray's panelButton.js
// (Copyright (C) 2021 Emre Şenliyim, GPL-3.0).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {MarqueeLabel} from './marquee.js';
import {MprisClient} from './mpris.js';
import {formatTime, formatTrackText} from './format.js';

const SNAP_DESKTOP_FILE = '/var/lib/snapd/desktop/applications/spotify_spotify.desktop';
const PLAYER_APP_IDS = ['spotify.desktop', 'com.spotify.Client.desktop', 'spotify_spotify.desktop'];
const ICON_NAMES = ['spotify-indicator', 'spotify-client', 'spotify', 'com.spotify.Client', 'audio-x-generic-symbolic'];
const ART_CACHE_MAX_FILES = 300;
const VOLUME_STEP = 0.05;

// All file IO in the shell process is asynchronous (EGO review guidelines).
Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'make_directory_async');
Gio._promisify(Gio.File.prototype, 'delete_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async');

function isCancelled(e) {
    return e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
}

/** Snap installs keep their icon outside the icon theme; returns null otherwise. */
async function snapIcon(cancellable) {
    try {
        // Resolves to [contents, etag] (no leading success boolean).
        const [contents] = await Gio.File.new_for_path(SNAP_DESKTOP_FILE)
            .load_contents_async(cancellable);
        const match = new TextDecoder().decode(contents).match(/^Icon=(.+)$/m);
        return match ? Gio.icon_new_for_string(match[1].trim()) : null;
    } catch {
        return null; // not a snap install
    }
}

function artCacheDir() {
    return GLib.build_filenamev([GLib.get_user_cache_dir(), 'spotify-topbar', 'art']);
}

async function fileExists(file, cancellable) {
    try {
        await file.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, cancellable);
        return true;
    } catch (e) {
        if (isCancelled(e))
            throw e;
        return false;
    }
}

/** Async equivalent of mkdir -p. */
async function ensureDirectory(dir, cancellable) {
    try {
        await dir.make_directory_async(GLib.PRIORITY_DEFAULT, cancellable);
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            return;
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) || !dir.get_parent())
            throw e;
        await ensureDirectory(dir.get_parent(), cancellable);
        await ensureDirectory(dir, cancellable);
    }
}

/** Keep the album-art cache bounded: drop the oldest files beyond the limit. */
async function pruneArtCache(cancellable) {
    const dir = Gio.File.new_for_path(artCacheDir());
    let enumerator;
    try {
        enumerator = await dir.enumerate_children_async('standard::name,time::modified',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable);
    } catch {
        return; // no cache yet
    }
    try {
        const files = [];
        for (;;) {
            // eslint-disable-next-line no-await-in-loop
            const batch = await enumerator.next_files_async(100, GLib.PRIORITY_LOW, cancellable);
            if (batch.length === 0)
                break;
            for (const info of batch)
                files.push({name: info.get_name(), mtime: info.get_attribute_uint64('time::modified')});
        }
        await enumerator.close_async(GLib.PRIORITY_LOW, null);
        if (files.length <= ART_CACHE_MAX_FILES)
            return;
        files.sort((a, b) => a.mtime - b.mtime);
        await Promise.all(files.slice(0, files.length - ART_CACHE_MAX_FILES)
            .map(f => dir.get_child(f.name).delete_async(GLib.PRIORITY_LOW, cancellable)));
    } catch (e) {
        if (!isCancelled(e))
            console.warn(`[spotify-topbar] Could not prune art cache: ${e.message}`);
    }
}

export const SpotifyIndicator = GObject.registerClass(
class SpotifyTopbarIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.5, 'Spotify Topbar', false);

        this._settings = extension.getSettings();
        this._state = {active: false};
        this._destroyed = false;
        this._artUrl = null;
        this._artCancellable = null;
        this._ioCancellable = new Gio.Cancellable();
        this._httpSession = null;
        this._positionTimerId = 0;
        this._dragging = false;
        this._updatingSlider = false;
        this._lastOtherWindow = null;

        this.add_style_class_name('spotify-topbar');

        // PanelMenu.Button toggles its menu with a press-recognized
        // ClickGesture on the whole button, which would steal clicks from
        // the inline controls. Disable it and only let the info area
        // (icon + title) toggle the menu.
        this._clickGesture?.set_enabled(false);

        this._buildPanel();
        this._buildMenu();

        this._settingsChangedId = this._settings.connect('changed', (_s, key) => {
            if (key === 'position' || key === 'position-index')
                return; // handled by the extension (re-adds the indicator)
            if (key === 'show-album-art')
                this._artUrl = null;
            this._sync(false);
        });

        this._mpris = new MprisClient();
        this._mpris.connect('changed', (_m, trackChanged) => this._sync(trackChanged));
        this._mpris.connect('seeked', () => this._updatePosition());

        pruneArtCache(this._ioCancellable);
        snapIcon(this._ioCancellable).then(icon => {
            if (icon && !this._destroyed)
                this._icon.gicon = icon;
        });
        this._sync(true);
    }

    // ── UI construction ──────────────────────────────────────────────────────

    _buildPanel() {
        this._box = new St.BoxLayout({
            style_class: 'spotify-topbar-box',
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
        });

        this._info = new St.BoxLayout({
            style_class: 'spotify-topbar-info',
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
        });
        this._icon = new St.Icon({
            gicon: new Gio.ThemedIcon({names: ICON_NAMES}),
            style_class: 'system-status-icon spotify-topbar-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._marquee = new MarqueeLabel();
        this._info.add_child(this._icon);
        this._info.add_child(this._marquee);

        // Left click: menu, middle: play/pause, right: raise the player.
        const infoClick = new Clutter.ClickGesture();
        infoClick.set_recognize_on_press(true);
        infoClick.connect('recognize', gesture => {
            let button = Clutter.BUTTON_PRIMARY;
            try {
                button = gesture.get_button() || Clutter.BUTTON_PRIMARY;
            } catch {
                // Touch events have no button
            }
            if (button === Clutter.BUTTON_MIDDLE)
                this._mpris.playPause();
            else if (button === Clutter.BUTTON_SECONDARY)
                this._showPlayer();
            else
                this.menu?.toggle();
        });
        this._info.add_action(infoClick);

        this._controls = new St.BoxLayout({
            style_class: 'spotify-topbar-controls',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._prevBtn = this._makeButton('media-skip-backward-symbolic', 'Previous',
            'spotify-topbar-control', () => this._mpris.previous());
        this._playBtn = this._makeButton('media-playback-start-symbolic', 'Play/Pause',
            'spotify-topbar-control spotify-topbar-control-play', () => this._mpris.playPause());
        this._nextBtn = this._makeButton('media-skip-forward-symbolic', 'Next',
            'spotify-topbar-control', () => this._mpris.next());
        this._controls.add_child(this._prevBtn);
        this._controls.add_child(this._playBtn);
        this._controls.add_child(this._nextBtn);

        this._box.add_child(this._info);
        this._box.add_child(this._controls);
        this.add_child(this._box);

        // Scroll over the indicator to change the player volume.
        const scroll = new Clutter.ScrollController({
            flags: Clutter.ScrollControllerFlags.DISCRETE |
                Clutter.ScrollControllerFlags.SCROLL_VERTICAL,
        });
        scroll.connect('scroll', (_c, _sprite, _source, _dx, dy) => {
            this._mpris.changeVolume(-dy * VOLUME_STEP);
        });
        this.add_action(scroll);
    }

    _makeButton(iconName, accessibleName, styleClass, callback) {
        const button = new St.Button({
            style_class: styleClass,
            accessible_name: accessibleName,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: iconName, style_class: 'spotify-topbar-control-icon'}),
        });
        button.connect('clicked', callback);
        return button;
    }

    _buildMenu() {
        this.menu.box.add_style_class_name('spotify-topbar-menu');

        // Reactive (a non-reactive item gets :insensitive and dims its text),
        // but it never activates, hovers or takes focus itself.
        const item = new PopupMenu.PopupBaseMenuItem({
            reactive: true,
            can_focus: false,
            activate: false,
            hover: false,
            style_class: 'spotify-topbar-card',
        });
        const card = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style_class: 'spotify-topbar-card-box',
        });

        // Header: art + text
        const header = new St.BoxLayout({style_class: 'spotify-topbar-card-header', x_expand: true});
        this._artPlaceholder = new St.Icon({
            icon_name: 'audio-x-generic-symbolic',
            style_class: 'spotify-topbar-art-placeholder',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
        this._art = new St.Bin({style_class: 'spotify-topbar-art', child: this._artPlaceholder});

        const texts = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'spotify-topbar-card-texts',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLabel = this._makeCardLabel('spotify-topbar-card-title');
        this._artistLabel = this._makeCardLabel('spotify-topbar-card-artist');
        this._albumLabel = this._makeCardLabel('spotify-topbar-card-album');
        texts.add_child(this._titleLabel);
        texts.add_child(this._artistLabel);
        texts.add_child(this._albumLabel);
        header.add_child(this._art);
        header.add_child(texts);
        card.add_child(header);

        // Progress
        this._slider = new Slider(0);
        this._slider.add_style_class_name('spotify-topbar-slider');
        this._slider.accessible_name = 'Playback position';
        this._slider.connect('drag-begin', () => {
            this._dragging = true;
        });
        this._slider.connect('drag-end', () => {
            this._dragging = false;
            this._seekToSlider();
        });
        this._slider.connect('notify::value', () => {
            if (this._updatingSlider)
                return;
            this._elapsedLabel.text = formatTime(this._slider.value * (this._state.length || 0));
            if (!this._dragging)
                this._seekToSlider(); // keyboard / scroll steps
        });
        card.add_child(this._slider);

        const times = new St.BoxLayout({style_class: 'spotify-topbar-card-times', x_expand: true});
        this._elapsedLabel = new St.Label({text: '0:00', style_class: 'spotify-topbar-card-time'});
        this._totalLabel = new St.Label({
            text: '0:00',
            style_class: 'spotify-topbar-card-time',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
        });
        times.add_child(this._elapsedLabel);
        times.add_child(this._totalLabel);
        card.add_child(times);

        // Controls
        const controls = new St.BoxLayout({
            style_class: 'spotify-topbar-card-controls',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._shuffleBtn = this._makeButton('media-playlist-shuffle-symbolic', 'Shuffle',
            'spotify-topbar-card-button spotify-topbar-card-toggle', () => this._mpris.toggleShuffle());
        this._cardPrevBtn = this._makeButton('media-skip-backward-symbolic', 'Previous',
            'spotify-topbar-card-button', () => this._mpris.previous());
        this._cardPlayBtn = this._makeButton('media-playback-start-symbolic', 'Play/Pause',
            'spotify-topbar-card-button spotify-topbar-card-play', () => this._mpris.playPause());
        this._cardNextBtn = this._makeButton('media-skip-forward-symbolic', 'Next',
            'spotify-topbar-card-button', () => this._mpris.next());
        this._repeatBtn = this._makeButton('media-playlist-repeat-symbolic', 'Repeat',
            'spotify-topbar-card-button spotify-topbar-card-toggle', () => this._mpris.cycleLoop());
        for (const b of [this._shuffleBtn, this._cardPrevBtn, this._cardPlayBtn, this._cardNextBtn, this._repeatBtn])
            controls.add_child(b);
        card.add_child(controls);

        item.add_child(card);
        this.menu.addMenuItem(item);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const openItem = new PopupMenu.PopupMenuItem('Open Spotify');
        openItem.connect('activate', () => this._showPlayer());
        this.menu.addMenuItem(openItem);

        this.menu.connect('open-state-changed', (_menu, open) => this._onMenuOpenChanged(open));
    }

    _makeCardLabel(styleClass) {
        const label = new St.Label({style_class: styleClass, x_expand: true});
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        return label;
    }

    // ── State sync ───────────────────────────────────────────────────────────

    _formatText(state) {
        if (state.trackType === 'ad')
            return 'Advertisement';
        const format = state.trackType === 'episode'
            ? this._settings.get_string('podcast-format')
            : this._settings.get_string('display-format');
        return formatTrackText(format, state);
    }

    _sync(trackChanged) {
        if (this._destroyed)
            return;
        const s = this._settings;
        const state = this._mpris.getState();
        this._state = state;

        const playing = state.active && state.status === 'Playing';
        const paused = state.active && state.status === 'Paused';
        const stopped = state.active && !playing && !paused;

        let visible = true;
        if (!state.active)
            visible = !s.get_boolean('hidden-when-inactive');
        else if (paused)
            visible = !s.get_boolean('hidden-when-paused');
        else if (stopped)
            visible = !s.get_boolean('hidden-when-stopped');
        this.visible = visible;

        // Panel
        let text = state.active && (state.title || state.trackType === 'ad') ? this._formatText(state) : '';
        if (!text && !s.get_boolean('show-icon'))
            text = 'Spotify';
        this._marquee.configure({
            maxWidth: s.get_int('max-width'),
            speed: s.get_int('scroll-speed'),
            pauseMs: s.get_int('scroll-pause-ms'),
            enabled: s.get_boolean('scroll-enabled'),
        });
        this._marquee.setText(text);
        this._marquee.visible = text !== '';
        this._marquee.setRunning(playing || (paused && !s.get_boolean('pause-scroll-when-paused')));
        this._marquee.opacity = paused || stopped ? 150 : 255;
        this._icon.visible = s.get_boolean('show-icon');

        this._controls.visible = state.active && s.get_boolean('show-inline-controls');
        const playIcon = playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._playBtn.child.icon_name = playIcon;
        this._prevBtn.reactive = Boolean(state.canGoPrevious);
        this._nextBtn.reactive = Boolean(state.canGoNext);

        // Card
        this._titleLabel.text = state.active ? state.title || 'Nothing playing' : 'Spotify is not running';
        this._artistLabel.text = state.active ? state.artist : '';
        this._albumLabel.text = state.active ? state.album : '';
        this._artistLabel.visible = this._artistLabel.text !== '';
        this._albumLabel.visible = this._albumLabel.text !== '';
        this._cardPlayBtn.child.icon_name = playIcon;
        this._cardPrevBtn.reactive = Boolean(state.active && state.canGoPrevious);
        this._cardNextBtn.reactive = Boolean(state.active && state.canGoNext);
        this._cardPlayBtn.reactive = Boolean(state.active);
        this._shuffleBtn.reactive = Boolean(state.active);
        this._repeatBtn.reactive = Boolean(state.active);
        this._shuffleBtn.checked = Boolean(state.shuffle);
        this._repeatBtn.checked = state.active && state.loop !== 'None';
        this._repeatBtn.child.icon_name = state.loop === 'Track'
            ? 'media-playlist-repeat-song-symbolic'
            : 'media-playlist-repeat-symbolic';
        this._slider.reactive = Boolean(state.active && state.canSeek && state.length > 0);
        this._totalLabel.text = formatTime(state.length);
        this._art.visible = s.get_boolean('show-album-art');
        this._updateArt(state.active ? state.artUrl : '');

        if (trackChanged && this.menu.isOpen)
            this._updatePosition();
    }

    // ── Progress ─────────────────────────────────────────────────────────────

    _onMenuOpenChanged(open) {
        if (this._positionTimerId) {
            GLib.Source.remove(this._positionTimerId);
            this._positionTimerId = 0;
        }
        if (!open)
            return;
        this._updatePosition();
        this._positionTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            this._updatePosition();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _updatePosition() {
        const state = this._state;
        if (!state.active || !state.length) {
            this._setSlider(0);
            this._elapsedLabel.text = '0:00';
            return;
        }
        const position = await this._mpris.getPosition();
        if (this._destroyed || position === null || this._dragging || state !== this._state)
            return;
        this._setSlider(position / state.length);
        this._elapsedLabel.text = formatTime(position);
    }

    _setSlider(value) {
        this._updatingSlider = true;
        this._slider.value = Math.min(1, Math.max(0, value));
        this._updatingSlider = false;
    }

    _seekToSlider() {
        const state = this._state;
        if (!state.active || !state.length)
            return;
        this._mpris.setPosition(state.trackId, this._slider.value * state.length);
    }

    // ── Album art ────────────────────────────────────────────────────────────

    _updateArt(url) {
        if (!this._settings.get_boolean('show-album-art'))
            url = '';
        if (url === this._artUrl)
            return;
        this._artUrl = url;
        this._artCancellable?.cancel();
        this._artCancellable = null;

        if (!url) {
            this._setArt(null);
            return;
        }
        if (url.startsWith('file://')) {
            this._setArt(Gio.File.new_for_uri(url).get_path());
            return;
        }
        if (!/^https?:\/\//.test(url)) {
            this._setArt(null);
            return;
        }

        this._setArt(null);
        const cancellable = new Gio.Cancellable();
        this._artCancellable = cancellable;
        this._loadArt(url, cancellable).catch(e => {
            if (!isCancelled(e))
                console.warn(`[spotify-topbar] Album art failed: ${e.message}`);
        });
    }

    /** Show cached art for url, downloading it into the cache first if needed. */
    async _loadArt(url, cancellable) {
        const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, url, -1);
        const file = Gio.File.new_for_path(GLib.build_filenamev([artCacheDir(), name]));
        const stillWanted = () => !this._destroyed && !cancellable.is_cancelled();

        if (!await fileExists(file, cancellable)) {
            const message = Soup.Message.new('GET', url);
            if (!message)
                return;
            this._httpSession ??= new Soup.Session({timeout: 15});
            const bytes = await this._httpSession.send_and_read_async(
                message, GLib.PRIORITY_DEFAULT, cancellable);
            if (!stillWanted() || message.get_status() !== Soup.Status.OK)
                return;
            await ensureDirectory(file.get_parent(), cancellable);
            await file.replace_contents_bytes_async(bytes, null, false,
                Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
        }
        if (stillWanted())
            this._setArt(file.get_path());
    }

    _setArt(path) {
        if (path) {
            this._art.style = `background-image: url("${path.replaceAll('"', '\\"')}");`;
            this._artPlaceholder.visible = false;
        } else {
            this._art.style = null;
            this._artPlaceholder.visible = true;
        }
    }

    // ── Player window ────────────────────────────────────────────────────────

    /** Raise Spotify; if it is already focused, go back to the previous window. */
    _showPlayer() {
        this.menu.close();
        const windows = global.get_window_actors()
            .map(actor => actor.get_meta_window?.())
            .filter(Boolean);
        const isSpotify = w =>
            (w.get_wm_class() ?? '').toLowerCase() === 'spotify' ||
            (w.get_wm_class_instance() ?? '').toLowerCase() === 'spotify';
        const spotify = windows.find(isSpotify);

        if (spotify) {
            if (spotify.has_focus()) {
                if (this._lastOtherWindow && windows.includes(this._lastOtherWindow))
                    Main.activateWindow(this._lastOtherWindow);
            } else {
                const focused = global.display.get_focus_window();
                this._lastOtherWindow = focused && !isSpotify(focused) ? focused : null;
                Main.activateWindow(spotify);
            }
            return;
        }

        const appSystem = Shell.AppSystem.get_default();
        for (const id of PLAYER_APP_IDS) {
            const app = appSystem.lookup_app(id);
            if (app) {
                app.activate();
                return;
            }
        }
    }

    // ── Teardown ─────────────────────────────────────────────────────────────

    _onDestroy() {
        this._destroyed = true;
        if (this._positionTimerId) {
            GLib.Source.remove(this._positionTimerId);
            this._positionTimerId = 0;
        }
        if (this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }
        this._artCancellable?.cancel();
        this._artCancellable = null;
        this._ioCancellable.cancel();
        this._httpSession?.abort();
        this._httpSession = null;
        this._mpris?.destroy();
        this._mpris = null;
        this._lastOtherWindow = null;
        this._settings = null;
        super._onDestroy();
    }
});
