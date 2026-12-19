import { syncMoneyHud } from "../hud/manager.js";
import { syncMoneyActionbar } from "./actionbar.js";
import { world, DisplaySlotId } from "@minecraft/server";
import { getDisplayOptions } from "../players/preferences.js";
import { CONFIG } from "../../config.js";
import { serverOptions } from "../settings/server.js";

export function clearLegacyMoneyDisplaySlots() {
    syncMoneyScoreboards();
}

export function syncMoneyScoreboards(players) {
    const board = world.scoreboard;
    const options = serverOptions();
    const displays = [];

    for (const [slot, enabled, id] of [
        [DisplaySlotId.Sidebar, options.sidebar, CONFIG.MONEY_DISPLAY_OBJECTIVE],
        [DisplaySlotId.BelowName, options.belowname, CONFIG.MONEY_BELOWNAME_OBJECTIVE],
    ]) {
        let displayed = board.getObjectiveAtDisplaySlot(slot)?.objective;
        // Older releases used the sidebar objective below names too.
        if (slot === DisplaySlotId.BelowName && displayed?.id === CONFIG.MONEY_DISPLAY_OBJECTIVE) {
            board.clearObjectiveAtDisplaySlot(slot);
            displayed = undefined;
        }
        if (!enabled) {
            if (displayed?.id === id) board.clearObjectiveAtDisplaySlot(slot);
            continue;
        }
        if (displayed && displayed.id !== id) continue;
        displays.push({ slot, id, displayed });
    }
    if (!displays.length) return;

    const dollars = board.getObjective(CONFIG.MONEY_DOLLAR_OBJECTIVE);
    const cents = board.getObjective(CONFIG.MONEY_CENT_OBJECTIVE);
    if (!dollars || !cents) return;

    const online = new Map();

    for (const player of players ?? world.getAllPlayers()) {
        const identity = player.scoreboardIdentity;
        if (!identity) continue;

        const whole = Math.trunc(((dollars.getScore(identity) ?? 0) * 100 + (cents.getScore(identity) ?? 0)) / 100);
        online.set(identity.id, { identity, whole });
    }

    for (const { slot, id, displayed } of displays) {
        const objective = displayed ?? board.getObjective(id) ?? board.addObjective(id, CONFIG.MONEY_DISPLAY_OBJECTIVE_NAME);

        for (const { identity, whole } of online.values()) {
            if (objective.getScore(identity) !== whole) objective.setScore(identity, whole);
        }
        for (const identity of objective.getParticipants()) {
            if (!online.has(identity.id)) objective.removeParticipant(identity);
        }
        if (!displayed) board.setObjectiveAtDisplaySlot(slot, { objective });
    }
}

export function tickMoneyDisplay() {
    const players = world.getAllPlayers();

    for (const player of players) {
        const options = getDisplayOptions(player);
        syncMoneyHud(player, options);
        syncMoneyActionbar(player, options);
    }
    syncMoneyScoreboards(players);
}
