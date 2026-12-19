import { world } from "@minecraft/server";

const KEY = "lilymoney:autosell_v1";
const cache = new Map();

export function autoSellPreferences(player) {
    if (!cache.has(player.id)) {
        const raw = player.getDynamicProperty(KEY);
        const data = raw === undefined ? { paused: false, items: [] } : JSON.parse(raw);
        if (
            typeof data.paused !== "boolean" ||
            !Array.isArray(data.items) ||
            data.items.some((id) => typeof id !== "string" || !/^minecraft:[a-z0-9_]+$/.test(id))
        )
            throw new Error("Auto Sell preferences are invalid.");
        cache.set(player.id, { paused: data.paused, items: new Set(data.items) });
    }

    return cache.get(player.id);
}

export function saveAutoSellPreferences(player, paused, items) {
    const raw = JSON.stringify({ paused, items: [...items].sort() });
    if (raw.length > 32767) throw new Error("Too many Auto Sell items.");
    player.setDynamicProperty(KEY, raw);
    cache.set(player.id, { paused, items: new Set(items) });
}

export function forgetAutoSellPreferences(id) {
    cache.delete(id);
}

export function registerAutoSellPreferenceCleanup() {
    world.afterEvents.playerLeave.subscribe(({ playerId }) => forgetAutoSellPreferences(playerId));
}
