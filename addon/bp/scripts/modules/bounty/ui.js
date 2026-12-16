import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { world } from "@minecraft/server";
import { formatCents, parseFloatToCents } from "../economy/formatting.js";
import { getAllSavedPlayerNameEntries, getSavedPlayerNameByIdentityId } from "../players/nameDatabase.js";
import { serverOptions } from "../settings/server.js";
import { sendChat } from "../chat.js";
import { isAdmin } from "../commandSource.js";
import { listBounties, playerReference, readBounty, validId } from "./storage.js";
import { addBounty, refundBounty } from "./trading.js";

const PAGE_SIZE = 25;
const coin = "textures/items/gold_ingot";
const back = "textures/ui/arrow_left";
const title = (text) => `§d§l${text}`;

function menu(name, body) {
    return new ActionFormData().use8CrafterLayout("long").title(title(name)).body(body);
}

function report(player, result) {
    if (!result.ok) sendChat(player, `§c${result.error}`);
}

export function knownPlayers() {
    const names = new Map();

    for (const ref of getAllSavedPlayerNameEntries()) if (validId(ref.identityId)) names.set(ref.identityId, ref);
    for (const other of world.getAllPlayers()) {
        const ref = playerReference(other);
        if (ref) names.set(ref.identityId, ref);
    }

    return [...names.values()].sort((a, b) => a.name.localeCompare(b.name) || a.identityId.localeCompare(b.identityId));
}

async function chooseTarget(player, initialSearch) {
    let query = initialSearch;
    if (query === undefined) {
        const response = await new ModalFormData()
            .title(title("Find a player"))
            .textField("Player name (leave blank for all)", "Search")
            .show(player);
        if (response.canceled || typeof response.formValues?.[0] !== "string") return;
        query = response.formValues[0];
    }

    const search = query.trim().toLowerCase();
    const rows = knownPlayers().filter((ref) => ref.name.toLowerCase().includes(search));
    if (!rows.length) {
        sendChat(player, "§cNo players match your search.");

        return;
    }

    let page = 0;

    while (true) {
        const visible = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
        const form = menu(
            "Choose a target",
            `${rows.length} matching players. Page ${page + 1}/${Math.max(1, Math.ceil(rows.length / PAGE_SIZE))}.`,
        );
        const actions = [];

        for (const ref of visible) {
            form.button(`${ref.name} §8(#${ref.identityId})`, coin);
            actions.push(ref);
        }
        if (page > 0) {
            form.button("Previous page", back);
            actions.push("prev");
        }
        if ((page + 1) * PAGE_SIZE < rows.length) {
            form.button("Next page", "textures/ui/arrow_right");
            actions.push("next");
        }
        form.button("Back", back);
        const response = await form.show(player);
        if (response.canceled) return;

        const action = actions[response.selection];
        if (action === "prev") page--;
        else if (action === "next") page++;
        else return action;
    }
}

async function place(player, target) {
    if (!serverOptions().bounties) return sendChat(player, "§cBounties are disabled.");

    const minimum = formatCents(serverOptions().bountyMinimum).slice(1);
    const response = await new ModalFormData()
        .title(title(`Bounty on ${target.name}`))
        .textField(`Amount in dollars (minimum §e$${minimum}§r)`, "1.00", { defaultValue: minimum })
        .show(player);
    if (response.canceled) return;

    const raw = response.formValues?.[0];
    if (typeof raw !== "string" || !/^\d+(?:[.,]\d{1,2})?$/.test(raw.trim()))
        return sendChat(player, "§cEnter a valid amount with at most two decimals.");

    const parsed = parseFloatToCents(Number(raw.trim().replace(",", ".")));
    if (!parsed.ok) return sendChat(player, `§c${parsed.error}`);

    const confirm = await menu(
        "Confirm bounty",
        `Spend §e${formatCents(parsed.cents)}§r on §f${target.name}§r?\n\n§cBounties cannot be cancelled by contributors.`,
    )
        .button("Confirm", "textures/ui/confirm")
        .button("Cancel", "textures/ui/cancel")
        .show(player);
    if (!confirm.canceled && confirm.selection === 0) report(player, addBounty(player, target, parsed.cents));
}

async function details(player, id) {
    const record = readBounty(id);
    if (!record) return sendChat(player, "§cThis bounty is no longer active.");

    const name = getSavedPlayerNameByIdentityId(id) ?? record.name;
    const form = menu(
        name,
        `§eReward: ${formatCents(record.total)}§r\nContributors: ${record.contributions.length}\nClaim by defeating this player in PvP.`,
    );
    const actions = [];
    if (serverOptions().bounties) {
        form.button("Increase bounty", coin);
        actions.push("add");
    }
    if (isAdmin(player)) {
        form.button("Cancel bounty and refund contributors", "textures/ui/trash");
        actions.push("refund");
    }
    form.button("Back", back);
    const response = await form.show(player);
    if (response.canceled) return;

    const action = actions[response.selection];
    if (action === "add") await place(player, { identityId: id, name });
    if (action === "refund") {
        const confirmation = await menu(
            "Refund bounty",
            `Return §e${formatCents(record.total)}§r to §e${record.contributions.length}§r contributors?`,
        )
            .button("Confirm refund", "textures/ui/confirm")
            .button("Cancel", "textures/ui/cancel")
            .show(player);
        if (!confirmation.canceled && confirmation.selection === 0) {
            const result = refundBounty(player, record);
            if (result.ok) sendChat(player, `§aBounty cancelled. Refunded §e${formatCents(result.total)}§a.`);
            else report(player, result);
        }
    }
}

export async function openBountyPlacement(player, search) {
    if (!serverOptions().bounties) return sendChat(player, "§cBounties are disabled.");

    const target = await chooseTarget(player, search);
    if (target) await place(player, target);
}

export async function openBounties(player) {
    let page = 0;

    while (player.isValid !== false) {
        const { rows, unreadable } = listBounties();
        const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
        page = Math.min(page, pages - 1);
        const enabled = serverOptions().bounties;
        const warning = unreadable ? `\n§c${unreadable} unreadable records were preserved. Check the Content Log.§r` : "";
        const form = menu(
            "Lily's Money - Bounties",
            `${enabled ? "Defeat wanted players to claim their bounty." : "Bounties are disabled; existing rewards are preserved."}\n${rows.length} active bounties | Page ${page + 1}/${pages}${warning}`,
        );
        const actions = [];
        if (enabled) {
            form.button("§2Place a new bounty", coin);
            actions.push("new");
        }
        for (const row of rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
            form.button(`§8${getSavedPlayerNameByIdentityId(row.identityId) ?? row.name}\n§d${formatCents(row.total)}`, coin);
            actions.push(row);
        }
        if (page > 0) {
            form.button("Previous page", back);
            actions.push("prev");
        }
        if (page + 1 < pages) {
            form.button("Next page", "textures/ui/arrow_right");
            actions.push("next");
        }
        form.button("Close", "textures/ui/cancel");
        const response = await form.show(player);
        if (response.canceled) return;

        const action = actions[response.selection];
        if (action === "new") await openBountyPlacement(player);
        else if (action === "prev") page--;
        else if (action === "next") page++;
        else if (action) await details(player, action.identityId);
        else return;
    }
}
