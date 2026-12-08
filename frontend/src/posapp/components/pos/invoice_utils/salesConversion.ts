import { isOffline } from "../../../../offline/index";
import api from "../../../services/api";
import type { PendingSalesConversion } from "../../../stores/uiStore";
import { translate } from "../../../utils/translate";

interface SalesConversionContext {
	uiStore: { pendingSalesConversion: PendingSalesConversion | null };
	pos_profile?: { name?: string; company?: string };
	pos_opening_shift?: { name?: string };
	currentCashier?: { user?: string } | null;
	employeeStore: { isLocked: boolean };
	isOnline: boolean;
	cartRecoveryReady: boolean;
	cartRecoveryBusy: boolean;
	cartRecoveryError: string;
	paymentVisible: boolean;
	exchangeSession: unknown;
	isReturnInvoice: boolean;
	items: readonly unknown[];
	invoice_doc?: { name?: string } | null;
	customer?: string;
	salesConversionBusy: boolean;
	invoiceStore: { metadata: { changeVersion: number } };
	handleLoadFlow: (flow: {
		prepared_doc: Record<string, unknown>;
	}) => Promise<unknown>;
	toastStore: { show: (toast: { title: string; color: string }) => void };
}

export function canPrepareSalesConversion(context: SalesConversionContext) {
	const request = context.uiStore.pendingSalesConversion;
	return Boolean(
		request &&
			request.profile === context.pos_profile?.name &&
			request.company === context.pos_profile?.company &&
			context.pos_opening_shift?.name &&
			context.currentCashier?.user &&
			!context.employeeStore.isLocked &&
			context.isOnline &&
			!isOffline() &&
			context.cartRecoveryReady &&
			!context.cartRecoveryBusy &&
			!context.cartRecoveryError &&
			!context.paymentVisible &&
			!context.exchangeSession &&
			!context.isReturnInvoice &&
			!context.items.length &&
			!context.invoice_doc?.name,
	);
}

export async function prepareSalesConversion(context: SalesConversionContext) {
	const request = context.uiStore.pendingSalesConversion;
	if (
		!request ||
		!canPrepareSalesConversion(context) ||
		context.salesConversionBusy
	)
		return;

	const cashier = context.currentCashier?.user;
	const shift = context.pos_opening_shift?.name;
	const customer = context.customer;
	const version = context.invoiceStore.metadata.changeVersion;
	context.salesConversionBusy = true;
	try {
		const flow = await api.call(
			"posawesome.posawesome.api.commercial_flow.prepare_workspace_invoice",
			{
				action: request.action,
				source_name: request.name,
				pos_profile: request.profile,
				opening_shift: shift,
			},
		);
		if (
			context.uiStore.pendingSalesConversion !== request ||
			!canPrepareSalesConversion(context) ||
			context.currentCashier?.user !== cashier ||
			context.pos_opening_shift?.name !== shift ||
			context.customer !== customer ||
			context.invoiceStore.metadata.changeVersion !== version
		) {
			context.toastStore.show({
				title: translate(
					"The POS session or cart changed. Review it before retrying.",
				),
				color: "warning",
			});
			return;
		}
		if (!flow?.prepared_doc)
			throw new Error("Prepared invoice is missing.");
		await context.handleLoadFlow(flow);
		if (context.uiStore.pendingSalesConversion === request)
			context.uiStore.pendingSalesConversion = null;
	} catch (error) {
		console.error("Unable to prepare sales conversion", error);
		context.toastStore.show({
			title: translate("Unable to prepare invoice"),
			color: "error",
		});
	} finally {
		context.salesConversionBusy = false;
	}
}
