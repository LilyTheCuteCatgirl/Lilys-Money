import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { commerceFixture } from "./commerceFixture.mjs";

const prefix = "lilymoney:bounty_v1:";
const target = { identityId: "9", name: "Wanted" };
const max = 214748364799;

async function setup(t) {
    const f = await commerceFixture(t);
    const logger = path.join(f.dir, "scripts/modules/logging/moneylogging.js");
    const code = fs.readFileSync(logger, "utf8");
    const signature = "export function logMoneyEvent(type, data = {}) {";
    assert.ok(code.includes(signature));
    fs.writeFileSync(
        logger,
        code.replace(signature, "export const events = [];\n" + signature + "\n events.push([type, normalizeMoneyEvent(type, data)]);"),
    );
    const { events } = await f.load("scripts/modules/logging/moneylogging.js");
    const trading = await f.load("scripts/modules/bounty/trading.js");
    const storage = await f.load("scripts/modules/bounty/storage.js");
    const settings = await f.load("scripts/modules/settings/server.js");
    const { Player } = await f.load("node_modules/@minecraft/server/index.js");
    const wanted = Object.assign(new Player(), {
        id: "9",
        name: "Wanted",
        scoreboardIdentity: { id: 9 },
        messages: [],
        sendMessage(message) {
            this.messages.push(message);
        },
    });
    f.online.push(f.buyer, f.seller, wanted);
    f.world.sendMessage = () => {};
    f.seller.hasTag = (tag) => tag === f.CONFIG.ADMIN_TAG;
    settings.saveServerOptions({ bountyAnnouncements: false });

    return { ...f, ...trading, ...storage, ...settings, events, wanted };
}

function setBalance(f, player, amount) {
    f.dollars.setScore(player.scoreboardIdentity, Math.floor(amount / 100));
    f.cents.setScore(player.scoreboardIdentity, amount % 100);
}

test("contributions stack, debit only contributors and produce ordinary normalized bounty records", async (t) => {
    const f = await setup(t);
    setBalance(f, f.seller, 500);
    assert.equal(f.addBounty(f.buyer, target, 125).ok, true);
    assert.equal(f.addBounty(f.seller, target, 275).ok, true);
    assert.equal(f.addBounty(f.buyer, target, 100).ok, true);
    assert.equal(f.balance(f.buyer), 775);
    assert.equal(f.balance(f.seller), 225);
    const record = f.readBounty("9");
    assert.equal(record.total, 500);
    assert.equal(record.contributions.length, 2);
    assert.deepEqual(f.events[0], ["BOUNTY_ADD", ["8", "Buyer", "9", "Wanted", 125, 875, 125]]);
    assert.equal(JSON.parse(f.properties.get(prefix + "9")).total, 500);
    assert.equal(f.addBounty(f.buyer, { identityId: "7", name: "Seller" }, 100).ok, true);
    assert.deepEqual(
        f.listBounties().rows.map((r) => r.total),
        [500, 100],
    );
});

test("death event pays exactly once, ignores environmental and self deaths, and does not enumerate storage", async (t) => {
    const f = await setup(t);
    f.addBounty(f.buyer, target, 125);
    const emit = (damageSource) => f.world.afterEvents.entityDie.emit({ deadEntity: f.wanted, damageSource });
    emit({ cause: "fall" });
    emit({ damagingEntity: f.wanted });
    assert.equal(f.readBounty("9").total, 125);
    f.world.getDynamicPropertyIds = () => {
        throw new Error("Death must not enumerate storage");
    };
    emit({ damagingEntity: f.seller });
    emit({ damagingEntity: f.seller });
    assert.equal(f.balance(f.seller), 125);
    assert.equal(f.readBounty("9"), undefined);
    assert.deepEqual(f.events[1], ["BOUNTY_CLAIM", ["7", "Seller", "9", "Wanted", 125, 125, 0]]);
    assert.equal(f.events.length, 2);
});

test("projectile owner can claim and a non-player shooter cannot", async (t) => {
    const f = await setup(t);
    f.addBounty(f.buyer, target, 100);
    const projectile = { id: "arrow", getComponent: () => ({ owner: {} }) };
    f.world.afterEvents.entityDie.emit({ deadEntity: f.wanted, damageSource: { damagingProjectile: projectile } });
    assert.equal(f.readBounty("9").total, 100);
    projectile.getComponent = () => ({ owner: f.seller });
    f.world.afterEvents.entityDie.emit({
        deadEntity: f.wanted,
        damageSource: { damagingEntity: projectile, damagingProjectile: projectile },
    });
    assert.equal(f.balance(f.seller), 100);
    assert.equal(f.events.length, 2);
});

test("invalid contributions, insufficient funds, disabled settings and overflow never settle", async (t) => {
    const f = await setup(t);

    for (const n of [0, -100, 1, 100.5, Infinity, max + 1, 1100]) assert.equal(f.addBounty(f.buyer, target, n).ok, false);
    f.saveServerOptions({ bounties: false });
    assert.equal(f.addBounty(f.buyer, target, 100).ok, false);
    f.saveServerOptions({ bounties: true });
    assert.equal(f.balance(f.buyer), 1000);
    assert.equal(f.events.length, 0);
    f.addBounty(f.buyer, target, 100);
    f.saveServerOptions({ bounties: false });
    assert.equal(f.claimBounty(f.seller, "9").ok, false);
    f.saveServerOptions({ bounties: true });
    setBalance(f, f.seller, max);
    assert.equal(f.claimBounty(f.seller, "9").ok, false);
    assert.equal(f.balance(f.seller), max);
    assert.equal(f.readBounty("9").total, 100);
    assert.equal(f.events.length, 1);
});

for (const mode of ["add", "claim", "refund"]) {
    for (const fail of ["score", "storage", "silent", "mutates"]) {
        test(`${mode} restores escrow and wallets after ${fail} failure`, async (t) => {
            const f = await setup(t);
            if (mode !== "add") f.addBounty(f.buyer, target, 125);

            const before = f.properties.get(prefix + "9");
            const balance = f.balance(f.buyer);
            const sellerBalance = f.balance(f.seller);
            const count = f.events.length;
            if (fail === "score") {
                const write = f.cents.setScore;
                let failed = false;
                f.cents.setScore = (identity, value) => {
                    if (!failed) {
                        failed = true;
                        throw new Error("Injected score failure");
                    }
                    write(identity, value);
                };
            } else {
                const write = f.world.setDynamicProperty;
                let failed = false;
                f.world.setDynamicProperty = (key, value) => {
                    if (key === prefix + "9" && !failed) {
                        failed = true;
                        if (fail === "silent") return;
                        if (fail === "mutates") write(key, value);
                        throw new Error("Injected storage failure");
                    }
                    write(key, value);
                };
            }

            const result =
                mode === "add"
                    ? f.addBounty(f.buyer, target, 125)
                    : mode === "claim"
                      ? f.claimBounty(f.seller, "9")
                      : f.refundBounty(f.seller, f.readBounty("9"));
            assert.equal(result.ok, false);
            assert.equal(f.properties.get(prefix + "9"), before);
            assert.equal(f.balance(f.buyer), balance);
            assert.equal(f.balance(f.seller), sellerBalance);
            assert.equal(f.events.length, count);
        });
    }
}

test("refunds credit offline contributors, reject stale menus and are admin only", async (t) => {
    const f = await setup(t);
    f.addBounty(f.buyer, target, 100);
    const stale = f.readBounty("9");
    setBalance(f, f.seller, 500);
    f.addBounty(f.seller, target, 200);
    assert.equal(f.refundBounty(f.seller, stale).ok, false);
    assert.equal(f.refundBounty(f.buyer, f.readBounty("9")).ok, false);
    f.online.splice(f.online.indexOf(f.buyer), 1);
    f.saveServerOptions({ bounties: false });
    assert.equal(f.refundBounty(f.seller, f.readBounty("9")).ok, true);
    assert.equal(f.balance(f.buyer), 1000);
    assert.equal(f.balance(f.seller), 500);
    assert.equal(f.readBounty("9"), undefined);
    assert.deepEqual(f.events.slice(2), [
        ["BOUNTY_REFUND", ["8", "Buyer", "9", "Wanted", 100, 1000, 200]],
        ["BOUNTY_REFUND", ["7", "Seller", "9", "Wanted", 200, 500, 0]],
    ]);
});

test("refund is all-or-nothing if a later contributor cannot receive the money", async (t) => {
    const f = await setup(t);
    f.addBounty(f.buyer, target, 125);
    setBalance(f, f.seller, 1000);
    f.addBounty(f.seller, target, 125);
    setBalance(f, f.seller, max);
    assert.equal(f.refundBounty(f.seller, f.readBounty("9")).ok, false);
    assert.equal(f.balance(f.buyer), 875);
    assert.equal(f.balance(f.seller), max);
    assert.equal(f.readBounty("9").total, 250);
    assert.equal(f.events.length, 2);
});

test("corrupt bounty records are preserved and do not block healthy targets", async (t) => {
    const f = await setup(t);
    f.properties.set(prefix + "9", "{bad json");
    assert.throws(() => f.addBounty(f.buyer, target, 100));
    assert.equal(f.balance(f.buyer), 1000);
    assert.equal(f.properties.get(prefix + "9"), "{bad json");
    assert.equal(f.addBounty(f.buyer, { identityId: "7", name: "Seller" }, 100).ok, true);
    assert.equal(f.listBounties().unreadable, 1);
});

test("rollback failure blocks additional bounty settlements and writes a persistent recovery lock", async (t) => {
    const f = await setup(t);
    const write = f.cents.setScore;
    f.cents.setScore = (identity, amount) => {
        if (amount === 0) throw new Error("Injected rollback failure");
        write(identity, amount);
    };
    const save = f.world.setDynamicProperty;
    f.world.setDynamicProperty = (key, value) => {
        if (key === prefix + "9") throw new Error("Injected storage failure");
        save(key, value);
    };
    assert.equal(f.addBounty(f.buyer, target, 125).ok, false);
    assert.equal(f.properties.get("lilymoney:bounty_recovery_required"), true);
    assert.match(f.addBounty(f.buyer, target, 100).error, /paused/);
    assert.equal(f.events.length, 0);
});

async function registerCommand(f) {
    const { CustomCommandParamType } = await f.load("node_modules/@minecraft/server/index.js");
    Object.assign(CustomCommandParamType, { Enum: "Enum", String: "String" });
    const { registerBountyCommand } = await f.load("scripts/commands/bounty.js");
    let run;
    registerBountyCommand({
        registerEnum(name, values) {
            assert.deepEqual(values, ["add"]);
        },
        registerCommand(def, callback) {
            assert.deepEqual(
                def.optionalParameters.map((p) => p.type),
                ["Enum", "String"],
            );
            run = (...args) => callback({ sourceEntity: f.buyer }, ...args);
        },
    });

    return run;
}

test("bounty command rejects invalid actions and search arguments", async (t) => {
    const f = await setup(t);
    const run = await registerCommand(f);
    assert.ok(run("invalid").message);
    assert.ok(run("add", [f.wanted]).message);
    assert.equal(f.scheduled.length, 0);
    assert.equal(f.events.length, 0);
});

test("self-bounties stack and debit the owner; only another player can claim them", async (t) => {
    const f = await setup(t);
    assert.equal(f.addBounty(f.buyer, { identityId: "8", name: "Buyer" }, 125).ok, true);
    assert.equal(f.addBounty(f.buyer, { identityId: "8", name: "Buyer" }, 200).ok, true);
    assert.equal(f.balance(f.buyer), 675);
    assert.equal(f.readBounty("8").total, 325);
    assert.deepEqual(f.events[0], ["BOUNTY_ADD", ["8", "Buyer", "8", "Buyer", 125, 875, 125]]);
    assert.equal(f.claimBounty(f.buyer, "8").ok, false);
    assert.equal(f.claimBounty(f.seller, "8").ok, true);
    assert.equal(f.balance(f.seller), 325);
    assert.equal(f.readBounty("8"), undefined);
    assert.equal(f.events.length, 3);
});

test("add opens search and partial strings skip directly to matching players including yourself and offline names", async (t) => {
    const f = await setup(t);
    const { rememberPlayerName } = await f.load("scripts/modules/players/nameDatabase.js");
    f.buyer.name = "Lily";
    f.wanted.name = "Offline Lily";
    rememberPlayerName(f.wanted);
    f.online.splice(f.online.indexOf(f.wanted), 1);
    const ui = await f.load("node_modules/@minecraft/server-ui/index.js");

    for (const Form of [ui.ActionFormData, ui.ModalFormData]) {
        Form.prototype.title = function (text) {
            this.caption = text;

            return this;
        };
        Form.prototype.button = function (text) {
            (this.buttons ??= []).push(text);

            return this;
        };
        Form.prototype.show = function () {
            const step = steps.shift();
            assert.ok(step);
            assert.ok(this.caption.includes(step.title));
            if (step.names)
                assert.deepEqual(
                    this.buttons.slice(0, -1).map((text) => text.split(" §8")[0].replace(/§./g, "")),
                    step.names,
                );

            return step.response;
        };
    }
    await f.load("scripts/modules/ui/8crafterUiAuto.js");
    const run = await registerCommand(f);
    const steps = [
        { title: "Find a player", response: { canceled: true } },
        { title: "Choose a target", names: ["Lily", "Offline Lily", "Seller"], response: { canceled: true } },
        { title: "Choose a target", names: ["Lily", "Offline Lily"], response: { selection: 0 } },
        { title: "Bounty on Lily", response: { formValues: ["1.25"] } },
        { title: "Confirm bounty", response: { selection: 0 } },
    ];
    run("add");
    run("add", "l");
    run("add", "LILY");
    while (f.scheduled.length) await f.scheduled.shift()();
    assert.equal(steps.length, 0);
    assert.equal(f.readBounty("8").total, 125);
    assert.equal(f.balance(f.buyer), 875);
});

test("bounty menu places an offline player's bounty through the saved-name search", async (t) => {
    const f = await setup(t);
    const { rememberPlayerName } = await f.load("scripts/modules/players/nameDatabase.js");
    rememberPlayerName(f.wanted);
    f.online.splice(f.online.indexOf(f.wanted), 1);
    const ui = await f.load("node_modules/@minecraft/server-ui/index.js");

    for (const Form of [ui.ActionFormData, ui.ModalFormData]) {
        Form.prototype.title = function (text) {
            this.caption = text;

            return this;
        };
        Form.prototype.button = function (text) {
            (this.buttons ??= []).push(text);

            return this;
        };
        Form.prototype.show = function () {
            return visit(this);
        };
    }
    await f.load("scripts/modules/ui/8crafterUiAuto.js");
    const { openBounties } = await f.load("scripts/modules/bounty/ui.js");
    const steps = [
        ["Bounties", { selection: 0 }, "Place a new bounty"],
        ["Find a player", { formValues: ["wanted"] }],
        ["Choose a target", { selection: 0 }, "Wanted"],
        ["Bounty on Wanted", { formValues: ["1.25"] }],
        ["Confirm bounty", { selection: 0 }, "Confirm"],
        ["Bounties", { canceled: true }, "Place a new bounty"],
    ];
    function visit(form) {
        const [title, response, first] = steps.shift();
        assert.ok(form.caption.includes(title));
        if (first) assert.ok(form.buttons[0].includes(first));

        return response;
    }
    await openBounties(f.buyer);
    assert.equal(steps.length, 0);
    assert.equal(f.balance(f.buyer), 875);
    assert.equal(f.readBounty("9").total, 125);
});

test("the persistent bounty survives module reload and a stale menu cannot refund an identical replacement", async (t) => {
    const f = await setup(t);
    f.addBounty(f.buyer, target, 125);
    const snapshot = f.readBounty("9");
    const reloaded = await import(pathToFileURL(path.join(f.dir, "scripts/modules/bounty/storage.js")).href + "?reload");
    assert.deepEqual(reloaded.readBounty("9"), snapshot);
    f.claimBounty(f.seller, "9");
    f.addBounty(f.buyer, target, 125);
    assert.equal(f.refundBounty(f.seller, snapshot).ok, false);
    assert.equal(f.readBounty("9").total, 125);
});

test("bounty settings convert dollars to cents and notification category is independent", async (t) => {
    const f = await setup(t);
    const { editorFor } = await f.load("scripts/modules/settings/editors.js");
    const [, read, save] = editorFor("Bounty Settings", f.seller);
    assert.equal(read().minimum, 1);
    save({ minimum: 2.75 });
    assert.equal(f.serverOptions().bountyMinimum, 275);
    assert.equal(f.addBounty(f.buyer, target, 125).ok, false);
    const { newHudSession, enqueueCard } = await f.load("scripts/modules/hud/session.js");
    const state = newHudSession();
    state.options = { bounty: false, other: true };
    enqueueCard(state, 125, "Bounty claimed: Wanted", 1);
    assert.equal(state.rows.length, 0);
    state.options = { bounty: true, other: false };
    enqueueCard(state, 125, "Bounty claimed: Wanted", 1);
    assert.equal(state.rows[0].group, "bounty");
});

test("insufficient bounty funds report both amounts without settling or logging", async (t) => {
    const f = await setup(t);
    const result = f.addBounty(f.buyer, target, 1100);
    assert.equal(result.ok, false);
    assert.match(result.error, /Balance: §e\$10\.00§c, needed: §e\$11\.00/);
    assert.equal(f.balance(f.buyer), 1000);
    assert.equal(f.readBounty("9"), undefined);
    assert.equal(f.events.length, 0);
});

test("successful bounty placements, claims and refunds report the resulting balance", async (t) => {
    const f = await setup(t);
    assert.equal(f.addBounty(f.buyer, target, 125).ok, true);
    assert.match(f.buyer.messages.at(-1), /New balance: §e\$8\.75/);
    assert.equal(f.claimBounty(f.seller, "9").ok, true);
    assert.match(f.seller.messages.at(-1), /New balance: §e\$1\.25/);
    assert.equal(f.addBounty(f.buyer, target, 100).ok, true);
    assert.equal(f.refundBounty(f.seller, f.readBounty("9")).ok, true);
    assert.match(f.buyer.messages.at(-1), /New balance: §e\$8\.75/);
});

test("empty player searches report a useful message without opening an empty form", async (t) => {
    const f = await setup(t);
    const { openBountyPlacement } = await f.load("scripts/modules/bounty/ui.js");
    f.buyer.nextForm = () => assert.fail("An empty search should not open a form");
    await openBountyPlacement(f.buyer, "not-a-known-player");
    assert.match(f.buyer.messages.at(-1), /§cNo players match your search\./);
    assert.equal(f.events.length, 0);
});

test("disabled bounty menu hides placement but still permits admin refunds", async (t) => {
    const f = await setup(t);
    assert.equal(f.addBounty(f.buyer, target, 125).ok, true);
    f.saveServerOptions({ bounties: false });
    const ui = await f.load("node_modules/@minecraft/server-ui/index.js");
    ui.ActionFormData.prototype.title = function (text) {
        this.caption = text;

        return this;
    };
    ui.ActionFormData.prototype.button = function (text) {
        (this.buttons ??= []).push(text);

        return this;
    };
    const steps = [
        { title: "Bounties", buttons: ["Wanted", "Close"], selection: 0 },
        { title: "Wanted", buttons: ["Cancel bounty and refund contributors", "Back"], selection: 0 },
        { title: "Refund bounty", buttons: ["Confirm refund", "Cancel"], selection: 0 },
        { title: "Bounties", buttons: ["Close"], canceled: true },
    ];
    ui.ActionFormData.prototype.show = function () {
        const step = steps.shift();
        assert.ok(step);
        assert.ok(this.caption.includes(step.title));
        assert.equal(this.buttons.length, step.buttons.length);
        for (const [i, label] of step.buttons.entries()) assert.ok(this.buttons[i].includes(label));

        return step;
    };
    await f.load("scripts/modules/ui/8crafterUiAuto.js");
    const { openBounties } = await f.load("scripts/modules/bounty/ui.js");
    await openBounties(f.seller);
    assert.equal(steps.length, 0);
    assert.equal(f.balance(f.buyer), 1000);
    assert.equal(f.readBounty("9"), undefined);
});
