import { ItemStack, ItemTypes } from "@minecraft/server";
import { getInventoryContainer, occupiedSlots } from "../inventory/items.js";
import { stackToTemplate, templateHasCustomData } from "../items/templates.js";

// Only plain stackable vanilla items; known data-bearing families are excluded even if stackable.
export function plainProbe(id) {
    if (
        typeof id !== "string" ||
        !/^minecraft:[a-z0-9_]+$/.test(id) ||
        /(?:shulker|bundle|potion|map|book|firework|bucket|stew|banner|skull|head|spawn_egg|arrow|goat_horn|suspicious|decorated_pot|filled|air$|structure|command_block|jigsaw|barrier|light_block|allow$|deny$|border_block|debug|trial_key)/.test(
            id,
        )
    )
        return;
    try {
        const type = ItemTypes.get(id);
        if (!type) return;

        const stack = new ItemStack(type, 1);
        if (stack.maxAmount > 1 && stack.isStackable === true && typeof stack.isStackableWith === "function") return stack;
    } catch {
        /* Unsupported item. */
    }
}
export function matchesPlain(stack, probe) {
    if (!stack || !probe || stack.typeId !== probe.typeId) return false;
    try {
        const template = stackToTemplate(stack);

        return (
            !!template &&
            !templateHasCustomData(template) &&
            !(stack.getLore?.() ?? []).length &&
            stack.isStackableWith(probe) === true &&
            probe.isStackableWith(stack) === true
        );
    } catch {
        return false;
    }
}
// Full counts are needed for menus. Preflight checks can stop at the required
// number of plain items or free spaces. movePlain still verifies every write.
export function inspectInventory(player, id, { items = Infinity, space = Infinity } = {}) {
    const probe = plainProbe(id);
    const container = getInventoryContainer(player);
    if (!probe || !container) return { count: 0, capacity: 0 };

    let count = 0;
    let capacity = 0;
    const max = probe.maxAmount;

    const size = container.size;
    let occupied = occupiedSlots(container, size);

    for (let i = 0; i < size; i++) {
        if (!occupied) {
            capacity += (size - i) * max;
            break;
        }

        const stack = container.getItem(i);
        if (!stack) capacity += max;
        else {
            occupied--;
            if (matchesPlain(stack, probe)) {
                count += stack.amount;
                capacity += max - stack.amount;
            }
        }
        if (count >= items || capacity >= space) break;
    }

    return { count, capacity };
}
export function movePlain(player, id, quantity, adding, undo) {
    const probe = plainProbe(id);
    const container = getInventoryContainer(player);
    if (!probe || !container) throw new Error("Item or inventory unavailable.");

    let remaining = quantity;
    // Register undo before each write; only touch verified plain stacks or empty slots.
    function write(i, old, next) {
        const same = (expected, actual) => (!expected ? !actual : matchesPlain(actual, probe) && actual.amount === expected.amount);
        undo(() => {
            if (same(old, container.getItem(i))) return;
            container.setItem(i, old);
            if (!same(old, container.getItem(i))) throw new Error("Order inventory rollback failed.");
        });
        container.setItem(i, next);
        if (!same(next, container.getItem(i))) throw new Error("Order inventory write failed.");
    }
    for (let i = 0; i < container.size && remaining; i++) {
        const old = container.getItem(i);
        if (!matchesPlain(old, probe)) continue;

        const change = Math.min(remaining, adding ? probe.maxAmount - old.amount : old.amount);
        if (!change) continue;

        const amount = old.amount + (adding ? change : -change);
        const next = amount ? old.clone() : undefined;
        if (next) next.amount = amount;
        write(i, old, next);
        remaining -= change;
    }
    if (adding)
        for (let i = 0; i < container.size && remaining; i++) {
            if (container.getItem(i)) continue;

            const amount = Math.min(remaining, probe.maxAmount);
            const next = probe.clone();
            next.amount = amount;
            write(i, undefined, next);
            remaining -= amount;
        }
    if (remaining) throw new Error("Inventory changed or insufficient space/items.");
}
export function searchOrderItems(query) {
    const search = String(query ?? "")
        .toLowerCase()
        .trim()
        .replace(/^minecraft:/, "")
        .replace(/\s+/g, "_");

    return ItemTypes.getAll()
        .map((type) => type.id)
        .filter((id) => id.startsWith("minecraft:") && id.includes(search))
        .sort()
        .filter((id) => plainProbe(id));
}
