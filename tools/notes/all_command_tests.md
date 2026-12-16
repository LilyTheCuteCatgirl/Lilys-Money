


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


