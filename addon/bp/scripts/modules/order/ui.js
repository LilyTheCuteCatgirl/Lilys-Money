import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { serverOptions } from "../settings/server.js";
import { formatCents, parseFloatToCents } from "../economy/formatting.js";
import { niceIdName } from "../items/identifiers.js";
import { getItemIconFromId } from "../ui/itemIcons.js";
import { sendChat } from "../chat.js";
import { TICKS_PER_DAY } from "../auction/clock.js";
import { listOrders, readOrder, orderNow, MAX_QUANTITY, PAGE_SIZE, validMoney } from "./storage.js";
import { inspectInventory, plainProbe, searchOrderItems } from "./items.js";
import { createOrder, fulfillOrder, collectOrder, cancelOrder, ownsOrder, isActive } from "./trading.js";

const backIcon = "textures/ui/arrow_left";
const closeIcon = "textures/ui/cancel";
const plusIcon = "textures/ui/color_plus_green";
const title = (name, body) => new ActionFormData().use8CrafterLayout("fullscreen").title(name).body(body);
const modal = (name) => new ModalFormData().use8CrafterLayout("fullscreen").title(name);
const itemName = (r) => niceIdName(r.itemId);
const icon = (id) => getItemIconFromId(id);
const remaining = (r) => r.quantity - r.delivered;
const collectable = (r) => r.delivered - r.collected;
const statusText = (r, active) =>
    active ? "§2§lActive" : r.status === "completed" ? "§2§lCompleted" : r.status === "cancelled" ? "§cCancelled" : "§cExpired";
const report = (player, result) => {
    if (!result.ok) sendChat(player, `§c${result.error}`);
};
const sorts = ["Newest", "Highest unit price", "Lowest unit price"];
function sorted(rows, sort) {
    return rows.sort(
        (a, b) => (sort === sorts[1] ? b.price - a.price : sort === sorts[2] ? a.price - b.price : 0) || Number(b.id) - Number(a.id),
    );
}
function addButton(form, actions, text, texture, action) {
    form.button(text, texture);
    actions.push(action);
}
function pagination(form, actions, page, pages) {
    if (page > 0) addButton(form, actions, "§8§lPrevious Page", backIcon, "prev");
    if (page + 1 < pages) addButton(form, actions, "§8§lNext Page", "textures/ui/arrow_right", "next");
}
function parseQuantity(raw, max) {
    if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) return;

    const n = Number(raw);
    if (Number.isSafeInteger(n) && n > 0 && n <= max) return n;
}
function parsePrice(raw) {
    if (typeof raw !== "string" || !/^\d+(?:[.,]\d{1,2})?$/.test(raw.trim())) return;

    const p = parseFloatToCents(Number(raw.trim().replace(",", ".")), false);
    if (p.ok && validMoney(p.cents)) return p.cents;
}
async function confirm(player, name, body, button, texture) {
    const response = await title(name, body).button("§c§lCancel", closeIcon).button(button, texture).show(player);

    return !response.canceled && response.selection === 1;
}
async function pickItem(player) {
    while (player.isValid !== false) {
        const search = await modal("§d§lFind an Item").textField("Search item name or ID", "diamond").show(player);
        if (search.canceled) return;

        const query = search.formValues?.[0];
        if (typeof query !== "string" || !query.trim()) {
            sendChat(player, "§cEnter part of an item name.");
            continue;
        }

        const rows = searchOrderItems(query);
        if (!rows.length) {
            sendChat(player, "§cNo supported plain stackable items matched your search.");
            continue;
        }

        const pages = Math.ceil(rows.length / PAGE_SIZE);
        let page = 0;

        while (player.isValid !== false) {
            const form = title("§d§lChoose an Item", `§8Matches: §f${rows.length} §8| Page §f${page + 1}/${pages}`);
            const actions = [];

            for (const id of rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE))
                addButton(form, actions, `§8§l${niceIdName(id)}\n§r§8${id}`, icon(id), id);
            pagination(form, actions, page, pages);
            addButton(form, actions, "§8§lBack", backIcon, "back");
            const res = await form.show(player);
            if (res.canceled) return;

            const action = actions[res.selection];
            if (action === "prev") page--;
            else if (action === "next") page++;
            else if (action === "back") break;
            else return action;
        }
    }
}
async function create(player, id) {
    if (!serverOptions().orders) return sendChat(player, "§cOrders are disabled.");

    const item = id ?? (await pickItem(player));
    if (!item) return;
    if (!plainProbe(item)) return sendChat(player, "§cOnly supported plain stackable vanilla items can be ordered.");

    const opts = serverOptions();
    const max = Math.min(MAX_QUANTITY, opts.orderQuantity);
    const minimum = formatCents(opts.orderMinimum).slice(1);
    const response = await modal(`§d§lOrder ${niceIdName(item)}`)
        .textField(`Quantity (1–${max})`, "64", { defaultValue: String(Math.min(64, max)) })
        .textField(`Price per item (minimum §e$${minimum}§r)`, "1.00", { defaultValue: minimum })
        .show(player);
    if (response.canceled) return;

    const quantity = parseQuantity(response.formValues?.[0], max);
    const price = parsePrice(response.formValues?.[1]);
    if (!quantity || !price || price < opts.orderMinimum || !validMoney(quantity * price))
        return sendChat(player, "§cInvalid quantity or price. Check the limits and total cost.");
    if (
        await confirm(
            player,
            "§2§lPlace Order?",
            `§f§lItem: §e${niceIdName(item)}\n§f§lAmount: §e${quantity}\n§f§lPrice per item: §e${formatCents(price)}\n§f§lTotal price: §e${formatCents(quantity * price)}\n\n§c§lThe total will be reserved from your balance.`,
            "§2§lPlace Order",
            icon(item),
        )
    )
        report(player, createOrder(player, item, quantity, price));
}
async function chooseQuantity(player, maximum, collecting) {
    const res = await modal(collecting ? "§d§lCollect Items" : "§d§lDeliver Items")
        .textField(`Quantity (1–${maximum})`, String(maximum), { defaultValue: String(maximum) })
        .show(player);
    if (res.canceled) return;

    const quantity = parseQuantity(res.formValues?.[0], maximum);
    if (!quantity) sendChat(player, "§cEnter a valid whole quantity.");

    return quantity;
}
async function details(player, id) {
    while (player.isValid !== false) {
        const r = readOrder(id);
        if (!r) return;

        const own = ownsOrder(player, r);
        const now = orderNow();
        const active = isActive(r, now);
        const inventory = inspectInventory(player, r.itemId);
        const max = own ? Math.min(collectable(r), inventory.capacity) : Math.min(remaining(r), inventory.count);
        const body = [
            `§8Item: §f${itemName(r)}`,
            `§8Buyer: §f${r.ownerName}`,
            `§8Status: ${statusText(r, active)}`,
            `§8Requested: §e${r.quantity}`,
            `§8Delivered: §e${r.delivered}/${r.quantity}`,
            `§8Still needed: §e${active ? remaining(r) : 0}`,
            `§8Price per item: §e${formatCents(r.price)}`,
            `§8Reserved: §e${formatCents(r.escrow)}`,
        ];
        if (active) body.push(`§8Expires in: §f${Math.ceil((r.expires - now) / TICKS_PER_DAY)}d`);
        if (own)
            body.push(
                `§8Ready to collect: §e${collectable(r)}`,
                `§8Inventory space for item: §e${inventory.capacity}`,
                "",
                "§2§lThis is your order.",
            );
        else body.push(`§8Matching items in inventory: §e${inventory.count}`);

        const form = title("§d§lOrder Details", body.join("§r\n"));
        const actions = [];
        if (own) {
            if (max > 0) {
                addButton(form, actions, `§2§lCollect ${max} Items`, icon(r.itemId), "collectAll");
                if (max > 1) addButton(form, actions, "§2§lChoose Collection Quantity", icon(r.itemId), "collectQuantity");
            }
            if (r.escrow) addButton(form, actions, active ? "§c§lCancel Order" : "§2§lRecover Refund", "textures/ui/trash", "refund");
        } else if (active && serverOptions().orders && max > 0) {
            addButton(form, actions, `§2§lDeliver All ${max}\n§r§d${formatCents(max * r.price)}`, icon(r.itemId), "deliverAll");
            if (max > 1) addButton(form, actions, "§2§lChoose Quantity", "textures/items/emerald", "deliverQuantity");
        }
        addButton(form, actions, "§8§lBack", backIcon, "back");
        const res = await form.show(player);
        if (res.canceled) return;

        const action = actions[res.selection];
        if (!action || action === "back") return;
        if (action === "refund") {
            if (
                await confirm(
                    player,
                    active ? "§c§lCancel Order?" : "§2§lRecover Refund?",
                    `§f§lItem: §e${itemName(r)}\n§f§lRefund: §e${formatCents(r.escrow)}\n§f§lReady to collect: §e${collectable(r)}\n\n§fDelivered items remain yours.`,
                    active ? "§c§lCancel Order" : "§2§lRecover Refund",
                    "textures/ui/trash",
                )
            )
                report(player, cancelOrder(player, r));
        } else if (action.startsWith("collect")) {
            const qty = action === "collectAll" ? max : await chooseQuantity(player, max, true);
            if (
                qty &&
                (await confirm(
                    player,
                    "§2§lCollect Items?",
                    `§f§lItem: §e${itemName(r)}\n§f§lAmount: §e${qty}`,
                    "§2§lCollect Items",
                    icon(r.itemId),
                ))
            )
                report(player, collectOrder(player, r, qty));
        } else if (action.startsWith("deliver")) {
            const qty = action === "deliverAll" ? max : await chooseQuantity(player, max, false);
            if (
                qty &&
                (await confirm(
                    player,
                    "§2§lDeliver Items?",
                    `§f§lItem: §e${itemName(r)}\n§f§lAmount: §e${qty}\n§f§lBuyer: §e${r.ownerName}\n§f§lTotal payment: §e${formatCents(qty * r.price)}\n\n§c§lThis removes the matching items from your inventory.`,
                    "§2§lDeliver Items",
                    icon(r.itemId),
                ))
            )
                report(player, fulfillOrder(player, r, qty));
        }
    }
}
async function myOrders(player) {
    let page = 0;

    while (player.isValid !== false) {
        const { rows, unreadable } = listOrders();
        const ownerId = String(player.scoreboardIdentity?.id ?? "");
        const own = sorted(
            rows.filter((r) => r.ownerId === ownerId),
            sorts[0],
        );
        const pages = Math.max(1, Math.ceil(own.length / PAGE_SIZE));
        page = Math.min(page, pages - 1);
        const form = title(
            "§d§lMy Orders",
            `§8Orders: §f${own.length} §8| Page §f${page + 1}/${pages}${unreadable ? "\n§cSome unreadable records were preserved. Check the Content Log." : ""}`,
        );
        const actions = [];
        if (serverOptions().orders) addButton(form, actions, "§2§lCreate New Order", plusIcon, "create");

        const now = own.length ? orderNow() : 0;

        for (const r of own.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
            addButton(
                form,
                actions,
                `§8§l${itemName(r)} x${r.quantity}\n§r${statusText(r, isActive(r, now))} §r§8| §2${r.delivered}/${r.quantity} delivered §8| §d${collectable(r)} ready`,
                icon(r.itemId),
                r.id,
            );
        }
        pagination(form, actions, page, pages);
        addButton(form, actions, "§8§lBack", backIcon, "back");
        const res = await form.show(player);
        if (res.canceled) return;

        const action = actions[res.selection];
        if (!action || action === "back") return;
        if (action === "prev") page--;
        else if (action === "next") page++;
        else if (action === "create") await create(player);
        else await details(player, action);
    }
}
export async function openOrders(player, itemId) {
    let filter = itemId;
    if (filter && !plainProbe(filter)) return sendChat(player, "§cOnly supported plain stackable vanilla items can be ordered.");

    let sort = filter ? sorts[1] : sorts[0];
    let page = 0;
    if (!serverOptions().orders) return myOrders(player);
    while (player.isValid !== false) {
        const { rows, unreadable } = listOrders();
        const enabled = serverOptions().orders;
        if (!enabled) return myOrders(player);

        const now = orderNow();
        const active = sorted(
            rows.filter((r) => isActive(r, now) && (!filter || r.itemId === filter)),
            sort,
        );
        const pages = Math.max(1, Math.ceil(active.length / PAGE_SIZE));
        page = Math.min(page, pages - 1);
        const form = title(
            `§d§l${filter ? `Orders - ${niceIdName(filter)}` : "Lily's Money - Orders"}`,
            `§8Active orders: §f${active.length} §8| Page §f${page + 1}/${pages}\n§8Sort: §f${sort}${unreadable ? "\n§cSome unreadable records were preserved. Check the Content Log." : ""}`,
        );
        const actions = [];
        if (!filter) addButton(form, actions, "§d§lMy Orders", "textures/blocks/chest_front", "mine");
        if (filter) addButton(form, actions, `§2§lCreate ${niceIdName(filter)} Order`, plusIcon, "create");
        if (filter) addButton(form, actions, "§d§lMy Orders", "textures/blocks/chest_front", "mine");
        addButton(form, actions, "§8§lSearch Items", "textures/items/compass_item", "search");
        addButton(form, actions, `§8§lSort: ${sort}`, "textures/ui/settings_glyph_color_2x", "sort");
        for (const r of active.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE))
            addButton(
                form,
                actions,
                `§8§l${itemName(r)} x${remaining(r)}\n§r§d${formatCents(r.price)}/item §8| §b${r.ownerName}`,
                icon(r.itemId),
                r.id,
            );
        pagination(form, actions, page, pages);
        if (filter) addButton(form, actions, "§8§lBack", backIcon, "all");
        else addButton(form, actions, "§c§lClose", closeIcon, "close");

        const res = await form.show(player);
        if (res.canceled) return;

        const action = actions[res.selection];
        if (!action || action === "close") return;
        if (action === "prev") page--;
        else if (action === "next") page++;
        else if (action === "mine") await myOrders(player);
        else if (action === "create") await create(player, filter);
        else if (action === "sort") {
            sort = sorts[(sorts.indexOf(sort) + 1) % sorts.length];
            page = 0;
        } else if (action === "all") {
            filter = undefined;
            sort = sorts[0];
            page = 0;
        } else if (action === "search") {
            const selected = await pickItem(player);
            if (selected) {
                filter = selected;
                sort = sorts[1];
                page = 0;
            }
        } else await details(player, action);
    }
}
