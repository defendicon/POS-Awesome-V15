"""Calendar rules shared by recovery schedule generation and forecasts."""

from calendar import monthrange
from datetime import date, timedelta
from decimal import Decimal

INTERVALS = {"Daily": 1, "Weekly": 7}


def occurrence_date(first_date, frequency, interval_days, index, *, interval_months=1):
    if frequency == "Monthly":
        year, month_index = divmod(first_date.year * 12 + first_date.month - 1 + index * interval_months, 12)
        month = month_index + 1
        return date(year, month, min(first_date.day, monthrange(year, month)[1]))
    days = interval_days if frequency == "Custom" else INTERVALS[frequency]
    return first_date + timedelta(days=index * days)


def commitment_status(state, due_date, amount, received, as_of):
    if state != "Open":
        return state
    if received >= amount:
        return "Completed"
    if due_date < as_of:
        return "Partial Overdue" if received > Decimal(0) else "Broken"
    if received > Decimal(0):
        return "Partial"
    return "Due" if due_date == as_of else "Upcoming"


def occurrences_between(first_date, frequency, interval_days, next_index, start, through, *, interval_months=1):
    """Yield ungenerated occurrences in a closed window without scanning schedule history."""
    if frequency == "Monthly":
        offset = ((start.year - first_date.year) * 12 + start.month - first_date.month) // interval_months
    else:
        days = interval_days if frequency == "Custom" else INTERVALS[frequency]
        offset = (start - first_date).days // days
    index = max(0, next_index, offset)
    while True:
        due = occurrence_date(first_date, frequency, interval_days, index, interval_months=interval_months)
        if due > through:
            return
        if due >= start:
            yield due
        index += 1
