import { packFixture } from "./packFixture.mjs";

export async function commerceFixture(t) {
    const fixture = await packFixture(t);
    const { world, load, properties } = fixture;
    const { ItemStack, Player, DisplaySlotId } = await load("node_modules/@minecraft/server/index.js");
    const { CONFIG } = await load("scripts/config.js");
    properties.set(CONFIG.TRANSACTION_LOGGING_DP_KEY, false);
    Object.assign(DisplaySlotId, { Sidebar: "sidebar", BelowName: "belowname" });
    function objective() {
        const scores = new Map();

        return {
            getParticipants: () => [...scores.keys()],
            getScore: (id) => scores.get(id),
            setScore: (id, n) => scores.set(id, n),
            removeParticipant: (id) => scores.delete(id),
        };
    }
    const dollars = objective();
    const cents = objective();
    const displays = new Map();
    const objectives = new Map([
        [CONFIG.MONEY_DOLLAR_OBJECTIVE, dollars],
        [CONFIG.MONEY_CENT_OBJECTIVE, cents],
    ]);
    world.scoreboard = {
        getObjectiveAtDisplaySlot: (slot) => displays.get(slot),
        setObjectiveAtDisplaySlot: (slot, value) => displays.set(slot, value),
        clearObjectiveAtDisplaySlot: (slot) => displays.delete(slot),
        getObjective: (id) => objectives.get(id),
        addObjective: (id) => {
            const value = { id, ...objective() };
            objectives.set(id, value);

            return value;
        },
    };
    const online = [];
    world.getAllPlayers = () => online;
    function makePlayer(id, name, balance) {
        const identity = { id };
        const slots = new Array(3);
        const inventory = {
            size: slots.length,
            getItem: (i) => slots[i]?.clone(),
            setItem: (i, stack) => {
                slots[i] = stack?.clone();
            },
        };
        const p = Object.assign(new Player(), {
            id: String(id),
            name,
            scoreboardIdentity: identity,
            getComponent: () => ({ container: inventory }),
            inventory,
            messages: [],
            sendMessage(text) {
                this.messages.push(text);
            },
            getTags: () => [],
            hasTag: () => false,
            playSound() {},
        });
        dollars.setScore(identity, Math.floor(balance / 100));
        cents.setScore(identity, balance % 100);

        return p;
    }
    const seller = makePlayer(7, "Seller", 0);
    const buyer = makePlayer(8, "Buyer", 1000);
    const balance = (p) => dollars.getScore(p.scoreboardIdentity) * 100 + cents.getScore(p.scoreboardIdentity);

    return { ...fixture, ItemStack, dollars, cents, seller, buyer, balance, online, CONFIG };
}
