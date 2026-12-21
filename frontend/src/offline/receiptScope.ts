export function validateScope(invoice: any, profile: any) {
	if (
		!profile?.name ||
		!profile?.company ||
		invoice?.pos_profile !== profile.name ||
		invoice?.company !== profile.company
	)
		throw new Error(
			"This receipt belongs to another POS Profile or company.",
		);
	if (!["Sales Invoice", "POS Invoice"].includes(invoice.doctype))
		throw new Error("Only saved sales invoices can be reprinted here.");
}
