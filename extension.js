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
        this._settings.connectObject(
            'changed::position', () => this._addIndicator(),
            'changed::position-index', () => this._addIndicator(),
            this);
        this._addIndicator();
    }

    disable() {
        this._settings.disconnectObject(this);
        this._settings = null;
        this._indicator.destroy();
        this._indicator = null;
    }

    /** (Re)create the indicator in the configured panel box and index. */
    _addIndicator() {
        this._indicator?.destroy();
        this._indicator = new SpotifyIndicator(this._settings);
        const box = BOXES[this._settings.get_int('position')] ?? 'center';
        Main.panel.addToStatusArea(this.uuid, this._indicator,
            this._settings.get_int('position-index'), box);
    }
}
