const origin = "posa://app/";
const entry = origin + "local.html";

function authorize(webContents, event, args) {
	return (
		args.length === 0 &&
		event.sender === webContents &&
		!!event.senderFrame &&
		event.senderFrame === webContents.mainFrame &&
		event.senderFrame.url === entry
	);
}

function assetPath(url, files) {
	if (!url.startsWith(origin)) return null;
	const key = url.slice(origin.length);
	return files.has(key) &&
		/^[\w./-]+$/.test(key) &&
		!key.split("/").includes("..")
		? key
		: null;
}

module.exports = { entry, authorize, assetPath };
