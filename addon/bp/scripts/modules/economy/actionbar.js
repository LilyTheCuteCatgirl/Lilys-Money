import { system, world } from "@minecraft/server";
import { CONFIG } from "../../config.js";
import { getDisplayOptions, hasCompactMoney, hasMoneyActionbar } from "../players/preferences.js";
import { formatDisplayMoney } from "./formatting.js";

// The vanilla actionbar fades, so refresh only while someone has opted in.
const active = new Map();
const refreshTicks = 40;
let interval;

function forget(id) {
    active.delete(id);
    if (!active.size && interval !== undefined) {
        system.clearRun(interval);
        interval = undefined;
    }
}

function show(session, dollars, cents) {
    const { player, options, compact } = session;
    try {
        const identity = player.scoreboardIdentity;
        if (!identity || !dollars || !cents) return;

        const total = (dollars.getScore(identity) ?? 0) * 100 + (cents.getScore(identity) ?? 0);
        player.onScreenDisplay.setActionBar(`§d§lMoney: §r§e${formatDisplayMoney(total, options, compact)}`);
        session.warned = false;
    } catch (error) {
        if (!session.warned) console.warn(`[Money actionbar] ${error}`);
        session.warned = true;
    }
}

function refresh() {
    const dollars = world.scoreboard.getObjective(CONFIG.MONEY_DOLLAR_OBJECTIVE);
    const cents = world.scoreboard.getObjective(CONFIG.MONEY_CENT_OBJECTIVE);

    for (const [id, session] of active) {
        if (session.player.isValid === false) forget(id);
        else show(session, dollars, cents);
    }
}

export function syncMoneyActionbar(player, options, tags = player) {
    const id = player.id;
    if (!hasMoneyActionbar(tags) || player.isValid === false) {
        // Stop sending instead of clearing another add-on's actionbar message.
        forget(id);

        return;
    }

    const previous = active.get(id);
    options ??= getDisplayOptions(player);
    const compact = hasCompactMoney(tags);
    if (previous && previous.compact === compact && previous.options === options) {
        previous.player = player;

        return;
    }

    const session = { player, options, compact, warned: previous?.warned };
    active.set(id, session);
    if (!previous || previous.compact !== compact || JSON.stringify(previous.options) !== JSON.stringify(options))
        show(
            session,
            world.scoreboard.getObjective(CONFIG.MONEY_DOLLAR_OBJECTIVE),
            world.scoreboard.getObjective(CONFIG.MONEY_CENT_OBJECTIVE),
        );
    if (interval === undefined) interval = system.runInterval(refresh, refreshTicks);
}

world.afterEvents.playerLeave.subscribe(({ playerId }) => forget(playerId));
world.afterEvents.playerSpawn.subscribe(({ player }) => {
    forget(player.id);
    syncMoneyActionbar(player);
});
