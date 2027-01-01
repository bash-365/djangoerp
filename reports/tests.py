from decimal import Decimal
from unittest.mock import patch

from django.test import override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.test_helpers import create_user
from coa.models import Account, AccountType
from journal.models import JournalEntry, JournalLine
from journal.services import post_entry

from .models import ReportTemplate, SavedReport
from .report_generators import (
    generate_balance_sheet, generate_cash_flow, generate_general_ledger, generate_trial_balance,
)


class ReportTemplateTests(APITestCase):
    def setUp(self):
        self.user = create_user('accountant', role='accountant')
        self.client.force_authenticate(user=self.user)

    def test_create_template(self):
        response = self.client.post(reverse('template-list'), {
            'name': 'Monthly Balance Sheet',
            'report_type': 'balance_sheet',
        })
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

    def test_list_templates(self):
        response = self.client.get(reverse('template-list'))
        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_viewer_cannot_create(self):
        viewer = create_user('viewer', role='viewer')
        self.client.force_authenticate(user=viewer)
        response = self.client.post(reverse('template-list'), {
            'name': 'Test', 'report_type': 'trial_balance',
        })
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)


@override_settings(CELERY_TASK_ALWAYS_EAGER=True, CELERY_TASK_EAGER_PROPAGATES=True)
class SavedReportTests(APITestCase):
    def setUp(self):
        self.user = create_user('accountant', role='accountant')
        self.client.force_authenticate(user=self.user)
        self.template = ReportTemplate.objects.create(
            name='Trial Balance', report_type='trial_balance', created_by=self.user,
        )

    def create_saved_report(self):
        response = self.client.post(reverse('savedreport-list'), {
            'template': self.template.id,
            'name': 'Q1 Trial Balance',
            'parameters': {'as_of_date': '2026-03-31'},
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

    def test_create_dispatches_after_commit(self):
        with self.captureOnCommitCallbacks(execute=True):
            self.create_saved_report()
            self.assertEqual(SavedReport.objects.get().status, 'generating')
        saved = SavedReport.objects.get()
        self.assertEqual(saved.status, 'completed')
        self.assertTrue(saved.result_data['balanced'])

    @patch('reports.views.generate_report.delay', side_effect=ConnectionError('broker offline'))
    def test_failed_dispatch_is_retryable(self, delay):
        with self.captureOnCommitCallbacks(execute=True):
            self.create_saved_report()
        saved = SavedReport.objects.get()
        self.assertEqual(saved.status, 'failed')
        self.assertTrue(saved.error_message)
        delay.assert_called_once_with(saved.pk)

    def test_regenerate_actually_saves_decimal_result_data(self):
        # Regression test: result_data/parameters must use DjangoJSONEncoder.
        # report_generators.py returns raw Decimal values from DB aggregates, and the
        # plain JSON encoder (JSONField's default) can't serialize them — this used to
        # fail every report with "Object of type Decimal is not JSON serializable",
        # caught by generate_report's try/except and silently flipped to status='failed'.
        saved = SavedReport.objects.create(
            template=self.template, name='TB', parameters={'as_of_date': '2026-03-31'},
            created_by=self.user,
        )
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(reverse('savedreport-regenerate', args=[saved.id]))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        saved.refresh_from_db()
        self.assertEqual(saved.status, 'completed')
        self.assertEqual(saved.error_message, '')
        self.assertIn('balanced', saved.result_data)

    def test_list_saved_reports(self):
        response = self.client.get(reverse('savedreport-list'))
        self.assertEqual(response.status_code, status.HTTP_200_OK)


class ReportGeneratorTests(APITestCase):
    """Exercise the accounting domain rules report_generators.py must not break."""

    def setUp(self):
        # Seeded by coa's 0002_seed_account_types data migration.
        self.asset_type = AccountType.objects.get(code='AS')
        self.revenue_type = AccountType.objects.get(code='RE')
        self.expense_type = AccountType.objects.get(code='EX')
        self.equity_type = AccountType.objects.get(code='EQ')
        self.liability_type = AccountType.objects.get(code='LI')

        self.cash = Account.objects.create(code='1000', name='Cash', account_type=self.asset_type)
        self.sales = Account.objects.create(code='4000', name='Sales', account_type=self.revenue_type)
        self.rent = Account.objects.create(code='5000', name='Rent', account_type=self.expense_type)

        entry = JournalEntry.objects.create(entry_number='JE-100', date='2026-01-10', status='posted')
        JournalLine.objects.create(entry=entry, account=self.cash, debit=Decimal('500.00'))
        JournalLine.objects.create(entry=entry, account=self.sales, credit=Decimal('500.00'))

        entry2 = JournalEntry.objects.create(entry_number='JE-101', date='2026-01-12', status='posted')
        JournalLine.objects.create(entry=entry2, account=self.rent, debit=Decimal('200.00'))
        JournalLine.objects.create(entry=entry2, account=self.cash, credit=Decimal('200.00'))

        # A draft entry must never be counted by any report.
        draft = JournalEntry.objects.create(entry_number='JE-102', date='2026-01-13', status='draft')
        JournalLine.objects.create(entry=draft, account=self.cash, debit=Decimal('9999.00'))
        JournalLine.objects.create(entry=draft, account=self.sales, credit=Decimal('9999.00'))

    def test_balance_sheet_folds_open_pl_into_equity_and_balances(self):
        result = generate_balance_sheet({'as_of_date': '2026-01-31'})
        self.assertEqual(result['current_period_earnings'], Decimal('300.00'))
        self.assertTrue(result['balanced'])

    def test_trial_balance_ignores_draft_entries_and_balances(self):
        result = generate_trial_balance({'as_of_date': '2026-01-31'})
        self.assertTrue(result['balanced'])
        self.assertEqual(result['total_debits'], result['total_credits'])

    def test_retired_account_with_posted_lines_stays_in_the_reports(self):
        # Accounts with ledger history are retired (is_active=False), never deleted; dropping
        # one from the trial balance would leave it unbalanced by that account's balance.
        before = generate_trial_balance({'as_of_date': '2026-01-31'})
        self.rent.is_active = False
        self.rent.save()
        unused = Account.objects.create(code='5100', name='Unused', account_type=self.expense_type, is_active=False)

        after = generate_trial_balance({'as_of_date': '2026-01-31'})
        self.assertTrue(after['balanced'])
        self.assertEqual(after['total_debits'], before['total_debits'])
        codes = [row['account_code'] for row in after['accounts']]
        self.assertIn(self.rent.code, codes)
        self.assertNotIn(unused.code, codes)

        # Before the rent was posted, the retired account had nothing to report.
        self.assertNotIn(self.rent.code, [
            row['account_code'] for row in generate_trial_balance({'as_of_date': '2026-01-11'})['accounts']
        ])
        ledger = generate_general_ledger({'to_date': '2026-01-31'})['ledger']
        self.assertEqual(ledger[self.rent.code]['ending_balance'], Decimal('200.00'))
        self.assertNotIn(unused.code, ledger)


class CashFlowTests(APITestCase):
    def test_net_transfers_retired_accounts_cutoffs_and_unmapped_activity(self):
        asset = AccountType.objects.get(code='AS')
        bank = Account.objects.create(code='BANK', name='Bank', account_type=asset, is_active=False)
        cash = Account.objects.create(code='TILL', name='Till', account_type=asset)
        other = Account.objects.create(code='AR', name='Debtors', account_type=asset)
        rent = Account.objects.create(code='RENT', name='Rent', account_type=AccountType.objects.get(code='EX'))

        def entry(day, dr, cr, amount, status='posted'):
            post_entry(date=day, description='Test', status=status, lines=[
                {'account': dr, 'debit': amount}, {'account': cr, 'credit': amount},
            ])

        entry('2026-01-31', bank, other, '100')
        entry('2026-02-01', cash, bank, '20')
        entry('2026-02-02', cash, other, '15.25')
        entry('2026-02-03', cash, other, '10', 'draft')
        entry('2026-02-28', rent, cash, '4.15')
        entry('2026-03-01', rent, bank, '2')
        result = generate_cash_flow({
            'cash_accounts': ['BANK', 'TILL'], 'from_date': '2026-02-01', 'to_date': '2026-02-28',
            'activity_accounts': {'AR': 'operating'},
        })
        self.assertEqual(result['beginning_cash'], 100)
        self.assertEqual(result['operating_total'], Decimal('15.25'))
        self.assertEqual(result['unclassified_total'], Decimal('-4.15'))
        self.assertEqual(len(result['unclassified_activities']), 1)
        self.assertEqual(result['ending_cash'], Decimal('111.10'))

    def test_cash_must_be_configured(self):
        for params in ({}, {'cash_accounts': ['missing']}):
            with self.assertRaises(ValueError):
                generate_cash_flow(params)
