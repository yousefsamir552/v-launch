from django.core.management.base import BaseCommand

from api.models_chat import purge_expired_deleted_chat_messages


class Command(BaseCommand):
    help = 'حذف نهائي للرسائل المحذوفة (Soft Delete) المنتهية مهلتها (48 ساعة) مع تنظيف ملفاتها من R2.'

    def handle(self, *args, **options):
        result = purge_expired_deleted_chat_messages()
        self.stdout.write(
            self.style.SUCCESS(
                f"تم تنظيف {result['purged_count']} رسالة محذوفة وحذف {result['media_deleted_count']} ملف وسائط."
            )
        )
