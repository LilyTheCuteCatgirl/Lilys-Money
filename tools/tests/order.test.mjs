import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { commerceFixture } from "./commerceFixture.mjs";

const diamond = "minecraft:diamond";
const prefix = "lilymoney:order_v1:";
const cap = 214748364799;
async function setup(t) {
    const f = await commerceFixture(t);
    // Capture normalized history payloads, not the physical Bedrock structure-backed logger.
    const logger = path.join(f.dir, "scripts/modules/logging/moneylogging.js");
    const code = fs.readFileSync(logger, "utf8");
    const signature = "export function logMoneyEvent(type, data = {}) {";
    assert.ok(code.includes(signature));
    fs.writeFileSync(
        logger,
        code.replace(signature, "export const events = [];\n" + signature + "\n events.push([type, normalizeMoneyEvent(type, data)]);"),
    );
    const { events } = await f.load("scripts/modules/logging/moneylogging.js");
    const trading = await f.load("scripts/modules/order/trading.js");
    const storage = await f.load("scripts/modules/order/storage.js");
    const items = await f.load("scripts/modules/order/items.js");
    const settings = await f.load("scripts/modules/settings/server.js");
    f.online.push(f.buyer, f.seller);
    const { ItemTypes } = await f.load("node_modules/@minecraft/server/index.js");
    ItemTypes.getAll = () => [
        { id: diamond },
        { id: "minecraft:diamond_block" },
        { id: "minecraft:diamond_sword" },
        { id: "minecraft:stone" },
    ];
    const create = (quantity = 8, price = 100) => {
        const result = trading.createOrder(f.buyer, diamond, quantity, price);
        assert.equal(result.ok, true, result.error);

        return storage.readOrder(result.id);
    };

    return { ...f, ...trading, ...storage, ...items, ...settings, create, events };
}
function setBalance(f, p, amount) {
    f.dollars.setScore(p.scoreboardIdentity, Math.floor(amount / 100));
    f.cents.setScore(p.scoreboardIdentity, amount % 100);
}
function give(f, player, amount, slot = 0, id = diamond) {
    const stack = new f.ItemStack(id, amount);
    player.inventory.setItem(slot, stack);

    return stack;
}

test("escrow, partial deliveries, cancellation and collection conserve money and items; log exact cents", async (t) => {
    const f = await setup(t);
    const r = f.create(8, 125);
    assert.equal(f.balance(f.buyer), 0);
    assert.equal(r.escrow, 1000);
    assert.deepEqual(f.events[0], ["ORDER_CREATE", ["8", "Buyer", "8", "Buyer", r.id, diamond, 8, 1000, 0, 1000]]);
    give(f, f.seller, 6);
    assert.equal(f.fulfillOrder(f.seller, r, 3).ok, true);
    assert.equal(f.balance(f.seller), 375);
    assert.equal(f.seller.inventory.getItem(0).amount, 3);
    const live = f.readOrder(r.id);
    assert.equal(live.delivered, 3);
    assert.equal(live.escrow, 625);
    assert.deepEqual(f.events[1], ["ORDER_FULFILL", ["7", "Seller", "8", "Buyer", r.id, diamond, 3, 375, 375, 625]]);
    assert.equal(f.fulfillOrder(f.seller, r, 3).ok, false); // stale menu
    assert.equal(f.cancelOrder(f.seller, live).ok, false);
    assert.equal(f.collectOrder(f.seller, live, 3).ok, false);
    assert.equal(f.cancelOrder(f.buyer, live).ok, true);
    assert.equal(f.balance(f.buyer), 625);
    assert.deepEqual(f.events[2], ["ORDER_REFUND", ["8", "Buyer", "8", "Buyer", r.id, diamond, 5, 625, 625, 0]]);
    const cancelled = f.readOrder(r.id);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(f.fulfillOrder(f.seller, cancelled, 1).ok, false);
    assert.equal(f.collectOrder(f.buyer, cancelled, 2).ok, true);
    assert.equal(f.buyer.inventory.getItem(0).amount, 2);
    assert.equal(f.collectOrder(f.buyer, cancelled, 1).ok, false);
    assert.equal(f.collectOrder(f.buyer, f.readOrder(r.id), 1).ok, true);
    assert.equal(f.buyer.inventory.getItem(0).amount, 3);
    assert.equal(f.readOrder(r.id), undefined);
    assert.equal(f.balance(f.buyer) + f.balance(f.seller), 1000);
});
test("offline buyer receives completed order after reconnect; new order ID is never reused", async (t) => {
    const f = await setup(t);
    const r = f.create(2, 100);
    f.online.splice(f.online.indexOf(f.buyer), 1);
    give(f, f.seller, 2);
    assert.equal(f.fulfillOrder(f.seller, r, 2).ok, true);
    assert.equal(f.seller.inventory.getItem(0), undefined);
    const finished = f.readOrder(r.id);
    assert.equal(finished.status, "completed");
    assert.equal(finished.escrow, 0);
    assert.equal(f.fulfillOrder(f.seller, finished, 1).ok, false);
    f.online.push(f.buyer);
    const reloaded = await import(pathToFileURL(path.join(f.dir, "scripts/modules/order/storage.js")).href + "?reload");
    assert.deepEqual(reloaded.readOrder(r.id), finished);
    assert.equal(f.collectOrder(f.buyer, finished, 2).ok, true);
    assert.equal(f.buyer.inventory.getItem(0).amount, 2);
    const later = f.create(1, 100);
    assert.notEqual(later.id, r.id);
    assert.equal(f.cancelOrder(f.buyer, finished).ok, false);
});
test("validates limits, money, owner and item variants; no invalid transaction logs", async (t) => {
    const f = await setup(t);

    for (const [q, p] of [
        [0, 1],
        [1.1, 100],
        [1000001, 1],
        [1, 0],
        [1, -1],
        [1, 1.5],
        [2, cap],
        [20, 100],
    ])
        assert.equal(f.createOrder(f.buyer, diamond, q, p).ok, false);
    for (const id of [
        "minecraft:diamond_sword",
        "minecraft:shulker_box",
        "minecraft:potion",
        "minecraft:filled_map",
        "other:diamond",
        "minecraft:firework_rocket",
    ])
        assert.equal(f.createOrder(f.buyer, id, 1, 100).ok, false);
    f.saveServerOptions({ orderMinimum: 50, orderActive: 1, orderQuantity: 8 });
    assert.equal(f.createOrder(f.buyer, diamond, 1, 49).ok, false);
    assert.equal(f.createOrder(f.buyer, diamond, 9, 50).ok, false);
    const r = f.create(2, 50);
    assert.equal(f.createOrder(f.buyer, diamond, 1, 50).ok, false);
    give(f, f.buyer, 2);
    assert.equal(f.fulfillOrder(f.buyer, r, 2).ok, false);
    const variants = [
        (s) => (s.nameTag = "Special"),
        (s) => s.setLore(["Enchant: custom"]),
        (s) => (s.damage = 3),
        (s) => (s.enchants = [{ type: { id: "minecraft:sharpness" }, level: 1 }]),
        (s) => s.setDynamicProperty("test:data", 1),
        (s) => (s.lockMode = "slot"),
        (s) => (s.keepOnDeath = true),
        (s) => s.setCanDestroy(["minecraft:stone"]),
    ];

    for (const mutate of variants) {
        const s = new f.ItemStack(diamond, 2);
        mutate(s);
        f.seller.inventory.setItem(0, s);
        assert.equal(f.inspectInventory(f.seller, diamond).count, 0);
        assert.equal(f.fulfillOrder(f.seller, r, 1).ok, false);
        assert.equal(f.seller.inventory.getItem(0).amount, 2);
    }
    assert.equal(f.events.length, 1);
    assert.equal(f.readOrder(r.id).escrow, 100);
});
test("partial collection respects space and does not merge into named stacks", async (t) => {
    const f = await setup(t);
    const r = f.create(3, 100);
    give(f, f.seller, 3);
    assert.equal(f.fulfillOrder(f.seller, r, 3).ok, true);
    const special = new f.ItemStack(diamond, 1);
    special.nameTag = "Do not touch";
    f.buyer.inventory.setItem(0, special);
    give(f, f.buyer, 63, 1);
    give(f, f.buyer, 64, 2, "minecraft:stone");
    const current = f.readOrder(r.id);
    assert.equal(f.inspectInventory(f.buyer, diamond).capacity, 1);
    assert.equal(f.collectOrder(f.buyer, current, 2).ok, false);
    assert.equal(f.collectOrder(f.buyer, current, 1).ok, true);
    assert.equal(f.buyer.inventory.getItem(0).nameTag, "Do not touch");
    assert.equal(f.buyer.inventory.getItem(1).amount, 64);
    assert.equal(f.readOrder(r.id).collected, 1);
    assert.equal(f.collectOrder(f.buyer, f.readOrder(r.id), 1).ok, false);
});
test("disabled orders reject placement and delivery but allow recovery and collection", async (t) => {
    const f = await setup(t);
    const r = f.create(3, 100);
    give(f, f.seller, 3);
    assert.equal(f.fulfillOrder(f.seller, r, 1).ok, true);
    f.saveServerOptions({ orders: false });
    assert.equal(f.createOrder(f.buyer, diamond, 1, 100).ok, false);
    assert.equal(f.fulfillOrder(f.seller, f.readOrder(r.id), 1).ok, false);
    assert.equal(f.cancelOrder(f.buyer, f.readOrder(r.id)).ok, true);
    assert.equal(f.collectOrder(f.buyer, f.readOrder(r.id), 1).ok, true);
    assert.equal(f.readOrder(r.id), undefined);
    assert.equal(f.balance(f.buyer), 900);
});
test("expiry refunds offline owners while auctions are disabled; claims never expire", async (t) => {
    const f = await setup(t);
    f.saveServerOptions({ orderDays: 1, auctions: false });
    const r = f.create(4, 100);
    give(f, f.seller, 1);
    assert.equal(f.fulfillOrder(f.seller, r, 1).ok, true);
    f.online.splice(f.online.indexOf(f.buyer), 1);
    const { registerExpiryTask } = await f.load("scripts/modules/auction/listings.js");
    registerExpiryTask(f.tickOrders);
    const timer = [...f.intervals.values()].find((x) => x.ticks === f.serverOptions().expiry);
    assert.ok(timer);
    // Drive the real shared timer through the 24-hour duration.
    for (let i = 0; i < 24; i++) timer.callback();
    assert.equal(f.balance(f.buyer), 900);
    assert.equal(f.readOrder(r.id).status, "expired");
    assert.equal(f.readOrder(r.id).escrow, 0);
    f.tickOrders(1728000 * 200);
    assert.equal(f.readOrder(r.id).delivered, 1);
    f.online.push(f.buyer);
    assert.equal(f.collectOrder(f.buyer, f.readOrder(r.id), 1).ok, true);
});
test("expiry retains capped or missing account escrow, owner recovers it later", async (t) => {
    const f = await setup(t);
    f.saveServerOptions({ orderDays: 1 });
    const r = f.create(2, 100);
    setBalance(f, f.buyer, cap);
    f.tickOrders(1728000);
    assert.equal(f.readOrder(r.id).status, "expired");
    assert.equal(f.readOrder(r.id).escrow, 200);
    assert.equal(f.cancelOrder(f.buyer, f.readOrder(r.id)).ok, false);
    setBalance(f, f.buyer, cap - 200);
    assert.equal(f.cancelOrder(f.buyer, f.readOrder(r.id)).ok, true);
    assert.equal(f.balance(f.buyer), cap);
    assert.equal(f.readOrder(r.id), undefined);
});
test("supplier at balance cap cannot lose inventory or release escrow", async (t) => {
    const f = await setup(t);
    const r = f.create(2, 100);
    setBalance(f, f.seller, cap);
    give(f, f.seller, 2);
    assert.equal(f.fulfillOrder(f.seller, r, 2).ok, false);
    assert.equal(f.seller.inventory.getItem(0).amount, 2);
    assert.deepEqual(f.readOrder(r.id), r);
    assert.equal(f.events.length, 1);
});
for (const stage of ["inventory", "score", "property", "silent property"]) {
    test(`failed delivery rolls back ${stage} writes, even after mutation`, async (t) => {
        const f = await setup(t);
        const r = f.create(2, 100);
        give(f, f.seller, 2);
        let once = true;
        if (stage === "inventory") {
            const set = f.seller.inventory.setItem;
            f.seller.inventory.setItem = (i, stack) => {
                set(i, stack);
                if (once) {
                    once = false;
                    throw Error("injected inventory write");
                }
            };
        } else if (stage === "score") {
            const set = f.dollars.setScore;
            f.dollars.setScore = (id, value) => {
                set(id, value);
                if (once) {
                    once = false;
                    throw Error("injected score write");
                }
            };
        } else {
            const set = f.world.setDynamicProperty;
            f.world.setDynamicProperty = (key, value) => {
                if (once && key === prefix + r.id) {
                    once = false;
                    if (stage === "silent property") return;
                    set(key, value);
                    throw Error("injected storage write");
                }
                set(key, value);
            };
        }
        assert.equal(f.fulfillOrder(f.seller, r, 2).ok, false);
        assert.equal(f.seller.inventory.getItem(0).amount, 2);
        assert.equal(f.balance(f.seller), 0);
        assert.deepEqual(f.readOrder(r.id), r);
        assert.equal(f.events.length, 1);
        assert.equal(f.fulfillOrder(f.seller, r, 2).ok, true);
    });
}
test("failed collect restores inventory and does not consume persistent delivery", async (t) => {
    const f = await setup(t);
    const r = f.create(2, 100);
    give(f, f.seller, 2);
    assert.equal(f.fulfillOrder(f.seller, r, 2).ok, true);
    const current = f.readOrder(r.id);
    const set = f.world.setDynamicProperty;
    let once = true;
    f.world.setDynamicProperty = (key, value) => {
        set(key, value);
        if (once && key === prefix + r.id) {
            once = false;
            throw Error("injected claim delete");
        }
    };
    assert.equal(f.collectOrder(f.buyer, current, 2).ok, false);
    assert.equal(f.buyer.inventory.getItem(0), undefined);
    assert.deepEqual(f.readOrder(r.id), current);
    assert.equal(f.collectOrder(f.buyer, current, 2).ok, true);
});
test("failed creation and refund restore escrow and wallets; recovery lock blocks after failed undo", async (t) => {
    const f = await setup(t);
    const set = f.world.setDynamicProperty;
    let reject = true;
    f.world.setDynamicProperty = (key, value) => {
        if (reject && key.startsWith(prefix)) {
            reject = false;
            set(key, value);
            throw Error("injected write");
        }
        set(key, value);
    };
    assert.equal(f.createOrder(f.buyer, diamond, 2, 100).ok, false);
    assert.equal(f.balance(f.buyer), 1000);
    assert.equal(f.listOrders().rows.length, 0);
    const r = f.create(2, 100);
    reject = true;
    assert.equal(f.cancelOrder(f.buyer, r).ok, false);
    assert.equal(f.balance(f.buyer), 800);
    assert.deepEqual(f.readOrder(r.id), r);
    f.world.setDynamicProperty = (key, value) => {
        if (key === prefix + r.id) {
            if (value === undefined) set(key, value);
            throw Error("injected failed rollback");
        }
        set(key, value);
    };
    assert.equal(f.cancelOrder(f.buyer, r).ok, false);
    assert.equal(f.properties.get("lilymoney:order_recovery_required"), true);
    assert.match(f.createOrder(f.buyer, diamond, 1, 100).error, /paused/);
});
test("malformed records are preserved and healthy orders remain readable", async (t) => {
    const f = await setup(t);
    const r = f.create(1, 100);
    f.properties.set(prefix + "888", '{"v":1}');
    assert.equal(f.listOrders().unreadable, 1);
    assert.equal(f.properties.get(prefix + "888"), '{"v":1}');
    assert.deepEqual(f.readOrder(r.id), r);
    assert.equal(f.cancelOrder(f.buyer, r).ok, true);
});
test("order command uses native item parameter and filtered create UI with explicit confirmation", async (t) => {
    const f = await setup(t);
    const ui = await f.load("node_modules/@minecraft/server-ui/index.js");

    for (const Form of [ui.ActionFormData, ui.ModalFormData]) {
        Form.prototype.title = function (text) {
            this.caption = text.replace(/§./g, "");

            return this;
        };
        Form.prototype.button = function (text) {
            (this.buttons ??= []).push(text.replace(/§./g, ""));

            return this;
        };
        Form.prototype.body = function (text) {
            this.description = text.replace(/§./g, "");

            return this;
        };
        Form.prototype.show = function (player) {
            return player.nextForm(this);
        };
    }
    await f.load("scripts/modules/ui/8crafterUiAuto.js");
    const { CustomCommandParamType, CustomCommandStatus } = await f.load("node_modules/@minecraft/server/index.js");
    Object.assign(CustomCommandParamType, { ItemType: "ItemType" });
    Object.assign(CustomCommandStatus, { Success: "success", Failure: "failure" });
    const { registerOrderCommand } = await f.load("scripts/commands/order.js");
    let run;
    registerOrderCommand({
        registerCommand(def, callback) {
            assert.equal(def.name, "lilymoney:order");
            assert.equal(def.optionalParameters[0].type, "ItemType");
            run = callback;
        },
    });
    const origin = { sourceEntity: f.buyer };
    assert.equal(run(origin, "diamond").status, "failure");
    const steps = [
        ["Lily's Money - Orders", "My Orders", { canceled: true }],
        ["Orders - Diamond", "Create Diamond Order", { selection: 0 }],
        ["Order Diamond", undefined, { formValues: ["4", "1.25"] }],
        ["Place Order?", "Cancel", { selection: 1 }, /\$5\.00/],
        ["Orders - Diamond", "Create Diamond Order", { canceled: true }],
    ];
    f.buyer.nextForm = (form) => {
        const [title, first, res, body] = steps.shift();
        assert.equal(form.caption, title);
        if (first) assert.equal(form.buttons[0], first);
        if (body) assert.match(form.description, body);

        return res;
    };
    assert.equal(run(origin).status, "success");
    await f.scheduled.shift()();
    assert.equal(run(origin, { id: diamond }).status, "success");
    await f.scheduled.shift()();
    assert.equal(steps.length, 0);
    assert.equal(f.listOrders().rows[0].quantity, 4);
    assert.equal(f.balance(f.buyer), 500);
});
test("order settings use cents and independent HUD category", async (t) => {
    const f = await setup(t);
    const { editorFor } = await f.load("scripts/modules/settings/editors.js");
    const [, read, save] = editorFor("Order Settings", f.buyer);
    assert.equal(read().minimum, 0.01);
    save({ minimum: 0.75, orderActive: 4, orderQuantity: 64 });
    assert.equal(f.serverOptions().orderMinimum, 75);
    assert.equal(f.createOrder(f.buyer, diamond, 1, 74).ok, false);
    const { newHudSession, enqueueCard } = await f.load("scripts/modules/hud/session.js");
    const state = newHudSession();
    state.options = { order: false, bounty: true };
    enqueueCard(state, 100, "Order: Diamond", 1);
    assert.equal(state.rows.length, 0);
    enqueueCard(state, 100, "Bounty on Seller", 1);
    assert.equal(state.rows[0].group, "bounty");
});

test("missing offline account retains escrow until the owner returns", async (t) => {
    const f = await setup(t);
    const r = f.create(2, 100);
    f.online.splice(f.online.indexOf(f.buyer), 1);
    f.dollars.removeParticipant(f.buyer.scoreboardIdentity);
    f.cents.removeParticipant(f.buyer.scoreboardIdentity);
    f.tickOrders(1728000 * 30);
    assert.equal(f.readOrder(r.id).status, "expired");
    assert.equal(f.readOrder(r.id).escrow, 200);
    assert.equal(f.events.length, 1);
    f.online.push(f.buyer);
    setBalance(f, f.buyer, 800);
    assert.equal(f.cancelOrder(f.buyer, f.readOrder(r.id)).ok, true);
    assert.equal(f.balance(f.buyer), 1000);
});
test("mass expiry uses bounded batches and ignores orders recovered before a queued batch", async (t) => {
    const f = await setup(t);
    f.saveServerOptions({ orderDays: 1 });
    for (let i = 0; i < 12; i++) f.create(1, 1);
    assert.equal(f.balance(f.buyer), 988);
    f.tickOrders(1728000);
    assert.equal(f.balance(f.buyer), 998);
    const pending = f.listOrders().rows;
    assert.equal(pending.length, 2);
    assert.ok(pending.every((r) => !f.isActive(r)));
    assert.equal(f.scheduled.length, 1);
    assert.equal(f.cancelOrder(f.buyer, pending[0]).ok, true);
    f.scheduled.shift()();
    assert.equal(f.balance(f.buyer), 1000);
    assert.equal(f.listOrders().rows.length, 0);
    assert.equal(f.events.filter(([type]) => type === "ORDER_REFUND").length, 12);
});
test("delivery and collection forms show actual quantities and confirmation totals", async (t) => {
    const f = await setup(t);
    const r = f.create(5, 125);
    give(f, f.seller, 4);
    const ui = await f.load("node_modules/@minecraft/server-ui/index.js");

    for (const Form of [ui.ActionFormData, ui.ModalFormData]) {
        Form.prototype.title = function (text) {
            this.caption = text.replace(/§./g, "");

            return this;
        };
        Form.prototype.button = function (text) {
            (this.buttons ??= []).push(text.replace(/§./g, ""));

            return this;
        };
        Form.prototype.body = function (text) {
            this.description = text.replace(/§./g, "");

            return this;
        };
        Form.prototype.show = function (player) {
            return player.nextForm(this);
        };
    }
    await f.load("scripts/modules/ui/8crafterUiAuto.js");
    const { openOrders } = await f.load("scripts/modules/order/ui.js");
    const supplier = [
        ["Orders - Diamond", /Diamond x5/, { selection: 4 }],
        ["Order Details", /Deliver All 4/, { selection: 1 }],
        ["Deliver Items", undefined, { formValues: ["3"] }],
        ["Deliver Items?", /Cancel/, { selection: 1 }, /\$3\.75/],
        ["Order Details", /Deliver All 1/, { canceled: true }],
        ["Orders - Diamond", /Diamond x2/, { canceled: true }],
    ];
    const buyer = [
        ["Lily's Money - Orders", /My Orders/, { selection: 0 }],
        ["My Orders", /Diamond x5/, { selection: 1 }],
        ["Order Details", /Collect 3 Items/, { selection: 0 }],
        ["Collect Items?", /Cancel/, { selection: 1 }, /Amount: 3/],
        ["Order Details", /Cancel Order/, { selection: 0 }],
        ["Cancel Order?", /Cancel/, { selection: 1 }, /\$2\.50/],
        ["My Orders", /Create New Order/, { canceled: true }],
        ["Lily's Money - Orders", /My Orders/, { canceled: true }],
    ];
    function next(steps, form) {
        assert.ok(steps.length, "Unexpected form " + form.caption);
        const [title, button, response, body] = steps.shift();
        assert.equal(form.caption, title);
        if (button) assert.match(form.buttons.join("\n"), button);
        if (body) assert.match(form.description, body);

        return response;
    }
    f.seller.nextForm = (form) => next(supplier, form);
    f.buyer.nextForm = (form) => next(buyer, form);
    await openOrders(f.seller, diamond);
    assert.equal(supplier.length, 0);
    assert.equal(f.readOrder(r.id).delivered, 3);
    await openOrders(f.buyer);
    assert.equal(buyer.length, 0);
    assert.equal(f.readOrder(r.id), undefined);
    assert.equal(f.buyer.inventory.getItem(0).amount, 3);
    assert.equal(f.balance(f.buyer), 625);
    assert.equal(f.balance(f.seller), 375);
});
