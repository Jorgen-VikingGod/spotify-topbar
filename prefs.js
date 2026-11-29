// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class SpotifyTopbarPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings; // keep alive for the window's lifetime
        window.set_default_size(560, 760);

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'audio-x-generic-symbolic',
        });
        window.add(page);

        const switchRow = (group, key, title, subtitle = '') => {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
            return row;
        };
        const spinRow = (group, key, title, subtitle, lower, upper, step) => {
            const row = new Adw.SpinRow({
                title,
                subtitle,
                adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 10}),
            });
            settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
            return row;
        };
        const entryRow = (group, key, title) => {
            const row = new Adw.EntryRow({title, show_apply_button: true});
            row.text = settings.get_string(key);
            row.connect('apply', () => settings.set_string(key, row.text));
            settings.connect(`changed::${key}`, () => {
                const value = settings.get_string(key);
                if (row.text !== value)
                    row.text = value;
            });
            group.add(row);
            return row;
        };

        // Position
        const position = new Adw.PreferencesGroup({title: 'Position'});
        page.add(position);
        const boxRow = new Adw.ComboRow({
            title: 'Panel area',
            model: Gtk.StringList.new(['Left', 'Center', 'Right']),
            selected: settings.get_int('position'),
        });
        boxRow.connect('notify::selected', () => {
            if (settings.get_int('position') !== boxRow.selected)
                settings.set_int('position', boxRow.selected);
        });
        settings.connect('changed::position', () => {
            boxRow.selected = settings.get_int('position');
        });
        position.add(boxRow);
        spinRow(position, 'position-index', 'Index in area', 'Order inside the panel area (-1 = last)', -1, 20, 1);

        // Text & scrolling
        const text = new Adw.PreferencesGroup({
            title: 'Text &amp; Scrolling',
            description: 'Placeholders: {artist}, {track}, {album}',
        });
        page.add(text);
        entryRow(text, 'display-format', 'Track format');
        entryRow(text, 'podcast-format', 'Podcast format');
        spinRow(text, 'max-width', 'Maximum title width', 'In pixels', 60, 1200, 10);
        const scrollRow = switchRow(text, 'scroll-enabled', 'Scroll long titles');
        const speedRow = spinRow(text, 'scroll-speed', 'Scroll speed', 'Pixels per second', 5, 300, 5);
        const pauseRow = spinRow(text, 'scroll-pause-ms', 'Pause between loops', 'Milliseconds', 0, 10000, 100);
        const pausedRow = switchRow(text, 'pause-scroll-when-paused', 'Stop scrolling while paused');
        for (const row of [speedRow, pauseRow, pausedRow])
            scrollRow.bind_property('active', row, 'sensitive', GObject.BindingFlags.SYNC_CREATE);

        // Visibility & controls
        const visibility = new Adw.PreferencesGroup({title: 'Visibility &amp; Controls'});
        page.add(visibility);
        switchRow(visibility, 'show-icon', 'Show Spotify icon');
        switchRow(visibility, 'show-inline-controls', 'Show playback controls in the top bar');
        switchRow(visibility, 'show-album-art', 'Show album art in the popup');
        switchRow(visibility, 'hidden-when-inactive', 'Hide when Spotify is not running');
        switchRow(visibility, 'hidden-when-paused', 'Hide while paused');
        switchRow(visibility, 'hidden-when-stopped', 'Hide while stopped');

        // Reset
        const resetGroup = new Adw.PreferencesGroup();
        page.add(resetGroup);
        const resetRow = new Adw.ButtonRow({title: 'Reset to defaults'});
        resetRow.add_css_class('destructive-action');
        resetRow.connect('activated', () => {
            for (const key of settings.settings_schema.list_keys())
                settings.reset(key);
        });
        resetGroup.add(resetRow);
    }
}
