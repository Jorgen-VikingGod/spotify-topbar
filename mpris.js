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
 *   'seeked'
 */
export class MprisClient extends EventEmitter {
    constructor() {
        super();
        this._seq = 0;
        this._active = null;
        this._proxy = null;
        this._cancellable = null;
        this._metadataRetryId = 0;

        this._clients = SUPPORTED_CLIENTS.map(c => ({...c, online: false, seq: 0}));
        this._watchIds = this._clients.map(client => Gio.bus_watch_name(
            Gio.BusType.SESSION,
            client.busName,
            Gio.BusNameWatcherFlags.NONE,
            () => this._onClientAppeared(client),
            () => this._onClientVanished(client)));
    }

    destroy() {
        for (const id of this._watchIds)
            Gio.bus_unwatch_name(id);
        this._watchIds = [];
        this._unbind();
        this.disconnectAll();
    }

    _onClientAppeared(client) {
        client.online = true;
        client.seq = ++this._seq;
        this._bind(client);
    }

    _onClientVanished(client) {
        client.online = false;
        if (this._active !== client)
            return;
        this._unbind();
        const fallback = this._clients
            .filter(c => c.online)
            .sort((a, b) => b.seq - a.seq)[0];
        if (fallback)
            this._bind(fallback);
        else
            this.emit('changed', true);
    }

    async _bind(client) {
        this._unbind();
        this._active = client;
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        let proxy;
        try {
            proxy = await PlayerProxy.newAsync(Gio.DBus.session, client.busName, MPRIS_PATH,
                cancellable, Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(`[spotify-topbar] Could not create proxy for ${client.name}: ${e.message}`);
            return;
        }
        if (cancellable.is_cancelled())
            return;

        this._proxy = proxy;
        proxy.connectObject(
            'g-properties-changed', (_proxy, changed) => {
                const trackChanged = 'Metadata' in changed.deepUnpack();
                if (trackChanged && !metadataComplete(proxy.Metadata))
                    this._refreshMetadata(1);
                this.emit('changed', trackChanged);
            },
            'g-signal', (_proxy, _sender, signalName) => {
                if (signalName === 'Seeked')
                    this.emit('seeked');
            },
            this);

        // Right after the player appears its property cache can hold
        // incomplete metadata; re-query it a few times if so.
        if (!metadataComplete(proxy.Metadata))
            this._refreshMetadata(1);
        this.emit('changed', true);
    }

    _unbind() {
        if (this._metadataRetryId) {
            GLib.Source.remove(this._metadataRetryId);
            this._metadataRetryId = 0;
        }
        this._cancellable?.cancel();
        this._cancellable = null;
        this._proxy?.disconnectObject(this);
        this._proxy = null;
        this._active = null;
    }

    /** Resolves to the reply of a Properties call on the active player, or null. */
    async _getProperties(method, params, replyType) {
        const proxy = this._proxy;
        if (!proxy)
            return null;
        try {
            return await proxy.g_connection.call(proxy.g_name, MPRIS_PATH, PROPS_IFACE, method,
                params, new GLib.VariantType(replyType), Gio.DBusCallFlags.NONE, -1, this._cancellable);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`[spotify-topbar] ${method} failed: ${e.message}`);
            return null;
        }
    }

    /** Query Metadata with GetAll, bypassing the proxy cache. */
    async _refreshMetadata(attempt) {
        const proxy = this._proxy;
        const reply = await this._getProperties('GetAll',
            new GLib.Variant('(s)', [PLAYER_IFACE]), '(a{sv})');
        if (proxy !== this._proxy)
            return;

        const metadata = reply?.get_child_value(0).lookup_value('Metadata', null);
        if (metadata && metadataComplete(metadata.deepUnpack())) {
            proxy.set_cached_property('Metadata', metadata);
            this.emit('changed', true);
            return;
        }
        if (attempt >= METADATA_RETRIES)
            return;

        if (this._metadataRetryId)
            GLib.Source.remove(this._metadataRetryId);
        this._metadataRetryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, METADATA_RETRY_MS, () => {
            this._metadataRetryId = 0;
            this._refreshMetadata(attempt + 1);
            return GLib.SOURCE_REMOVE;
        });
    }

    getState() {
        const proxy = this._proxy;
        if (!this._active?.online || !proxy?.g_name_owner)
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
    async getPosition() {
        const reply = await this._getProperties('Get',
            new GLib.Variant('(ss)', [PLAYER_IFACE, 'Position']), '(v)');
        return reply ? Number(reply.recursiveUnpack()[0]) : null;
    }

    async _call(method, ...args) {
        if (!this._proxy)
            return;
        try {
            await this._proxy[`${method}Async`](...args);
        } catch (e) {
            console.warn(`[spotify-topbar] ${method} failed: ${e.message}`);
        }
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
        if (!trackId.startsWith('/'))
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
        // Volume is null when the player does not expose it.
        if (typeof proxy?.Volume !== 'number')
            return;
        proxy.Volume = Math.min(1, Math.max(0, proxy.Volume + delta));
    }

    cycleLoop() {
        if (this._proxy)
            this._proxy.LoopStatus = nextLoopStatus(this._proxy.LoopStatus);
    }
}
