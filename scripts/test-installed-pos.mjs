import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
const cwd = fileURLToPath(new URL("../desktop-pilot/", import.meta.url));
const suites = {
	day: "tests/standalone-day.cjs",
	boot: "tests/installed.cjs",
	reconnect: "tests/prepared.cjs",
};
if (process.env.POS_PILOT_EXE && !existsSync(process.env.POS_PILOT_EXE))
	throw Error("Configured installed executable missing");
const selected = process.argv.slice(2);
if (selected.some((name) => !Object.hasOwn(suites, name)))
	throw Error(
		"Choose day, boot, reconnect, or omit arguments for all tests.",
	);
const result = spawnSync(
	process.execPath,
	[
		"--test",
		"--test-concurrency=1",
		...(selected.length
			? selected.map((s) => suites[s])
			: Object.values(suites)),
	],
	{ cwd, stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
