import { sendChat, chatText } from "../modules/chat.js";
import { serverOptions } from "../modules/settings/server.js";
import { recordHudChange } from "../modules/hud/manager.js";
import { CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus, Player, system, world } from "@minecraft/server";
import { ensureMoneyObjectives, getBalanceCents } from "../modules/economy/balance.js";
import { clampTotalCents, parseFloatToCents, formatCents } from "../modules/economy/formatting.js";
import { getCommandSource, isCommandBlock, reply } from "../modules/commandSource.js";
import { getDisplayOptions, playMoneySound } from "../modules/players/preferences.js";
import { logMoneyEvent } from "../modules/logging/moneylogging.js";
import { runTrade, changeTradeBalance } from "../modules/economy/trade.js";

function resolvePaySelectorTarget(source, targetArg) {
    const targets = Array.isArray(targetArg) ? targetArg : targetArg ? [targetArg] : [];

    const players = targets.filter((p) => p instanceof Player);

    if (players.length <= 0) {
        return { ok: false, error: "Target must be one online player." };
    }

    if (players.length > 1) {
        return { ok: false, error: "You can only pay one player at a time." };
    }

    const target = players[0];

    if (target.id === source.id) {
        return { ok: false, error: "You can't pay yourself." };
    }

    return { ok: true, player: target };
}

export function registerPayCommand(customCommandRegistry) {
    customCommandRegistry.registerCommand(
        {
            name: "lilymoney:pay",
            description: "Pay another player (no debt) /pay <player|@p|@r|@s> <amount>",
            permissionLevel: CommandPermissionLevel.Any,
            cheatsRequired: false,
            mandatoryParameters: [
                { name: "target", type: CustomCommandParamType.PlayerSelector },
                { name: "amount", type: CustomCommandParamType.Float },
            ],
        },
        (origin, targetRaw, amountFloat) => {
            const source = getCommandSource(origin);

            if (isCommandBlock(origin) || !(source instanceof Player)) {
                return { status: CustomCommandStatus.Failure, message: chatText("Player-only. Command blocks/console cannot use /pay.") };
            }

            const parsedAmount = parseFloatToCents(amountFloat, false);
            if (!parsedAmount.ok) return { status: CustomCommandStatus.Failure, message: chatText(parsedAmount.error) };

            const amount = parsedAmount.cents;
            if (amount <= 0) return { status: CustomCommandStatus.Failure, message: chatText("Amount must be > 0.") };

            const resolved = resolvePaySelectorTarget(source, targetRaw);
            if (!resolved.ok) {
                return {
                    status: CustomCommandStatus.Failure,
                    message: chatText(resolved.error),
                };
            }

            const target = resolved.player;

            system.run(() => transferPayment(source, target, amount));

            return { status: CustomCommandStatus.Success };
        },
    );
}

// Both direct payments and accepted requests settle here. Only committed changes reach history.
function transferPayment(source, target, amount) {
    if (source.isValid === false) return;
    if (!serverOptions().pay) return reply(source, "Player payments are disabled.");
    if (!Number.isSafeInteger(amount) || amount <= 0) return reply(source, "Invalid payment amount.");
    if (target.isValid === false || source.id === target.id) return reply(source, "Payment target unavailable.");

    const { dollarsObj, centsObj } = ensureMoneyObjectives();
    if (!dollarsObj || !centsObj) return reply(source, "Balances unavailable.");

    const balance = getBalanceCents(dollarsObj, centsObj, source);
    if (balance < amount) {
        return reply(source, `§cNot enough money. Balance: §e${formatCents(balance)}§c, needed: §e${formatCents(amount)}§c.`);
    }

    let actorBalanceAfter;
    let targetBalanceAfter;
    const paid = runTrade((undo) => {
        const from = source.scoreboardIdentity;
        const to = target.scoreboardIdentity;
        if (!from || !to || from.id === to.id) throw new Error("Missing or identical payment identities.");

        const receiving = (dollarsObj.getScore(to) ?? 0) * 100 + (centsObj.getScore(to) ?? 0) + amount;
        if (receiving !== clampTotalCents(receiving)) throw new Error("Recipient balance limit exceeded.");
        actorBalanceAfter = changeTradeBalance(dollarsObj, centsObj, from, -amount, undo);
        targetBalanceAfter = changeTradeBalance(dollarsObj, centsObj, to, amount, undo);
        for (const [id, expected] of [
            [from, actorBalanceAfter],
            [to, targetBalanceAfter],
        ]) {
            const actual = (dollarsObj.getScore(id) ?? 0) * 100 + (centsObj.getScore(id) ?? 0);
            if (actual !== expected) throw new Error("Scoreboard did not apply payment.");
        }
    });
    if (!paid) return reply(source, "§cPayment failed. Check both accounts and the balance limit.");

    logMoneyEvent("PAY", { actor: source, target, amountCents: amount, actorBalanceAfter, targetBalanceAfter });
    recordHudChange(source, actorBalanceAfter + amount, actorBalanceAfter, `Paid ${target.name}`);
    recordHudChange(target, targetBalanceAfter - amount, targetBalanceAfter, `Received from ${source.name}`);
    reply(source, `§aPaid §f${target.name} §e${formatCents(amount)}§a. New balance: §e${formatCents(actorBalanceAfter)}§a.`);
    playMoneySound(source, "spend");
    playMoneySound(target);
    sendChat(
        target,
        `§aYou received §e${formatCents(amount)}§a from §f${source.name}§a. New balance: §e${formatCents(targetBalanceAfter)}§a.`,
    );
}

// Session-only requests. Keep IDs and cents, never live player objects or reserved funds.
const pending = new Set();
const lastSent = new Map();
const lifetime = 60 * 20;
const cooldown = 5 * 20;

export function clearRequests() {
    pending.clear();
    lastSent.clear();
}

export function clearInbox(id) {
    for (const entry of pending) {
        if (entry.payer === id) pending.delete(entry);
    }
}

function forgetRequests(id) {
    lastSent.delete(id);
    for (const entry of pending) {
        if (entry.payer === id || entry.requester === id) pending.delete(entry);
    }
}

function inbox(id, now) {
    const result = [];

    for (const entry of pending) {
        if (entry.expires <= now) pending.delete(entry);
        else if (entry.payer === id) result.push(entry);
    }

    return result;
}

function requestMoney(requester, payer, amount, now) {
    const entries = inbox(payer.id, now);
    if (entries.some((entry) => entry.requester === requester.id)) return "You already have a pending request to this player.";
    if (now - (lastSent.get(requester.id) ?? -Infinity) < cooldown) return "Wait five seconds between requests.";
    if (entries.length >= 10) return "That player's request inbox is full.";
    lastSent.set(requester.id, now);
    pending.add({ requester: requester.id, name: requester.name, payer: payer.id, amount, expires: now + lifetime });
}

const success = () => ({ status: CustomCommandStatus.Success });
const failure = (message) => ({ status: CustomCommandStatus.Failure, message: chatText(message) });

function caller(origin) {
    const source = getCommandSource(origin);

    return !isCommandBlock(origin) && source instanceof Player ? source : undefined;
}

function request(origin, raw, value) {
    const source = caller(origin);
    if (!source) return failure("Only players can request money.");

    const resolved = resolvePaySelectorTarget(source, raw);
    if (!resolved.ok) return failure(resolved.error);

    const parsed = parseFloatToCents(value, false);
    if (!parsed.ok) return failure(parsed.error);

    const amount = parsed.cents;
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount !== clampTotalCents(amount)) return failure("Invalid amount.");

    const payer = resolved.player;
    system.run(() => {
        if (source.isValid === false) return;
        if (!serverOptions().pay) return sendChat(source, "Player payments are disabled.");
        if (payer.isValid === false || !getDisplayOptions(payer).payRequests)
            return sendChat(source, "This player cannot receive requests.");

        const error = requestMoney(source, payer, amount, system.currentTick);
        if (error) return sendChat(source, error);

        const name = JSON.stringify(source.name);
        sendChat(
            payer,
            `§f${source.name} §arequests §e${formatCents(amount)}§a from you for §e60 seconds§a.\n§e/payaccept ${name} §ato pay or §e/paydeny ${name} §cto decline.`,
        );
        sendChat(source, `§aRequested §e${formatCents(amount)}§a from §f${payer.name}§a. Expires in §e60 seconds§a.`);
    });

    return success();
}

function respond(origin, raw, accept) {
    const payer = caller(origin);
    if (!payer) return failure("Only players can answer payment requests.");

    // Bind the response now so a replacement request cannot capture an earlier acceptance.
    const entries = inbox(payer.id, system.currentTick);
    let selected = entries;
    if (raw !== undefined) {
        const target = resolvePaySelectorTarget(payer, raw);
        if (!target.ok) return failure("Choose one other online player.");
        selected = entries.filter((entry) => entry.requester === target.player.id);
    }
    if (!selected.length) return failure("No matching pending payment request.");
    if (accept && selected.length !== 1) {
        const list = selected.map((entry) => `§f${entry.name} §e${formatCents(entry.amount)}`).join("§r, ");

        return failure(`§cChoose one requester with §e/payaccept <name>§c. Pending: ${list}`);
    }

    system.run(() => {
        if (payer.isValid === false) return;

        const live = inbox(payer.id, system.currentTick);
        const online = world.getAllPlayers();
        if (!accept) {
            let denied = 0;

            for (const entry of selected) {
                if (!live.includes(entry) || !pending.delete(entry)) continue;
                denied++;
                const requester = online.find((player) => player.id === entry.requester);
                if (requester) sendChat(requester, `§f${payer.name} §cdeclined your request for §e${formatCents(entry.amount)}§c.`);
            }
            sendChat(payer, `§aRequests declined: §e${denied}§a.`);

            return;
        }

        const entry = selected[0];
        if (!getDisplayOptions(payer).payRequests || !serverOptions().pay) {
            clearInbox(payer.id);

            return sendChat(payer, "Payment requests are disabled.");
        }
        if (!live.includes(entry) || !pending.delete(entry)) return sendChat(payer, "This request is no longer pending.");

        const requester = online.find((player) => player.id === entry.requester);
        if (!requester) return sendChat(payer, "The requester is offline.");
        transferPayment(payer, requester, entry.amount);
    });

    return success();
}

world.afterEvents.playerLeave.subscribe(({ playerId }) => forgetRequests(playerId));

export function registerPayRequestCommands(registry) {
    const common = { permissionLevel: CommandPermissionLevel.Any, cheatsRequired: false };
    registry.registerCommand(
        {
            ...common,
            name: "lilymoney:payrequest",
            description: "Ask a player to pay you. /payrequest <player> <amount>",
            mandatoryParameters: [
                { name: "player", type: CustomCommandParamType.PlayerSelector },
                { name: "amount", type: CustomCommandParamType.Float },
            ],
        },
        request,
    );
    for (const accept of [true, false]) {
        registry.registerCommand(
            {
                ...common,
                name: accept ? "lilymoney:payaccept" : "lilymoney:paydeny",
                description: accept ? "Pay one request. /payaccept [name]" : "Decline one or all requests. /paydeny [name]",
                optionalParameters: [{ name: "player", type: CustomCommandParamType.PlayerSelector }],
            },
            (origin, raw) => respond(origin, raw, accept),
        );
    }
}
