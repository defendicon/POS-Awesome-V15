"""Version-compatible aggregate fields for permission-aware Frappe queries."""


def sum_field(field, alias, version):
    try:
        major = int(str(version).split(".", 1)[0])
    except (TypeError, ValueError):
        major = 16
    if major >= 16:
        return {"SUM": field, "as": alias}
    return f"sum({field}) as {alias}"
