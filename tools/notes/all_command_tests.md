


this file is a small "temporary" thingy where ill put all the commands
that should be posible and should work with "->" and what they shouldd show 

# all command tests ideas


## /pay command
- "/pay @s 14" -> you cant pay yourself
- "/pay @s 14.37" -> you cant pay yourself

- "/pay <name_of_online_play> 14" -> pay that player
- "/pay <name_of_online_play> 14.37" -> pay that player

## /payrequest, /payaccept and /paydeny
- Alice uses /payrequest Bob 1.25. Bob sees the amount. Check both balances and history are unchanged.
- Bob uses /payaccept. Bob pays Alice exactly $1.25 and logging records one normal PAY with Bob as actor.
- Repeat /payaccept and verify no second payment. Compare the record with /pay Alice 1.25.
- Request from Alice and Cara. Bare /payaccept lists both. /paydeny Cara removes only Cara. /payaccept Alice pays Alice.
- With two new requests, /paydeny clears both. No money or history changes.
- Try a quoted player name, self, multiple targets, zero, negatives, three decimals and duplicate requests.
- Check expiration after 1,200 ticks, logout, insufficient funds, a full recipient wallet and disabled payments.
- Toggle Personal Settings > Payment Requests off and back on. Old requests stay cleared. Direct /pay still works.
- Repeat with history disabled. Payments work and no PAY record appears.

## /shop command
- "/shop" -> opens the shop ui
- "/shop stone" -> opens the ui and search for "stone" 
- "/shop axe" -> opens the ui and search for "axe"
- "/shop blocks" -> opens the ui and search for "blocks"



# im to lay to write more for now so ill do it later :3



## /bounty
- /bounty opens the highest-first list with Place a new bounty first. Search known offline players and paginate.
- Alice runs /bounty add Bob, selects Bob and enters 1.25 in the UI; Cara adds 2.75 the same way. Verify balances, one combined $4 bounty and one BOUNTY_ADD per contribution.
- /bounty add opens the player search; /bounty add l lists matching online and known offline names, case-insensitively. Quote names with spaces.
- Place and increase a bounty on yourself through the player picker and amount UI. Verify escrow and logs; self-inflicted deaths cannot claim it, but another player can.
- Try a search with no matching names, a partial search matching several players, negative amounts, more than two decimals, insufficient money and maximum balance. Check that errors and money amounts are coloured correctly. No money or history changes on failures.
- Bob dies to the environment: the bounty remains. Bob dies to a player: the killer receives exactly $4 and one BOUNTY_CLAIM. Test both melee and projectiles.
- Repeat death and verify no duplicate payout. If the killer is at the balance cap, the bounty remains.
- Restart the world with an active bounty. Verify it persists and can be claimed.
- Disable bounties in settings: placement and claims pause, the placement button is hidden, escrow remains and admins can still refund; re-enable and claim.
- Admin cancels a bounty: each contributor (including offline) receives their contribution and one BOUNTY_REFUND. If any refund would exceed the balance cap, all remain unchanged.
- Check HUD, sounds, announcements setting and history with logging on/off. Verify old worlds, balances and existing features remain unchanged.

## Money display settings
- In a new world, verify the HUD, sidebar and below-name are on and actionbar is off.
- Personal Settings > HUD & Appearance > Basic HUD Settings: enable the actionbar, toggle the HUD independently, check changes in balance and number formatting, then disable the actionbar and let it fade.
- Rejoin and restart the world; verify personal choices persist and unconfigured players follow Default Player Settings.
- Admin: General Economy > Enable Below-Name Money Display. Verify whole dollars under other players’ names, then enable the sidebar at the same time. Toggle either off independently. Verify balances, joins, leaves, and unrelated scoreboard displays are unaffected.

## /order
- /order opens newest-first orders with My Orders, Search Items and Sort first; Create New Order is inside My Orders. /order diamond opens matching orders highest unit price first, with Create Diamond Order first. Verify native autocomplete and item IDs.
- Create an order for 64 diamonds at $1.25/item. Check confirmation shows $80.00; cancel once, then confirm. Verify one ORDER_CREATE and exactly $80 deducted.
- A supplier delivers 20; verify $25 paid, 20 ready to collect, 44 still needed and $55 reserved. Test two suppliers with the same open confirmation: stale confirmation cannot remove items or pay twice.
- Verify renamed, enchanted, damaged, locked, custom-data, special containers and unsupported items are rejected without removing anything. Test insufficient balance and full supplier balance.
- Collect part/all of delivered items, including with a nearly full inventory. Confirm no items are dropped, deleted or duplicated; cancel remaining order and verify unused escrow is returned and delivered items remain.
- Test an offline buyer, restart, expiry while /ah disabled, offline refund, refund exceeding balance cap and later recovery. Test disabled orders: no new orders or deliveries, collection/refund remains possible.
- Test log types ORDER_CREATE, ORDER_FULFILL and ORDER_REFUND, order HUD filter, sound, admin settings, stale forms, and all old commands.


## Auction house browse controls
- /ah opens with My Items, Search Items and Sort. Search by item name, ID, seller or enchantment, cancel the search form, and clear the filter. Try no matches.
- Cycle Newest, Cheapest and Most Expensive (total listing price). Check ordering, pagination and that the selected sort remains after visiting an auction or My Items. A new /ah session starts with the admin-configured default; other players are unaffected.


## Auto Sell (Bedrock 26.10+ pickup event)
- `/autosell` opens the menu. Only enabled items show initially. Search for disabled Shop items, enable one, clear search to return to the enabled list, navigate pages, toggle, pause/resume, and close without changes.
- `/autosell cobblestone on`, `/autosell cobblestone off`, and `/autosell cobblestone` use item autocomplete and change only that player's saved preference.
- Mine with Fortune, Silk Touch, and pick up dropped stacks with another player nearby. Picking up an enabled ordinary item sells all matching ordinary items in inventory up to the current Shop transaction limit. Test partial stacks merging into existing inventory, duplicate stack entries in one pickup, and native pickup collection shapes. Items that cannot be picked up because the inventory is completely full stay on the ground; no sale occurs until the pickup succeeds.
- Enable a new item while holding multiple stacks and verify one immediate sale at the current price. An already-enabled on command, disabling, enabling while paused, and resuming do not sweep inventory. Renamed/lore items are not sold; direct Shop purchases or AH/Order collections do not trigger sales until a matching pickup or off-to-on transition. Test a reduced Shop transaction limit and confirm the excess stays in inventory.
- Disable Shop, Shop selling, or Auto Sell in Server Settings > Shop Settings, or remove/change the selling offer; ensure no stale sale.
- Reconnect/reload; enabled items and pause remain. Check grouped `AUTO_SELL` history and Shop HUD notifications. Test balance cap and failure handling.
- On engines without the pickup event, all other commands continue working and Auto Sell shows unavailable. No background inventory scan.
