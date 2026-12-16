import { clearInbox, clearRequests } from "../../commands/pay.js";
import { sendChat } from "../chat.js";
import { serverOptions, saveServerOptions, serverFields } from "./server.js";
import { editFields } from "./fields.js";
import {
    getMoneyPersonalDefaults,
    setMoneyPersonalDefaults,
    getHudPosition,
    setHudPosition,
    HUD_POSITIONS,
    DURATIONS,
    getDisplayOptions,
    saveDisplayOptions,
    hasMoneyHud,
    setMoneyHud,
    hasMoneyActionbar,
    setMoneyActionbar,
    hasMoneySound,
    setMoneySound,
    hasCompactMoney,
    setCompactMoney,
} from "../players/preferences.js";
import { syncMoneyHud } from "../hud/manager.js";
import { syncMoneyActionbar } from "../economy/actionbar.js";
import { getStartMoneyCents, setStartMoneyCents } from "../economy/balance.js";
import { getMoneyLoggingEnabled, setMoneyLoggingEnabled } from "../logging/moneylogging.js";

const personal = {
    "Payment Requests": [["payRequests", "Allow Payment Requests"]],
    "Shop Purchases": [
        ["confirmBuy", "Confirm Shop Purchases"],
        ["confirmSell", "Confirm Shop Sales"],
    ],
    "Auction House": [
        ["confirmAuctionBuy", "Confirm Auction Purchases"],
        ["confirmAuctionList", "Confirm New Auction Listings"],
    ],
    "Basic HUD Settings": [
        ["hud", "Enable Money HUD"],
        ["actionbar", "Enable Money Actionbar"],
        ["position", "HUD Position", HUD_POSITIONS],
    ],
    "General Notifications": [
        ["notifications", "Enable HUD Notifications"],
        ["duration", "Notification Duration (seconds)", DURATIONS],
        ["combine", "Combine Repeated Notifications"],
        ["animate", "Enable Notification Animations"],
    ],
    "Notification Categories": [
        ["job", "Job Reward Notifications"],
        ["shop", "Shop Notifications"],
        ["auction", "Auction House Notifications"],
        ["payment", "Player Payment Notifications"],
        ["bounty", "Bounty Notifications"],
        ["order", "Order Notifications"],
        ["admin", "Admin Money Change Notifications"],
        ["other", "Other Scoreboard Money Change Notifications"],
    ],
    "Notification Details": [
        ["spending", "Show Spending Notifications"],
        ["names", "Show Item/Mob Names"],
        ["quantity", "Show Notification Quantity"],
    ],
    "Sound Events": [
        ["receiveSound", "Sound When Receiving Money"],
        ["spendSound", "Sound When Spending Money"],
        ["jobSound", "Job Reward Sound"],
        ["auctionSound", "Auction Sale Sound"],
    ],
    "HUD Theme & Effects": [
        ["color", "HUD Text Color", ["White", "Pink", "Purple", "Gold", "Green"]],
        ["boldBalance", "Bold Balance Text"],
    ],
    "Number Formatting": [
        ["mode", "Money Display Format", ["Full", "Compact", "Smart"]],
        ["cents", "Display Cents", ["Always", "Hide .00", "Never"]],
        ["group", "Thousands Separator", ["None", "Comma", "Period", "Space"]],
        ["decimal", "Decimal Separator", ["Period", "Comma"]],
    ],
    "General Sound Settings": [
        ["sound", "Enable Money Sounds"],
        ["volume", "Sound Volume (%)", [25, 50, 75, 100]],
        ["effect", "Money Sound Effect", ["XP Orb", "Coin", "Soft"]],
        ["combineSound", "Combine Rapid Repeated Sounds"],
    ],
};
const defaults = [
    ["hud", "HUD Enabled by Default"],
    ["position", "Default HUD Position", HUD_POSITIONS],
    ["actionbar", "Actionbar Enabled by Default"],
    ["notifications", "Notifications Enabled by Default"],
    ["duration", "Default Notification Duration (seconds)", DURATIONS],
    ["sound", "Money Sounds Enabled by Default"],
    ["compact", "Compact Numbers Enabled by Default"],
    ["confirmBuy", "Default Shop Purchase Confirmation"],
    ["confirmSell", "Default Shop Sale Confirmation"],
    ["confirmAuctionBuy", "Default Auction Purchase Confirmation"],
    ["confirmAuctionList", "Default New Auction Listing Confirmation"],
];
function money(raw) {
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(raw)) return;

    const amount = Number(raw.replace(",", "."));
    if (amount <= 2147483647.99) return amount;
}
export function editorFor(name, p) {
    if (name === "Order Settings")
        return [
            [
                ["orders", "Enable Order Placement and Deliveries"],
                [
                    "orderActive",
                    "Maximum Active Orders per Player (1–100)",
                    "text",
                    (raw) => (/^\d+$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 100 ? Number(raw) : undefined),
                ],
                [
                    "orderQuantity",
                    "Maximum Quantity per Order (1–1000000)",
                    "text",
                    (raw) => (/^\d+$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 1000000 ? Number(raw) : undefined),
                ],
                [
                    "minimum",
                    "Minimum Price per Item (dollars)",
                    "text",
                    (raw) => {
                        const amount = money(raw);
                        if (amount > 0) return amount;
                    },
                ],
                ["orderDays", "Order Duration (days)", [1, 3, 7, 14, 30]],
            ],
            () => ({ ...serverOptions(), minimum: serverOptions().orderMinimum / 100 }),
            ({ minimum, ...changes }) => {
                if (minimum !== undefined) changes.orderMinimum = Math.round(minimum * 100);
                saveServerOptions(changes);
            },
        ];
    if (name === "Bounty Settings")
        return [
            [
                ["bounties", "Enable Bounty Placement and Claims"],
                ["bountyAnnouncements", "Announce Bounties to Everyone"],
                [
                    "minimum",
                    "Minimum Contribution (dollars)",
                    "text",
                    (raw) => {
                        const amount = money(raw);
                        if (amount > 0) return amount;
                    },
                ],
            ],
            () => ({ ...serverOptions(), minimum: serverOptions().bountyMinimum / 100 }),
            ({ minimum, ...changes }) => {
                if (minimum !== undefined) changes.bountyMinimum = Math.round(minimum * 100);
                saveServerOptions(changes);
            },
        ];
    if (serverFields[name]) return [serverFields[name], serverOptions, saveServerOptions];
    if (personal[name])
        return [
            personal[name],
            () => {
                const options = getDisplayOptions(p);

                return {
                    ...options,
                    hud: hasMoneyHud(p),
                    actionbar: hasMoneyActionbar(p),
                    position: getHudPosition(p),
                    sound: hasMoneySound(p),
                    mode: options.smart ? "Smart" : hasCompactMoney(p) ? "Compact" : "Full",
                };
            },
            (changes) => {
                const next = { ...getDisplayOptions(p), ...changes };
                if (next.group === next.decimal) return sendChat(p, "Choose different thousands and decimal separators.");
                if ("mode" in changes && (next.smart || changes.mode === "Smart")) changes.smart = changes.mode === "Smart";
                if ("hud" in changes) setMoneyHud(p, changes.hud);
                if ("actionbar" in changes) setMoneyActionbar(p, changes.actionbar);
                if ("position" in changes) setHudPosition(p, changes.position);
                if ("sound" in changes) setMoneySound(p, changes.sound);
                if ("mode" in changes) setCompactMoney(p, changes.mode === "Compact");

                const options = Object.fromEntries(
                    Object.entries(changes).filter(([key]) => !["hud", "actionbar", "position", "sound", "mode"].includes(key)),
                );
                if (Object.keys(options).length) saveDisplayOptions(p, options);
                if (changes.payRequests === false) clearInbox(p.id);
                syncMoneyHud(p);
                syncMoneyActionbar(p);
            },
        ];
    if (name === "Default Player Settings") return [defaults, getMoneyPersonalDefaults, setMoneyPersonalDefaults];
    if (name === "General Economy")
        return [
            [
                ["start", "Starting Money", "text", money],
                ["pay", "Enable /pay"],
                ["sidebar", "Enable Money Sidebar"],
                ["belowname", "Enable Below-Name Money Display"],
            ],
            () => ({
                start: getStartMoneyCents() / 100,
                pay: serverOptions().pay,
                sidebar: serverOptions().sidebar,
                belowname: serverOptions().belowname,
            }),
            ({ start, ...options }) => {
                const before = getStartMoneyCents();
                if (start !== undefined) setStartMoneyCents(Math.round(start * 100));
                try {
                    if (Object.keys(options).length) saveServerOptions(options);
                    if (options.pay === false) clearRequests();
                } catch (error) {
                    if (start !== undefined) setStartMoneyCents(before);
                    throw error;
                }
            },
        ];
    if (name === "Logging & History")
        return [
            [["logging", "Enable Persistent Transaction Logging"]],
            () => ({ logging: getMoneyLoggingEnabled() }),
            (v) => {
                if (!setMoneyLoggingEnabled(v.logging, p)) sendChat(p, "Logging could not be changed safely.");
            },
        ];
}
export async function showEditor(player, title, admin, editor) {
    return editFields(player, title, admin, ...editor);
}
