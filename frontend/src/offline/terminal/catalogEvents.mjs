// Host adapter supplies the authenticated socket. Events are hints, never catalog data.
export function listenCatalog(socket, notify, delay = 650) {
	let timer;
	let stopped = false;
	function invalidate() {
		// Fixed window so sustained stock writes cannot starve refresh.
		if (timer || stopped) return;
		timer = setTimeout(() => {
			timer = undefined;
			if (!stopped) notify();
		}, delay);
	}
	function retry() {
		if (!socket.active && !stopped && !retryTimer)
			retryTimer = setTimeout(() => {
				retryTimer = undefined;
				if (!stopped) socket.connect();
			}, 60000);
	}
	let retryTimer;
	const listeners = {
		connect: invalidate,
		posa_catalog_changed: invalidate,
		connect_error: retry,
		disconnect: retry,
	};
	for (const [event, handler] of Object.entries(listeners))
		socket.on(event, handler);
	socket.connect();
	return () => {
		stopped = true;
		clearTimeout(timer);
		clearTimeout(retryTimer);
		for (const [event, handler] of Object.entries(listeners))
			socket.off(event, handler);
		socket.disconnect();
	};
}
