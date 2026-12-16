import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { commerceFixture } from "./commerceFixture.mjs";

async function setup(t) {
    const f = await commerceFixture(t);
    // Observe the log boundary in the fixture copy without writing any real history.
    const logger = path.join(f.dir, "scripts/modules/logging/moneylogging.js");
    const code = fs.readFileSync(logger, "utf8");
    const signature = "export function logMoneyEvent(type, data = {}) {";
    assert.ok(code.includes(signature));
    fs.writeFileSync(logger, code.replace(signature, "export const events = [];\n" + signature + "\n events.push({ type, ...data });"));
    const { CustomCommandParamType } = await f.load("node_modules/@minecraft/server/index.js");
    Object.assign(CustomCommandParamType, { Float: "Float", String: "String", PlayerSelector: "PlayerSelector" });
    const pay = await f.load("scripts/commands/pay.js");
    const { events } = await f.load("scripts/modules/logging/moneylogging.js");
    const callbacks = {};
    const registry = {
        registerCommand({ name, mandatoryParameters }, fn) {
            if (name === "lilymoney:payrequest") {
                assert.deepEqual(
                    mandatoryParameters.map((param) => param.type),
                    ["PlayerSelector", "Float"],
                );
            }
            callbacks[name.split(":")[1]] = fn;
        },
    };
    pay.registerPayCommand(registry);
    pay.registerPayRequestCommands(registry);
    f.online.push(f.buyer, f.seller);
    function queue(player, cmd, ...args) {
        return callbacks[cmd]({ sourceEntity: player }, ...args);
    }
    function run(...args) {
        const response = queue(...args);

        while (f.scheduled.length) f.scheduled.shift()();

        return response;
    }

    return { ...f, events, queue, run };
}

test("a request emits exactly one ordinary PAY on acceptance, even if accepted twice", async (t) => {
    const f = await setup(t);
    const { buyer, seller, events, run } = f;
    run(seller, "payrequest", [buyer], 1.25);
    assert.equal(events.length, 0);
    assert.equal(f.balance(buyer), 1000);
    f.queue(buyer, "payaccept");
    run(buyer, "payaccept", [seller]);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], {
        type: "PAY",
        actor: buyer,
        target: seller,
        amountCents: 125,
        actorBalanceAfter: 875,
        targetBalanceAfter: 125,
    });
    assert.equal(f.balance(buyer), 875);
    assert.equal(f.balance(seller), 125);
    run(buyer, "pay", [seller], 1.25);
    assert.equal(events.length, 2);
    assert.equal(events[1].type, "PAY");
    assert.equal(events[1].amountCents, 125);
});

for (const mode of ["pay", "payaccept"]) {
    for (const participant of ["buyer", "seller"]) {
        for (const component of ["dollars", "cents"]) {
            test(`${mode} rolls back a failed ${participant} ${component} write without logging`, async (t) => {
                const f = await setup(t);
                const objective = f[component];
                const write = objective.setScore;
                let failed = false;
                objective.setScore = (id, value) => {
                    if (!failed && id === f[participant].scoreboardIdentity) {
                        failed = true;
                        throw new Error("Injected payment write failure");
                    }
                    write(id, value);
                };
                if (mode === "pay") f.run(f.buyer, mode, [f.seller], 1.25);
                else {
                    f.run(f.seller, "payrequest", [f.buyer], 1.25);
                    f.run(f.buyer, mode);
                }
                assert.equal(failed, true);
                assert.equal(f.balance(f.buyer), 1000);
                assert.equal(f.balance(f.seller), 0);
                assert.equal(f.events.length, 0);
                assert.doesNotMatch(f.buyer.messages.join(" "), /Paid .*Seller/);
                assert.doesNotMatch(f.seller.messages.join(" "), /received .*Buyer/);
            });
        }
    }
}

test("request amount is immutable and ambiguous acceptance never pays", async (t) => {
    const { buyer, seller, online, events, run, system } = await setup(t);
    const other = Object.assign(Object.create(Object.getPrototypeOf(seller)), seller, { name: "Other Player", id: "99" });
    online.push(other);
    run(seller, "payrequest", [buyer], 1.25);
    system.currentTick += 100;
    run(seller, "payrequest", [buyer], 9);
    run(other, "payrequest", [buyer], 2);
    assert.match(run(buyer, "payaccept").message, /Choose one/);
    run(buyer, "paydeny", [other]);
    assert.equal(events.length, 0);
    run(buyer, "payaccept", [seller]);
    assert.equal(events.length, 1);
    assert.equal(events[0].amountCents, 125);
});

test("decline all, timeout, logout, insufficient funds and disabled payments do not log", async (t) => {
    const f = await setup(t);
    const { seller, buyer, run, events, system } = f;
    const { saveServerOptions } = await f.load("scripts/modules/settings/server.js");

    for (const action of ["deny", "timeout", "logout", "funds", "disabled"]) {
        system.currentTick += 100;
        run(seller, "payrequest", [buyer], action === "funds" ? 11 : 1);
        if (action === "deny") run(buyer, "paydeny");
        if (action === "timeout") system.currentTick += 1200;
        if (action === "logout") f.world.afterEvents.playerLeave.emit({ playerId: seller.id });
        if (action === "disabled") saveServerOptions({ pay: false });
        run(buyer, "payaccept");
        assert.equal(events.length, 0);
        assert.equal(f.balance(buyer), 1000);
    }
});

test("personal opt-out clears requests and persists without disabling direct payments", async (t) => {
    const { buyer, seller, run, events, system, load } = await setup(t);
    const { editorFor } = await load("scripts/modules/settings/editors.js");
    let stored;
    buyer.getDynamicProperty = () => stored;
    buyer.setDynamicProperty = (_, data) => {
        stored = data;
    };
    const [, read, save] = editorFor("Payment Requests", buyer);
    assert.equal(read().payRequests, true);
    run(seller, "payrequest", [buyer], 1);
    save({ payRequests: false });
    assert.equal(read().payRequests, false);
    system.currentTick += 100;
    run(seller, "payrequest", [buyer], 2);
    save({ payRequests: true });
    run(buyer, "payaccept");
    assert.equal(events.length, 0);
    save({ payRequests: false });
    run(buyer, "pay", [seller], 1);
    assert.equal(events.length, 1);
});

test("self, multiple targets, invalid amounts and recipient overflow cannot change either balance", async (t) => {
    const f = await setup(t);
    const { seller, buyer, run, events } = f;

    for (const amount of [0, -1, 1.234, 2147483648, Infinity, NaN]) {
        assert.ok(run(seller, "payrequest", [buyer], amount).message);
    }
    assert.ok(run(seller, "payrequest", [seller], 1).message);
    assert.ok(run(seller, "payrequest", [seller, buyer], 1).message);
    f.dollars.setScore(seller.scoreboardIdentity, 2147483647);
    f.cents.setScore(seller.scoreboardIdentity, 99);
    run(seller, "payrequest", [buyer], 0.01);
    run(buyer, "payaccept");
    run(buyer, "pay", [seller], 0.01);
    assert.equal(f.balance(buyer), 1000);
    assert.equal(f.balance(seller), 214748364799);
    assert.equal(events.length, 0);
});

test("denying all clears two requests and a queued accept cannot pay a replacement", async (t) => {
    const { buyer, seller, online, events, run, system, queue, scheduled } = await setup(t);
    const other = Object.assign(Object.create(Object.getPrototypeOf(seller)), seller, { name: "Other", id: "99" });
    online.push(other);
    run(seller, "payrequest", [buyer], 1);
    run(other, "payrequest", [buyer], 2);
    run(buyer, "paydeny");
    assert.match(run(buyer, "payaccept").message, /No matching/);
    system.currentTick += 100;
    run(seller, "payrequest", [buyer], 1);
    queue(buyer, "payaccept");
    const respond = scheduled.shift();
    run(buyer, "paydeny");
    system.currentTick += 100;
    run(seller, "payrequest", [buyer], 8);
    respond();
    assert.equal(events.length, 0);
    run(buyer, "payaccept");
    assert.equal(events[0].amountCents, 800);
});

test("optional player selectors reject empty, multiple and unrelated targets without consuming requests", async (t) => {
    const { buyer, seller, run, events } = await setup(t);
    const other = Object.assign(Object.create(Object.getPrototypeOf(seller)), seller, { name: "Other", id: "99" });
    run(seller, "payrequest", [buyer], 1.25);
    for (const command of ["payaccept", "paydeny"]) {
        for (const targets of [[], [seller, other], [other], [buyer]]) {
            assert.ok(run(buyer, command, targets).message);
        }
    }
    assert.equal(events.length, 0);
    run(buyer, "payaccept", [seller]);
    assert.equal(events.length, 1);
    assert.equal(events[0].target, seller);
});

test("requesting 10 from yourself returns the exact /pay self-payment error", async (t) => {
    const { buyer, run, events } = await setup(t);
    buyer.name = "LilyTheCat9862";
    const result = run(buyer, "payrequest", [buyer], 10);
    assert.deepEqual(result, run(buyer, "pay", [buyer], 10));
    assert.match(result.message, /You can't pay yourself\./);
    assert.equal(events.length, 0);
});

test("payment command errors and deferred request errors use red after the chat prefix", async (t) => {
    const { buyer, seller, run, load } = await setup(t);
    const { chatText } = await load("scripts/modules/chat.js");
    assert.equal(run(buyer, "pay", [buyer], 10).message, chatText("§cYou can't pay yourself."));
    assert.equal(run(buyer, "payrequest", [buyer], 10).message, chatText("§cYou can't pay yourself."));
    run(seller, "payrequest", [buyer], 1);
    run(seller, "payrequest", [buyer], 1);
    assert.equal(seller.messages.at(-1), chatText("§cYou already have a pending request to this player."));
    const { saveServerOptions } = await load("scripts/modules/settings/server.js");
    saveServerOptions({ pay: false });
    run(seller, "payrequest", [buyer], 1);
    assert.equal(seller.messages.at(-1), chatText("§cPlayer payments are disabled."));
});
