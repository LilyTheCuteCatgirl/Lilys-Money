# bugs and things to fix

// TODO: test /pay and accepted payment requests in multiplayer with logging on and off
    check that only successful transfers create one normal PAY entry and verify balances after reconnecting

// FIXME: make the placed block protection in /job persistent
    currently after 30 minutes or after restarting the world the addon forgets which blocks were placed by players
    needs to be optimised so it doesnt cause lag or take up too much storage on big worlds

// FIXME: prevent infinite money from placing and breaking the same block over and over again with custom placement jobs
    maybe add a configurable delay before receiving the placement reward

// FIXME: job statistics can eventually reach the dynamic property storage limit and stop saving
    reuse the chunked storage system or separate statistics into smaller databases

// TODO: add support for potions in /ah and /shop

// TODO: add suport for shulker boxes in /ah and /shop
    check the new ItemInventoryComponent support in bedrock 26.60

// TODO: add a way for admins to recover old auction listings containing unsupported items


# optimisation

// TODO: optimise /ah searching, sorting and loading
    especially when there are thousands of active and expired auctions

// TODO: investigate moneylogging.js performance
    especially when saving structures, rotating storage, recovering data and processing lots of job rewards

// TODO: check HUD performance with 40 players receiving lots of money notifications at the same time

// TODO: check if there are any unnecessary repeated functions that could be turned into shared modules

// TODO: check for unused functions, imports, settings and old code that can safely be removed

// TODO: make sure all caches are properly cleared when players leave and dont keep growing forever


# general improvements

// TODO: update /moneyhelp with all the new features and settings
    especially auction sorting, job cooldowns, transaction confirmations, item restrictions and server settings

- make /moneyhelp automatically display the current server settings instead of hardcoded values where possible

- make item compatibility checks shared between /shop and /ah

- make all money changing functions use consistent transaction handling and error recovery

- completely rework /buy and /sell


# testing

- update all_command_tests.md with all commands, aliases and possible arguments

- add automated tests for failed transactions, maximum balances and money duplication

- add automated tests for job reward protection and persistent placed blocks

- test /shop prices including crafting, smelting and other item conversions for infinite money glitches

- test all special item types in /ah and /shop and make sure they keep all their data

- test multiple players trying to buy the same auction at the same time

- test updating existing worlds from older versions without losing any saved data

- test performance with 1, 10, 15, 25 and 40 simultaneous players

- test performance on old worlds with thousands of scoreboard participants, auctions and money logs

- make sure npm run validate, npm run lint and npm test all pass before releasing


# later planned ideas:

- shop presets

- /order system
    /order -> opens a new ui with everything -> opens the first button being the my orders tab like in the /ah
    /order <item (with autocomplete)> -> opens the ui to search for people who have ordered that item AND on the first button have the option to make a new order with that item

- /bounty system
    /bounty -> opens a ui with all the names of the player that have a bounty on them classed from the person with the biggest bounty to the lowest and the first button being place a new bounty 
    /bounty add <player> <number> -> add a bounty to a player if 2 ormore players add a bounty to the same player the bounty gets added so it becomes a bigger bounty

- job presets


# later things that are not planned for now but would be very nice

- /trade

- a kind of stock market?


# 8crafter app todo/bug list

// TODO: overview when in all players looks weird

// TODO: rankings on all players overview page doesnt go up to 10 players but only 8

// TODO: add a compress tab in the job reward part

// FIXME: make ALL the graphs in the app use a better way of formatting

// TODO: make addon information tab up to date

// TODO: make the rescan button actually rescan the current world
