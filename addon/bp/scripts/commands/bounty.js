import { CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus, Player, system } from "@minecraft/server";
import { chatText, sendChat } from "../modules/chat.js";
import { getCommandSource, isCommandBlock } from "../modules/commandSource.js";
import { openBounties, openBountyPlacement } from "../modules/bounty/ui.js";

const failure = (message) => ({ status: CustomCommandStatus.Failure, message: chatText(`§c${message}`) });
const success = () => ({ status: CustomCommandStatus.Success });

export function registerBountyCommand(registry) {
    registry.registerEnum("lilymoney:bounty_action", ["add"]);
    registry.registerCommand(
        {
            name: "lilymoney:bounty",
            description: "Browse bounties or use /bounty add [player search]",
            permissionLevel: CommandPermissionLevel.Any,
            cheatsRequired: false,
            optionalParameters: [
                { name: "lilymoney:bounty_action", type: CustomCommandParamType.Enum },
                { name: "player", type: CustomCommandParamType.String },
            ],
        },
        (origin, action, raw) => {
            const player = getCommandSource(origin);
            if (isCommandBlock(origin) || !(player instanceof Player)) return failure("Only players can use /bounty.");
            if (action !== undefined && action !== "add") return failure("Usage: /bounty add [player search]");
            if (raw !== undefined && typeof raw !== "string") return failure("Enter a player name or search text.");

            const search = raw?.trim();

            system.run(async () => {
                if (player.isValid === false) return;
                try {
                    if (action === undefined) await openBounties(player);
                    else await openBountyPlacement(player, search);
                } catch (error) {
                    console.warn(`[LilyMoney bounty] Command refused: ${error}`);
                    if (player.isValid !== false) sendChat(player, "§cBounty unavailable. Check the Content Log.");
                }
            });

            return success();
        },
    );
}
