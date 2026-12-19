import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { autoSellPreferences, saveAutoSellPreferences } from "./preferences.js";
import { autoSellAvailable, autoSellServerEnabled, autoSellPriceLabel, reportAutoSellItem } from "./service.js";
import { loadAutoSellOffers } from "../shop/storage.js";
import { plainProbe } from "../order/items.js";
import { niceIdName } from "../items/identifiers.js";
import { getItemIconFromId } from "../ui/itemIcons.js";
import { sendChat } from "../chat.js";

const PAGE_SIZE = 20;
export async function openAutoSell(player) {
    let query = "";
    let page = 0;

    while (player.isValid !== false) {
        const prefs = autoSellPreferences(player);
        const ids = new Set(prefs.items);
        // The default view is the player's enabled list. A search reveals all eligible offers.
        if (query) {
            for (const [id, offer] of loadAutoSellOffers()) {
                if (offer && plainProbe(id)) ids.add(id);
            }
        }

        const rows = [...ids]
            .filter((id) => !query || `${id} ${niceIdName(id)}`.toLowerCase().includes(query))
            .sort((a, b) => Number(prefs.items.has(b)) - Number(prefs.items.has(a)) || a.localeCompare(b));
        const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
        page = Math.min(page, pages - 1);
        const status = !autoSellAvailable()
            ? "§cPickup events unavailable on this version"
            : !autoSellServerEnabled()
              ? "§cDisabled by server"
              : prefs.paused
                ? "§ePaused"
                : "§aEnabled";
        const form = new ActionFormData()
            .use8CrafterLayout("fullscreen")
            .title("§2§lAuto Sell")
            .body(
                `${status}\n§8${prefs.items.size} enabled | Page ${page + 1}/${pages}\n§8Enabling or picking up an item sells matching inventory.` +
                    (!rows.length ? (query ? "\n§8No matching items." : "\n§8No items enabled. Search Items to add one.") : ""),
            );
        const actions = [];
        const button = (text, icon, action) => {
            form.button(text, icon);
            actions.push(action);
        };
        button(query ? `§8§lSearch: §f${query}` : "§8§lSearch Items", "textures/items/compass_item", "search");
        button(prefs.paused ? "§2§lResume Auto Sell" : "§c§lPause Auto Sell", "textures/ui/settings_glyph_color_2x", "pause");
        for (const id of rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
            const enabled = prefs.items.has(id);
            button(
                `§8§l${niceIdName(id)}\n§r${enabled ? "§2Enabled" : "§cDisabled"} §8| ${autoSellPriceLabel(id)}`,
                getItemIconFromId(id),
                { id, enabled },
            );
        }
        if (page > 0) button("§8§lPrevious Page", "textures/ui/arrow_left", "prev");
        if (page + 1 < pages) button("§8§lNext Page", "textures/ui/arrow_right", "next");
        button("§c§lClose", "textures/ui/cancel", "close");
        const response = await form.show(player);
        if (response.canceled || player.isValid === false) return;

        const action = actions[response.selection];
        if (action === "close" || action === undefined) return;
        if (action === "search") {
            const search = await new ModalFormData()
                .use8CrafterLayout("fullscreen")
                .title("§d§lSearch Items")
                .textField("Item name or ID (empty to clear)", "cobblestone", { defaultValue: query })
                .show(player);
            if (!search.canceled) {
                query = String(search.formValues?.[0] ?? "")
                    .trim()
                    .toLowerCase();
                page = 0;
            }
        } else if (action === "pause") {
            const current = autoSellPreferences(player);
            if (current.paused !== prefs.paused) sendChat(player, "§eAuto Sell settings changed. Please try again.");
            else saveAutoSellPreferences(player, !current.paused, current.items);
        } else if (action === "prev") page--;
        else if (action === "next") page++;
        else if (action.id) {
            const current = autoSellPreferences(player);
            if (current.items.has(action.id) !== action.enabled) sendChat(player, "§eAuto Sell settings changed. Please try again.");
            else reportAutoSellItem(player, action.id, action.enabled ? "off" : "on");
        }
    }
}
