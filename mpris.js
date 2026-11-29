// SPDX-License-Identifier: GPL-3.0-or-later
// MPRIS client for Spotify / ncspot.
// Based on sp-tray's dbus.js (Copyright (C) 2021 Emre Şenliyim, GPL-3.0),
// ported to async D-Bus calls for GNOME Shell 51.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

import {nextLoopStatus, trackTypeOf} from './format.js';

const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const PROPS_IFACE = 'org.freedesktop.DBus.Properties';

const METADATA_RETRIES = 5;
const METADATA_RETRY_MS = 100;

const PlayerIfaceXml = `<node>
<interface name="${PLAYER_IFACE}">
    <method name="Next"/>
    <method name="Previous"/>
    <method name="PlayPause"/>
    <method name="Seek">
        <arg direction="in" type="x" name="Offset"/>
    </method>
    <method name="SetPosition">
        <arg direction="in" type="o" name="TrackId"/>
        <arg direction="in" type="x" name="Position"/>
    </method>
    <property name="PlaybackStatus" type="s" access="read"/>
    <property name="Metadata" type="a{sv}" access="read"/>
    <property name="Shuffle" type="b" access="readwrite"/>
    <property name="LoopStatus" type="s" access="readwrite"/>
    <property name="Position" type="x" access="read"/>
    <property name="CanGoNext" type="b" access="read"/>
    <property name="CanGoPrevious" type="b" access="read"/>
    <property name="CanPlay" type="b" access="read"/>
    <property name="CanPause" type="b" access="read"/>
    <property name="CanSeek" type="b" access="read"/>
    <property name="Volume" type="d" access="readwrite"/>
    <signal name="Seeked">
        <arg type="x" name="Position"/>
    </signal>
</interface>
</node>`;

const PlayerProxy = Gio.DBusProxy.makeProxyWrapper(PlayerIfaceXml);

/** Supported clients. The most recently appeared online client is followed. */
const SUPPORTED_CLIENTS = [
    {name: 'Spotify', busName: 'org.mpris.MediaPlayer2.spotify'},
    {name: 'ncspot', busName: 'org.mpris.MediaPlayer2.ncspot'},
];

function unpackMetadata(meta) {
    const out = {};
    if (!meta)
        return out;
    for (const [key, value] of Object.entries(meta))
        out[key] = value instanceof GLib.Variant ? value.recursiveUnpack() : value;
    return out;
}

function str(value) {
    return typeof value === 'string' ? value : '';
}

function joinArtists(value) {
    if (Array.isArray(value))
        return value.filter(a => typeof a === 'string' && a).join(', ');
    return str(value);
}

function metadataComplete(meta) {
    const m = unpackMetadata(meta);
    // Don't require the artist: podcasts have none.
    return str(m['mpris:trackid']) !== '' && str(m['xesam:title']) !== '';
}

/**
 * Signals:
 *   'changed' (trackChanged: boolean)
 *   'seeked'  (positionUs: number)
 */
export class MprisClient extends EventEmitter {
    constructor() {
        super();
        this._destroyed = false;
        this._cancellable = new Gio.Cancellable();
        this._sources = new Set();
        this._seq = 0;
        this._bindGen = 0;
        this._active = null;
        this._proxy = null;
        this._propsChangedId = 0;
        this._seekedId = 0;

        this._clients = SUPPORTED_CLIENTS.map(c => ({...c, online: false, seq: 0, watchId: 0}));
        for (const client of this._clients) {
            client.watchId = Gio.bus_watch_name(
                Gio.BusType.SESSION,
                client.busName,
                Gio.BusNameWatcherFlags.NONE,
                () => this._onClientAppeared(client),
                () => this._onClientVanished(client));
        }
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();
        for (const client of this._clients) {
            if (client.watchId)
                Gio.bus_unwatch_name(client.watchId);
            client.watchId = 0;
        }
        this._unbind();
        for (const id of this._sources)
            GLib.Source.remove(id);
        this._sources.clear();
        this.disconnectAll();
    }

    // ── Client tracking ──────────────────────────────────────────────────────

    _onClientAppeared(client) {
        if (this._destroyed)
            return;
        console.log(`[spotify-topbar] ${client.name} appeared on D-Bus`);
        client.online = true;
        client.seq = ++this._seq;
        this._bind(client);
    }

    _onClientVanished(client) {
        if (this._destroyed)
            return;
        const wasOnline = client.online;
        client.online = false;
        if (this._active !== client) {
            return;
        }
        if (wasOnline)
            console.log(`[spotify-topbar] ${client.name} vanished from D-Bus`);
        this._unbind();
        const fallback = this._clients
            .filter(c => c.online)
            .sort((a, b) => b.seq - a.seq)[0];
        if (fallback)
            this._bind(fallback);
        else
            this.emit('changed', true);
    }

    _bind(client) {
        this._unbind();
        this._active = client;
        const gen = this._bindGen;

        new PlayerProxy(Gio.DBus.session, client.busName, MPRIS_PATH, (proxy, error) => {
            if (this._destroyed || gen !== this._bindGen)
                return;
            if (error) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.error(`[spotify-topbar] Could not create proxy for ${client.name}: ${error.message}`);
                return;
            }

            this._proxy = proxy;
            this._propsChangedId = proxy.connect('g-properties-changed', (_p, changed) => {
                const props = changed.deepUnpack();
                const trackChanged = 'Metadata' in props;
                if (trackChanged && !metadataComplete(proxy.Metadata))
                    this._refreshMetadata(gen, 1);
                this.emit('changed', trackChanged);
            });
            this._seekedId = proxy.connectSignal('Seeked', (_p, _sender, [position]) => {
                this.emit('seeked', Number(position));
            });

            // The property cache can be filled with incomplete metadata right
            // after the client appears; re-query it a few times if so.
            if (!metadataComplete(proxy.Metadata))
                this._refreshMetadata(gen, 1);
            this.emit('changed', true);
        }, this._cancellable, Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES);
    }

    _unbind() {
        this._bindGen++;
        if (this._proxy) {
            if (this._propsChangedId)
                this._proxy.disconnect(this._propsChangedId);
            if (this._seekedId)
                this._proxy.disconnectSignal(this._seekedId);
        }
        this._propsChangedId = 0;
        this._seekedId = 0;
        this._proxy = null;
        this._active = null;
    }

    /** Explicitly query Metadata via GetAll, bypassing the proxy cache. */
    _refreshMetadata(gen, attempt) {
        const client = this._active;
        if (!client)
            return;
        Gio.DBus.session.call(
            client.busName, MPRIS_PATH, PROPS_IFACE, 'GetAll',
            new GLib.Variant('(s)', [PLAYER_IFACE]),
            new GLib.VariantType('(a{sv})'),
            Gio.DBusCallFlags.NONE, -1, this._cancellable,
            (conn, res) => {
                let metadata = null;
                try {
                    const reply = conn.call_finish(res);
                    metadata = reply.get_child_value(0).lookup_value('Metadata', null);
                } catch (e) {
                    if (this._destroyed)
                        return;
                    console.warn(`[spotify-topbar] Metadata query failed: ${e.message}`);
                }
                if (this._destroyed || gen !== this._bindGen || !this._proxy)
                    return;

                if (metadata && metadataComplete(metadata.deepUnpack())) {
                    this._proxy.set_cached_property('Metadata', metadata);
                    this.emit('changed', true);
                    return;
                }
                if (attempt >= METADATA_RETRIES)
                    return;
                this._timeout(METADATA_RETRY_MS, () => this._refreshMetadata(gen, attempt + 1));
            });
    }

    _timeout(ms, callback) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._sources.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
    }

    // ── State ────────────────────────────────────────────────────────────────

    getState() {
        const proxy = this._proxy;
        if (!this._active?.online || !proxy || !proxy.g_name_owner)
            return {active: false};

        const meta = unpackMetadata(proxy.Metadata);
        const trackId = str(meta['mpris:trackid']);
        const title = str(meta['xesam:title']);
        let trackType = trackTypeOf(trackId);
        if (!trackType && title)
            trackType = 'track';

        return {
            active: true,
            player: this._active.name,
            status: proxy.PlaybackStatus ?? 'Stopped',
            trackId,
            trackType,
            title,
            artist: joinArtists(meta['xesam:artist']),
            album: str(meta['xesam:album']),
            artUrl: str(meta['mpris:artUrl']),
            length: Number(meta['mpris:length'] ?? 0),
            shuffle: Boolean(proxy.Shuffle),
            loop: proxy.LoopStatus ?? 'None',
            canGoNext: proxy.CanGoNext ?? true,
            canGoPrevious: proxy.CanGoPrevious ?? true,
            canSeek: proxy.CanSeek ?? true,
        };
    }

    /** Resolves to the playback position in µs, or null if unknown. */
    getPosition() {
        const client = this._active;
        if (!client || !this._proxy)
            return Promise.resolve(null);
        return new Promise(resolve => {
            Gio.DBus.session.call(
                client.busName, MPRIS_PATH, PROPS_IFACE, 'Get',
                new GLib.Variant('(ss)', [PLAYER_IFACE, 'Position']),
                new GLib.VariantType('(v)'),
                Gio.DBusCallFlags.NONE, -1, this._cancellable,
                (conn, res) => {
                    try {
                        resolve(Number(conn.call_finish(res).recursiveUnpack()[0]));
                    } catch {
                        resolve(null);
                    }
                });
        });
    }

    // ── Actions ──────────────────────────────────────────────────────────────

    _call(method, ...args) {
        const fn = this._proxy?.[`${method}Async`];
        if (!fn)
            return;
        fn.call(this._proxy, ...args).catch(e => {
            if (!this._destroyed)
                console.warn(`[spotify-topbar] ${method} failed: ${e.message}`);
        });
    }

    playPause() {
        this._call('PlayPause');
    }

    next() {
        this._call('Next');
    }

    previous() {
        this._call('Previous');
    }

    setPosition(trackId, positionUs) {
        // SetPosition requires an object path; old "spotify:" ids aren't one.
        if (!trackId?.startsWith('/'))
            return;
        this._call('SetPosition', trackId, Math.max(0, Math.round(positionUs)));
    }

    toggleShuffle() {
        if (this._proxy)
            this._proxy.Shuffle = !this._proxy.Shuffle;
    }

    /** Change the player volume by delta (0..1 scale). */
    changeVolume(delta) {
        const proxy = this._proxy;
        if (!proxy || typeof proxy.Volume !== 'number')
            return;
        proxy.Volume = Math.min(1, Math.max(0, proxy.Volume + delta));
    }

    cycleLoop() {
        if (this._proxy)
            this._proxy.LoopStatus = nextLoopStatus(this._proxy.LoopStatus);
    }
}
