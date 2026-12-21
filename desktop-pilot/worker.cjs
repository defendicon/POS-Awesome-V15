const { parentPort, workerData } = require("node:worker_threads");
const { startup } = require("./storage.cjs");
const { execute } = require("./values.cjs");
const { file, command } = workerData;
Promise.resolve()
	.then(() =>
		command ? execute(file, "pilot:diagnostics", command) : startup(file),
	)
	.then((data) => parentPort.postMessage(data))
	.catch((error) => {
		console.error("SQLite operation failed", error.code || error.name);
		process.exitCode = 1;
	});
