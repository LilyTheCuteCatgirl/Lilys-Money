import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { ROOT, BP, RP, BP_FOLDER_NAME, RP_FOLDER_NAME, destinationPaths, readManifest, syncDevelopmentPacks } from "../project.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate, timeoutMs = 12000) {
    const start = Date.now();

    while (!predicate()) {
        if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for watch to sync");
        await wait(80);
    }
}

test("watch replaces existing packs, creates missing packs, and only re-syncs on actual file changes", { timeout: 30000 }, async () => {
    // Use temporary pack folders to keep this test isolated from installed Minecraft packs.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lilys-money-watch-"));
    const fakeProject = path.join(tmp, "source");
    const mcRoot = path.join(tmp, "com.mojang");
    const projectTools = path.join(fakeProject, "tools");
    const devBp = path.join(mcRoot, "development_behavior_packs", BP_FOLDER_NAME);
    const devRp = path.join(mcRoot, "development_resource_packs", RP_FOLDER_NAME);
    fs.mkdirSync(projectTools, { recursive: true });
    fs.cpSync(BP, path.join(fakeProject, "addon", "bp"), { recursive: true });
    fs.cpSync(RP, path.join(fakeProject, "addon", "rp"), { recursive: true });
    for (const file of ["watch.mjs", "project.mjs"]) {
        fs.copyFileSync(path.join(ROOT, "tools", file), path.join(projectTools, file));
    }
    fs.mkdirSync(devBp, { recursive: true });
    fs.copyFileSync(path.join(BP, "manifest.json"), path.join(devBp, "manifest.json"));
    fs.writeFileSync(path.join(devBp, "old-unmanaged-copy.txt"), "remove me");
    fs.mkdirSync(path.dirname(devRp), { recursive: true }); // Start with a missing resource pack directory to exercise first-time deployment.
    fs.mkdirSync(path.join(mcRoot, "development_behavior_packs", "UnrelatedPack"));
    fs.writeFileSync(path.join(mcRoot, "development_behavior_packs", "UnrelatedPack", "keep.txt"), "do not touch");
    const assertDebugCopies = () => {
        for (const [source, deployed, folderName, suffix] of [
            [BP, devBp, "Lilys Money BP [debug]", "BP"],
            [RP, devRp, "Lilys Money RP [debug]", "RP"],
        ]) {
            const original = readManifest(source);
            const name = `Lily's Money v${original.header.version.join(".")} ${suffix}`;
            assert.equal(path.basename(deployed), folderName);
            assert.deepEqual(readManifest(deployed), { ...original, header: { ...original.header, name } });
            assert.deepEqual(readManifest(path.join(fakeProject, "addon", path.basename(source))), original);
        }
    };
    const child = spawn(process.execPath, [path.join(projectTools, "watch.mjs"), "--minecraft-path", mcRoot], {
        cwd: fakeProject,
        stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
        output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
        output += chunk.toString();
    });
    const numberOfSyncs = () => output.split("Synced BP + RP").length - 1;
    try {
        await until(() => numberOfSyncs() >= 1);
        assert.equal(fs.existsSync(path.join(devBp, "old-unmanaged-copy.txt")), false);
        assert.equal(
            fs.readFileSync(path.join(devBp, "scripts", "main.js"), "utf8"),
            fs.readFileSync(path.join(BP, "scripts", "main.js"), "utf8"),
        );
        assertDebugCopies();
        assert.ok(fs.existsSync(path.join(devRp, "ui", "server_form.json")));
        assert.ok(fs.existsSync(path.join(mcRoot, "development_behavior_packs", "UnrelatedPack", "keep.txt")));
        await wait(800);
        assert.equal(numberOfSyncs(), 1, `Unexpected repeated syncing: ${output}`);

        const nestedScript = path.join("scripts", "modules", "economy", "balance.js");
        const edited = path.join(fakeProject, "addon", "bp", nestedScript);
        fs.appendFileSync(edited, "\n// WATCH TEST LILY\n");
        await until(() => numberOfSyncs() >= 2);
        assert.ok(fs.readFileSync(path.join(devBp, nestedScript), "utf8").includes("WATCH TEST LILY"));
        await wait(650);
        assert.equal(numberOfSyncs(), 2, `Watch didn't settle after source edit: ${output}`);

        const resource = path.join(fakeProject, "addon", "rp", "WATCH-TEST.txt");
        fs.writeFileSync(resource, "temporary test file");
        await until(() => numberOfSyncs() >= 3);
        assert.ok(fs.existsSync(path.join(devRp, "WATCH-TEST.txt")));
        fs.rmSync(resource);
        await until(() => numberOfSyncs() >= 4);
        assert.ok(!fs.existsSync(path.join(devRp, "WATCH-TEST.txt")));
        assertDebugCopies();
    } finally {
        child.kill();
        await wait(200);
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test("watch upgrades matching old folders and refuses conflicting deployments before replacing either pack", (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "lilys-money-upgrade-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const { bp, rp } = destinationPaths(root);
    const oldBp = path.join(path.dirname(bp), "LilysMoney_BP_DEV");
    const oldRp = path.join(path.dirname(rp), "LilysMoney_RP_DEV");

    fs.cpSync(BP, oldBp, { recursive: true });
    fs.cpSync(RP, oldRp, { recursive: true });
    syncDevelopmentPacks(root);
    assert.ok(!fs.existsSync(oldBp) && !fs.existsSync(oldRp));
    const version = readManifest(BP).header.version.join(".");
    assert.equal(readManifest(bp).header.name, `Lily's Money v${version} BP`);
    assert.equal(readManifest(rp).header.name, `Lily's Money v${version} RP`);

    const marker = path.join(bp, "untouched.txt");
    fs.writeFileSync(marker, "keep");
    fs.cpSync(RP, oldRp, { recursive: true });
    assert.throws(() => syncDevelopmentPacks(root), /Both development copies exist/);
    fs.writeFileSync(path.join(oldRp, "manifest.json"), JSON.stringify({ header: { uuid: "another-pack" } }));
    assert.throws(() => syncDevelopmentPacks(root), /unrecognized development pack/);
    assert.equal(readManifest(oldRp).header.uuid, "another-pack");
    assert.equal(fs.readFileSync(marker, "utf8"), "keep");
});
