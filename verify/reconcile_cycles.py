"""Read only the disposable company's books after the browser signs out. Run via cycles.mjs."""

import json
from collections import Counter
from decimal import Decimal

from django.core.serializers.json import DjangoJSONEncoder

from accounts.models import AuditLog
from coa.models import Account
from inventory.models import StockLevel, StockMove, Warehouse
from invoices.models import Invoice, InvoiceLineItem, Payment
from journal.models import JournalEntry, JournalLine
from manufacturing.models import BillOfMaterials, BOMLine, WorkOrder
from mrp.models import MRPRun, PlannedOrder
from partners.models import BusinessPartner
from products.models import Product, ProductCategory
from purchasing.models import PurchaseOrder, PurchaseOrderLine
from reports.models import ReportTemplate, SavedReport
from reports.report_generators import generate_balance_sheet, generate_income_statement, generate_trial_balance
from sales.models import SalesOrder, SalesOrderLine


def check(label, actual, expected):
    if actual != expected:
        raise ValueError(f'{label}: got {actual!r}, expected {expected!r}')


def reconcile():
    # No users, sessions, tokens, request bodies or authentication tables in the export.
    tables = (
        Account, Warehouse, BusinessPartner, ProductCategory, Product, BillOfMaterials, BOMLine,
        SalesOrder, SalesOrderLine, MRPRun, PlannedOrder, PurchaseOrder, PurchaseOrderLine, WorkOrder,
        StockMove, StockLevel, Invoice, InvoiceLineItem, Payment, JournalEntry, JournalLine, AuditLog,
        ReportTemplate, SavedReport,
    )
    books = {model.__name__: list(model.objects.order_by('pk').values()) for model in tables}
    for model, status in ((SalesOrder, 'invoiced'), (Invoice, 'paid'), (MRPRun, 'completed'),
                          (PurchaseOrder, 'received'), (WorkOrder, 'completed')):
        check(model.__name__, model.objects.get().status, status)
    check('invoice link', Invoice.objects.get().sales_order_id, SalesOrder.objects.get().id)
    check('customer payment', Payment.objects.get(journal_entry__status='posted').amount, 1250)
    check('open proposals', PlannedOrder.objects.exclude(status='converted').count(), 0)
    check('stock moves', StockMove.objects.filter(status='done').count(), 6)
    balances = Counter()
    for move in StockMove.objects.all():
        balances[move.product.sku] += move.signed_quantity
    levels = {level.product.sku: level.quantity_on_hand for level in StockLevel.objects.all()}
    check('stock ledger', dict(balances), {'FRAME': 10, 'WHEEL': 20, 'WIDGET': 0})
    check('cached stock', levels, dict(balances))
    value = sum(level.quantity_on_hand * level.average_cost for level in StockLevel.objects.all())
    check('stock value', value, 700)

    entries = JournalEntry.objects.order_by('pk')
    check('entry count', len(entries), 7)
    for entry, amount in zip(entries, [10000, 1050, 1050, 350, 350, 1250, 1250]):
        check(entry.entry_number, entry.status, 'posted')
        check('debits', sum(line.debit for line in entry.lines.all()), amount)
        check('credits', sum(line.credit for line in entry.lines.all()), amount)
    check('manual postings logged', AuditLog.objects.filter(details__event='journal.post').count(), 2)
    reports = {r.template.report_type: r.result_data for r in SavedReport.objects.filter(status='completed')}
    ledger = reports['general_ledger']['ledger']
    cash = reports['cash_flow']
    closing = {code: Decimal(account['ending_balance']) for code, account in ledger.items()}
    check('closing balances', closing, {
        '1000': 10200, '1100': 0, '1200': value, '2100': 0, '3000': -10000, '4000': -1250, '5000': 350,
    })
    check('cash ledger', Decimal(cash['ending_cash']), closing['1000'])
    check('cash from operations', Decimal(cash['operating_total']), 200)
    check('capital', Decimal(cash['financing_total']), 10000)
    check('unclassified movements', cash['unclassified_activities'], [])
    trial = generate_trial_balance({})
    balance = generate_balance_sheet({})
    income = generate_income_statement({})
    check('trial balance', (trial['balanced'], trial['total_debits'], trial['total_credits']), (True, 11250, 11250))
    sheet = balance['balanced'], balance['total_assets'], balance['total_equity']
    check('balance sheet', sheet, (True, 10900, 10900))
    check('net income', income['net_income'], 900)
    return {'records': books, 'trial': trial, 'balance_sheet': balance, 'income_statement': income}


print(json.dumps(reconcile(), cls=DjangoJSONEncoder))
