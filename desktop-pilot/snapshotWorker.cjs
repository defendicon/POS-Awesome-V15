const { parentPort, workerData } = require("node:worker_threads");
const { snapshots } = require("./snapshots.cjs");
const db = require("./cutover.cjs").install(workerData, snapshots);
parentPort.on("message", ({ id, method, args }) => {
	try {
		parentPort.postMessage({ id, result: db[method](...args) });
	} catch (error) {
		parentPort.postMessage({ id, error: error.code || "Invalid snapshot" });
	}
});
