import { Player, system, world } from "@minecraft/server";
import { autoSellPreferences, saveAutoSellPreferences, registerAutoSellPreferenceCleanup } from "./preferences.js";
import { serverOptions } from "../settings/server.js";
import { loadAutoSellOffers } from "../shop/storage.js";
import { inspectInventory, matchesPlain, movePlain, plainProbe } from "../order/items.js";
import { ensureMoneyObjectives } from "../economy/balance.js";
import { changeTradeBalance, runTrade } from "../economy/trade.js";
import { clampTotalCents, formatCents } from "../economy/formatting.js";
import { niceIdName } from "../items/identifiers.js";
import { recordHudChange } from "../hud/manager.js";
import { logMoneyEvent } from "../logging/moneylogging.js";
import { sendChat } from "../chat.js";

let available = false;
const logs = new Map();
let logScheduled = false;

export function autoSellAvailable() {
    return available;
}

export function autoSellServerEnabled() {
    const settings = serverOptions();

    return settings.autosell && settings.shop && settings.sell;
}

export function autoSellOffer(id) {
    return loadAutoSellOffers().get(id);
}

export function setAutoSellItem(player, id, action) {
    const prefs = autoSellPreferences(player);
    const wasEnabled = prefs.items.has(id);
    const enabled = action === "on" || (action === undefined && !wasEnabled);
    // Always permit turning off unavailable/removed items.
    if (enabled && (!available || !autoSellServerEnabled())) return "§cAuto Sell is unavailable or disabled.";
    if (enabled && (!autoSellOffer(id) || !plainProbe(id))) return "§cThis item has no supported Shop selling offer.";

    const items = new Set(prefs.items);
    if (enabled) items.add(id);
    else items.delete(id);
    saveAutoSellPreferences(player, prefs.paused, items);

    let sold;
    // Only the actual off -> on transition triggers the initial sale. Repeated explicit
    // "on" commands, disabling, and changing a paused list never sell inventory.
    if (enabled && !wasEnabled && !prefs.paused) {
        try {
            sold = sellMatchingInventory(player, id);
        } catch (error) {
            console.warn(`[LilyMoney Auto Sell] Initial sale failed: ${error}\n${error?.stack ?? ""}`);
        }
    }

    return (
        `§e${niceIdName(id)}§r: Auto Sell ${enabled ? "§aenabled" : "§cdisabled"}${enabled && prefs.paused ? "§r (paused)" : ""}§r.` +
        (sold ? ` §aSold ${sold.amount} for ${formatCents(sold.pay)}.§r` : "")
    );
}

// Count only the enabled type's ordinary stacks in the current inventory, on demand.
function quoteInventory(player, id) {
    if (!available || !autoSellServerEnabled()) return;

    const prefs = autoSellPreferences(player);
    if (prefs.paused || !prefs.items.has(id)) return;

    const offer = autoSellOffer(id);
    const limit = serverOptions().maxItems;
    if (!offer || !Number.isSafeInteger(limit) || limit <= 0) return;

    const { count } = inspectInventory(player, id, { items: limit });
    const amount = Math.min(count, limit);
    const pay = offer.sell * amount;
    if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(pay) || pay <= 0) return;

    return { amount, pay, id };
}

function sellMatchingInventory(player, id) {
    const sale = quoteInventory(player, id);
    if (sale && commitSale(player, sale)) return sale;
}

// One event-triggered flush for all active sellers; no repeating background task.
function queueLog(player, sale, next) {
    const key = `${player.id}:${sale.id}`;
    const existing = logs.get(key);
    if (existing) {
        existing.quantity += sale.amount;
        existing.amountCents += sale.pay;
        existing.balanceAfter = next;
    } else {
        logs.set(key, {
            player: { identityId: player.scoreboardIdentity?.id, name: player.name },
            itemId: sale.id,
            itemName: niceIdName(sale.id),
            quantity: sale.amount,
            amountCents: sale.pay,
            balanceAfter: next,
        });
    }
    if (!logScheduled) {
        logScheduled = true;
        system.runTimeout(flushAutoSellLogs, 40);
    }
}

function flushAutoSellLogs() {
    logScheduled = false;
    const entries = [...logs.values()];
    logs.clear();
    for (const entry of entries) logMoneyEvent("AUTO_SELL", entry);
}

// Settle the verified inventory quantity synchronously with the existing trade rollback.
function commitSale(player, sale) {
    if (player.isValid === false || !player.scoreboardIdentity) return false;

    const { dollarsObj, centsObj } = ensureMoneyObjectives();
    if (!dollarsObj || !centsObj) return false;

    const identity = player.scoreboardIdentity;
    const before = (dollarsObj.getScore(identity) ?? 0) * 100 + (centsObj.getScore(identity) ?? 0);
    if (before + sale.pay !== clampTotalCents(before + sale.pay)) return false;

    let next;
    const ok = runTrade((undo) => {
        // Only remove the counted number of plain matching items. Missing items or a failed
        // inventory/scoreboard write roll back the completed writes, so there is no free payout.
        movePlain(player, sale.id, sale.amount, false, undo);
        next = changeTradeBalance(dollarsObj, centsObj, identity, sale.pay, undo);
    });
    if (!ok) return false;
    try {
        queueLog(player, sale, next);
    } catch (error) {
        console.warn(`[LilyMoney Auto Sell] Sale committed, log failed: ${error}`);
    }
    try {
        recordHudChange(player, before, next, `Shop: auto sold ${niceIdName(sale.id)}`, `autosell:${sale.id}`, sale.amount);
    } catch (error) {
        console.warn(`[LilyMoney Auto Sell] Sale committed, notification failed: ${error}`);
    }

    return true;
}

function pickupPlayer(entity) {
    if (entity instanceof Player) return entity;
    // The event declares Entity, not Player. Resolve a generic player wrapper if necessary.
    if (entity?.typeId !== "minecraft:player") return;

    const id = entity.id;
    try {
        const player = world.getEntity?.(id);
        if (player instanceof Player && player.id === id && player.isValid !== false) return player;
    } catch {}

    return world.getAllPlayers().find((player) => player.id === id);
}

// The native pickup binding is documented as ItemStack[], but on some runtimes its
// returned collection need not implement Symbol.iterator. Normalize it by indexed reads
// first. These stacks identify which item types were actually picked up.
function pickupStacks(value) {
    const isStack = (stack) => stack && typeof stack.typeId === "string" && Number.isSafeInteger(stack.amount) && stack.amount > 0;
    const validLength = (length) => Number.isSafeInteger(length) && length >= 0 && length <= 256;
    const result = [];
    function add(stack) {
        if (!isStack(stack)) throw new Error("Pickup collection contains an invalid item stack.");
        result.push(stack);
    }
    function readIndexed(length) {
        for (let i = 0; i < length; i++) {
            add(value[i] ?? (typeof value.get === "function" ? value.get(i) : undefined));
        }
    }

    if (isStack(value)) return [value]; // Some native bindings expose a single stack directly.
    if (value && typeof value === "object") {
        if (validLength(value.length)) {
            readIndexed(value.length);

            return result;
        }
        if (validLength(value.size) && typeof value.get === "function") {
            readIndexed(value.size);

            return result;
        }

        // A native dictionary can expose numeric properties without an array length.
        const keys = Object.getOwnPropertyNames(value);
        const indexes = keys
            .filter((key) => /^(0|[1-9]\d*)$/.test(key))
            .map(Number)
            .sort((a, b) => a - b);
        if (indexes.length && validLength(indexes.length) && indexes.every((index, i) => index === i)) {
            readIndexed(indexes.length);

            return result;
        }
        // Only use the iterator if the binding actually provides one.
        if (typeof value[Symbol.iterator] === "function") {
            for (const stack of value) {
                if (result.length >= 256) throw new Error("Pickup collection is too large.");
                add(stack);
            }

            return result;
        }
        throw new Error(
            `Unsupported pickup payload (keys: ${keys.slice(0, 12).join(", ") || "none"}, length: ${String(value.length)}, size: ${String(value.size)})`,
        );
    }

    throw new Error(`Unsupported pickup payload (${typeof value}).`);
}

export function handleAutoSellPickup(event) {
    let stage = "resolve player";
    try {
        const player = pickupPlayer(event.entity);
        if (!player || player.isValid === false || !autoSellServerEnabled()) return;

        stage = "read preferences";
        const prefs = autoSellPreferences(player);
        if (prefs.paused || !prefs.items.size) return;
        // A successful ordinary pickup triggers one inventory-based sale per matching enabled type.
        // Never sweep unrelated item types or react to inventory changes caused by Shop/Order/AH.
        stage = "decode pickup stacks";
        const stacks = pickupStacks(event.items);
        const ids = new Set();

        for (let i = 0; i < stacks.length; i++) {
            stage = "validate pickup";
            const stack = stacks[i];
            const id = stack.typeId;
            if (prefs.items.has(id) && !ids.has(id) && autoSellOffer(id) && matchesPlain(stack, plainProbe(id))) ids.add(id);
        }
        // A pickup event may report more than one stack of the same type; settle that type once.
        for (const id of ids) {
            stage = "settle sale";
            sellMatchingInventory(player, id);
        }
    } catch (error) {
        console.warn(`[LilyMoney Auto Sell] Pickup not sold (${stage}): ${error}\n${error?.stack ?? ""}`);
    }
}

export function registerAutoSell() {
    if (available) return;
    registerAutoSellPreferenceCleanup();
    // Stable minor APIs are additive. Keep the 2.1.0 manifest; older engines simply lack this event.
    // Subscribe to exactly one pickup signal to avoid paying twice.
    try {
        const signal = world.afterEvents.entityItemPickup;
        if (!signal) return;
        signal.subscribe(handleAutoSellPickup);
        available = true;
    } catch (error) {
        console.warn(`[LilyMoney Auto Sell] Pickup event unavailable: ${error}`);
    }
}

export function autoSellPriceLabel(id) {
    const offer = autoSellOffer(id);

    return offer ? `${formatCents(offer.sell)}/item` : "Unavailable";
}

export function reportAutoSellItem(player, id, action) {
    sendChat(player, setAutoSellItem(player, id, action));
}
