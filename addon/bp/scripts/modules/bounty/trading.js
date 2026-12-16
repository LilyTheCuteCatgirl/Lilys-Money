import { Player, world } from "@minecraft/server";
import { serverOptions } from "../settings/server.js";
import { ensureMoneyObjectives, getBalanceCents } from "../economy/balance.js";
import { formatCents } from "../economy/formatting.js";
import { changeTradeBalance, runTrade } from "../economy/trade.js";
import { logMoneyEvent, getMoneyLoggingEnabled } from "../logging/moneylogging.js";
import { recordHudChange } from "../hud/manager.js";
import { playMoneySound } from "../players/preferences.js";
import { isAdmin } from "../commandSource.js";
import { sendChat } from "../chat.js";
import { readBounty, writeBounty, playerReference, validAmount, validId, MAX_CONTRIBUTORS } from "./storage.js";

let blocked = false;
let revision = Date.now();
const recoveryKey = "lilymoney:bounty_recovery_required";
function recoveryRequired() {
    return blocked || world.getDynamicProperty(recoveryKey) !== undefined;
}
function blockTrades(error) {
    blocked = true;
    try {
        world.setDynamicProperty(recoveryKey, true);
    } catch (writeError) {
        console.warn(`[LilyMoney bounty] Could not persist recovery lock: ${writeError}`);
    }
    console.warn(`[LilyMoney bounty] Recovery required: ${error}`);
}
const failure = (error) => ({ ok: false, error });
const unavailable = () => failure("Bounty transactions are paused after a rollback failure. Contact an admin.");

function safeEffect(action) {
    try {
        action();
    } catch (error) {
        console.warn(`[LilyMoney bounty] Post-transaction notification failed: ${error}`);
    }
}

function settle(commit) {
    return runTrade((undo) => {
        // If a recovery write fails, stop new bounty trades rather than risking further loss.
        commit((action) =>
            undo(() => {
                try {
                    action();
                } catch (error) {
                    blockTrades(error);
                    throw error;
                }
            }),
        );
    });
}

function changeWallet(dollars, cents, identity, delta, undo) {
    if (!identity || identity.isValid === false) throw new Error("Invalid scoreboard identity.");
    // Register the original component values before attempting either write, including a write that mutates then throws.
    for (const objective of [dollars, cents]) {
        const previous = objective.getScore(identity);
        undo(() => {
            if (objective.getScore(identity) === previous) return;
            if (previous === undefined) objective.removeParticipant(identity);
            else objective.setScore(identity, previous);
            if (objective.getScore(identity) !== previous)
                throw new Error(
                    `Wallet rollback verification failed for identity ${identity.id}, objective ${objective.id ?? "unknown"}, expected ${previous}.`,
                );
        });
    }
    const after = changeTradeBalance(dollars, cents, identity, delta, () => {});
    if ((dollars.getScore(identity) ?? 0) * 100 + (cents.getScore(identity) ?? 0) !== after) throw new Error("Wallet verification failed.");

    return after;
}

function receipt(type, actor, target, amount, balanceAfter, bountyTotalAfter, player) {
    safeEffect(() => {
        const logged = logMoneyEvent(type, { actor, target, amountCents: amount, balanceAfter, bountyTotalAfter, player });
        if (!logged && getMoneyLoggingEnabled())
            console.warn(
                `[LilyMoney bounty] Settled ${type} of ${amount} cents for ${target.identityId}, but persistent history is unavailable.`,
            );
    });
    if (!player) return;

    const delta = type === "BOUNTY_ADD" ? -amount : amount;
    const label = { BOUNTY_ADD: "Bounty on", BOUNTY_CLAIM: "Bounty claimed:", BOUNTY_REFUND: "Bounty refunded:" }[type];
    safeEffect(() => recordHudChange(player, balanceAfter - delta, balanceAfter, `${label} ${target.name}`));
    safeEffect(() => playMoneySound(player, delta < 0 ? "spend" : "receive"));
}

function onlineByIdentity() {
    const players = new Map();

    for (const player of world.getAllPlayers()) {
        try {
            const ref = playerReference(player);
            if (ref) players.set(ref.identityId, player);
        } catch {}
    }

    return players;
}

function announce(message) {
    if (!serverOptions().bountyAnnouncements) return;
    safeEffect(() => world.sendMessage(message));
}

export function addBounty(player, target, amount) {
    if (recoveryRequired()) return unavailable();
    if (!serverOptions().bounties) return failure("Bounties are disabled.");
    if (!(player instanceof Player) || player.isValid === false) return failure("Player unavailable.");
    if (!validAmount(amount)) return failure("Invalid bounty amount.");
    if (amount < serverOptions().bountyMinimum) return failure(`Minimum bounty: §e${formatCents(serverOptions().bountyMinimum)}§c.`);

    const actor = playerReference(player);
    if (!actor || !validId(target?.identityId) || typeof target.name !== "string") return failure("Target unavailable.");

    const { dollarsObj, centsObj } = ensureMoneyObjectives();
    if (!dollarsObj || !centsObj) return failure("Balances unavailable.");

    const balance = getBalanceCents(dollarsObj, centsObj, player);
    if (balance < amount) return failure(`Not enough money. Balance: §e${formatCents(balance)}§c, needed: §e${formatCents(amount)}§c.`);

    const existing = readBounty(target.identityId);
    const record = existing ?? { v: 1, identityId: target.identityId, name: target.name, total: 0, contributions: [] };
    if (!validAmount(record.total + amount)) return failure("This bounty would exceed the maximum reward.");

    const entry = record.contributions.find((row) => row.identityId === actor.identityId);
    if (!entry && record.contributions.length >= MAX_CONTRIBUTORS) return failure("This bounty has reached its contributor limit.");
    revision = Math.max(Date.now(), revision + 1, (existing?.revision ?? 0) + 1);
    record.revision = revision;
    record.name = target.name;
    record.total += amount;
    if (entry) {
        entry.amount += amount;
        entry.name = actor.name;
    } else record.contributions.push({ ...actor, amount });

    let balanceAfter;
    const ok = settle((undo) => {
        balanceAfter = changeWallet(dollarsObj, centsObj, player.scoreboardIdentity, -amount, undo);
        writeBounty(target.identityId, record, undo);
    });
    if (!ok) return blocked ? unavailable() : failure("Bounty placement failed. Check your balance and the Content Log.");
    receipt("BOUNTY_ADD", player, target, amount, balanceAfter, record.total, player);
    safeEffect(() =>
        sendChat(
            player,
            `§aPlaced §e${formatCents(amount)}§a on §f${target.name}§a. Total bounty: §e${formatCents(record.total)}§a. New balance: §e${formatCents(balanceAfter)}§a.`,
        ),
    );
    safeEffect(() => {
        const wanted = onlineByIdentity().get(target.identityId);
        if (wanted) sendChat(wanted, `§cA bounty of §e${formatCents(record.total)}§c is now on you.`);
    });
    announce(`§r<§dLily's Money §r- §eBounty§r> §f${target.name} §anow has a §e${formatCents(record.total)}§a bounty!`);

    return { ok: true, total: record.total };
}

export function claimBounty(killer, victimId) {
    if (recoveryRequired()) return unavailable();
    if (!serverOptions().bounties || !(killer instanceof Player) || killer.isValid === false) return failure("Bounties unavailable.");

    const actor = playerReference(killer);
    if (!actor || actor.identityId === victimId || !validId(victimId)) return failure("Invalid bounty claim.");

    const record = readBounty(victimId);
    if (!record) return failure("No active bounty.");

    const { dollarsObj, centsObj } = ensureMoneyObjectives();
    if (!dollarsObj || !centsObj) return failure("Balances unavailable.");

    let balanceAfter;
    const ok = settle((undo) => {
        balanceAfter = changeWallet(dollarsObj, centsObj, killer.scoreboardIdentity, record.total, undo);
        writeBounty(victimId, undefined, undo);
    });
    if (!ok) {
        safeEffect(() =>
            sendChat(killer, "§cBounty could not be paid (check your balance limit). The bounty remains if recovery succeeded."),
        );

        return failure("Bounty claim failed.");
    }
    receipt("BOUNTY_CLAIM", killer, record, record.total, balanceAfter, 0, killer);
    safeEffect(() =>
        sendChat(
            killer,
            `§aClaimed §e${formatCents(record.total)}§a for defeating §f${record.name}§a! New balance: §e${formatCents(balanceAfter)}§a.`,
        ),
    );
    announce(`§r<§dLily's Money §r- §eBounty§r> §f${killer.name} §aclaimed §e${formatCents(record.total)}§a on §f${record.name}§a!`);

    return { ok: true, total: record.total };
}

export function refundBounty(admin, snapshot) {
    if (recoveryRequired()) return unavailable();
    if (!isAdmin(admin) || admin.isValid === false) return failure("Admin only.");

    const record = readBounty(snapshot.identityId);
    if (!record || JSON.stringify(record) !== JSON.stringify(snapshot)) return failure("The bounty changed. Reopen the menu.");

    const { dollarsObj, centsObj } = ensureMoneyObjectives();
    if (!dollarsObj || !centsObj) return failure("Balances unavailable.");

    const online = onlineByIdentity();
    const needed = new Set(record.contributions.map((row) => row.identityId));
    const identities = new Map();

    // Offline refunds resolve only existing participants; this scan is admin-only, never on kills or ticks.
    for (const [id, player] of online) if (needed.has(id)) identities.set(id, player.scoreboardIdentity);
    for (const objective of [dollarsObj, centsObj]) {
        if (identities.size === needed.size) break;
        for (const identity of objective.getParticipants()) {
            const id = String(identity.id);
            if (needed.has(id) && !identities.has(id)) identities.set(id, identity);
        }
    }
    if (identities.size !== needed.size) return failure("A contributor's account is missing. No refunds were made.");

    const refunds = [];
    const ok = settle((undo) => {
        for (const contribution of record.contributions) {
            const balanceAfter = changeWallet(dollarsObj, centsObj, identities.get(contribution.identityId), contribution.amount, undo);
            refunds.push({ contribution, balanceAfter });
        }
        writeBounty(record.identityId, undefined, undo);
    });
    if (!ok) return blocked ? unavailable() : failure("Refund failed. Check account limits and the Content Log.");

    let remaining = record.total;

    for (const { contribution, balanceAfter } of refunds) {
        remaining -= contribution.amount;
        const player = online.get(contribution.identityId);
        receipt("BOUNTY_REFUND", player ?? contribution, record, contribution.amount, balanceAfter, remaining, player);
        if (player)
            safeEffect(() =>
                sendChat(
                    player,
                    `§aRefunded §e${formatCents(contribution.amount)}§a from the bounty on §f${record.name}§a. New balance: §e${formatCents(balanceAfter)}§a.`,
                ),
            );
    }

    return { ok: true, total: record.total };
}

world.afterEvents.entityDie.subscribe(({ deadEntity, damageSource }) => {
    try {
        if (!(deadEntity instanceof Player)) return;

        let killer = damageSource?.damagingEntity;
        if (!(killer instanceof Player)) {
            // Some projectiles report the projectile rather than the shooter as the damaging entity.
            const projectile = damageSource?.damagingProjectile;
            if (projectile && (!killer || killer.id === projectile.id)) killer = projectile.getComponent("minecraft:projectile")?.owner;
        }
        if (!(killer instanceof Player)) return;

        const identity = deadEntity.scoreboardIdentity;
        if (identity) claimBounty(killer, String(identity.id));
    } catch (error) {
        console.warn(`[LilyMoney bounty] Claim refused: ${error}`);
    }
});
