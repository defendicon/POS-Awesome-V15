frappe.ui.form.on("POS Standalone Record", {
	refresh(frm) {
		const row = frm.doc;
		if (frm.is_new()) return;
		const targets = {
			Items: "Item",
			Customers: "Customer",
			Suppliers: "Supplier",
			Staff: "Employee",
			Sale: "Sales Invoice",
			Return: "Sales Invoice",
			Purchases: "Purchase Invoice",
		};
		const target = targets[row.record_kind];
		if (!target) return;
		if (row.linked_name) {
			frm.add_custom_button(__("Open linked document"), () =>
				frappe.set_route("Form", target, row.linked_name),
			);
			return;
		}
		const send = async (method, args) => {
			await frappe.call({
				method: "posawesome.posawesome.api.standalone_sync." + method,
				args: { name: row.name, ...args },
				freeze: true,
			});
			await frm.reload_doc();
		};
		if (["Sale", "Return", "Purchases"].includes(row.record_kind)) {
			frm.add_custom_button(__("Create invoice draft"), () =>
				frappe.confirm(
					__(
						"Check existing invoices and opening stock first. Create an unsubmitted draft? Reconcile supplier payments separately.",
					),
					() => send("invoice_draft", {}),
				),
			);
			return;
		}
		frm.add_custom_button(__("Link existing"), () => {
			frappe.prompt(
				[
					{
						fieldname: "target_name",
						fieldtype: "Link",
						options: target,
						label: __(target),
						reqd: 1,
					},
				],
				(values) => send("link_existing", values),
				__("Match ERPNext document"),
				__("Link"),
			);
		});
		const groups = {
			Items: ["Item Group"],
			Customers: ["Customer Group", "Territory"],
			Suppliers: ["Supplier Group"],
		};
		if (!groups[row.record_kind]) return;
		frm.add_custom_button(__("Create master"), () => {
			const fields = groups[row.record_kind].map((options) => ({
				fieldname: options.toLowerCase().replaceAll(" ", "_"),
				fieldtype: "Link",
				options,
				label: __(options),
				reqd: 1,
			}));
			frappe.prompt(
				fields,
				(options) => send("create_master", { options }),
				__("Create and link ERPNext master"),
				__("Create"),
			);
		});
	},
});
