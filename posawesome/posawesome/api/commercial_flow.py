import json

import frappe
from frappe import _
from frappe.utils import cint, flt

from posawesome.posawesome.api.document_item_previews import attach_document_item_previews
from posawesome.posawesome.api.erpnext_compat import (
    resolve_make_delivery_note_from_order,
    resolve_make_sales_invoice_from_delivery,
    resolve_make_sales_invoice_from_order,
    resolve_make_sales_invoice_from_quotation,
    resolve_make_sales_order_from_quotation,
)
from posawesome.posawesome.api.invoices import get_draft_invoices
from posawesome.posawesome.api.quotations import search_quotations, submit_quotation
from posawesome.posawesome.api.sales_orders import search_orders
from posawesome.posawesome.api.tax_contracts import apply_pos_tax_inclusion_contract

SOURCE_DOCTYPES = {
    "invoice": "Sales Invoice",
    "order": "Sales Order",
    "quote": "Quotation",
    "delivery": "Delivery Note",
}

INVOICE_LOAD_ACTIONS = {"invoice_load_draft"}
QUOTE_ACTIONS = {
    "quote_edit_draft",
    "quote_submit",
    "quote_to_order",
    "quote_to_invoice",
}
ORDER_ACTIONS = {
    "order_load",
    "order_to_delivery_note",
    "order_to_invoice",
}
DELIVERY_ACTIONS = {
    "delivery_to_invoice",
}
WORKSPACE_MAPPINGS = {
    "quote_to_order": ("quote", "Sales Order"),
    "order_to_delivery_note": ("order", "Delivery Note"),
}
WORKSPACE_INVOICE_ACTIONS = {
    "quote_to_invoice": "quote",
    "order_to_invoice": "order",
    "delivery_to_invoice": "delivery",
}


def _workspace_invoice_doctype(profile):
    return "POS Invoice" if cint(profile.get("create_pos_invoice_instead_of_sales_invoice")) else "Sales Invoice"


def _workspace_invoice_source_enabled(profile, source_key):
    fields = (
        (
            "custom_allow_create_quotation",
            "custom_allow_select_quotation",
            "posa_allow_select_quotation",
            "posa_allow_quotation_selection",
        )
        if source_key == "quote"
        else ("custom_allow_select_sales_order", "posa_allow_sales_order")
    )
    return bool(next((cint(profile.get(field)) for field in fields if profile.get(field) is not None), 0))


def _as_dict(doc):
    as_dict_method = getattr(doc, "as_dict", None)
    if callable(as_dict_method):
        return as_dict_method()
    if isinstance(doc, dict):
        return dict(doc)
    return dict(doc or {})


def _normalize_quotation_customer_fields(payload):
    if not isinstance(payload, dict):
        return payload

    if payload.get("doctype") != "Quotation":
        return payload

    quotation_to = str(payload.get("quotation_to") or "Customer").strip()
    if quotation_to != "Customer":
        return payload

    customer = payload.get("customer") or payload.get("party_name")
    if not customer:
        return payload

    payload["customer"] = customer
    payload["party_name"] = customer
    payload["customer_name"] = payload.get("customer_name") or customer
    payload["quotation_to"] = "Customer"
    return payload


def _normalize_source_key(source):
    key = str(source or "invoice").strip().lower()
    if key not in SOURCE_DOCTYPES:
        frappe.throw(_("Unsupported document source {0}").format(source))
    return key


def _normalize_source_doctype(source_doctype):
    normalized = str(source_doctype or "").strip()
    if normalized == "POS Invoice":
        return "invoice", "POS Invoice"
    for key, doctype in SOURCE_DOCTYPES.items():
        if normalized == doctype:
            return key, doctype
    frappe.throw(_("Unsupported source doctype {0}").format(source_doctype))


def _normalize_target_invoice_doctype(target_invoice_doctype=None):
    doctype = str(target_invoice_doctype or "Sales Invoice").strip() or "Sales Invoice"
    if doctype not in {"Sales Invoice", "POS Invoice"}:
        frappe.throw(_("Unsupported invoice target doctype {0}").format(doctype))
    return doctype


def _serialize_source_record(source_key, row):
    payload = _as_dict(row)
    source_doctype = payload.get("doctype") if source_key == "invoice" else SOURCE_DOCTYPES[source_key]
    payload["source"] = source_key
    payload["source_doctype"] = source_doctype
    payload["doctype"] = payload.get("doctype") or source_doctype
    if source_key == "quote":
        _normalize_quotation_customer_fields(payload)
    payload["source_docstatus"] = cint(payload.get("docstatus"))
    payload["allowed_actions"] = _get_allowed_actions(source_key, payload)
    return payload


def _search_delivery_notes(company, currency, delivery_note_name=None, limit_start=0, limit_page_length=0):
    filters = {
        "docstatus": 1,
        "company": company,
        "currency": currency,
        "status": ["not in", ["Closed", "Cancelled", "Completed"]],
        "per_billed": ["<", 100],
    }

    or_filters = []
    if delivery_note_name:
        search_value = f"%{delivery_note_name}%"
        or_filters = [
            ["Delivery Note", "name", "like", search_value],
            ["Delivery Note", "customer", "like", search_value],
            ["Delivery Note", "customer_name", "like", search_value],
            ["Delivery Note", "currency", "like", search_value],
        ]

    rows = frappe.get_list(
        "Delivery Note",
        filters=filters,
        or_filters=or_filters,
        fields=[
            "name",
            "posting_date",
            "posting_time",
            "customer",
            "customer_name",
            "currency",
            "grand_total",
            "status",
            "docstatus",
            "per_billed",
            "owner",
            "modified",
            "modified_by",
        ],
        limit_start=limit_start,
        limit_page_length=limit_page_length,
        order_by="modified desc, name desc",
    )
    return [_serialize_source_record("delivery", row) for row in rows]


def _get_allowed_actions(source_key, doc):
    docstatus = cint(doc.get("docstatus"))
    if source_key == "invoice":
        return ["invoice_load_draft"] if docstatus == 0 else []
    if source_key == "quote":
        if docstatus == 0:
            return ["quote_edit_draft", "quote_submit"]
        if docstatus == 1:
            return ["quote_to_order", "quote_to_invoice"]
        return []
    if source_key == "order":
        return ["order_load", "order_to_delivery_note", "order_to_invoice"] if docstatus == 1 else []
    if source_key == "delivery":
        return ["delivery_to_invoice"] if docstatus == 1 else []
    return []


def _assert_allowed_action(source_key, doc, action):
    allowed_actions = _get_allowed_actions(source_key, doc)
    if action not in allowed_actions:
        frappe.throw(
            _("Action {0} is not allowed for {1} {2}").format(
                action,
                SOURCE_DOCTYPES[source_key],
                doc.get("name") or "",
            )
        )
    return allowed_actions


def _prepare_mapped_doc(doc, target_doctype):
    payload = _as_dict(doc)
    if target_doctype == "POS Invoice" and payload.get("doctype") == "Sales Invoice":
        payload["doctype"] = "POS Invoice"
    return payload


def _get_mapping_functions():
    return {
        "quote_to_order": lambda *a, **kw: resolve_make_sales_order_from_quotation()(*a, **kw),
        "quote_to_invoice": lambda *a, **kw: resolve_make_sales_invoice_from_quotation()(*a, **kw),
        "order_to_delivery_note": lambda *a, **kw: resolve_make_delivery_note_from_order()(*a, **kw),
        "order_to_invoice": lambda *a, **kw: resolve_make_sales_invoice_from_order()(*a, **kw),
        "delivery_to_invoice": lambda *a, **kw: resolve_make_sales_invoice_from_delivery()(*a, **kw),
    }


def _build_flow_context(
    source_key,
    action,
    source_doc,
    prepared_doc=None,
    target_doctype=None,
    update_stock=None,
    fulfillment_mode=None,
):
    source_payload = _as_dict(source_doc)
    links = {
        "source_doctype": SOURCE_DOCTYPES[source_key],
        "source_name": source_payload.get("name"),
    }
    if source_key == "quote":
        links["quotation"] = source_payload.get("name")
    elif source_key == "order":
        links["sales_order"] = source_payload.get("name")
    elif source_key == "delivery":
        links["delivery_note"] = source_payload.get("name")

    return {
        "source": source_key,
        "source_doctype": SOURCE_DOCTYPES[source_key],
        "source_name": source_payload.get("name"),
        "source_docstatus": cint(source_payload.get("docstatus")),
        "source_status": source_payload.get("status") or "",
        "prepared_action": action,
        "target_doctype": target_doctype or SOURCE_DOCTYPES[source_key],
        "update_stock": update_stock,
        "fulfillment_mode": fulfillment_mode,
        "allowed_actions": _get_allowed_actions(source_key, source_payload),
        "source_links": links,
        "prepared_docstatus": cint(_as_dict(prepared_doc).get("docstatus")) if prepared_doc else None,
    }


@frappe.whitelist()
def list_source_documents(
    source,
    company=None,
    currency=None,
    pos_opening_shift=None,
    doctype="Sales Invoice",
    pos_profile=None,
    cashier=None,
    is_supervisor=0,
    search=None,
    include_draft=1,
    include_submitted=1,
    limit_start=0,
    limit_page_length=0,
    pending_dispatch=0,
    include_billed=0,
):
    source_key = _normalize_source_key(source)

    if source_key == "invoice":
        rows = get_draft_invoices(
            pos_opening_shift=pos_opening_shift,
            doctype=doctype,
            company=company,
            pos_profile=pos_profile,
            cashier=cashier,
            is_supervisor=is_supervisor,
            limit_page_length=0,
        )
        return [_serialize_source_record("invoice", row) for row in rows]

    paging = {
        "limit_start": max(cint(limit_start), 0),
        "limit_page_length": max(cint(limit_page_length), 0),
    }
    if source_key == "order":
        rows = search_orders(
            company=company,
            currency=currency,
            order_name=search,
            pending_dispatch=pending_dispatch,
            include_billed=include_billed,
            **paging,
        )
        attach_document_item_previews(rows, SOURCE_DOCTYPES[source_key])
        return [_serialize_source_record("order", row) for row in rows]

    if source_key == "quote":
        rows = search_quotations(
            company=company,
            currency=currency,
            quotation_name=search,
            include_draft=include_draft,
            include_submitted=include_submitted,
            **paging,
        )
        attach_document_item_previews(rows, SOURCE_DOCTYPES[source_key])
        return [_serialize_source_record("quote", row) for row in rows]

    rows = _search_delivery_notes(company=company, currency=currency, delivery_note_name=search, **paging)
    attach_document_item_previews(rows, SOURCE_DOCTYPES[source_key])
    return rows


@frappe.whitelist(methods=["GET"])
def search_sales_workspace_documents(source, pos_profile=None, search=None, page=0, pending_dispatch=0):
    """Return one page of commercial documents in the authorized profile's company and currency."""
    from posawesome.posawesome.api.pos_access import get_authorized_pos_profile

    source_key = _normalize_source_key(source)
    if source_key == "invoice":
        frappe.throw(_("Select orders, quotations, or deliveries."))
    profile = get_authorized_pos_profile(pos_profile)
    company, currency = profile.get("company"), profile.get("currency")
    if not company or not currency:
        frappe.throw(_("The POS Profile must have a company and currency."))
    page_size = 30
    rows = list_source_documents(
        source_key,
        company=company,
        currency=currency,
        search=str(search or "").strip()[:100],
        limit_start=max(cint(page), 0) * page_size,
        limit_page_length=page_size + 1,
        pending_dispatch=cint(pending_dispatch) if source_key == "order" else 0,
        include_billed=1,
    )
    visible_rows = rows[:page_size]
    allowed_actions = [
        action
        for action, (source_type, target) in WORKSPACE_MAPPINGS.items()
        if source_type == source_key and frappe.has_permission(target, "create")
    ]
    invoice_doctype = _workspace_invoice_doctype(profile)
    if _workspace_invoice_source_enabled(profile, source_key) and frappe.has_permission(invoice_doctype, "create"):
        allowed_actions.extend(
            action for action, source_type in WORKSPACE_INVOICE_ACTIONS.items() if source_type == source_key
        )
    for row in visible_rows:
        row["workspace_actions"] = [
            action for action in allowed_actions if _can_map_workspace_document(source_key, row, action)
        ]
    return {
        "rows": visible_rows,
        "has_more": len(rows) > page_size,
        "pos_profile": profile.get("name"),
        "company": company,
        "invoice_doctype": invoice_doctype,
    }


def _can_map_workspace_document(source_key, doc, action):
    if action not in _get_allowed_actions(source_key, doc):
        return False
    if action == "order_to_delivery_note":
        return flt(doc.get("per_delivered")) < 100 and doc.get("status") not in {
            "Closed",
            "Cancelled",
            "On Hold",
            "Completed",
        }
    if source_key == "order":
        return flt(doc.get("per_billed")) < 100 and doc.get("status") not in {
            "Closed", "Cancelled", "On Hold", "Completed",
        }
    if source_key == "delivery":
        return flt(doc.get("per_billed")) < 100 and doc.get("status") not in {"Closed", "Cancelled", "Completed"}
    return doc.get("status") not in {"Lost", "Ordered", "Cancelled", "Expired"}


def _get_workspace_conversion_source(profile, source_key, source_name, action, target):
    if not source_name:
        frappe.throw(_("Select a source document."))
    doc = frappe.get_doc(SOURCE_DOCTYPES[source_key], source_name)
    doc.check_permission("read")
    if (
        not profile.get("company")
        or not profile.get("currency")
        or doc.get("company") != profile.get("company")
        or doc.get("currency") != profile.get("currency")
    ):
        frappe.throw(_("The source document is outside the selected POS Profile scope."), frappe.PermissionError)
    if not _can_map_workspace_document(source_key, doc, action):
        frappe.throw(_("The source document no longer has items available for conversion."))
    if not frappe.has_permission(target, "create"):
        frappe.throw(_("You are not allowed to create {0}.").format(_(target)), frappe.PermissionError)
    return doc


@frappe.whitelist(methods=["POST"])
def prepare_workspace_invoice(action, source_name, pos_profile, opening_shift):
    """Prepare an invoice for the current authorized POS session without saving it."""
    from posawesome.posawesome.api.invoice_processing.creation import _validate_invoice_opening_shift
    from posawesome.posawesome.api.pos_access import get_authorized_pos_profile
    from posawesome.posawesome.api.terminal_state import get_active_terminal_cashier

    source_key = WORKSPACE_INVOICE_ACTIONS.get(action)
    if source_key is None:
        frappe.throw(_("Unsupported Sales Documents invoice conversion."))
    profile = get_authorized_pos_profile(pos_profile)
    if not _workspace_invoice_source_enabled(profile, source_key):
        frappe.throw(_("This sales document source is disabled for the selected POS Profile."), frappe.PermissionError)
    _validate_invoice_opening_shift(profile, {"posa_pos_opening_shift": opening_shift}, required=True)
    get_active_terminal_cashier(profile.get("name"))
    target = _workspace_invoice_doctype(profile)
    doc = _get_workspace_conversion_source(profile, source_key, source_name, action, target)
    result = prepare_document_flow_action(action, doc.doctype, doc.name, target)
    if not result["prepared_doc"].get("items"):
        frappe.throw(_("No items remain to convert on this document."))
    return result


@frappe.whitelist(methods=["POST"])
def map_sales_workspace_document(source_name):
    """Build an unsaved ERPNext draft for Frappe's standard mapped-document flow."""
    from posawesome.posawesome.api.pos_access import get_authorized_pos_profile

    # frappe.model.mapper.make_mapped_doc supplies these named options through flags.
    args = frappe.flags.get("args") or {}
    action = args.get("action")
    if action not in WORKSPACE_MAPPINGS:
        frappe.throw(_("Unsupported Sales Documents conversion."))
    source_key, target = WORKSPACE_MAPPINGS[action]
    profile = get_authorized_pos_profile(args.get("pos_profile"))
    doc = _get_workspace_conversion_source(profile, source_key, source_name, action, target)
    mapped = _get_mapping_functions()[action](doc.name)
    if not mapped.get("items"):
        frappe.throw(_("No items remain to convert on this document."))
    return mapped


@frappe.whitelist()
def prepare_document_flow_action(
    action,
    source_doctype,
    source_name,
    target_invoice_doctype="Sales Invoice",
):
    source_key, normalized_source_doctype = _normalize_source_doctype(source_doctype)
    action = str(action or "").strip()
    target_invoice_doctype = _normalize_target_invoice_doctype(target_invoice_doctype)

    if not source_name:
        frappe.throw(_("source_name is required"))

    source_doc = frappe.get_doc(normalized_source_doctype, source_name)
    source_doc.check_permission("read")
    source_payload = _as_dict(source_doc)
    if source_key == "quote":
        _normalize_quotation_customer_fields(source_payload)
    allowed_actions = _assert_allowed_action(source_key, source_payload, action)

    if action in INVOICE_LOAD_ACTIONS | {"quote_edit_draft", "order_load"}:
        return {
            "action": action,
            "source": source_key,
            "source_record": _serialize_source_record(source_key, source_payload),
            "prepared_doc": source_payload,
            "flow_context": _build_flow_context(
                source_key,
                action,
                source_payload,
                prepared_doc=source_payload,
                target_doctype=normalized_source_doctype,
                update_stock=source_payload.get("update_stock"),
                fulfillment_mode="draft_edit" if source_key in {"invoice", "quote"} else "order_review",
            ),
            "allowed_actions": allowed_actions,
        }

    mapping_functions = _get_mapping_functions()
    if action not in mapping_functions:
        frappe.throw(_("Unsupported flow action {0}").format(action))

    mapped_doc = mapping_functions[action](source_name)
    target_doctype = _as_dict(mapped_doc).get("doctype") or target_invoice_doctype
    update_stock = None
    fulfillment_mode = None

    if action == "quote_to_order":
        target_doctype = "Sales Order"
        fulfillment_mode = "order"
    elif action == "order_to_delivery_note":
        target_doctype = "Delivery Note"
        fulfillment_mode = "delivery"
    elif action == "delivery_to_invoice":
        target_doctype = target_invoice_doctype
        update_stock = 0
        fulfillment_mode = "invoice_after_delivery"
    elif action == "order_to_invoice":
        target_doctype = target_invoice_doctype
        update_stock = 1
        fulfillment_mode = "direct_invoice"
    elif action == "quote_to_invoice":
        target_doctype = target_invoice_doctype
        update_stock = 1
        fulfillment_mode = "direct_invoice"

    if action in {"order_to_invoice", "quote_to_invoice", "delivery_to_invoice"}:
        apply_pos_tax_inclusion_contract(mapped_doc, source_doc=source_doc)

    prepared_doc = _prepare_mapped_doc(mapped_doc, target_doctype)
    if update_stock is not None:
        prepared_doc["update_stock"] = update_stock

    return {
        "action": action,
        "source": source_key,
        "source_record": _serialize_source_record(source_key, source_payload),
        "prepared_doc": prepared_doc,
        "flow_context": _build_flow_context(
            source_key,
            action,
            source_payload,
            prepared_doc=prepared_doc,
            target_doctype=target_doctype,
            update_stock=update_stock,
            fulfillment_mode=fulfillment_mode,
        ),
        "allowed_actions": allowed_actions,
    }


@frappe.whitelist(methods=["POST"])
def commit_document_flow_action(
    action,
    source_doctype,
    source_name,
    payload=None,
):
    source_key, normalized_source_doctype = _normalize_source_doctype(source_doctype)
    action = str(action or "").strip()

    if not source_name:
        frappe.throw(_("source_name is required"))

    source_doc = frappe.get_doc(normalized_source_doctype, source_name)
    source_doc.check_permission("read")
    source_payload = _as_dict(source_doc)
    _assert_allowed_action(source_key, source_payload, action)

    if action == "quote_submit":
        submit_payload = payload
        if isinstance(submit_payload, str) and submit_payload.strip():
            try:
                submit_payload = json.loads(submit_payload)
            except json.JSONDecodeError:
                frappe.throw(_("Invalid JSON payload"))
        elif not isinstance(submit_payload, dict):
            submit_payload = source_payload
        if not isinstance(submit_payload, dict):
            frappe.throw(_("Quotation payload must be an object."))
        if submit_payload.get("name") not in (None, "", source_name):
            frappe.throw(_("The quotation payload must match the source quotation."))
        submit_payload["name"] = source_name
        result = submit_quotation(json.dumps(submit_payload))
        return {
            "action": action,
            "source": source_key,
            "source_name": source_name,
            "target_doctype": "Quotation",
            "result": result,
        }

    if action == "order_to_delivery_note":
        if not frappe.has_permission("Delivery Note", "create"):
            frappe.throw(_("You are not allowed to create Delivery Notes"), frappe.PermissionError)
        mapping_functions = _get_mapping_functions()
        delivery_note = mapping_functions[action](source_name)
        delivery_note.flags.ignore_permissions = False
        delivery_note.save()
        if cint(delivery_note.docstatus) == 0:
            delivery_note.submit()
        delivery_payload = _as_dict(delivery_note)
        return {
            "action": action,
            "source": source_key,
            "source_name": source_name,
            "target_doctype": "Delivery Note",
            "result": {
                "name": delivery_payload.get("name"),
                "doctype": "Delivery Note",
                "docstatus": delivery_payload.get("docstatus"),
                "status": delivery_payload.get("status"),
            },
            "flow_context": _build_flow_context(
                source_key,
                action,
                source_payload,
                prepared_doc=delivery_payload,
                target_doctype="Delivery Note",
                update_stock=None,
                fulfillment_mode="delivery",
            ),
        }

    frappe.throw(_("Unsupported commit action {0}").format(action))
