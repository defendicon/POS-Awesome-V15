// Versioned JSON bridge shared by the renderer, SQLite host and future mobile adapter.
function check(ok) {
	if (!ok) throw new Error("Invalid storage message");
}
function shape(object, fields) {
	check(
		object &&
			typeof object === "object" &&
			!Array.isArray(object) &&
			Object.keys(object).length === fields.length &&
			fields.every((key) => Object.hasOwn(object, key)),
	);
}
function json(value, depth = 0) {
	check(depth <= 32);
	if (
		value === null ||
		typeof value === "boolean" ||
		typeof value === "string"
	)
		return;
	if (typeof value === "number")
		return check(Number.isFinite(value) && !Object.is(value, -0));
	check(typeof value === "object");
	if (Array.isArray(value)) {
		check(value.length === Object.keys(value).length);
		for (const child of value) json(child, depth + 1);
	} else {
		const proto = Object.getPrototypeOf(value);
		check(proto === null || Object.getPrototypeOf(proto) === null);
		for (const child of Object.values(value)) json(child, depth + 1);
	}
}
function keys(list) {
	check(
		Array.isArray(list) &&
			list.length <= 500 &&
			new Set(list).size === list.length,
	);
	for (const key of list)
		check(
			typeof key === "string" &&
				key.length > 0 &&
				key.length <= 512 &&
				!key.includes("\0"),
		);
}
function rows(list) {
	check(Array.isArray(list) && list.length <= 500);
	for (const row of list) {
		shape(row, ["key", "value"]);
		json(row.value);
	}
	return list.map((row) => row.key);
}
export function validateCommand(command) {
	check(command?.v === 1);
	if (command.op === "read") {
		shape(command, ["v", "op", "keys"]);
		keys(command.keys);
	} else {
		check(command.op === "commit");
		shape(command, ["v", "op", "put", "remove"]);
		check(Array.isArray(command.remove));
		keys([...rows(command.put), ...command.remove]);
	}
	check(JSON.stringify(command).length <= 1024 * 1024);
}
export function validateResponse(command, response) {
	check(response?.v === 1);
	if (command.op === "commit") {
		shape(response, ["v", "committed"]);
		check(response.committed === true);
	} else {
		shape(response, ["v", "rows"]);
		const found = rows(response.rows);
		keys(found);
		let previous = -1;
		for (const key of found) {
			const index = command.keys.indexOf(key);
			check(index > previous);
			previous = index;
		}
		check(JSON.stringify(response).length <= 1024 * 1024);
	}
}
