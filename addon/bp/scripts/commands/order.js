import { CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus, Player, system } from "@minecraft/server";
import { chatText, sendChat } from "../modules/chat.js";
import { getCommandSource, isCommandBlock } from "../modules/commandSource.js";
import { openOrders } from "../modules/order/ui.js";

export function registerOrderCommand(registry) {
    registry.registerCommand(
        {
            name: "lilymoney:order",
            description: "Browse item orders /order [item]",
            permissionLevel: CommandPermissionLevel.Any,
            cheatsRequired: false,
            optionalParameters: [{ name: "item", type: CustomCommandParamType.ItemType }],
        },
        (origin, item) => {
            const player = getCommandSource(origin);
            if (isCommandBlock(origin) || !(player instanceof Player))
                return { status: CustomCommandStatus.Failure, message: chatText("§cOnly players can use /order.") };

            const id = item?.id;
            if (item !== undefined && typeof id !== "string")
                return { status: CustomCommandStatus.Failure, message: chatText("§cChoose an item type.") };
            system.run(async () => {
                if (player.isValid === false) return;
                try {
                    await openOrders(player, id);
                } catch (error) {
                    console.warn(`[LilyMoney orders] UI refused: ${error}`);
                    if (player.isValid !== false) sendChat(player, "§cOrders unavailable. Check the Content Log.");
                }
            });

            return { status: CustomCommandStatus.Success };
        },
    );
}
