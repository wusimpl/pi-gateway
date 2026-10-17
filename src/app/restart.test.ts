import { EventEmitter } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { spawn } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRestartService } from "./restart.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), "gateway-restart-"));
  dirs.push(cwd);
  return cwd;
}
function processMock(ready = false) {
  const child = Object.assign(new EventEmitter(), {
    unref: vi.fn(), kill: vi.fn(), connected: false,
  });
  const spawnProcess = vi.fn(() => {
    queueMicrotask(() => child.emit(ready ? "message" : "spawn", { type: "pi-gateway-ready" }));
    return child;
  });
  return { child, spawnProcess, spawn: spawnProcess as unknown as typeof spawn };
}

describe("restart environment refresh", () => {
  it("reads .env on every PM2 restart and updates the managed process environment", async () => {
    const cwd = await fixture();
    const mock = processMock();
    const killProcess = vi.fn();
    const service = createRestartService({ cwd, env: { pm_id: "0", KEY: "stale", PATH: "/bin" },
      isPm2Managed: true, spawnProcess: mock.spawn, killProcess });
    for (const value of ["first", "second"]) {
      await writeFile(join(cwd, ".env"), `KEY=${value}\nQUOTED="with spaces"\n`);
      await service.restartGateway();
      const [cmd, args, options] = mock.spawnProcess.mock.lastCall as unknown as [string, string[], { env: NodeJS.ProcessEnv }];
      expect(cmd).toBe("pm2");
      expect(args).toEqual(["restart", "0", "--update-env"]);
      expect(options.env).toMatchObject({ KEY: value, QUOTED: "with spaces", PATH: "/bin" });
    }
    expect(killProcess).not.toHaveBeenCalled();
  });
  it("passes refreshed values to the replacement process outside PM2", async () => {
    const cwd = await fixture();
    await writeFile(join(cwd, ".env"), "KEY=fresh\n");
    const mock = processMock(true);
    await createRestartService({ cwd, env: { KEY: "stale" }, isPm2Managed: false,
      execPath: "/usr/bin/node", execArgv: [], argv: ["node", "index.js"],
      spawnProcess: mock.spawn, killProcess: vi.fn() }).restartGateway();
    const options = (mock.spawnProcess.mock.lastCall as unknown as [string, string[], { env: NodeJS.ProcessEnv }])[2];
    expect(options.env.KEY).toBe("fresh");
  });
  it("does not restart when .env cannot be read", async () => {
    const cwd = await fixture();
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(cwd, ".env"));
    const mock = processMock();
    await expect(createRestartService({ cwd, env: { pm_id: "0" }, isPm2Managed: true,
      spawnProcess: mock.spawn }).restartGateway()).rejects.toThrow();
    expect(mock.spawnProcess).not.toHaveBeenCalled();
  });
});
