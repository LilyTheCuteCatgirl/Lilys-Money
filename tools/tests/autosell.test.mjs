import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { commerceFixture } from "./commerceFixture.mjs";

const cobble = "minecraft:cobblestone";
const dirt = "minecraft:dirt";

async function setup(t, supported = true) {
    const f = await commerceFixture(t);
    const logger = path.join(f.dir, "scripts/modules/logging/moneylogging.js");
    const code = fs.readFileSync(logger, "utf8");
    const signature = "export function logMoneyEvent(type, data = {}) {";
    fs.writeFileSync(
        logger,
        code.replace(signature, "export const entries = [];\n" + signature + "\n entries.push([type, normalizeMoneyEvent(type, data)]);"),
    );
    let handler;
    let subscriptions = 0;
    f.world.beforeEvents.entityItemPickup = {
        subscribe() {
            assert.fail("Auto Sell must not subscribe to the restricted before-event");
        },
    };
    if (supported)
        f.world.afterEvents.entityItemPickup = {
            subscribe(fn) {
                subscriptions++;
                handler = fn;
            },
        };

    const props = new Map();

    for (const p of [f.buyer, f.seller]) {
        const personal = new Map();
        props.set(p.id, personal);
        p.getDynamicProperty = (key) => personal.get(key);
        p.setDynamicProperty = (key, value) => personal.set(key, value);
        p.dimension = { id: "overworld" };
    }
    const service = await f.load("scripts/modules/autosell/service.js");
    const pref = await f.load("scripts/modules/autosell/preferences.js");
    const shop = await f.load("scripts/modules/shop/storage.js");
    const settings = await f.load("scripts/modules/settings/server.js");
    const { entries } = await f.load("scripts/modules/logging/moneylogging.js");
    const saveOffer = (price = 50, allowSell = true) =>
        assert.equal(
            shop.saveShop({
                v: 2,
                categories: [
                    {
                        name: "Blocks",
                        items: [
                            { id: cobble, buy: 100, sell: price, allowBuy: true, allowSell },
                            { id: dirt, buy: 70, sell: 5, allowBuy: true, allowSell: true },
                        ],
                    },
                ],
            }),
            true,
        );
    saveOffer();
    const previousIntervals = f.intervals.size;
    service.registerAutoSell();
    assert.equal(f.intervals.size, previousIntervals);
    f.online.push(f.buyer, f.seller);
    const pickup = (player, ...items) => handler?.({ entity: player, items });
    const stack = (amount = 64, id = cobble) => new f.ItemStack(id, amount);
    const put = (player, amount, slot = 0, id = cobble) => player.inventory.setItem(slot, stack(amount, id));
    const count = (player, id = cobble) => {
        let amount = 0;

        for (let i = 0; i < player.inventory.size; i++) {
            const item = player.inventory.getItem(i);
            if (item?.typeId === id) amount += item.amount;
        }

        return amount;
    };
    const flush = () => f.scheduled.shift()?.();

    return {
        ...f,
        ...service,
        ...pref,
        ...settings,
        saveOffer,
        pickup,
        stack,
        put,
        count,
        flush,
        entries,
        props,
        subscriptions: () => subscriptions,
    };
}

test("enabling and qualifying pickups sell the entire matching inventory; history is grouped", async (t) => {
    const f = await setup(t);
    assert.equal(f.autoSellAvailable(), true);
    assert.equal(f.autoSellPreferences(f.buyer).items.size, 0);
    f.put(f.buyer, 32);
    f.put(f.buyer, 7, 1, dirt);
    f.pickup(f.buyer, f.stack(3));
    assert.equal(f.count(f.buyer), 32);
    const enabled = f.setAutoSellItem(f.buyer, cobble, "on");
    assert.match(enabled, /Sold 32 for \$16.00/);
    assert.equal(f.count(f.buyer), 0);
    assert.equal(f.count(f.buyer, dirt), 7);
    assert.equal(f.balance(f.buyer), 2600);

    // Directly added items don't sell until a matching ordinary pickup triggers the sweep.
    f.put(f.buyer, 35);
    f.pickup(f.buyer, f.stack(3));
    assert.equal(f.count(f.buyer), 0);
    assert.equal(f.balance(f.buyer), 4350);

    // The total matching inventory is sold, including stacks not just picked up.
    f.put(f.buyer, 32);
    f.put(f.buyer, 5, 2);
    f.pickup(f.buyer, f.stack(5));
    assert.equal(f.count(f.buyer), 0);
    assert.equal(f.count(f.buyer, dirt), 7);
    assert.equal(f.balance(f.buyer), 6200);
    assert.equal(f.entries.length, 0);
    assert.equal(f.scheduled.length, 1);
    f.flush();
    assert.deepEqual(f.entries, [["AUTO_SELL", ["8", "Buyer", cobble, "Cobblestone", 104, 5200, 6200]]]);
    assert.equal(f.scheduled.length, 0);
});

test("non-iterable native pickup collections and directly exposed stacks trigger matching inventory sales", async (t) => {
    const f = await setup(t);
    f.setAutoSellItem(f.buyer, cobble, "on");
    f.setAutoSellItem(f.buyer, dirt, "on");
    const containers = [
        () => ({ 0: f.stack(2), 1: f.stack(3, dirt), length: 2 }),
        () => {
            const array = [f.stack(2), f.stack(3, dirt)];
            Object.defineProperty(array, Symbol.iterator, { value: undefined });

            return array;
        },
        () => ({ 0: f.stack(2), 1: f.stack(3, dirt) }),
        () => ({ size: 2, get: (i) => (i === 0 ? f.stack(2) : f.stack(3, dirt)) }),
        () => new Set([f.stack(2), f.stack(3, dirt)]),
    ];
    let balance = 1000;

    for (const payload of containers) {
        f.put(f.buyer, 6);
        f.put(f.buyer, 7, 1, dirt);
        f.handleAutoSellPickup({ entity: f.buyer, items: payload() });
        balance += 335;
        assert.equal(f.balance(f.buyer), balance);
        assert.equal(f.count(f.buyer), 0);
        assert.equal(f.count(f.buyer, dirt), 0);
    }
    f.put(f.buyer, 5);
    f.handleAutoSellPickup({ entity: f.buyer, items: f.stack(2) });
    assert.equal(f.count(f.buyer), 0);
    assert.equal(f.balance(f.buyer), balance + 250);
    assert.equal(f.scheduled.length, 1);
});

test("unknown or malformed pickup payloads keep all items and provide a stage-specific error", async (t) => {
    const f = await setup(t);
    f.setAutoSellItem(f.buyer, cobble, "on");
    f.put(f.buyer, 12);
    for (const items of [{ unexpected: true }, { 0: f.stack(2), length: 2 }, undefined]) {
        f.handleAutoSellPickup({ entity: f.buyer, items });
        assert.equal(f.balance(f.buyer), 1000);
        assert.equal(f.count(f.buyer), 12);
    }
    assert.equal(f.scheduled.length, 0);
});

test("preferences are personal, persistent, pause keeps the item list and toggle/off are idempotent", async (t) => {
    const f = await setup(t);
    f.setAutoSellItem(f.buyer, cobble);
    assert.equal(f.autoSellPreferences(f.seller).items.size, 0);
    f.saveAutoSellPreferences(f.buyer, true, f.autoSellPreferences(f.buyer).items);
    f.forgetAutoSellPreferences(f.buyer.id);
    assert.equal(f.autoSellPreferences(f.buyer).paused, true);
    assert.equal(f.autoSellPreferences(f.buyer).items.has(cobble), true);
    f.put(f.buyer, 4);
    f.pickup(f.buyer, f.stack(4));
    assert.equal(f.count(f.buyer), 4);
    assert.equal(f.balance(f.buyer), 1000);
    f.setAutoSellItem(f.buyer, cobble, "off");
    f.setAutoSellItem(f.buyer, cobble, "off");
    assert.equal(f.autoSellPreferences(f.buyer).items.size, 0);
});

test("unsupported runtimes and disabled Shop/sell/Auto Sell never intercept pickups", async (t) => {
    const old = await setup(t, false);
    assert.equal(old.autoSellAvailable(), false);
    assert.match(old.setAutoSellItem(old.buyer, cobble, "on"), /unavailable/);
    const f = await setup(t);
    f.setAutoSellItem(f.buyer, cobble, "on");
    for (const key of ["shop", "sell", "autosell"]) {
        f.saveServerOptions({ [key]: false });
        f.put(f.buyer, 3);
        f.pickup(f.buyer, f.stack(3));
        assert.equal(f.count(f.buyer), 3);
        assert.equal(f.balance(f.buyer), 1000);
        f.saveServerOptions({ [key]: true });
    }
});

test("Shop price and permission are read at pickup, not when enabled", async (t) => {
    const f = await setup(t);
    f.setAutoSellItem(f.buyer, cobble, "on");
    f.saveOffer(75);
    f.put(f.buyer, 2);
    f.pickup(f.buyer, f.stack(2));
    assert.equal(f.count(f.buyer), 0);
    assert.equal(f.balance(f.buyer), 1150);
    f.saveOffer(75, false);
    f.put(f.buyer, 2);
    f.pickup(f.buyer, f.stack(2));
    assert.equal(f.count(f.buyer), 2);
    assert.equal(f.balance(f.buyer), 1150);
});

test("custom and unsupported stacks are not sold, even with matching ordinary inventory", async (t) => {
    const f = await setup(t);
    f.setAutoSellItem(f.buyer, cobble, "on");
    f.put(f.buyer, 16);
    const custom = f.stack(3);
    custom.nameTag = "Important";
    f.buyer.inventory.setItem(1, custom);
    f.pickup(f.buyer, custom);
    f.pickup(f.buyer, f.stack(1, "minecraft:dirt"));
    const lore = f.stack(2);
    lore.setLore(["Important"]);
    f.buyer.inventory.setItem(2, lore);
    f.pickup(f.buyer, lore);
    assert.equal(f.count(f.buyer), 21);
    assert.equal(f.balance(f.buyer), 1000);
    assert.equal(f.scheduled.length, 0);
});

test("the configured Shop cap applies once per matching item type even for events reporting multiple stacks", async (t) => {
    const f = await setup(t);
    f.saveServerOptions({ maxItems: 2 });
    f.put(f.buyer, 5);
    f.setAutoSellItem(f.buyer, cobble, "on");
    assert.equal(f.count(f.buyer), 3);
    assert.equal(f.balance(f.buyer), 1100);
    f.put(f.buyer, 5);
    f.pickup(f.buyer, f.stack(1), f.stack(1), f.stack(1));
    assert.equal(f.count(f.buyer), 3);
    assert.equal(f.balance(f.buyer), 1200);
    f.saveServerOptions({ maxItems: 64 });
    f.pickup(f.buyer, f.stack(1));
    assert.equal(f.count(f.buyer), 0);
    assert.equal(f.balance(f.buyer), 1350);
    f.pickup(f.buyer, f.stack(1));
    assert.equal(f.balance(f.buyer), 1350);
    assert.equal(f.scheduled.length, 1);
});

test("only off-to-on transitions sell once; pausing, resuming, disabling and repeat on never sweep", async (t) => {
    const f = await setup(t);
    f.put(f.buyer, 4);
    f.setAutoSellItem(f.buyer, cobble, "on");
    assert.equal(f.count(f.buyer), 0);
    assert.equal(f.balance(f.buyer), 1200);
    f.put(f.buyer, 8);
    f.setAutoSellItem(f.buyer, cobble, "on");
    assert.equal(f.count(f.buyer), 8);
    f.saveAutoSellPreferences(f.buyer, true, f.autoSellPreferences(f.buyer).items);
    f.put(f.buyer, 7, 1, dirt);
    f.setAutoSellItem(f.buyer, dirt, "on");
    assert.equal(f.count(f.buyer, dirt), 7);
    f.saveAutoSellPreferences(f.buyer, false, f.autoSellPreferences(f.buyer).items);
    assert.equal(f.count(f.buyer), 8);
    assert.equal(f.count(f.buyer, dirt), 7);
    f.setAutoSellItem(f.buyer, cobble, "off");
    assert.equal(f.count(f.buyer), 8);
    f.setAutoSellItem(f.buyer, cobble, "on");
    assert.equal(f.count(f.buyer), 0);
    assert.equal(f.count(f.buyer, dirt), 7);
    assert.equal(f.balance(f.buyer), 1600);
});

test("initial enable and subsequent ordinary pickups preserve custom matching items", async (t) => {
    const f = await setup(t);
    f.put(f.buyer, 6);
    const named = f.stack(3);
    named.nameTag = "Important";
    f.buyer.inventory.setItem(1, named);
    f.setAutoSellItem(f.buyer, cobble, "on");
    assert.equal(f.count(f.buyer), 3);
    assert.equal(f.buyer.inventory.getItem(1).nameTag, "Important");
    assert.equal(f.balance(f.buyer), 1300);
    f.put(f.buyer, 8);
    f.pickup(f.buyer, f.stack(1));
    assert.equal(f.count(f.buyer), 3);
    assert.equal(f.buyer.inventory.getItem(1).nameTag, "Important");
    assert.equal(f.balance(f.buyer), 1700);
});

test("initial sale failure leaves inventory intact while enable remains saved", async (t) => {
    const f = await setup(t);
    f.put(f.buyer, 64);
    f.dollars.setScore(f.buyer.scoreboardIdentity, 2147483647);
    f.cents.setScore(f.buyer.scoreboardIdentity, 99);
    const result = f.setAutoSellItem(f.buyer, cobble, "on");
    assert.match(result, /enabled/);
    assert.doesNotMatch(result, /Sold/);
    assert.equal(f.count(f.buyer), 64);
    assert.equal(f.autoSellPreferences(f.buyer).items.has(cobble), true);
    assert.equal(f.scheduled.length, 0);
});

test("inventory write failure and partial scoreboard failure roll back the entire sale", async (t) => {
    const f = await setup(t);
    f.setAutoSellItem(f.buyer, cobble, "on");
    f.put(f.buyer, 1, 0);
    f.put(f.buyer, 1, 1);
    const setItem = f.buyer.inventory.setItem;
    let fail = true;
    f.buyer.inventory.setItem = (slot, item) => {
        if (slot === 1 && fail) {
            fail = false;
            throw new Error("failed inventory write");
        }
        setItem(slot, item);
    };
    f.pickup(f.buyer, f.stack(2));
    assert.equal(f.count(f.buyer), 2);
    assert.equal(f.balance(f.buyer), 1000);
    f.buyer.inventory.setItem = setItem;
    f.saveOffer(75);
    const writeCents = f.cents.setScore;
    fail = true;
    f.cents.setScore = (identity, score) => {
        if (fail) {
            fail = false;
            throw new Error("failed scoreboard write");
        }
        writeCents(identity, score);
    };
    f.pickup(f.buyer, f.stack(2));
    assert.equal(f.balance(f.buyer), 1000);
    assert.equal(f.count(f.buyer), 2);
    assert.equal(f.scheduled.length, 0);
});

test("balance cap refuses sale and keeps the pickup", async (t) => {
    const f = await setup(t);
    f.setAutoSellItem(f.buyer, cobble, "on");
    f.put(f.buyer, 5);
    f.dollars.setScore(f.buyer.scoreboardIdentity, 2147483647);
    f.cents.setScore(f.buyer.scoreboardIdentity, 99);
    f.pickup(f.buyer, f.stack(5));
    assert.equal(f.balance(f.buyer), 214748364799);
    assert.equal(f.count(f.buyer), 5);
    assert.equal(f.scheduled.length, 0);
});

test("player wrappers, multiple reported stacks and independent multiplayer preferences", async (t) => {
    const f = await setup(t);
    f.registerAutoSell();
    assert.equal(f.subscriptions(), 1);
    f.setAutoSellItem(f.buyer, cobble, "on");
    f.put(f.seller, 4);
    f.pickup(f.seller, f.stack(4));
    assert.equal(f.count(f.seller), 4);
    f.put(f.buyer, 10);
    f.pickup({ id: f.buyer.id, typeId: "minecraft:player" }, f.stack(2), f.stack(3), f.stack(10, "minecraft:dirt"));
    assert.equal(f.count(f.buyer), 0);
    assert.equal(f.balance(f.buyer), 1500);
    assert.equal(f.balance(f.seller), 0);
    f.put(f.buyer, 5);
    f.pickup({ id: f.buyer.id, typeId: "minecraft:zombie" }, f.stack(5));
    assert.equal(f.count(f.buyer), 5);
    assert.equal(f.balance(f.buyer), 1500);
});

test("non-pickup inventory changes do not cause any sale or polling", async (t) => {
    const f = await setup(t);
    f.setAutoSellItem(f.buyer, cobble, "on");
    f.put(f.buyer, 20);
    assert.equal(f.count(f.buyer), 20);
    assert.equal(f.balance(f.buyer), 1000);
    assert.equal(f.scheduled.length, 0);
    // Disabled item preferences exit without accessing the inventory.
    f.seller.getComponent = () => assert.fail("Disabled player inventory must not be accessed");
    f.pickup(f.seller, f.stack(2));
    assert.equal(f.balance(f.seller), 0);
});
test("command registration uses native ItemType and on/off enum, no pause command", async (t) => {
    const f = await setup(t);
    const { CustomCommandParamType } = await f.load("node_modules/@minecraft/server/index.js");
    Object.assign(CustomCommandParamType, { ItemType: "item", Enum: "enum" });
    const { registerAutoSellCommand } = await f.load("scripts/commands/autosell.js");
    let def;
    let values;
    registerAutoSellCommand({
        registerEnum: (_name, choices) => {
            values = choices;
        },
        registerCommand: (definition) => {
            def = definition;
        },
    });
    assert.deepEqual(values, ["on", "off"]);
    assert.equal(def.name, "lilymoney:autosell");
    assert.deepEqual(
        def.optionalParameters.map((p) => p.type),
        ["item", "enum"],
    );
});

test("the menu defaults to enabled items, search reveals disabled items, clearing hides them again", async (t) => {
    const f = await setup(t);
    const ui = await f.load("node_modules/@minecraft/server-ui/index.js");
    const labels = [];
    ui.ActionFormData.prototype.button = function (label) {
        labels.push(label.replace(/§./g, ""));

        return this;
    };
    await f.load("scripts/modules/ui/8crafterUiAuto.js");
    const { openAutoSell } = await f.load("scripts/modules/autosell/ui.js");
    const select = (prefix) => ({ selection: labels.findIndex((s) => s.startsWith(prefix)) });
    const has = (prefix) => labels.some((s) => s.startsWith(prefix));
    f.put(f.buyer, 5);
    const steps = [
        () => {
            assert.equal(has("Cobblestone"), false);
            assert.equal(has("Dirt"), false);
            assert.equal(has("Filter:"), false);

            return select("Search Items");
        },
        () => ({ formValues: ["cobble"] }),
        () => {
            assert.equal(has("Cobblestone"), true);
            assert.equal(has("Dirt"), false);

            return select("Cobblestone");
        },
        () => select("Search:"),
        () => ({ formValues: [""] }),
        () => {
            assert.equal(has("Cobblestone"), true);
            assert.equal(has("Dirt"), false);

            return select("Pause Auto Sell");
        },
        () => {
            assert.equal(f.autoSellPreferences(f.buyer).paused, true);
            assert.equal(f.autoSellPreferences(f.buyer).items.has(cobble), true);

            return select("Resume Auto Sell");
        },
        () => select("Cobblestone"),
        () => {
            assert.equal(has("Cobblestone"), false);
            assert.equal(has("Dirt"), false);

            return { canceled: true };
        },
    ];
    f.buyer.nextForm = () => {
        assert.ok(steps.length, "unexpected form");
        const response = steps.shift()();
        if (response.selection !== undefined) assert.ok(response.selection >= 0);
        labels.length = 0;

        return response;
    };
    await openAutoSell(f.buyer);
    assert.equal(steps.length, 0);
    assert.equal(f.autoSellPreferences(f.buyer).paused, false);
    assert.equal(f.autoSellPreferences(f.buyer).items.has(cobble), false);
});
