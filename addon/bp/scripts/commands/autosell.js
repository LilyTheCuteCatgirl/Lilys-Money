import { CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus, Player, system } from "@minecraft/server";
import { getCommandSource, isCommandBlock } from "../modules/commandSource.js";
import { chatText, sendChat } from "../modules/chat.js";
import { openAutoSell } from "../modules/autosell/ui.js";
import { reportAutoSellItem } from "../modules/autosell/service.js";

export function registerAutoSellCommand(registry) {
    registry.registerEnum("lilymoney:autosell_state", ["on", "off"]);
    registry.registerCommand(
        {
            name: "lilymoney:autosell",
            description: "Manage Auto Sell /autosell [item] [on/off]",
            permissionLevel: CommandPermissionLevel.Any,
            cheatsRequired: false,
            optionalParameters: [
                { name: "item", type: CustomCommandParamType.ItemType },
                { name: "lilymoney:autosell_state", type: CustomCommandParamType.Enum },
            ],
        },
        (origin, item, state) => {
            const player = getCommandSource(origin);
            if (isCommandBlock(origin) || !(player instanceof Player))
                return { status: CustomCommandStatus.Failure, message: chatText("§cOnly players can use /autosell.") };
            if ((item !== undefined && typeof item?.id !== "string") || (state !== undefined && (!item || !["on", "off"].includes(state))))
                return { status: CustomCommandStatus.Failure, message: chatText("§cUse /autosell [item] [on/off].") };
            system.run(async () => {
                if (player.isValid === false) return;
                try {
                    if (item) reportAutoSellItem(player, item.id, state);
                    else await openAutoSell(player);
                } catch (error) {
                    console.warn(`[LilyMoney Auto Sell] Command refused: ${error}`);
                    if (player.isValid !== false) sendChat(player, "§cAuto Sell unavailable. Check the Content Log.");
                }
            });

            return { status: CustomCommandStatus.Success };
        },
    );
}
