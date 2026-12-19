import { Player, system, world } from "@minecraft/server";
import { serverOptions } from "../settings/server.js";
import { ensureMoneyObjectives } from "../economy/balance.js";
import { formatCents } from "../economy/formatting.js";
import { changeTradeBalance, runTrade } from "../economy/trade.js";
import { recordHudChange } from "../hud/manager.js";
import { playMoneySound } from "../players/preferences.js";
import { logMoneyEvent, getMoneyLoggingEnabled } from "../logging/moneylogging.js";
import { niceIdName } from "../items/identifiers.js";
import { sendChat } from "../chat.js";
import { TICKS_PER_DAY } from "../auction/clock.js";
import { MAX_QUANTITY, validMoney, readOrder, writeOrder, listOrders, nextOrderId, orderNow, advanceOrderClock } from "./storage.js";
import { plainProbe, inspectInventory, movePlain } from "./items.js";

const recoveryKey = "lilymoney:order_recovery_required";
let blocked = false;
const fail = (error) => ({ ok: false, error });
const locked = () => blocked || world.getDynamicProperty(recoveryKey) !== undefined;
const recoveryError = () => fail("Order transactions are paused after a rollback failure. Contact an admin.");
const quantityValid = (n, max = MAX_QUANTITY) => Number.isSafeInteger(n) && n > 0 && n <= max;
const ready = (p) => p instanceof Player && p.isValid !== false && !!p.scoreboardIdentity && p.scoreboardIdentity.isValid !== false;
export const ownsOrder = (p, r) => String(p?.scoreboardIdentity?.id ?? "") === r.ownerId;
export const isActive = (r, now = orderNow()) => r.status === "active" && now < r.expires;
const ownerRef = (r) => ({ identityId: r.ownerId, name: r.ownerName });
const same = (a, b) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);

function safeEffect(fn) {
    try {
        fn();
    } catch (error) {
        console.warn(`[LilyMoney orders] Post-transaction effect failed: ${error}`);
    }
}
function block(error) {
    blocked = true;
    try {
        world.setDynamicProperty(recoveryKey, true);
    } catch (e) {
        console.warn(`[LilyMoney orders] Recovery lock write failed: ${e}`);
    }
    console.warn(`[LilyMoney orders] Recovery required: ${error}`);
}
function settle(commit) {
    return runTrade((undo) =>
        commit((action) =>
            undo(() => {
                try {
                    action();
                } catch (error) {
                    block(error);
                    throw error;
                }
            }),
        ),
    );
}
function wallet(dollars, cents, identity, delta, undo) {
    if (!identity || identity.isValid === false) throw new Error("Missing order account.");
    for (const objective of [dollars, cents]) {
        const before = objective.getScore(identity);
        undo(() => {
            if (objective.getScore(identity) === before) return;
            if (before === undefined) objective.removeParticipant(identity);
            else objective.setScore(identity, before);
            if (objective.getScore(identity) !== before) throw new Error("Order wallet rollback failed.");
        });
    }
    const after = changeTradeBalance(dollars, cents, identity, delta, () => {});
    if ((dollars.getScore(identity) ?? 0) * 100 + (cents.getScore(identity) ?? 0) !== after) throw new Error("Order wallet write failed.");

    return after;
}
function saveNext(r, undo) {
    r.revision++;
    // Never discard delivered items or money waiting for recovery.
    writeOrder(r.id, r.status !== "active" && !r.escrow && r.delivered === r.collected ? undefined : r, undo);
}
function receipt(type, actor, r, quantity, amount, balanceAfter, player) {
    safeEffect(() => {
        if (
            !logMoneyEvent(type, {
                actor,
                target: ownerRef(r),
                itemId: r.itemId,
                orderId: r.id,
                quantity,
                amountCents: amount,
                balanceAfter,
                escrowAfter: r.escrow,
                player,
            }) &&
            getMoneyLoggingEnabled()
        )
            console.warn(`[LilyMoney orders] Settled ${type} on order ${r.id}; history unavailable.`);
    });
    if (player && amount) {
        const delta = type === "ORDER_CREATE" ? -amount : amount;
        safeEffect(() => recordHudChange(player, balanceAfter - delta, balanceAfter, `Order: ${niceIdName(r.itemId)}`));
        safeEffect(() => playMoneySound(player, delta < 0 ? "spend" : "receive"));
    }
}
function balanceText(balance) {
    return `§a. New balance: §e${formatCents(balance)}§a.`;
}
function accounts() {
    const { dollarsObj: dollars, centsObj: cents } = ensureMoneyObjectives();

    return dollars && cents ? { dollars, cents } : undefined;
}
function balanceOf(a, identity) {
    return (a.dollars.getScore(identity) ?? 0) * 100 + (a.cents.getScore(identity) ?? 0);
}
function transactionFailed() {
    return locked() ? recoveryError() : fail("Order transaction failed. Check balances, inventory and the Content Log.");
}

export function createOrder(player, itemId, quantity, price) {
    if (locked()) return recoveryError();

    const opts = serverOptions();
    if (!opts.orders) return fail("Orders are disabled.");
    if (!ready(player) || !plainProbe(itemId)) return fail("This item is unavailable for orders.");
    if (
        !quantityValid(quantity, Math.min(MAX_QUANTITY, opts.orderQuantity)) ||
        !validMoney(price) ||
        price < opts.orderMinimum ||
        !validMoney(quantity * price)
    )
        return fail(`Invalid quantity or price. Minimum unit price: §e${formatCents(opts.orderMinimum)}§c.`);

    const ownerId = String(player.scoreboardIdentity.id);
    const { rows } = listOrders();
    const now = orderNow();
    let own = 0;
    let active = 0;

    for (const r of rows) {
        if (r.ownerId !== ownerId) continue;
        own++;
        if (isActive(r, now)) active++;
    }
    if (active >= opts.orderActive) return fail("You have reached the active order limit.");
    if (own >= 100 + opts.orderActive) return fail("Collect or recover your older orders before creating more.");

    const a = accounts();
    if (!a) return fail("Balances unavailable.");

    const cost = quantity * price;
    const before = balanceOf(a, player.scoreboardIdentity);
    if (before < cost) return fail(`Not enough money. Balance: §e${formatCents(before)}§c, needed: §e${formatCents(cost)}§c.`);

    const r = {
        v: 1,
        id: nextOrderId(),
        revision: 1,
        ownerId,
        ownerName: player.name,
        itemId,
        quantity,
        price,
        delivered: 0,
        collected: 0,
        escrow: cost,
        created: now,
        expires: now + opts.orderDays * TICKS_PER_DAY,
        status: "active",
    };
    let after;
    if (
        !settle((undo) => {
            after = wallet(a.dollars, a.cents, player.scoreboardIdentity, -cost, undo);
            writeOrder(r.id, r, undo);
        })
    )
        return transactionFailed();
    receipt("ORDER_CREATE", player, r, quantity, cost, after, player);
    safeEffect(() =>
        sendChat(player, `§aOrdered §e${quantity}§a x §f${niceIdName(itemId)}§a. Reserved §e${formatCents(cost)}${balanceText(after)}`),
    );

    return { ok: true, id: r.id };
}
export function fulfillOrder(player, snapshot, quantity) {
    if (locked()) return recoveryError();
    if (!serverOptions().orders) return fail("Orders are disabled.");

    const r = readOrder(snapshot.id);
    if (!same(r, snapshot) || !isActive(r)) return fail("This order changed. Reopen it to review the current quantity.");
    if (!ready(player) || ownsOrder(player, r)) return fail("You cannot fulfil your own order.");
    if (!quantityValid(quantity, r.quantity - r.delivered) || inspectInventory(player, r.itemId, { items: quantity }).count < quantity)
        return fail("Not enough matching plain items, or the inventory changed.");

    const a = accounts();
    if (!a) return fail("Balances unavailable.");

    const payout = quantity * r.price;
    let after;
    if (
        !settle((undo) => {
            movePlain(player, r.itemId, quantity, false, undo);
            after = wallet(a.dollars, a.cents, player.scoreboardIdentity, payout, undo);
            r.delivered += quantity;
            r.escrow -= payout;
            if (r.delivered === r.quantity) r.status = "completed";
            saveNext(r, undo);
        })
    )
        return transactionFailed();
    receipt("ORDER_FULFILL", player, r, quantity, payout, after, player);
    safeEffect(() =>
        sendChat(player, `§aDelivered §e${quantity}§a x §f${niceIdName(r.itemId)}§a for §e${formatCents(payout)}${balanceText(after)}`),
    );
    safeEffect(() => {
        const owner = world.getAllPlayers().find((p) => ownsOrder(p, r));
        if (owner)
            sendChat(
                owner,
                `§f${player.name} §adelivered §e${quantity}§a x §f${niceIdName(r.itemId)}§a. Collect items in §e/order§a > My Orders.`,
            );
    });

    return { ok: true };
}
export function collectOrder(player, snapshot, quantity) {
    if (locked()) return recoveryError();

    const r = readOrder(snapshot.id);
    if (!same(r, snapshot)) return fail("This order changed. Reopen the menu.");
    if (!ready(player) || !ownsOrder(player, r)) return fail("This is not your order.");
    if (!quantityValid(quantity, r.delivered - r.collected) || inspectInventory(player, r.itemId, { space: quantity }).capacity < quantity)
        return fail("Not enough inventory space, or the order changed.");
    if (
        !settle((undo) => {
            movePlain(player, r.itemId, quantity, true, undo);
            r.collected += quantity;
            saveNext(r, undo);
        })
    )
        return transactionFailed();
    safeEffect(() => sendChat(player, `§aCollected §e${quantity}§a x §f${niceIdName(r.itemId)}§a.`));

    return { ok: true };
}
function refund(r, identity, player, status) {
    const amount = r.escrow;
    const remaining = r.quantity - r.delivered;
    if (!amount) return fail("No money to refund.");

    const a = accounts();
    if (!a || !identity) return fail("Account unavailable. Reserved money is retained.");
    if (balanceOf(a, identity) + amount > 214748364799) return fail("Refund would exceed your balance limit. Reserved money is retained.");

    let after;
    if (
        !settle((undo) => {
            after = wallet(a.dollars, a.cents, identity, amount, undo);
            r.status = status;
            r.escrow = 0;
            saveNext(r, undo);
        })
    )
        return transactionFailed();
    receipt("ORDER_REFUND", ownerRef(r), r, remaining, amount, after, player);
    if (player) safeEffect(() => sendChat(player, `§aOrder refund: §e${formatCents(amount)}${balanceText(after)}`));

    return { ok: true };
}
export function cancelOrder(player, snapshot) {
    if (locked()) return recoveryError();

    const r = readOrder(snapshot.id);
    if (!same(r, snapshot)) return fail("This order changed. Reopen the menu.");
    if (!ready(player) || !ownsOrder(player, r)) return fail("This is not your order.");
    if (!r.escrow || !["active", "expired"].includes(r.status)) return fail("This order has no refundable money.");

    return refund(r, player.scoreboardIdentity, player, isActive(r) ? "cancelled" : "expired");
}

// Called from the existing hourly auction timer, including when auction trading is disabled.
// Failed offline refunds retain escrow and remain manually recoverable; no item or money expiry/deletion.
let expiryInProgress = false;
const EXPIRY_BATCH = 10;
export function tickOrders(ticks) {
    const { rows } = listOrders();
    if (!rows.some((r) => r.status === "active" || r.escrow)) return;
    advanceOrderClock(ticks);
    if (locked() || expiryInProgress) return;

    const now = orderNow();
    const due = rows.filter((r) => r.escrow && !isActive(r, now));
    if (!due.length) return;

    const a = accounts();
    if (!a) return;

    const needed = new Set(due.map((r) => r.ownerId));
    const identities = new Map();
    function onlinePlayers() {
        const players = new Map();

        for (const player of world.getAllPlayers()) {
            if (!ready(player)) continue;

            const id = String(player.scoreboardIdentity.id);
            if (needed.has(id)) players.set(id, player);
        }

        return players;
    }

    const initial = onlinePlayers();

    for (const [id, player] of initial) identities.set(id, player.scoreboardIdentity);
    for (const objective of [a.dollars, a.cents]) {
        if (identities.size === needed.size) break;
        for (const identity of objective.getParticipants()) {
            const id = String(identity.id);
            if (needed.has(id) && !identities.has(id)) identities.set(id, identity);
        }
    }
    let index = 0;
    expiryInProgress = true;
    function batch(online) {
        try {
            online ??= onlinePlayers();
            const end = Math.min(index + EXPIRY_BATCH, due.length);

            for (; index < end && !locked(); index++) {
                const id = due[index].id;
                try {
                    const r = readOrder(id);
                    // A player may have collected or recovered an expired order while this batch was queued.
                    if (!r?.escrow || isActive(r)) continue;
                    if (r.status === "active") {
                        r.status = "expired";
                        if (!settle((undo) => saveNext(r, undo))) continue;
                    }

                    const player = online.get(r.ownerId);
                    const identity = player?.scoreboardIdentity ?? identities.get(r.ownerId);
                    if (!identity || !validMoney(r.escrow) || balanceOf(a, identity) + r.escrow > 214748364799) continue;
                    refund(r, identity, player, "expired");
                } catch (error) {
                    console.warn(`[LilyMoney orders] Expiry retained ${id}: ${error}`);
                }
            }
            if (index < due.length && !locked()) {
                system.run(batch);

                return;
            }
        } catch (error) {
            console.warn(`[LilyMoney orders] Expiry batch stopped: ${error}`);
        }
        expiryInProgress = false;
    }
    batch(initial);
}
