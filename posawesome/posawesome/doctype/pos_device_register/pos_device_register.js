frappe.ui.form.on("POS Device Register", {
	refresh(frm) {
		if (frm.doc.state !== "Active" || !frappe.user.has_role("System Manager")) return;
		frm.add_custom_button(__("Retire lost device"), () => {
			frappe.prompt([
				{ fieldname: "reason", fieldtype: "Small Text", label: __("Reason"), reqd: 1 },
				{ fieldname: "confirm", fieldtype: "Data", reqd: 1,
					label: __("Unsynced invoices will need manual reconciliation. Type the register ID {0}", [frm.doc.name]) },
			], async (args) => {
				await frappe.call({
					method: "posawesome.posawesome.api.terminal_cutover.retire_register",
					args: { ...args, marker: frm.doc.name },
				});
				await frm.reload_doc();
			});
		});
	},
});
