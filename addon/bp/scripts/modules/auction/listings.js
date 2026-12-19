import { configuredInterval } from "../settings/timing.js";
import { serverOptions } from "../settings/server.js";
import { CONFIG } from "../../config.js";
import { isPotionItem, normalizeTemplate } from "../items/templates.js";
import { isShulkerBoxId, stripColors, niceIdName, searchTokens } from "../items/identifiers.js";
import { loadAh, saveAh, viewAh } from "./storage.js";
import { getAhNowTicks, AH_EXPIRED_COLLECT_TICKS, advanceAhClock } from "./clock.js";

export const AH_MAX_EXPIRED_PER_PLAYER = Math.max(1, Math.floor(Number(CONFIG.AH_MAX_EXPIRED_PER_PLAYER ?? 20)));

export function nextAuctionId(ah) {
    const n = Math.max(1, Math.floor(Number(ah.nextId ?? 1)));
    ah.nextId = n + 1;

    return String(n);
}

export function getPlayerIdentityId(player) {
    try {
        return String(player?.scoreboardIdentity?.id ?? "");
    } catch {
        return "";
    }
}

export function sameSeller(player, auction) {
    const pid = getPlayerIdentityId(player);

    return pid && pid === String(auction?.sellerIdentityId ?? "");
}

// Index the read-only snapshot on demand. A trade operates on a mutable
// draft instead and must count its own current listings directly.
const sellerIndexes = new WeakMap();

export function getPlayerAuctions(ah, player) {
    const id = getPlayerIdentityId(player);
    if (!id) return [];
    if (!Object.isFrozen(ah)) return ah.auctions.filter((a) => String(a.sellerIdentityId) === id);

    let sellers = sellerIndexes.get(ah);
    if (!sellers) {
        sellers = new Map();
        for (const auction of ah.auctions) {
            const seller = String(auction.sellerIdentityId);
            const listings = sellers.get(seller);
            if (listings) listings.push(auction);
            else sellers.set(seller, [auction]);
        }
        sellerIndexes.set(ah, sellers);
    }

    // My Items sorts this result in place.
    return sellers.get(id)?.slice() ?? [];
}

export function countActivePlayerAuctions(ah, player) {
    const id = getPlayerIdentityId(player);
    if (!id) return 0;

    let count = 0;

    for (const a of ah.auctions) {
        if (a.status === "active" && String(a.sellerIdentityId) === id) count++;
    }

    return count;
}

// Older potion and shulker box templates lack the data needed to return the original item. Keep those listings during cleanup.
export function retainedListing(a) {
    return isPotionItem(a.template?.typeId) || isShulkerBoxId(a.template?.typeId);
}

function enforceExpiredCaps(ah, sellers) {
    if (!sellers.size) return;

    const groups = new Map();

    for (const a of ah.auctions) {
        if (a.status !== "expired" || !sellers.has(a.sellerIdentityId) || retainedListing(a)) continue;

        let group = groups.get(a.sellerIdentityId);
        if (!group) {
            group = [];
            groups.set(a.sellerIdentityId, group);
        }
        group.push(a);
    }

    const remove = new Set();

    for (const group of groups.values()) {
        const excess = group.length - AH_MAX_EXPIRED_PER_PLAYER;
        if (excess <= 0) continue;
        group.sort((a, b) => a.expiresAt - b.expiresAt);
        for (let i = 0; i < excess; i++) remove.add(group[i]);
    }
    if (remove.size) ah.auctions = ah.auctions.filter((a) => !remove.has(a));
}

// A saved edit replaces the immutable snapshot. Only skip scans while that exact
// revision is current, and retry any due work until the store accepts the save.
const nextExpiry = new WeakMap();

export function processAhExpirations() {
    if (!serverOptions().auctions) return;

    const snapshot = viewAh();
    const now = getAhNowTicks();
    if (now < nextExpiry.get(snapshot)) return snapshot;

    let next = Infinity;

    for (const a of snapshot.auctions) {
        const active = a.status === "active";
        if (!active && retainedListing(a)) continue;

        const deadline = active ? a.expiresAt : a.collectUntil;
        if (deadline < next) next = deadline;
        if (now >= next) break;
    }
    if (now < next) {
        nextExpiry.set(snapshot, next);

        return snapshot;
    }

    const ah = loadAh();
    const touchedSellers = new Set();

    for (const a of ah.auctions) {
        if (a.status === "active" && now >= a.expiresAt) {
            a.status = "expired";
            a.collectUntil = now + (a.collectUntil > a.expiresAt ? a.collectUntil - a.expiresAt : AH_EXPIRED_COLLECT_TICKS);
            touchedSellers.add(a.sellerIdentityId);
        }
    }

    ah.auctions = ah.auctions.filter((a) => a.status !== "expired" || now < a.collectUntil || retainedListing(a));
    enforceExpiredCaps(ah, touchedSellers);
    saveAh(ah);
}

const searchText = new WeakMap();

function buildSearchText(auction) {
    const cached = searchText.get(auction);
    if (cached !== undefined) return cached;

    const t = normalizeTemplate(auction?.template);
    const id = String(t?.typeId ?? "").toLowerCase();
    const short = id.replace(/^minecraft:/, "");
    const spaced = short.replace(/[_:\-]+/g, " ");
    const name = stripColors(t?.nameTag || niceIdName(id)).toLowerCase();
    const seller = String(auction?.sellerName ?? "").toLowerCase();
    const lore = Array.isArray(t?.lore) ? stripColors(t.lore.join(" ")).toLowerCase() : "";
    const enchants = (t?.enchantments ?? [])
        .map((e) => `${e.id} ${niceIdName(e.id)}`)
        .join(" ")
        .toLowerCase();

    const text = `${id} ${short} ${spaced} ${name} ${seller} ${lore} ${enchants}`;
    if (Object.isFrozen(auction)) searchText.set(auction, text);

    return text;
}

// Cache only the three browse orders of immutable revisions. Never retain
// player query strings or an unbounded collection of search results.
const browseOrders = new WeakMap();

export function searchAuctions(query, ah = viewAh(), sort = serverOptions().sort) {
    const tokens = searchTokens(query);
    const direction = sort === "Cheapest" ? 1 : sort === "Most Expensive" ? -1 : 0;
    const sorted = browseOrders.get(ah)?.get(direction);
    if (sorted && !tokens.length) return sorted.slice();

    const matches = (sorted ?? ah.auctions).filter((a) => {
        if (a.status !== "active") return false;
        if (!tokens.length) return true;

        const text = buildSearchText(a);

        return tokens.every((token) => text.includes(token));
    });
    if (sorted) return matches;

    matches.sort((a, b) => direction * (a.price - b.price) || b.createdAt - a.createdAt);
    if (!tokens.length && Object.isFrozen(ah)) {
        let orders = browseOrders.get(ah);
        if (!orders) {
            orders = new Map();
            browseOrders.set(ah, orders);
        }
        orders.set(direction, matches.slice());
    }

    return matches;
}

const listingIndexes = new WeakMap();

export function findAuctionById(id) {
    const ah = viewAh();
    let listings = listingIndexes.get(ah);
    if (!listings) {
        listings = new Map();
        for (const a of ah.auctions) listings.set(a.id, a);
        listingIndexes.set(ah, listings);
    }

    return listings.get(String(id)) ?? null;
}

// Other economy features can share the existing expiry schedule without importing their modules here.
const expiryTasks = new Set();
export function registerExpiryTask(task) {
    expiryTasks.add(task);
}
configuredInterval("expiry", (ticks) => {
    for (const task of expiryTasks) {
        try {
            task(ticks);
        } catch (error) {
            console.warn(`[LilyMoney expiry] ${error}`);
        }
    }
    try {
        if (!serverOptions().auctions) return;
        advanceAhClock(ticks);
        processAhExpirations();
    } catch (error) {
        console.warn(`[AH] Clock or expiry update failed: ${error}`);
    }
});

const titles = new WeakMap();

export function auctionTitle(a) {
    const cached = titles.get(a);
    if (cached !== undefined) return cached;

    const t = normalizeTemplate(a?.template);
    if (!t) return "Unknown Item";

    const title = t.nameTag || niceIdName(t.typeId);
    if (Object.isFrozen(a)) titles.set(a, title);

    return title;
}
