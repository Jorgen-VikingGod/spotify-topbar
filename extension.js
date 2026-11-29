// SPDX-License-Identifier: GPL-3.0-or-later
// Spotify Topbar — GNOME Shell 51 extension.
// Inspired by sp-tray (Copyright (C) 2021 Emre Şenliyim, GPL-3.0).

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {SpotifyIndicator} from './indicator.js';

const BOXES = ['left', 'center', 'right'];

export default class SpotifyTopbarExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._settingsIds = [
            this._settings.connect('changed::position', () => this._addIndicator()),
            this._settings.connect('changed::position-index', () => this._addIndicator()),
        ];
        this._addIndicator();
    }

    disable() {
        for (const id of this._settingsIds ?? [])
            this._settings.disconnect(id);
        this._settingsIds = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._settings = null;
    }

    /** (Re)create the indicator in the configured panel box and index. */
    _addIndicator() {
        this._indicator?.destroy();
        this._indicator = new SpotifyIndicator(this);
        const box = BOXES[this._settings.get_int('position')] ?? 'center';
        Main.panel.addToStatusArea(this.uuid, this._indicator,
            this._settings.get_int('position-index'), box);
    }
}
