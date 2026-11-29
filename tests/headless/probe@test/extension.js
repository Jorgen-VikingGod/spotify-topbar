import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const OUT = GLib.getenv('PROBE_OUT');
const wait = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));

async function shot(name) {
    const file = Gio.File.new_for_path(`${OUT}/${name}.png`);
    const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
    const shooter = new Shell.Screenshot();
    await new Promise((resolve, reject) => shooter.screenshot(false, stream, (s, res) => {
        try { s.screenshot_finish(res); resolve(); } catch (e) { reject(e); }
    }));
    stream.close(null);
    console.log(`[probe] wrote ${name}.png`);
}

function find(actor, cls) {
    if (actor.has_style_class_name?.(cls)) return actor;
    for (const c of actor.get_children()) { const r = find(c, cls); if (r) return r; }
    return null;
}

export default class Probe extends Extension {
    enable() {
        this._run().catch(e => console.error(`[probe] ${e}\n${e.stack}`));
    }
    disable() {}
    async _run() {
        await wait(4000);
        Main.overview.hide();
        await wait(2500);
        const ind = Main.panel.statusArea['spotify-topbar@jorgen-vikinggod.github.com'];
        console.log(`[probe] indicator present=${!!ind} visible=${ind?.visible} text="${ind?._marquee?.text}" scrolling=${ind?._marquee?._scrolling}`);
        await shot('1-panel');
        await wait(1200);
        await shot('2-panel-scrolled');
        // Inline next button
        ind._nextBtn.emit('clicked', 1);
        await wait(800);
        console.log(`[probe] after next text="${ind._marquee.text}" scrolling=${ind._marquee._scrolling}`);
        ind._playBtn.emit('clicked', 1);
        await wait(800);
        console.log(`[probe] after playpause icon=${ind._playBtn.child.icon_name}`);
        await shot('3-paused-short');
        ind._nextBtn.emit('clicked', 1);
        ind._playBtn.emit('clicked', 1);
        await wait(800);
        Main.panel.statusArea.dateMenu.menu.open(false);
        await wait(1000);
        console.log('[probe] datemenu opened');
        await shot('3b-datemenu');
        Main.panel.statusArea.dateMenu.menu.close(false);
        await wait(500);
        console.log('[probe] opening our menu');
        ind.menu.open(false);
        await wait(1500);
        const mb = ind.menu.box; const [, natH] = mb.get_preferred_height(-1);
        console.log(`[probe] menu box nat height=${natH} actor style=${ind.menu.actor.style}`);
        console.log(`[probe] card title="${ind._titleLabel.text}" elapsed=${ind._elapsedLabel.text} total=${ind._totalLabel.text} slider=${ind._slider.value.toFixed(3)} artStyle=${ind._art.style}`);
        await shot('4-menu');
        ind._shuffleBtn.emit('clicked', 1);
        ind._repeatBtn.emit('clicked', 1);
        await wait(800);
        console.log(`[probe] shuffle checked=${ind._shuffleBtn.checked} repeat checked=${ind._repeatBtn.checked} icon=${ind._repeatBtn.child.icon_name}`);
        ind.menu.close(false);
        // Disable/enable cycle of the extension under test
        const ext = Main.extensionManager.lookup('spotify-topbar@jorgen-vikinggod.github.com');
        console.log(`[probe] ext state=${ext?.state} error=${ext?.error ?? ''}`);
        await Main.extensionManager.disableExtension(ext.uuid);
        await wait(500);
        await Main.extensionManager.enableExtension(ext.uuid);
        await wait(2000);
        const ind2 = Main.panel.statusArea[ext.uuid];
        console.log(`[probe] after re-enable present=${!!ind2} text="${ind2?._marquee?.text}"`);
        // Position change: move to right box
        ext.stateObj._settings.set_int('position', 2);
        await wait(1000);
        const ind3 = Main.panel.statusArea[ext.uuid];
        console.log(`[probe] after position change in right box=${Main.panel._rightBox.contains(ind3?.container)}`);
        await shot('5-right');
        GLib.spawn_command_line_sync(`kill ${GLib.getenv('FAKEPLAYER_PID')}`);
        await wait(1500);
        const ind4 = Main.panel.statusArea[ext.uuid];
        console.log(`[probe] after player quit visible=${ind4.visible} text="${ind4._marquee.text}" controls=${ind4._controls.visible}`);
        await Main.extensionManager.disableExtension(ext.uuid);
        await wait(300);
        console.log(`[probe] disabled, statusArea entry=${!!Main.panel.statusArea[ext.uuid]}`);
        console.log('[probe] DONE');
    }
}
