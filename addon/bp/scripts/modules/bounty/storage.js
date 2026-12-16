import { world } from "@minecraft/server";
import { clampTotalCents } from "../economy/formatting.js";

// One bounded property per wanted player: a kill never loads unrelated bounties.
const prefix = "lilymoney:bounty_v1:";
export const MAX_CONTRIBUTORS = 100;
export const validId = (id) => typeof id === "string" && /^-?\d{1,20}$/.test(id);
export const validAmount = (n) => Number.isSafeInteger(n) && n > 0 && n === clampTotalCents(n);
const validName = (name) => typeof name === "string" && name.length > 0 && name.length <= 100;

export function playerReference(player) {
    const identity = player.scoreboardIdentity;
    if (!identity || identity.isValid === false) return;

    const id = String(identity.id);
    if (validId(id) && validName(player.name)) return { identityId: id, name: player.name };
}

function key(id) {
    if (!validId(id)) throw new Error("Invalid bounty identity.");

    return prefix + id;
}

function decode(raw, id) {
    if (raw === undefined) return;
    if (typeof raw !== "string") throw new Error("Invalid bounty property.");

    const record = JSON.parse(raw);
    if (
        record?.v !== 1 ||
        record.identityId !== id ||
        !Number.isSafeInteger(record.revision) ||
        record.revision <= 0 ||
        !validName(record.name) ||
        !validAmount(record.total) ||
        !Array.isArray(record.contributions) ||
        record.contributions.length < 1 ||
        record.contributions.length > MAX_CONTRIBUTORS
    )
        throw new Error("Invalid saved bounty.");

    const seen = new Set();
    let total = 0;

    for (const contribution of record.contributions) {
        if (
            !validId(contribution?.identityId) ||
            seen.has(contribution.identityId) ||
            !validName(contribution.name) ||
            !validAmount(contribution.amount)
        )
            throw new Error("Invalid saved contribution.");
        seen.add(contribution.identityId);
        total += contribution.amount;
    }
    if (total !== record.total) throw new Error("Bounty total does not match contributions.");

    return record;
}

export function readBounty(id) {
    return decode(world.getDynamicProperty(key(id)), id);
}

export function listBounties() {
    const rows = [];
    let unreadable = 0;

    for (const property of world.getDynamicPropertyIds()) {
        if (!property.startsWith(prefix)) continue;
        try {
            const record = readBounty(property.slice(prefix.length));
            if (record) rows.push(record);
        } catch (error) {
            unreadable++;
            console.warn(`[LilyMoney bounty] Unreadable ${property}: ${error}`);
        }
    }
    rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name) || a.identityId.localeCompare(b.identityId));

    return { rows, unreadable };
}

export function writeBounty(id, record, onRollback) {
    const property = key(id);
    const before = world.getDynamicProperty(property);
    const after = record === undefined ? undefined : JSON.stringify(record);
    if (after !== undefined) {
        decode(after, id);
        // Conservative UTF-8 upper bound, comfortably below Bedrock's string limit.
        if (after.length * 3 > 30000) throw new Error("Bounty record is too large.");
    }
    onRollback(() => {
        if (world.getDynamicProperty(property) === before) return;
        world.setDynamicProperty(property, before);
        if (world.getDynamicProperty(property) !== before) throw new Error("Bounty storage rollback verification failed.");
    });
    world.setDynamicProperty(property, after);
    if (world.getDynamicProperty(property) !== after) throw new Error("Bounty storage verification failed.");
}
