export function chatText(text) {
    return "§r<§dLily's money§r> " + text;
}

export function sendChat(player, text) {
    player.sendMessage(chatText(text));
}
