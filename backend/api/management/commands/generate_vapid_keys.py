from django.core.management.base import BaseCommand

from api.models_push import WebPushSubscription
from api.services_push import generate_vapid_keypair, get_or_create_vapid_config


class Command(BaseCommand):
    help = 'Generate (or rotate) a P-256 ECDSA VAPID keypair for Web Push notifications.'

    def add_arguments(self, parser):
        parser.add_argument(
            '--dry-run',
            action='store_true',
            help='Print newly generated keys without saving them to WebPushConfig.',
        )
        parser.add_argument(
            '--deactivate-subscriptions',
            action='store_true',
            help='Deactivate existing WebPushSubscription rows after rotating keys.',
        )

    def handle(self, *args, **options):
        if options['dry_run']:
            pub_key, priv_key = generate_vapid_keypair()
            self.stdout.write(self.style.SUCCESS('Generated VAPID keypair (dry-run, not persisted):'))
            self.stdout.write(f'VAPID_PUBLIC_KEY={pub_key}')
            self.stdout.write(f'VAPID_PRIVATE_KEY={priv_key}')
            return

        cfg = get_or_create_vapid_config(rotate=True)
        deactivated = 0
        if options['deactivate_subscriptions']:
            deactivated = WebPushSubscription.objects.filter(is_active=True).update(is_active=False)

        self.stdout.write(self.style.SUCCESS('Rotated and saved VAPID keypair in WebPushConfig:'))
        self.stdout.write(f'VAPID_PUBLIC_KEY={cfg["public_key"]}')
        self.stdout.write(f'VAPID_PRIVATE_KEY={cfg["private_key"]}')
        self.stdout.write(f'VAPID_CLAIMS_EMAIL={cfg["claims_email"]}')
        if options['deactivate_subscriptions']:
            self.stdout.write(f'Deactivated {deactivated} existing push subscription(s).')
