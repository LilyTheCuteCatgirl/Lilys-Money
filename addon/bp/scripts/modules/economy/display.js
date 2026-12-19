import { syncMoneyHud } from "../hud/manager.js";
import { syncMoneyActionbar } from "./actionbar.js";
import { world, DisplaySlotId } from "@minecraft/server";
import { getDisplayOptions } from "../players/preferences.js";
import { CONFIG } from "../../config.js";
import { serverOptions } from "../settings/server.js";

export function clearLegacyMoneyDisplaySlots() {
    syncMoneyScoreboards();
}

// These two display objectives contain only whole-dollar copies. Read each
// display once per refresh, including participants left over from disconnects.
// The underlying dollar and cent scores remain live, per-player reads.
function refreshDisplay(objective, online) {
    let scores;
    try {
        scores = objective.getScores?.();
    } catch {
        // Use the individual API if the bulk read is unavailable.
    }

    const offline = [];
    if (Array.isArray(scores)) {
        for (const { participant, score } of scores) {
            const entry = online.get(participant.id);
            if (entry) entry.shown = score;
            else offline.push(participant);
        }
    }

    for (const entry of online.values()) {
        const { identity, whole } = entry;
        if ((entry.shown ?? objective.getScore(identity)) !== whole) objective.setScore(identity, whole);
        entry.shown = undefined;
    }
    if (Array.isArray(scores)) {
        for (const identity of offline) objective.removeParticipant(identity);
    } else {
        for (const identity of objective.getParticipants()) {
            if (!online.has(identity.id)) objective.removeParticipant(identity);
        }
    }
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

        refreshDisplay(objective, online);
        if (!displayed) board.setObjectiveAtDisplaySlot(slot, { objective });
    }
}

// Re-read tags each refresh, including changes made by commands. A single
// snapshot serves HUD, corner, compact mode and actionbar checks for this pass.
function displayTags(player) {
    try {
        const tags = player.getTags?.();
        if (Array.isArray(tags) && tags.length) return { hasTag: (tag) => tags.includes(tag) };
    } catch {
        // Some player wrappers expose only the individual tag API.
    }

    return player;
}

export function tickMoneyDisplay() {
    const players = world.getAllPlayers();
    const batch = {};

    for (const player of players) {
        const options = getDisplayOptions(player);
        const tags = displayTags(player);
        syncMoneyHud(player, options, batch, tags);
        syncMoneyActionbar(player, options, tags);
    }
    syncMoneyScoreboards(players);
}
