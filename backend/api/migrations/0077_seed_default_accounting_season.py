from datetime import date
from django.db import migrations
from django.db.models import Min


def seed_default_accounting_season(apps, schema_editor):
    AccountingSeason = apps.get_model('api', 'AccountingSeason')
    Invoice = apps.get_model('api', 'Invoice')
    SalesReturnInvoice = apps.get_model('api', 'SalesReturnInvoice')
    CustomerPayment = apps.get_model('api', 'CustomerPayment')

    season = (
        AccountingSeason.objects.filter(is_current=True).first()
        or AccountingSeason.objects.filter(status='open').order_by('id').first()
        or AccountingSeason.objects.order_by('id').first()
    )

    if season is None:
        candidate_dates = []
        inv_min = Invoice.objects.aggregate(m=Min('invoice_date')).get('m')
        if inv_min:
            candidate_dates.append(inv_min)
        ret_min = SalesReturnInvoice.objects.aggregate(m=Min('return_date')).get('m')
        if ret_min:
            candidate_dates.append(ret_min)
        pay_min = CustomerPayment.objects.aggregate(m=Min('payment_date')).get('m')
        if pay_min:
            candidate_dates.append(pay_min)

        start_date = min(candidate_dates) if candidate_dates else date.today()
        season = AccountingSeason.objects.create(
            client_id='season-initial',
            name='الموسم الحالي',
            start_date=start_date,
            status='open',
            is_current=True,
            notes='الموسم الافتراضي المُنشأ تلقائياً لربط جميع الفواتير والمرتجعات والدفعات الحالية.',
        )

    Invoice.objects.filter(season__isnull=True).update(season=season)
    SalesReturnInvoice.objects.filter(season__isnull=True).update(season=season)
    CustomerPayment.objects.filter(season__isnull=True).update(season=season)


def noop_reverse(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ('api', '0076_accounting_seasons'),
    ]

    operations = [
        migrations.RunPython(seed_default_accounting_season, noop_reverse),
    ]
