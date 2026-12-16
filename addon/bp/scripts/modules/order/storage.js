import { world } from "@minecraft/server";
import { clampTotalCents } from "../economy/formatting.js";

const prefix = "lilymoney:order_v1:";
const sequenceKey = "lilymoney:order_next_id";
const clockKey = "lilymoney:order_clock_ticks";
export const MAX_QUANTITY = 1000000;
export const PAGE_SIZE = 20;
const validId = (id) => typeof id === "string" && /^\d{1,20}$/.test(id);
const int = (n, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max;
export function validMoney(n) {
    return int(n, 1) && clampTotalCents(n) === n;
}

function key(id) {
    if (!validId(id)) throw new Error("Invalid order ID.");

    return prefix + id;
}

function decode(raw, id) {
    if (raw === undefined) return;
    if (typeof raw !== "string") throw new Error("Invalid order property.");

    const r = JSON.parse(raw);
    if (
        r?.v !== 1 ||
        r.id !== id ||
        !int(r.revision, 1) ||
        typeof r.ownerId !== "string" ||
        !/^-?\d{1,20}$/.test(r.ownerId) ||
        typeof r.ownerName !== "string" ||
        !r.ownerName.length ||
        r.ownerName.length > 100 ||
        typeof r.itemId !== "string" ||
        !/^minecraft:[a-z0-9_]+$/.test(r.itemId) ||
        r.itemId.length > 150 ||
        !int(r.quantity, 1, MAX_QUANTITY) ||
        !int(r.delivered, 0, r.quantity) ||
        !int(r.collected, 0, r.delivered) ||
        !validMoney(r.price) ||
        !validMoney(r.price * r.quantity) ||
        !int(r.created, 0) ||
        !int(r.expires, r.created + 1) ||
        !["active", "completed", "cancelled", "expired"].includes(r.status) ||
        !int(r.escrow, 0, r.price * r.quantity)
    )
        throw new Error("Invalid saved order.");

    const outstanding = (r.quantity - r.delivered) * r.price;
    if (
        (r.status === "active" && (!outstanding || r.escrow !== outstanding)) ||
        (r.status === "completed" && (outstanding || r.escrow)) ||
        (r.status === "cancelled" && r.escrow) ||
        (r.status === "expired" && r.escrow !== 0 && r.escrow !== outstanding)
    )
        throw new Error("Invalid order escrow.");

    return r;
}

export function readOrder(id) {
    return decode(world.getDynamicProperty(key(id)), id);
}

export function listOrders() {
    const rows = [];
    let unreadable = 0;

    for (const property of world.getDynamicPropertyIds()) {
        if (!property.startsWith(prefix)) continue;
        try {
            const row = readOrder(property.slice(prefix.length));
            if (row) rows.push(row);
        } catch (error) {
            unreadable++;
            console.warn(`[LilyMoney orders] Preserved unreadable ${property}: ${error}`);
        }
    }

    return { rows, unreadable };
}

export function nextOrderId() {
    const n = world.getDynamicProperty(sequenceKey) ?? 1;
    if (!int(n, 1, Number.MAX_SAFE_INTEGER - 1) || world.getDynamicProperty(key(String(n))) !== undefined)
        throw new Error("Invalid order sequence.");
    // Never reuse an ID even if the following transaction fails.
    world.setDynamicProperty(sequenceKey, n + 1);
    if (world.getDynamicProperty(sequenceKey) !== n + 1) throw new Error("Order sequence write failed.");

    return String(n);
}

export function writeOrder(id, record, undo) {
    const property = key(id);
    const before = world.getDynamicProperty(property);
    const after = record === undefined ? undefined : JSON.stringify(record);
    if (after !== undefined) decode(after, id);
    undo(() => {
        if (world.getDynamicProperty(property) === before) return;
        world.setDynamicProperty(property, before);
        if (world.getDynamicProperty(property) !== before) throw new Error("Order storage rollback failed.");
    });
    world.setDynamicProperty(property, after);
    if (world.getDynamicProperty(property) !== after) throw new Error("Order storage write failed.");
}

export function orderNow() {
    const ticks = world.getDynamicProperty(clockKey) ?? 0;
    if (!int(ticks, 0)) throw new Error("Invalid order clock.");

    return ticks;
}

export function advanceOrderClock(ticks) {
    const next = orderNow() + ticks;
    if (!int(ticks, 1) || !int(next, 0)) throw new Error("Invalid order clock advance.");
    world.setDynamicProperty(clockKey, next);
    if (world.getDynamicProperty(clockKey) !== next) throw new Error("Order clock write failed.");
}
