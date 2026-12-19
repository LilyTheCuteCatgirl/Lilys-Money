import { serverOptions } from "../settings/server.js";
import { system, world } from "@minecraft/server";
import { CONFIG } from "../../config.js";
import { getDisplayOptions, getHudPosition, HUD_POSITIONS, hasCompactMoney, hasMoneyHud } from "../players/preferences.js";
import { enqueueCard, observeBalance, newHudSession, updateHud } from "./session.js";

const sessions = new Map();
let interval;

// A transaction wakes only its own session. Otherwise sleep until the next
// animation frame, external-score poll or title heartbeat, whichever comes first.
const deadlines = new Map();
let nextWake = Infinity;

function unschedule(session) {
    const group = deadlines.get(session.due);
    if (!group) return;
    group.delete(session);
    if (!group.size) deadlines.delete(session.due);
}

function schedule(session, due) {
    if (session.due === due) return;
    if (session.due !== undefined) unschedule(session);
    session.due = due;
    let group = deadlines.get(due);
    if (!group) {
        group = new Set();
        deadlines.set(due, group);
    }
    group.add(session);
    nextWake = Math.min(nextWake, due);
}

function objectives() {
    return {
        dollars: world.scoreboard.getObjective(CONFIG.MONEY_DOLLAR_OBJECTIVE),
        cents: world.scoreboard.getObjective(CONFIG.MONEY_CENT_OBJECTIVE),
    };
}

// Share handles only within one synchronous pass. Scores are always read live.
function readBalance(player, batch) {
    const { dollars, cents } = batch ? (batch.scores ??= objectives()) : objectives();
    const identity = player.scoreboardIdentity;
    if (!identity || !dollars || !cents) return undefined;

    return (dollars.getScore(identity) ?? 0) * 100 + (cents.getScore(identity) ?? 0);
}

function pulse() {
    const tick = system.currentTick;
    if (tick < nextWake) return;
    nextWake = Infinity;
    const batch = {};

    // Include overdue groups after a skipped tick. Rescheduled work is always in the future.
    for (const [due, group] of deadlines) {
        if (due > tick) {
            nextWake = Math.min(nextWake, due);
            continue;
        }
        deadlines.delete(due);
        for (const session of group) {
            session.due = undefined;
            const { state, player, compact } = session;
            try {
                if (tick >= session.nextPoll || state.observed === undefined) {
                    session.nextPoll = tick + serverOptions().poll;
                    observeBalance(state, readBalance(player, batch), tick);
                }
                if (tick >= state.nextFrame || tick >= state.refreshAt || compact !== state.compact) {
                    updateHud(
                        state,
                        tick,
                        (title) => {
                            player.onScreenDisplay.setTitle(title, { fadeInDuration: 0, stayDuration: 1200, fadeOutDuration: 0 });
                        },
                        compact,
                    );
                    session.warned = false;
                }
            } catch (error) {
                if (!session.warned) console.warn(`[Money HUD] ${error}`);
                session.warned = true;
            }
            const next = Math.min(session.nextPoll, state.nextFrame, state.refreshAt);
            schedule(session, state.observed !== undefined && compact === state.compact && next > tick ? next : tick + 1);
        }
    }
}

function forget(id) {
    const session = sessions.get(id);
    if (!session) return;
    unschedule(session);
    sessions.delete(id);
    if (!sessions.size && interval !== undefined) {
        system.clearRun(interval);
        interval = undefined;
        nextWake = Infinity;
    }
}

export function syncMoneyHud(player, options = getDisplayOptions(player), batch, tags = player) {
    const id = player.id;
    let session = sessions.get(id);
    const wallet = hasMoneyHud(tags);
    if (wallet || options.notifications) {
        if (!session) {
            session = { player, state: newHudSession(), nextPoll: system.currentTick + serverOptions().poll };
            sessions.set(id, session);
            try {
                observeBalance(session.state, readBalance(player, batch), system.currentTick);
            } catch {
                // The next poll retries initialization.
            }
            if (interval === undefined) interval = system.runInterval(pulse, 1);
        }

        if (session.state.wallet !== wallet || session.state.options !== options) {
            const old = session.state.options;
            if (
                old &&
                ["notifications", "job", "shop", "auction", "payment", "bounty", "order", "admin", "other", "spending"].some(
                    (key) => old[key] !== options[key],
                )
            ) {
                // Account for external scoreboard changes under the filters that were active when they occurred.
                observeBalance(session.state, readBalance(player, batch), system.currentTick);
                const visible = (row) =>
                    options.notifications && options[row.group] !== false && (row.cents > 0 || options.spending) && !!row.group;
                session.state.rows = session.state.rows.filter(visible);
                session.state.waiting = session.state.waiting.filter(visible);
            }
            session.state.wallet = wallet;
            session.state.options = options;
            session.state.nextFrame = 0;
        }
        session.compact = hasCompactMoney(tags);
        const route = "BCDE"[HUD_POSITIONS.indexOf(getHudPosition(tags))];
        if (session.state.route !== route) {
            session.state.route = route;
            session.state.nextFrame = 0;
        }

        if (!session.state.nextFrame || session.compact !== session.state.compact) schedule(session, 0);

        return true;
    }
    if (session) {
        player.onScreenDisplay.setTitle("~LM3:R", { fadeInDuration: 0, stayDuration: 2, fadeOutDuration: 0 });
        forget(player.id);
    }

    return false;
}

// Reconcile external changes first, then advance to the committed balance before the next poll.
export function recordHudChange(player, before, after, description, key, itemQuantity) {
    const session = sessions.get(player.id);
    if (!session) return;

    const state = session.state;
    if (before !== undefined) observeBalance(state, before, system.currentTick);
    if (after === undefined) {
        state.observed = undefined;
        schedule(session, 0);

        return;
    }
    observeBalance(state, after, system.currentTick, before === undefined ? null : (description ?? null), key, itemQuantity);
    if (!state.nextFrame) schedule(session, 0);
}

// Pending auction receipts and two-party payments already settled their wallet balances.
export function notifyHudReceipt(player, delta, description) {
    const session = sessions.get(player.id);
    if (session && Number.isSafeInteger(delta) && delta !== 0) {
        enqueueCard(session.state, delta, description, system.currentTick);
        if (!session.state.nextFrame) schedule(session, 0);
    }
}

export function settleAuctionSeller(identityId, before, after) {
    for (const { player } of sessions.values()) {
        try {
            if (String(player.scoreboardIdentity?.id) === identityId) recordHudChange(player, before, after);
        } catch {}
    }
}

world.afterEvents.playerSpawn.subscribe(({ player }) => {
    const session = sessions.get(player.id);
    if (session) {
        session.player = player;
        session.state = newHudSession();
    }
    syncMoneyHud(player);
});
world.afterEvents.playerLeave.subscribe(({ playerId }) => forget(playerId));
